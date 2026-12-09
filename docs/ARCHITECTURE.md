# Architecture

## Components

| Component | Where | Responsibility |
|---|---|---|
| **API Worker** (`packages/worker/src/index.ts`) | Cloudflare Worker | Auth, job creation, presigned URLs, completion, status, download |
| **WatermarkWorkflow** (`workflow.ts`) | Cloudflare Workflows | Durable steps: validate upload, encode, clean up. Retries and failure mapping |
| **Encoder class** (`encoder.ts`) | Durable Object + Container | Starts one container instance per job and proxies requests to it |
| **Encoder service** (`packages/encoder`) | Container (Node + ffmpeg) | Download, probe, enforce limits, encode, upload |
| **R2** | Storage | `raw/<id>` uploads, `out/<id>.mp4` results, optional `assets/logo.png` |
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

## ffmpeg pipeline

```
[0:v] scale (downscale to maxHeight, or force even dimensions) → [base]
[1:v] scale(logoWidth) → rgba → opacity → [logo]            (if a logo is configured)
[base][logo] overlay(position)                               (if a logo is configured)
→ drawtext(textfile, expansion=none, position, shadow)       (if text is present)
→ [vout]
```

Encode: `libx264`, configurable preset and CRF, `yuv420p`, AAC audio at 128 kbps, `+faststart`, source
metadata stripped (`-map_metadata -1`; removes GPS and device tags). Logo size and text size are computed
in code from the probed (and rotation-corrected) dimensions, so filter expressions stay simple and testable.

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
