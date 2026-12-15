# Agent prompt: build, verify and extend Workmark

Paste everything below the line into an AI coding agent (Claude Code or similar) opened at the repository
root. It works in two situations: **the repo already exists** (the agent verifies and extends it) or the
directory is **empty** (the agent builds it from the spec in section 4).

Before you run it, replace the three `<PLACEHOLDERS>` in section 0.

---

## 0. Inputs (fill in)

- Project name: `<PROJECT_NAME>` (default `workmark`)
- GitHub owner/repo: `<OWNER/REPO>`
- Copyright holder and contact email for `LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md`: `<NAME> <EMAIL>`

## 1. Role and objective

You are a senior engineer building an **open-source, self-hostable watermarking pipeline for photos and videos that
runs on Cloudflare Workers**. A user uploads a photo or video straight to R2; the system returns a
**web-ready** file with a logo and/or per-user text watermark burned in: photos become **WebP**, videos become
**web-optimized H.264 MP4** small enough to play on a web page. Quality bar: another engineer should be able to clone the repo,
deploy it in under 30 minutes, and trust what the documentation claims.

## 2. Working rules (read first)

1. **Phase 0, always:** run `ls`, read `README.md`, `docs/ARCHITECTURE.md`, `docs/LIMITATIONS.md`. If the
   repo exists, do **not** rewrite it; verify, fix and extend. If it is empty, build per section 4.
2. **Never invent a platform API.** For Cloudflare Workers, Workflows, Containers, R2 and Wrangler, check the
   installed package types (`node_modules/@cloudflare/containers/dist`, `wrangler` config schema) and the
   current official docs before using an API or config key. These products change quickly. If a doc and the
   code disagree, trust the docs, then fix the code and note it in `docs/LIMITATIONS.md`.
3. **Never claim something works unless you ran it.** Docs must separate *tested* from *assumed*. Keep the
   "Verification status" section of `docs/LIMITATIONS.md` truthful and update it as you verify things.
4. **Security is a feature.** Follow section 6 without exception. When in doubt, be stricter.
5. **Ask before** any action that costs money, deletes cloud resources, changes DNS, or uses my Cloudflare
   credentials. Show the exact command first. Never print or commit secrets.
6. Make small, reviewable commits with imperative messages. Run `npm run typecheck && npm test` before each.
7. If you hit a decision I have not covered, choose the simplest option that fits the design, record it in
   `docs/ARCHITECTURE.md` under "Design decisions", and mention it in your final summary.

## 3. Fixed design decisions (do not change without asking)

- **TypeScript monorepo**, npm workspaces: `packages/worker` (Cloudflare Worker) and `packages/encoder`
  (Node service in a container). Node 20+.
- **Orchestration in a Worker, encoding in a Container.** Workers cannot run native ffmpeg.
- **Direct-to-R2 uploads via presigned PUT** (aws4fetch against R2's S3 API). Large files never traverse the Worker.
- **Cloudflare Workflows** orchestrate: `validate-upload` → `encode` → `cleanup-raw`. No Queue in v0.1.
- **One container instance per job**, `getContainer(env.ENCODER, jobId)`; concurrency capped by `max_instances`.
- **The container receives presigned URLs only**, never R2 credentials.
- **Status is derived** from the Workflow instance; KV holds one immutable record per job (owner + final
  watermark text), 7 day TTL.
- **Retryable vs non-retryable errors** are explicit end to end (`retryable` flag from the encoder →
  `NonRetryableError` in the Workflow).
- **Default auth is server-to-server**: `Authorization: Bearer <API_KEY>` plus `x-user-id`. It is
  pluggable via an `Authenticator` function.
- **License MIT.** FFmpeg is installed from Debian at image build time and is never redistributed by the repo.

## 4. Specification

### 4.1 Public API (Worker)

All `/v1/*` routes require auth. Errors are `{ "error": { "code": string, "message": string } }`.

| Route | Behaviour |
|---|---|
| `GET /healthz` | No auth. `{ "ok": true }` |
| `POST /v1/uploads` | Optional body `{ "text": string }` (template with `{userId}`, `{jobId}`, `{date}`). Creates the job, KV record, and a presigned PUT for `raw/<uuid>`. `201` `{ id, upload: { method, url, expiresInSec, maxBytes } }`. `400` if there is nothing to render (no text and no logo) |
| `POST /v1/jobs/:id/complete` | `HEAD` the upload. `409 upload_missing` if absent; `413` and delete the object if over `MAX_UPLOAD_BYTES`. Otherwise `Workflow.create({ id })`. **Idempotent.** `202` with the job view |
| `GET /v1/jobs/:id` | Job view: `status` ∈ `awaiting_upload, queued, processing, done, failed`; `result: { kind: "video"\|"image", contentType, outputBytes, width, height, durationSec? }` (OUTPUT size) when done; `error: {code,message}` when failed |
| `GET /v1/jobs/:id/download` | `409 not_ready` unless done; else `{ kind, contentType, url (presigned GET for out/<uuid>.mp4 or .webp by kind), expiresInSec, publicUrl? }`. `publicUrl` only when `PUBLIC_BASE_URL` (https, no query) is set |

Other requirements: job ids must match a UUID regex before touching any key; another user's job is `404`
(indistinguishable from not found); JSON bodies are size-capped; `500` responses never leak internals.

### 4.2 Workflow

1. `validate-upload`: `head` the raw object; `NonRetryableError("upload_missing" | "input_too_large")`.
2. `encode` (retries: limit 3, 30 s, exponential; timeout 15 min): presign fresh GET(raw), **two** PUTs
   (`out/<id>.mp4` and `out/<id>.webp`; the kind is only known after the container probes the file), GET(logo)
   inside the step, POST to the container, map responses: `ok` → result; `retryable === false` →
   `NonRetryableError(code)`; anything else → throw to retry.
3. `cleanup-raw`: delete the raw object unless `KEEP_RAW=true`. Failed jobs keep it.
4. The Workflow **returns** `{ ok: true, … }` or `{ ok: false, code, message }` with codes and messages from a
   fixed public table. It never returns raw error text.

### 4.3 Encoder service (`packages/encoder`)

Dependency-free Node HTTP server. `GET /health`; `POST /watermark` with JSON
`{ inputUrl, outputUrls: { video, image }, logoUrl?, text?, options: { video, image, logo, text }, limits: { maxInputBytes, maxImageBytes, maxDurationSec } }`.

Pipeline: validate request → stream-download input with a byte cap (refuse redirects) → `ffprobe` and
**classify by content, never by name**: format `image2` or `*_pipe` = photo; `svg`/`svg_pipe` = reject;
streams flagged `attached_pic` do not count as video; everything else with a video stream = video (animated GIF
becomes MP4) → enforce limits (photo: `maxImageBytes`; video: duration; both: max pixels) → download and
sanity-check the logo (≤ 2 MB, ≤ 4096×4096 px, decodable) → write text to a file → build filter graph →
run ffmpeg → PUT the result to the matching output URL with an explicit `Content-Length` → delete the temp dir.

**Photos:** read the JPEG EXIF orientation with our **own parser** (`exif.ts`; ffmpeg's behaviour differs by
version: 6.1 rotates, a 2018 build does not), pass `-noautorotate` and apply `hflip/vflip/transpose` ourselves
(orientation 2..8 → `hflip`, `hflip,vflip`, `vflip`, `transpose=0`, `transpose=1`, `transpose=3`, `transpose=2`);
swap the probed dimensions for orientations 5–8; scale with lanczos so the longest edge ≤ `maxEdge` (never
upscale, never above 16383); encode `libwebp` lossy at `quality`, `-frames:v 1`, transparency preserved.

**Video (web-optimized):** cap fps (`fps=N` only if the source is faster), downscale to `maxHeight`, H.264 High
`yuv420p`, `-crf`, `-maxrate`/`-bufsize` (bufsize = 2 s of maxrate), GOP ≈ 2 s, AAC-LC stereo 128k, `+faststart`.
Peak bitrate = per-height cap (≤360: 600, ≤480: 1000, ≤720: 2500, ≤1080: 4500, ≤1440: 8000, else 14000 kbit/s)
or the override, **lowered so the file fits `maxOutputBytes`**:
`(bytes × 0.92 × 8/1000 − audio_kbps × duration) / (duration + 2)`, floored at 250 kbit/s. The `+ 2` is the VBV
buffer; omitting it makes short clips overshoot the budget (this was a real bug). Video display-matrix
rotation stays on ffmpeg's autorotate. Strip metadata on both kinds.

Responses: `200 { ok: true, durationSec, width, height, inputBytes, outputBytes }`; errors
`{ ok: false, code, message, retryable }` with `400/422` (not retryable), `502/500` (retryable), `503 busy`.
Response includes `kind`, `contentType`, and the OUTPUT `width`/`height`. One job at a time per container
(`busy` otherwise), claimed when the request arrives (before reading its body). On `SIGTERM`, finish the running job and exit.

**Filter graph** (logo and text optional, at least one required; final label `[vout]`):

```
[0:v]scale=-2:H | scale=trunc(iw/2)*2:trunc(ih/2)*2 [base]
[1:v]scale=<logoW>:-1,format=rgba,colorchannelmixer=aa=<opacity>[logo]
[base][logo]overlay=<x>:<y>:format=auto[v1]
[v1]drawtext=fontfile=…:textfile=…:expansion=none:fontcolor=white@<op>:fontsize=<px>:x=…:y=…:shadowcolor=…[vout]
```

Logo width and font size are computed **in code** from the probed, rotation-corrected, post-downscale
dimensions. Encode args: `-map [vout] -map 0:a:0? -map_metadata -1 -c:v libx264 -preset P -crf C -pix_fmt
yuv420p -c:a aac -b:a 128k -movflags +faststart`. Nine positions: `{top,center,bottom}{Left,Center,Right}`
(`center` for the middle one).

### 4.4 Configuration (env vars, all strings, validated, fail loudly)

`MAX_UPLOAD_BYTES` (500 MB), `MAX_IMAGE_BYTES` (25 MiB), `MAX_DURATION_SEC` (120), `PRESIGN_TTL_SEC` (900),
`DEFAULT_TEXT` (`ID {userId}`), `LOGO_KEY`, `KEEP_RAW`, `LOCK_EGRESS`, `PUBLIC_BASE_URL`;
video: `WM_MAX_HEIGHT` (1080), `WM_MAX_FPS` (30), `WM_VIDEO_MAX_KBPS` (auto), `VIDEO_MAX_OUTPUT_BYTES`
(40 MiB), `WM_CRF` (24, 16–35), `WM_PRESET` (`veryfast`); photos: `WM_IMAGE_MAX_EDGE` (2048, 64–16383),
`WM_WEBP_QUALITY` (80). `0`/`none`/`off`/`auto` switch an optional cap off.
`WM_LOGO_POSITION` / `WM_LOGO_OPACITY` / `WM_LOGO_SCALE`,
`WM_TEXT_POSITION` / `WM_TEXT_OPACITY` / `WM_TEXT_SIZE`. Secrets: `API_KEY` (≥ 16 chars),
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Vars: `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`. Bounds are documented
in `docs/CONFIGURATION.md` and enforced identically by the Worker and the encoder (a contract test proves it).

## 5. Repository layout and required files

```
packages/worker/   src/{index,workflow,encoder,config,auth,presign,status,text,keys,http,env,types}.ts
                   test/*.test.ts (+ stubs for cloudflare:* modules), wrangler.jsonc, .dev.vars.example
packages/encoder/  src/{server,job,ffmpeg,probe,exif,transfer,validate,config,errors,types}.ts
                   test/{ffmpeg,exif,validate,e2e,contract}.test.ts, test/fixtures/o1..o8.jpg (EXIF 1–8), Dockerfile
docs/              ARCHITECTURE API CONFIGURATION DEPLOYMENT SECURITY COSTS LIMITATIONS TROUBLESHOOTING ROADMAP
examples/scripts/smoke-test.sh
.github/           workflows/ci.yml, ISSUE_TEMPLATE/*, PULL_REQUEST_TEMPLATE.md, dependabot.yml
root               README LICENSE CONTRIBUTING CODE_OF_CONDUCT SECURITY CHANGELOG THIRD_PARTY PROMPT .gitignore .editorconfig
```

## 6. Security requirements (non-negotiable)

- ffmpeg and ffprobe run via `spawn` with an **argument array**; never `exec`/shell strings.
- User-controlled text never enters the filter string. It is written to a file and read by `drawtext` with
  `expansion=none`; control characters are stripped and length capped (80).
- Every number reaching the filter graph is range-validated; every enum is allow-listed.
- Encoder URLs: `https` only (`http` only when `ALLOW_INSECURE_URLS=1`), no credentials, **exact allow-listed
  host** (the account's R2 endpoint), no redirects. Test with `169.254.169.254` and look-alike hostnames.
- **SVG is rejected** (this ffmpeg can render it and SVG can reference other files). Photos and logos are
  decompression-bomb checked by pixel count.
- Constant-time API key comparison; refuse keys under 16 characters; `x-user-id` matches `[A-Za-z0-9_.@-]{1,64}`.
- Size limit enforced in three places (API, Workflow, streaming download). Duration and pixel limits via ffprobe.
- Container runs as a non-root user; temp dirs removed in `finally`; errors mapped to a fixed public set.
- Optional `LOCK_EGRESS`: `enableInternet=false` plus `setAllowedHosts([r2Host])`. Mark as unverified until tested.
- No secret, presigned URL or user video is ever logged or committed.

## 7. Phases and acceptance criteria

Work in order. Do not start a phase until the previous one's checks pass.

**Phase A: Verify the repo locally**
- `npm install && npm run typecheck && npm test` all green. Report test counts (154 at the time of writing: 95 encoder, 59 worker).
- `npm run test:runtime -w packages/worker` passes (needs `jq` and `ffmpeg`).
- `cd packages/worker && npx wrangler deploy --dry-run --containers-rollout=none --outdir /tmp/out` succeeds.
- If Docker is available: `docker build --platform linux/amd64 packages/encoder`, run it, hit `/health`, and
  run the encoder against a real clip. If Docker is unavailable, say so and list what stays unverified.
- Review every file against sections 4 and 6; fix deviations; add a failing-first test for each fix.

**Phase B: Resolve the remaining platform assumptions** (read docs, then test on a real account only with my approval).
Already verified locally in `workerd`, do not redo: `NonRetryableError` messages reach the caught error, a
missing Workflow instance is recognised, retries back off as configured, `complete` is idempotent. Run
`npm run test:runtime -w packages/worker` to re-confirm. Still open:
1. Does R2 accept the presigned PUT when the client adds `Content-Type` that was not signed?
2. Does the container image build and start, and does a job complete through it?
3. Does a long `fetch` to the container from a Workflow step stay within timeouts and keep the instance alive
   (`sleepAfter`)? If not, switch to accept-then-poll (`202` + `/jobs/:id`) in the encoder.
4. What happens at `max_instances`? Document the real behaviour and adjust retries or add a Queue if needed.
5. Does `LOCK_EGRESS=true` work (the encoder can still reach R2, nothing else)?
6. Re-check the container scheduling policy guidance and the deprecation warning; update docs accordingly.
Record each result in `docs/LIMITATIONS.md` (verified / disproved / still unknown) and fix the code if disproved.

**Phase C: Deploy and smoke test** (needs my approval and credentials; show each command first)
- Follow `docs/DEPLOYMENT.md` literally. Every place where it is wrong or unclear, fix the doc.
- Run `examples/scripts/smoke-test.sh` with: a 720p clip, a 4K clip near 300 MB (confirm the output is far
  smaller and under `VIDEO_MAX_OUTPUT_BYTES`), a phone JPEG with EXIF orientation 6 (confirm it is upright),
  a transparent PNG (confirm transparency survives), a HEIC file, a file that is not media, an over-limit
  duration, and an oversize upload. Expected: done, done, done, done, `invalid_media`, `invalid_media`,
  `duration_exceeded`, `413`. Open every output in a browser (`<video>` / `<img>`).
- Confirm the built image has `libx264`, `libwebp` and `aac` encoders, and compare ffmpeg 5.1's output with the
  tests' expectations (the suite was run on ffmpeg 6.1 and on a 2018 build, not on 5.1 itself). Record timings and measured cost; update `docs/COSTS.md` with real numbers.
- Visually check output: logo placement, text legibility, audio kept, plays in a browser, correct rotation
  for a portrait phone clip.

**Phase D: Release v0.1.0**
- Fill the placeholders from section 0; remove all `REPLACE_WITH_…` and `<…>` markers (grep for them).
- Confirm `THIRD_PARTY.md` is accurate (`npm ls --all`, check licenses).
- Update `CHANGELOG.md`, tag `v0.1.0`, and write release notes that state exactly what was and was not verified.

**Phase E (only if I ask): v0.2** – in this order: durable_object scheduling policy migration; optional Queue
in front of the Workflow; persist terminal results in KV; HMAC-signed webhooks; warm-pool mode.

## 8. Testing requirements

- Unit tests for: filter graph and argument builders (exact-string assertions), option bounds, URL
  allow-listing (including SSRF look-alikes), text sanitising, config parsing, auth, presigning, status mapping.
- API tests with in-memory fakes: auth, ownership isolation, idempotent `complete`, size rejection, 404s,
  non-leaky 500s.
- Workflow tests with a fake `step` and fake container: success, missing upload, oversize, non-retryable
  encoder error, retryable failure, `KEEP_RAW`.
- **Photo tests with real ffmpeg**: JPEG→WebP with downscale and visible logo; EXIF orientation 1–8 verified
  by decoding the output and classifying the four quadrant colours against **Pillow's** `exif_transpose`
  ground truth (fixtures are checked in); logo sized from the displayed width of a rotated photo; PNG alpha
  preserved; lossless PNG→much smaller WebP; SVG, cover art and oversize photos rejected.
- **Web-video tests**: 60→30 fps and 25 fps untouched; moov before mdat; stereo AAC; a high-entropy clip
  lands under `maxOutputBytes` (no fudge factor); without a budget it stays under `maxrate×(duration+2 s)`;
  animated GIF becomes MP4. Note ffmpeg 6.1 writes moov first by default, so also run the suite against an
  older ffmpeg (`FFMPEG_PATH`) to prove the flag matters.
- **Mutation-check** your tests: reintroduce each bug (swap two EXIF cases, drop `-noautorotate`, drop the
  `+2` in the budget, write photos to the video URL, remove the SVG check…) and confirm a test fails.
- **End-to-end test with real ffmpeg**: generate a clip with `lavfi`, run the full job against a local stub
  server, then `ffprobe` the output (h264, yuv420p, expected size, audio present) and **decode a frame to
  prove the logo is visible**. Also cover text-only, oversize, over-duration, non-media, missing input, and
  "no temp files left behind".
- A contract test proving the Worker's config always produces requests the encoder accepts, and that the two
  packages share identical enums.
- CI runs everything, bundles the Worker, and builds and smoke-tests the container image.

## 9. Documentation requirements

Every doc must be accurate to the code. Required reading order for a newcomer: README → DEPLOYMENT →
API → CONFIGURATION. `LIMITATIONS.md` must contain a *Verification status* section. `SECURITY.md` must state
what a visible watermark does not protect against. `COSTS.md` must show how to measure, not just estimates.
Do not use marketing language. Prefer tables for reference material and runnable commands for procedures.

## 10. Final report format

When you finish a phase, reply with:
1. **Done:** what changed, with file paths.
2. **Verified by running:** commands and results (counts, timings).
3. **Not verified:** each assumption still untested, and why.
4. **Decisions made:** anything not covered by this prompt.
5. **Needs me:** approvals, credentials or choices required to continue.

Begin with Phase 0 and Phase A now.
