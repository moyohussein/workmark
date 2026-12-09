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

`202 Accepted` with the job view (see below).

Errors: `404 not_found`, `409 upload_missing` (nothing uploaded yet), `413 input_too_large` (the object is
also deleted).

## `GET /v1/jobs/{id}`

Returns the job view:

```json
{ "id": "5d1f0c2e-…", "status": "done",
  "result": { "outputBytes": 9123456, "width": 1920, "height": 1080, "durationSec": 42.1 } }
```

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
| `input_too_large` | no | Over `MAX_UPLOAD_BYTES` |
| `duration_exceeded` | no | Longer than `MAX_DURATION_SEC` |
| `invalid_media` | no | Not a decodable video, or resolution too large |
| `download_failed` / `upload_failed` | sometimes | Storage transfer problem |
| `encode_failed` | sometimes | ffmpeg failed or the encoder was unavailable |
| `workflow_failed` | sometimes | The job crashed outside the normal paths |

To reprocess a failed job, create a new one.

## `GET /v1/jobs/{id}/download`

When the job is `done`, returns a short-lived presigned URL for the result.

```json
{ "id": "…", "url": "https://…r2.cloudflarestorage.com/…/out/….mp4?X-Amz-…", "expiresInSec": 900, "contentType": "video/mp4" }
```

`409 not_ready` otherwise. Job ids you do not own return `404`.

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
