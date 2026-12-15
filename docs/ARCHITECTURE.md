# Architecture

## Components

| Component | Where | Responsibility |
|---|---|---|
| **API Worker** (`packages/worker/src/index.ts`) | Cloudflare Worker | Auth, job creation, presigned URLs, completion, status, download |
| **WatermarkWorkflow** (`workflow.ts`) | Cloudflare Workflows | Durable steps: validate upload, encode, clean up. Retries and failure mapping |
| **Encoder class** (`encoder.ts`) | Durable Object + Container | Starts one container instance per job and proxies requests to it |
| **Encoder service** (`packages/encoder`) | Container (Node + ffmpeg) | Download, probe, enforce limits, encode, upload |
| **R2** | Storage | `raw/<id>` uploads, `out/<id>.mp4` (video) or `out/<id>.webp` (photo) results, optional `assets/logo.png` |
| **KV** | Storage | One immutable record per job (owner, watermark text). 7 day TTL |

## Data flow

```
 1. POST /v1/uploads            Worker: auth → job id → KV record → presigned PUT
 2. PUT <presigned url>         Client → R2 directly (no Worker involved)
 3. POST /v1/jobs/:id/complete  Worker: HEAD object, size check → Workflow.create(id)
 4. Workflow step validate      HEAD again; NonRetryable if missing or too big
 5. Workflow step encode        presign GET(raw), PUT(out), GET(logo) → POST to container
 6. Container                   download → ffprobe → limits → ffmpeg → PUT result
 7. Workflow step cleanup       delete raw/<id> (unless KEEP_RAW)
 8. GET /v1/jobs/:id            status comes from the Workflow instance
 9. GET /v1/jobs/:id/download   presigned GET for out/<id>.mp4
```

## Design decisions

**Orchestrate in Workers, encode in a container.** Workers cannot run native ffmpeg and have CPU and
memory limits unsuited to video encoding. The Worker only coordinates; the container does the work.

**Workflows instead of Queues.** A Queue message is retried from scratch and cannot resume; a Workflow
persists the result of each step and retries each independently. Workflows also give us per-step retry
policy and a queryable instance status, so we need no mutable status store. A Queue can be added in front
later if you need to smooth bursts (see the roadmap).

**Presigned URLs, not credentials, go to the container.** The container never holds R2 keys. Each
encode step mints fresh GET/PUT URLs, so retries get new ones and the URLs expire in an hour.

**Status is derived, not stored.** KV holds a record written once at job creation. The live state
(`queued`, `processing`, `done`, `failed`) is read from the Workflow instance. This avoids KV's
eventual-consistency problem for state that changes quickly. The Workflow returns a *structured result*
(success or sanitized failure) rather than throwing, so a finished instance always carries a clean answer.

**Retryable vs non-retryable.** The encoder tags each error. Bad input (too large, too long, not a video,
missing object) is permanent and surfaces as `NonRetryableError`, so we do not burn container time
retrying. Transient problems (download interruptions, encoder crash, busy) use the step's exponential
backoff (3 retries, starting at 30 seconds).

**One container instance per job.** `getContainer(env.ENCODER, jobId)` gives each job its own instance,
so jobs never contend and `max_instances` caps concurrency. The cost is a cold start per job; a pooled
mode is on the roadmap.

**Input is untrusted at every layer.** The Worker validates and templates the text; the encoder
re-validates every field. See `docs/SECURITY.md`.

## Photos and videos

The client never says what it is uploading. The container reads the file with `ffprobe` and decides:

| ffprobe format | Treated as |
|---|---|
| `image2` (JPEG), `*_pipe` (PNG, WebP, BMP, TIFF…) | **photo** → WebP |
| `svg`, `svg_pipe` | rejected (this ffmpeg can render SVG, which can reference other files) |
| anything else with a real video stream (MP4, MOV, MKV, GIF…) | **video** → H.264 MP4 |
| cover art in an audio file (`attached_pic`), audio-only | rejected |

Because the kind is only known inside the container, the Workflow presigns **two** output targets
(`out/<id>.mp4` and `out/<id>.webp`) and the encoder writes whichever applies. The result it returns carries
`kind` and `contentType`, which is how `/download` knows which key to hand out.

## Photo pipeline

```
read EXIF orientation (own parser) → [0:v] orientation filters → scale (lanczos, longest edge ≤ max)
→ logo overlay → drawtext → libwebp (lossy, quality N) → out/<id>.webp
```

EXIF orientation is parsed in `packages/encoder/src/exif.ts` and applied with explicit `hflip`/`vflip`/`transpose`
filters, with ffmpeg's own autorotate switched off (`-noautorotate`). This is deliberate: ffmpeg 6.1 rotates
JPEGs by their EXIF tag, a 2018 build does not, and Debian's 5.1 (used in the image) is somewhere in between.
Doing it ourselves gives the same result everywhere. The mapping is tested for all eight orientations
against Pillow's output. Transparency (PNG) is preserved in the WebP.

## Video pipeline (web-optimized)

```
[0:v] fps cap (if the source is faster) → scale (≤ max height, even size)
→ logo overlay → drawtext → libx264 (High, crf, peak-bitrate cap) + AAC stereo → faststart MP4
```

The peak bitrate comes from the output height, lowered when needed so the whole file fits
`VIDEO_MAX_OUTPUT_BYTES`. Rate control uses a VBV buffer of two seconds, which can spend extra bits on top
of the steady rate, so the budget formula divides by `duration + 2 s` rather than just `duration`
(this matters for short clips and is covered by a test). Video rotation (display matrix) is left to ffmpeg's
autorotate; that is also tested.

## ffmpeg filter graph

```
[0:v] scale (downscale to maxHeight, or force even dimensions) → [base]
[1:v] scale(logoWidth) → rgba → opacity → [logo]            (if a logo is configured)
[base][logo] overlay(position)                               (if a logo is configured)
→ drawtext(textfile, expansion=none, position, shadow)       (if text is present)
→ [vout]
```

Logo size and text size are computed in code from the **output** dimensions (after rotation correction and
downscaling), so filter expressions stay simple and testable. Source metadata is stripped from both kinds of
output (`-map_metadata -1`: GPS, device tags). Colour profiles are not carried over; see `docs/LIMITATIONS.md`.

## Scheduling policy

Cloudflare introduced a newer `durable_object` container scheduling policy in late September 2026. This
project uses the original `default` policy because it supports `max_instances`, which this design relies on
for the concurrency cap. `wrangler deploy` prints a deprecation warning for it; the warning does not block
deployment. Migrating is on the roadmap. Check Cloudflare's current guidance before deploying.

## Failure handling summary

| Failure | Behaviour |
|---|---|
| Upload never happened | `complete` returns 409; or the Workflow reports `upload_missing` |
| Video too big / too long / not media | Non-retryable; job `failed` with a code |
| Container busy or crashed | Step retried with backoff, then `failed` / `encode_failed` |
| Raw upload after a failed job | Kept (not deleted) so you can inspect it; set an R2 lifecycle rule to expire `raw/` |
