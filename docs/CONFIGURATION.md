# Configuration

Settings are Worker environment variables (`vars` in `packages/worker/wrangler.jsonc`), all written as
**strings**. Secrets are set with `wrangler secret put`. Invalid values make the API return
`500 misconfigured` and log the exact problem (visible in `wrangler tail`), rather than silently falling
back.

## Secrets

| Name | Description |
|---|---|
| `API_KEY` | Shared secret for the default authenticator. At least 16 characters; shorter keys are refused. Generate with `openssl rand -base64 32` |
| `R2_ACCESS_KEY_ID` | R2 S3 API token access key (Object Read & Write, scoped to the bucket) |
| `R2_SECRET_ACCESS_KEY` | The matching secret |

## Required variables

| Name | Description |
|---|---|
| `R2_ACCOUNT_ID` | Your Cloudflare account id (used for the `<id>.r2.cloudflarestorage.com` endpoint) |
| `R2_BUCKET_NAME` | Bucket name; must match the `VIDEOS` binding's bucket |

## Limits

| Name | Default | Bounds | Description |
|---|---|---|---|
| `MAX_UPLOAD_BYTES` | `524288000` (500 MB) | 1 – 5 GiB | Largest accepted file of any kind (this is the video limit). Checked at `complete`, in the Workflow, and while downloading in the container |
| `MAX_IMAGE_BYTES` | `26214400` (25 MiB) | 1 – 5 GiB | Tighter limit once the file is known to be a **photo**. Enforced by the container after it reads the file, so an oversized photo is still uploaded before being rejected |
| `MAX_DURATION_SEC` | `120` | 1 – 3600 | Longest accepted video, measured with ffprobe |
| `PRESIGN_TTL_SEC` | `900` | 60 – 3600 | Lifetime of upload and download URLs handed to clients |

Photos and videos above about 35 million pixels per frame (roughly 8K) are rejected regardless of these settings.

## Watermark content

| Name | Default | Description |
|---|---|---|
| `DEFAULT_TEXT` | `ID {userId}` | Text template used when a request has no `text`. Placeholders `{userId}`, `{jobId}`, `{date}`. Set to an empty string for logo-only |
| `LOGO_KEY` | unset | R2 key of the logo image (PNG with transparency recommended, max 2 MB), e.g. `assets/logo.png`. Unset means no logo |

A job needs at least one of text or logo.

## Video (web optimization)

| Name | Default | Bounds | Description |
|---|---|---|---|
| `WM_MAX_HEIGHT` | `1080` | 144 – 4320, or `0`/`none` | Downscale videos taller than this. `0`/`none` keeps the source size. The biggest lever on file size and encode time |
| `WM_MAX_FPS` | `30` | 10 – 120, or `0`/`none` | Cap the frame rate. 60 fps phone video is halved |
| `WM_VIDEO_MAX_KBPS` | automatic | 100 – 50000, or `auto` | Peak video bitrate. Automatic picks 600 / 1000 / 2500 / 4500 / 8000 / 14000 kbit/s for ≤360 / ≤480 / ≤720 / ≤1080 / ≤1440 / taller output |
| `VIDEO_MAX_OUTPUT_BYTES` | `41943040` (40 MiB) | 100000 – 10 GiB, or `0`/`none` | Approximate size budget for the whole file. The bitrate is lowered for longer videos so the result stays near or under this; `none` disables it. A quality floor of 250 kbit/s applies |
| `WM_CRF` | `24` | 16 – 35 | x264 quality target. Lower is better and bigger. The caps above still apply |
| `WM_PRESET` | `veryfast` | `ultrafast` … `medium` | Slower presets compress better but take more CPU time |

## Photos (WebP)

| Name | Default | Bounds | Description |
|---|---|---|---|
| `WM_IMAGE_MAX_EDGE` | `2048` | 64 – 16383, or `0`/`none` | Longest edge in pixels. Never upscales. WebP's hard limit of 16383 px applies even with `none` |
| `WM_WEBP_QUALITY` | `80` | 1 – 100 | Lossy WebP quality |

## Logo placement

| Name | Default | Bounds | Description |
|---|---|---|---|
| `WM_LOGO_POSITION` | `bottomRight` | see below | Where the logo goes |
| `WM_LOGO_OPACITY` | `0.6` | 0.05 – 1 | |
| `WM_LOGO_SCALE` | `0.15` | 0.03 – 0.5 | Logo width as a fraction of the output width |

## Text placement

| Name | Default | Bounds | Description |
|---|---|---|---|
| `WM_TEXT_POSITION` | `bottomCenter` | see below | |
| `WM_TEXT_OPACITY` | `0.35` | 0.05 – 1 | |
| `WM_TEXT_SIZE` | `0.03` | 0.01 – 0.15 | Font size as a fraction of the output height |

Positions: `topLeft`, `topCenter`, `topRight`, `centerLeft`, `center`, `centerRight`, `bottomLeft`,
`bottomCenter`, `bottomRight`.

Logo and text sizes are computed from the **output** size, so they look the same on a 2048 px photo and a
1080p video. Logos should be PNG (a transparent PNG under 2 MB; images over 4096 × 4096 px are rejected).

Tip for anti-leak use: put the text near the middle with low opacity so cropping the edges does not remove it.

## Behaviour

| Name | Default | Description |
|---|---|---|
| `PUBLIC_BASE_URL` | unset | `https://` base where the bucket's `out/` objects are publicly readable (an R2 custom domain). When set, `/download` also returns `publicUrl`. See `docs/API.md` |
| `KEEP_RAW` | `false` | `true` keeps the uploaded source after a successful job. Failed jobs always keep it |
| `LOCK_EGRESS` | `false` | `true` blocks all container outbound traffic except your R2 endpoint. **Untested on a live account in v0.1**: enable it only after the pipeline works, and run the smoke test again |

## Container sizing (wrangler.jsonc)

```jsonc
"containers": [{
  "class_name": "Encoder",
  "scheduling_policy": "default",
  "image": "../encoder/Dockerfile",
  "image_build_context": "../encoder",
  "instance_type": "standard-3",   // 2 vCPU class; try standard-4 for faster encodes
  "max_instances": 5               // concurrent encodes
}]
```

Pick the instance type by measuring your own files. Encode time scales with pixels × duration.

## Encoder service environment (set automatically)

These are set by the Worker's `Encoder` class; change them only if you run the encoder elsewhere.

| Name | Default | Description |
|---|---|---|
| `ALLOWED_HOST_SUFFIXES` | your R2 host | Comma-separated hosts the encoder may contact. A leading `.` matches subdomains |
| `ALLOW_INSECURE_URLS` | unset | `1` allows `http://`. Tests and local development only |
| `FFMPEG_TIMEOUT_MS` | `600000` | Hard limit on one ffmpeg run |
| `TRANSFER_TIMEOUT_MS` | `600000` | Whole-download limit and idle-upload limit, so a stalled transfer cannot hold the container |
| `FONT_FILE` | DejaVu Sans Bold | Font used for text overlays |
| `PORT` | `8080` | Listen port |

## Plugging in your own authentication

`packages/worker/src/index.ts` uses `const authenticate: Authenticator = apiKeyAuth`. Replace it with any
function `(req, env) => Promise<{ userId: string } | null>`; returning `null` yields `401`. Examples:
verify a JWT, check a Cloudflare Access header, or validate an mTLS client certificate. Keep `userId`
within `[A-Za-z0-9_.@-]{1,64}`.
