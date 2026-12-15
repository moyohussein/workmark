# Workmark

A **self-hostable watermarking pipeline for Cloudflare Workers**. Upload a **video or a photo** straight to
R2 and get back a web-ready file with your logo and/or a per-user text watermark burned in:

- **Photos** become **WebP**, resized to a sensible maximum edge.
- **Videos** become **web-optimized H.264 MP4**: capped resolution, frame rate and bitrate, and a size budget,
  so a 300 MB phone clip turns into something a web page can actually play.

```
your backend ──► Worker API ──► presigned PUT ──► R2 (raw/)
                    │                               │
                    └─► Workflow ──► Container (ffmpeg) ──► R2 (out/) ──► presigned GET
```

- **Photo and video from one API.** The encoder looks at the file, not the filename, so the client does not
  say which it is. Phone-photo rotation (EXIF) is handled the same on every ffmpeg version.
- **Built for web pages.** Output is small, streams before it finishes downloading (`faststart`), and plays
  in every current browser. Optional permanent URLs for embedding (`PUBLIC_BASE_URL`).
- **Direct-to-R2 uploads.** Large files never pass through the Worker.
- **Durable orchestration.** A Cloudflare Workflow validates, encodes, retries transient failures, and
  stops immediately on bad input.
- **Per-user text and logo overlays.** Text supports `{userId}`, `{jobId}` and `{date}` placeholders.
- **Safe by default.** Server-to-server auth, SSRF-guarded encoder, size/duration limits, metadata
  stripping, no shell, text can never inject ffmpeg filter syntax.
- **Pluggable.** Swap the authenticator; tune everything with environment variables.

> **Status: v0.1, pre-release.** The encoder is tested end to end with real ffmpeg, and the Worker and
> Workflow run correctly in the real Workers runtime (`workerd`) up to the container boundary.
> What has **not** been verified is the container itself and R2 on a live account (no Docker or account was
> available when this was built). `docs/LIMITATIONS.md` lists exactly what was and was not verified.
> Follow `docs/DEPLOYMENT.md`, run the smoke test, and read that file before relying on it.

## Is this the right tool?

| You want | Use |
|---|---|
| The same logo on every video, no servers | [Cloudflare Stream watermark profiles](https://developers.cloudflare.com/stream/edit-videos/applying-watermarks/) |
| A **different** watermark per user or session, or text overlays, or a file you own in R2, for photos **and** video | **Workmark** |
| Tamper-resistant forensic marking | A forensic watermarking vendor. Visible overlays deter casual copying; they do not stop a determined attacker. See `docs/SECURITY.md` |

## Quick start

Requirements: a Cloudflare account on the **Workers Paid** plan (Containers), Node.js 20+, and Docker
running locally (Wrangler builds the container image).

```bash
git clone <this repo> && cd workmark
npm install
npm test                       # unit + contract + end-to-end tests (real ffmpeg)
npm run test:runtime -w packages/worker   # runs the Worker in real workerd (needs jq, ffmpeg)

# Provision (details in docs/DEPLOYMENT.md)
npx wrangler r2 bucket create workmark-videos
npx wrangler kv namespace create JOBS      # paste the id into packages/worker/wrangler.jsonc
# edit R2_ACCOUNT_ID in wrangler.jsonc, create an R2 API token, then:
npm run deploy
cd packages/worker
npx wrangler secret put API_KEY
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY

# Smoke test
WORKMARK_URL=https://workmark.<you>.workers.dev WORKMARK_API_KEY=... \
  ./examples/scripts/smoke-test.sh sample.mp4
```

## Using the API

Called **from your backend** (never from a browser; the API key is a server secret):

```bash
# 1. Create a job and get an upload URL
curl -X POST $URL/v1/uploads \
  -H "Authorization: Bearer $API_KEY" -H "x-user-id: alice" \
  -H "content-type: application/json" -d '{"text":"ID {userId} {date}"}'
# -> { "id": "…", "upload": { "method": "PUT", "url": "https://…r2.cloudflarestorage.com/…", … } }

# 2. The client uploads the file straight to R2
curl -X PUT --upload-file video.mp4 "<upload.url>"

# 3. Start processing, then poll
curl -X POST $URL/v1/jobs/$ID/complete -H "Authorization: Bearer $API_KEY" -H "x-user-id: alice"
curl $URL/v1/jobs/$ID                  -H "Authorization: Bearer $API_KEY" -H "x-user-id: alice"

# 4. When status is "done", get a short-lived download URL
curl $URL/v1/jobs/$ID/download         -H "Authorization: Bearer $API_KEY" -H "x-user-id: alice"
# -> { "kind": "image", "contentType": "image/webp", "url": "https://…", "publicUrl": "https://media.example.com/out/….webp" }
```

The same four steps work for a JPEG, PNG, WebP, MP4, MOV and so on. `kind` in the response tells you
whether you got a photo (`image/webp`) or a video (`video/mp4`). To show the result on a web page, see
[Using the result on a web page](docs/API.md#using-the-result-on-a-web-page).

Full reference: [`docs/API.md`](docs/API.md).

## Documentation

| Doc | Contents |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | Components, data flow, design decisions |
| [API](docs/API.md) | Endpoints, errors, job states |
| [Configuration](docs/CONFIGURATION.md) | Every setting, defaults and bounds |
| [Deployment](docs/DEPLOYMENT.md) | Step-by-step setup and smoke test |
| [Security](docs/SECURITY.md) | Threat model, hardening checklist |
| [Costs](docs/COSTS.md) | What you pay for and how to estimate it |
| [Limitations](docs/LIMITATIONS.md) | Honest list of what it does not do (yet) |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Common errors and fixes |
| [Roadmap](docs/ROADMAP.md) | Where it is going |
| [Agent prompt](PROMPT.md) | A detailed prompt for an AI coding agent to build, verify and extend this project |

## Project layout

```
packages/worker    API, Workflow, Container class (TypeScript, Cloudflare Workers)
packages/encoder   ffmpeg service that runs inside the container (Node.js + TypeScript)
docs/              documentation
examples/          smoke test script
```

## Before you publish your fork

- [ ] Put your name in `LICENSE`; add contact addresses in `SECURITY.md` and `CODE_OF_CONDUCT.md`
- [ ] Replace `REPLACE_WITH_…` placeholders in `packages/worker/wrangler.jsonc`
- [ ] Read `THIRD_PARTY.md` before publishing any built container image (ffmpeg/x264 are GPL)
- [ ] Rename the project if you plan to use a Cloudflare trademark in the name

## Contributing, security, license

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [LICENSE](LICENSE) (MIT).
This project is not affiliated with or endorsed by Cloudflare.
