# API reference

Base URL: your Worker URL, for example `https://workmark.<subdomain>.workers.dev`.

All `/v1/*` endpoints require authentication. With the default authenticator send:

```
Authorization: Bearer <API_KEY>
x-user-id: <end user id>      # 1–64 chars: letters, digits, _ . @ -
```

`x-user-id` identifies the person the job belongs to. It is also what `{userId}` expands to in the
watermark text. Your **backend** sets it; never expose `API_KEY` to browsers or apps.

Errors always look like:

```json
{ "error": { "code": "not_found", "message": "Job not found." } }
```

## `GET /healthz`

No auth. Returns `{ "ok": true }`.

## `POST /v1/uploads`

Creates a job and returns a presigned URL to upload the source video.

Body (optional JSON):

| Field | Type | Description |
|---|---|---|
| `text` | string | Watermark text template. Placeholders: `{userId}`, `{jobId}` (first 8 chars), `{date}` (UTC `YYYY-MM-DD`). Defaults to `DEFAULT_TEXT`. Control characters are stripped; max 80 chars after expansion |

`201 Created`:

```json
{
  "id": "5d1f0c2e-…",
  "upload": {
    "method": "PUT",
    "url": "https://<account>.r2.cloudflarestorage.com/<bucket>/raw/5d1f0c2e-…?X-Amz-…",
    "expiresInSec": 900,
    "maxBytes": 524288000
  }
}
```

Upload with a plain `PUT` of the file bytes. Any `Content-Type` is accepted. If you upload from a browser,
configure CORS on the bucket (`docs/DEPLOYMENT.md`).

Errors: `400 invalid_json | invalid_text | nothing_to_render`, `401 unauthorized`, `413 body_too_large`.

## `POST /v1/jobs/{id}/complete`

Call after the upload finishes. Verifies the object exists and is within `MAX_UPLOAD_BYTES`, then starts
processing. **Idempotent**: calling it again does not start a second run.

`202 Accepted` with the job view (see below). Photos and videos use the same call: the encoder works out
which one it received by reading the file.

Errors: `404 not_found`, `409 upload_missing` (nothing uploaded yet), `413 input_too_large` (the object is
also deleted).

## `GET /v1/jobs/{id}`

Returns the job view:

```json
{ "id": "5d1f0c2e-…", "status": "done",
  "result": { "kind": "video", "contentType": "video/mp4", "outputBytes": 9123456,
              "width": 1920, "height": 1080, "durationSec": 42.1 } }
```

For a photo, `kind` is `"image"`, `contentType` is `"image/webp"`, and there is no `durationSec`.
`width`, `height` and `outputBytes` describe the **output file**, not the upload.

| `status` | Meaning |
|---|---|
| `awaiting_upload` | Job exists, `complete` has not been called |
| `queued` | Accepted, waiting to start |
| `processing` | Validating or encoding |
| `done` | Finished; `result` is present |
| `failed` | Finished unsuccessfully; `error` is present |

Failed jobs look like `{ "id": "…", "status": "failed", "error": { "code": "duration_exceeded", "message": "…" } }`.

| `error.code` | Retry might help? | Meaning |
|---|---|---|
| `upload_missing` | after uploading | No video found at completion time |
| `input_too_large` | no | Over `MAX_UPLOAD_BYTES`, or (for a photo) over `MAX_IMAGE_BYTES` |
| `duration_exceeded` | no | Longer than `MAX_DURATION_SEC` |
| `invalid_media` | no | Not a decodable photo or video, an unsupported type (SVG, audio-only, HEIC), or resolution too large |
| `download_failed` / `upload_failed` | sometimes | Storage transfer problem |
| `encode_failed` | sometimes | ffmpeg failed or the encoder was unavailable |
| `workflow_failed` | sometimes | The job crashed outside the normal paths |

To reprocess a failed job, create a new one.

## `GET /v1/jobs/{id}/download`

When the job is `done`, returns a short-lived presigned URL for the result.

```json
{ "id": "…", "kind": "video", "contentType": "video/mp4",
  "url": "https://…r2.cloudflarestorage.com/…/out/….mp4?X-Amz-…", "expiresInSec": 900,
  "publicUrl": "https://media.example.com/out/….mp4" }
```

`publicUrl` appears only when `PUBLIC_BASE_URL` is configured (see below). Photos return `.webp` URLs.

`409 not_ready` otherwise. Job ids you do not own return `404`.

## Supported inputs and what comes out

| Input | Output | Notes |
|---|---|---|
| JPEG, PNG, WebP (static), BMP, TIFF | **WebP**, lossy, quality `WM_WEBP_QUALITY` (default 80) | Longest edge capped at `WM_IMAGE_MAX_EDGE` (default 2048), never upscaled. PNG transparency is kept. Phone-photo rotation (EXIF orientation) is applied. Metadata and colour profiles are removed |
| MP4, MOV, MKV, WebM, AVI, … | **H.264 MP4** (AAC stereo audio) | Web-optimized, see below |
| Animated GIF | H.264 MP4 | Treated as a video, which is also what you want on a web page |
| SVG, audio-only files, HEIC/HEIF/AVIF | rejected (`invalid_media`) | SVG is refused for safety; HEIC and AVIF are not supported. Convert to JPEG on the client first |

Animated WebP/PNG: only the first frame is used.

### What "web-optimized video" means here

- Downscaled to at most `WM_MAX_HEIGHT` (default 1080 px).
- Frame rate capped at `WM_MAX_FPS` (default 30). 60 fps phone video is halved.
- A peak-bitrate cap that depends on the output height (about 600 kbit/s at 360p, 1 Mbit/s at 480p,
  2.5 Mbit/s at 720p, 4.5 Mbit/s at 1080p), so no scene exceeds what a browser can stream.
- A **size budget** (`VIDEO_MAX_OUTPUT_BYTES`, default 40 MiB): for longer clips the bitrate is lowered so
  the whole file lands under the budget. This is rate control, so it is approximate; very long clips stop
  at a 250 kbit/s quality floor instead of shrinking further.
- H.264, `yuv420p`, AAC-LC stereo, and the `moov` index at the front of the file (`+faststart`) so playback
  starts before the download finishes. These play in every current browser. At the default preset the
  profile is High; the fastest presets produce Constrained Baseline, which also plays everywhere.
- Source metadata (GPS, device info) is removed.

Typical result: a 300 MB 4K phone clip of about a minute becomes roughly 20–35 MB at 1080p.
Your numbers depend on content; measure with your own files.

## Using the result on a web page

The `url` from `/download` is a presigned link that expires (default 15 minutes). That is fine for a
"download" button but not for a page that stays online. For embedding, either:

1. **Set `PUBLIC_BASE_URL`** to a custom domain or public URL for your R2 bucket. `/download` then also
   returns a permanent `publicUrl` for the output. Anyone with that URL can fetch the file (the id in it is
   an unguessable UUID), so only do this for content that may be public; or
2. **Copy the file** to your own storage or CDN after the job finishes, and serve it from there.

Then embed it:

```html
<video controls playsinline preload="metadata" width="960"
       src="https://media.example.com/out/5d1f0c2e-….mp4"></video>

<img src="https://media.example.com/out/9a3b….webp" width="800" height="600" alt="…" loading="lazy">
```

Use the `width` and `height` from the job result on the `<img>` tag to avoid layout shift. R2 supports byte-range
requests, which is what lets browsers seek inside a video.

## Polling

Poll `GET /v1/jobs/{id}` every 2–5 seconds. Clips under a minute usually finish in a few minutes. There
are no webhooks yet (see the roadmap).

## Minimal server-side example (TypeScript)

```ts
const H = { Authorization: `Bearer ${process.env.WORKMARK_API_KEY}`, "x-user-id": userId };

const { id, upload } = await (await fetch(`${URL}/v1/uploads`, {
  method: "POST", headers: { ...H, "content-type": "application/json" },
  body: JSON.stringify({ text: "ID {userId}" }),
})).json();

await fetch(upload.url, { method: "PUT", body: fileStream, duplex: "half" } as RequestInit); // or hand upload.url to the client
await fetch(`${URL}/v1/jobs/${id}/complete`, { method: "POST", headers: H });

let job;
do {
  await new Promise((r) => setTimeout(r, 3000));
  job = await (await fetch(`${URL}/v1/jobs/${id}`, { headers: H })).json();
} while (job.status !== "done" && job.status !== "failed");

if (job.status === "done") {
  const { url } = await (await fetch(`${URL}/v1/jobs/${id}/download`, { headers: H })).json();
}
```
