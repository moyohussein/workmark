# Troubleshooting

Start with logs: `cd packages/worker && npx wrangler tail`.

## API errors

| Symptom | Likely cause and fix |
|---|---|
| `401 unauthorized` | Wrong or missing `Authorization: Bearer …`; `x-user-id` missing or contains characters outside `A-Za-z0-9_.@-` (max 64); `API_KEY` secret not set or under 16 characters |
| `500 misconfigured` | A setting is invalid. `wrangler tail` prints which one (for example `WM_CRF must be a number between 16 and 35`) |
| `400 nothing_to_render` | `DEFAULT_TEXT` is empty and no `LOGO_KEY` is set, and the request had no `text` |
| `409 upload_missing` on `complete` | The upload has not finished, failed, or went to the wrong URL. Check the PUT response |
| `413 input_too_large` | File is over `MAX_UPLOAD_BYTES` |
| `404 not_found` | Wrong id, or the job belongs to a different `x-user-id` |

## Upload problems

| Symptom | Fix |
|---|---|
| PUT returns `403 SignatureDoesNotMatch` | Check `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, and that the token covers this bucket. Make sure the client sends the URL unchanged and does not add signed headers |
| PUT returns `403` / expired | URL lifetime is `PRESIGN_TTL_SEC` (default 15 minutes). Create a new job |
| Browser shows a CORS error | Add a CORS policy on the bucket allowing `PUT` from your origin (`docs/DEPLOYMENT.md`) |

## Job problems

| Symptom | Fix |
|---|---|
| Stuck in `queued` or `processing` for a long time | First run builds and starts a container, which can take a while. Check `wrangler tail`. If it never starts, confirm the deploy finished and your plan includes Containers |
| `failed` with `encode_failed` | See the container logs for `ffmpeg failed` with the last lines of stderr. Common causes: unusual source codec, corrupted file, out-of-memory (use a larger `instance_type`) |
| `failed` with `invalid_media` | Not a decodable photo/video, a corrupt logo image, a resolution over the limit, or an unsupported type: **HEIC/HEIF/AVIF** photos, SVG, or an audio-only file. Convert iPhone HEIC photos to JPEG on the client |
| A photo came out rotated the wrong way | Only JPEG EXIF orientation is applied. If a PNG/WebP carries an orientation tag it is ignored. Report JPEGs with a sample file; orientation 1–8 are all tested |
| Photo colours look duller than the original | Colour profiles are removed (wide-gamut Display P3 photos lose some saturation). See `docs/LIMITATIONS.md` |
| Video is still larger than the budget | The size budget is approximate and has a 250 kbit/s floor. Lower `VIDEO_MAX_OUTPUT_BYTES`, `WM_MAX_HEIGHT` or `MAX_DURATION_SEC`. A very long or very noisy clip is the usual cause |
| `failed` with `input_too_large` for a small photo | `MAX_IMAGE_BYTES` (default 25 MiB) is lower than the video limit |
| `/download` has no `publicUrl` | `PUBLIC_BASE_URL` is not set |
| `failed` with `duration_exceeded` / `input_too_large` | Raise `MAX_DURATION_SEC` / `MAX_UPLOAD_BYTES` if appropriate |
| `failed` with `download_failed` or `upload_failed` | Storage URL problem: expired URL, wrong credentials, or (with `LOCK_EGRESS=true`) the R2 host was not allowed. Turn `LOCK_EGRESS` off to check |
| Text watermark missing or error mentioning a font | The default font path is for Debian's `fonts-dejavu-core`. If you changed the base image, set `FONT_FILE` |
| Logo missing | `LOGO_KEY` must point at an existing object. Use a PNG with transparency |
| Many jobs fail together during a burst | You exceeded `max_instances`. Raise it, or lower upload concurrency |

## Deployment problems

| Symptom | Fix |
|---|---|
| "The Docker CLI is needed…" | Start Docker, or deploy only the Worker with `--containers-rollout=none` (the encoder will not be updated) |
| "DEPRECATED: Legacy container scheduling" | Expected in v0.1; see `docs/ARCHITECTURE.md`. It does not block deployment |
| Containers not available | The account must be on Workers Paid |
| `wrangler r2 object put` seems to succeed but the object is missing | Wrangler can target local storage by default; add `--remote` |
| Image build fails on `apt-get` | Network or mirror issue on the build machine; retry |

## Reproducing an encoder problem locally

```bash
cd packages/encoder
npm run build
PORT=8080 ALLOW_INSECURE_URLS=1 ALLOWED_HOST_SUFFIXES=localhost,127.0.0.1 node dist/server.js
```

Serve a test file and a place to PUT results on localhost (see `test/e2e.test.ts` for a minimal stub), then
`POST /watermark`. Or run `npm test -w packages/encoder`, which does exactly that with real ffmpeg.
