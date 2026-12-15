# Limitations

An honest list. Items marked **(verify)** are things the code assumes about Cloudflare's platform that
have not been confirmed on a live account.

## Verification status

**Verified by running** (re-run any time with `npm test` and `npm run test:runtime -w packages/worker`):

- Encoder pipeline end to end against real ffmpeg: download, probe, limits, encode, upload to a local
  stub. Includes decoding a frame to confirm the logo is visible, rotated (portrait) video, streaming size
  cap without `Content-Length`, oversized-resolution logos, temp-file cleanup, and the HTTP layer (including
  the "busy" slot being claimed when a request arrives).
- **Photos:** JPEG/PNG to WebP with downscaling, transparency kept, logo visible, much smaller than the
  lossless source, and **EXIF orientation correct for all eight values against Pillow's ground truth**
  (including logo size on rotated photos). SVG, cover-art audio and oversized photos are rejected.
- **Web-optimized video:** frame-rate cap (60 → 30 fps; 25 fps untouched), bitrate cap by height, and the size
  budget (a clip that cannot compress comes out under the budget; the VBV buffer slack was a real bug found
  and fixed by this test), `moov` before `mdat`, High profile at the default preset, stereo AAC, animated
  GIF → MP4. Faststart is verified on an older ffmpeg, where it is needed; ffmpeg 6.1 does it by default.
- The encoder suite also passes against a 2018-era static ffmpeg (as well as ffmpeg 6.1), so the filter
  graph does not depend on new ffmpeg features. The container image uses Debian bookworm's ffmpeg 5.1,
  which sits between the two; that exact build was not run.
- Option validation, URL allow-listing (SSRF look-alikes), text sanitising, auth, ownership isolation,
  idempotent `complete`, status mapping, and Worker/encoder contract agreement.
- **In the real Workers runtime** (`workerd` via `wrangler dev`, local KV/R2/Workflows, containers
  disabled): the Worker boots with all bindings and the Workflow class; presigned URLs are generated;
  a missing Workflow instance is recognised as `awaiting_upload`; `complete` starts the Workflow and is
  idempotent; the `validate-upload` step passes against R2; the `encode` step is invoked; step retries
  back off as configured (30 s, 60 s, 120 s, observed 3 min 35 s end to end); the final job reports
  the sanitized `encode_failed` and leaks no internal error text.
- A `NonRetryableError` thrown in a step arrives in the Workflow's `catch` with its code in the message
  (`NonRetryableError: input_too_large`), so error-code mapping works.
- The Dockerfile's build and runtime stages, simulated step by step without Docker (clean dir, no
  lockfile, runtime with only `dist/` and `package.json`). The font path was confirmed in the
  `fonts-dejavu-core` package.

**Not verified (needs a real Cloudflare account and Docker):**

1. The container image build itself (`apt-get`, base image) and the Container actually starting.
2. A job completing successfully through the real Container (the encode step only reached the container
   boundary in local testing).
3. R2 accepting the presigned `PUT` with a `Content-Type` header that was not part of the signature, and
   presigned `GET`s from the container.
4. A single long-running `fetch` to the container from a Workflow step staying within the 15 minute
   step timeout and keeping the instance alive (`sleepAfter` 10 minutes).
5. Container behaviour when `max_instances` is reached.
6. `LOCK_EGRESS=true`. It now uses the library's declarative `allowedHosts` field, which the base class
   documents and reads at start-up, but it has not been exercised against a live container.

## Platform and design

- **Legacy container scheduling.** Uses the `default` policy; Wrangler prints a deprecation warning. A
  migration to the `durable_object` policy is planned. That policy has no `max_instances`, so concurrency
  limiting must move into code.
- **No queue in front.** If more jobs start than `max_instances` allows, extra jobs rely on the Workflow
  step's retries (3 retries with exponential backoff: waits of roughly 30, 60 and 120 seconds) and may fail with
  `encode_failed` during a large burst. Keep `max_instances` above your peak concurrency or add a queue.
- **Cold start per job.** Each job starts its own container instance.
- **Long videos.** The default limit is 120 seconds, and a single encode must finish within the 15 minute
  step timeout. Longer videos need the segmented pipeline (roadmap).
- **No webhooks.** Clients poll `GET /v1/jobs/{id}`.

## Job records and status

- Job records live in KV for 7 days. Status comes from the Workflow instance, whose retention is set by
  Cloudflare (7 days by default on the paid plan, configurable). If Workflow retention is shorter than the
  KV TTL, an old finished job may report `awaiting_upload` instead of `done`. Download results promptly.
- KV is eventually consistent. A job created in one location and completed from another within about a
  minute could briefly return `404`. In practice the upload takes longer than that.
- Results in R2 are not deleted automatically. Configure lifecycle rules.

## Photos

- **HEIC/HEIF/AVIF are not supported** (iPhone "High Efficiency" photos). The Debian ffmpeg in the image does
  not decode them reliably. Browsers usually convert to JPEG on upload; if yours do not, convert on the client.
- **Colour profiles are dropped.** The WebP has no ICC profile (verified). Wide-gamut photos (Display P3, common
  on phones) will look slightly less saturated than the original; sRGB photos are unaffected.
- EXIF orientation is honoured for **JPEG only**. PNG/WebP files that carry an orientation tag are not rotated.
- Animated WebP/PNG: first frame only. Animated GIF becomes an MP4 (kind `video`).
- Output is always lossy WebP (no lossless mode), at most 16383 px on an edge.
- The photo size limit (`MAX_IMAGE_BYTES`) is applied by the container after it has downloaded and read the
  file, so an oversized photo is uploaded before it is refused. The API cannot know it is a photo earlier.

## Video

- **Size is steered, not guaranteed.** The size budget is enforced through rate control. Content that is hard
  to compress or very long clips can exceed it (a warning is logged when it overshoots by more than 25%),
  and the bitrate never goes below a 250 kbit/s floor.
- At the fastest presets (`ultrafast`, `superfast`) x264 produces Constrained Baseline instead of High.
  Both play in browsers; High compresses better.

## Media

- Output is a single H.264 + AAC MP4 (video) or a single WebP (photo). No HLS/DASH, no multiple renditions,
  no poster frame or thumbnail.
- Only the first audio track is kept. Subtitles, data tracks and chapters are dropped. Source metadata is stripped.
- **HDR/HLG/10-bit sources** are converted to 8-bit SDR `yuv420p` without tone mapping, so colours may look
  flat or washed out. Tone mapping is on the roadmap.
- Resolutions above about 8K (35 million pixels per frame) are rejected.
- Variable-frame-rate sources are encoded as given; extreme VFR may cause audio drift in rare cases.

## Uploads

- A presigned `PUT` cannot enforce a maximum size, so a client can upload more than `MAX_UPLOAD_BYTES`.
  The limit is enforced when you call `complete` (the object is deleted and rejected). Until then the
  bytes sit in R2. Mitigate with an R2 lifecycle rule on `raw/`, rate limiting, and by only handing upload
  URLs to authenticated users.
- Objects that were uploaded but never completed stay until a lifecycle rule removes them.

## Security scope

- Visible watermarks only. See `docs/SECURITY.md` for what that does and does not protect.
- No per-user quotas or rate limiting; configure those at the edge.
