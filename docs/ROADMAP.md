# Roadmap

Direction, not promises. Open an issue to discuss or to pick something up.

## v0.2 – hardening from real deployments
- Verify and fix the items in `docs/LIMITATIONS.md` marked *(verify)* once run on a live account
- Migrate to the `durable_object` container scheduling policy (concurrency cap moves into code)
- Optional **Queue** in front of the Workflow to absorb bursts
- Persist the terminal result in KV so finished jobs outlive Workflow retention
- **Webhooks** on completion/failure (HMAC-signed)
- Warm container pool mode to avoid a cold start per job
- Deployment guide verified on a clean account; "Deploy to Cloudflare" button

- Keep or convert colour profiles on photos (convert Display P3 to sRGB rather than dropping the profile)
- Poster frame (WebP) for each video, for `<video poster>`
- HEIC/AVIF input support (needs a decoder the image can rely on)

## v0.3 – scale and flexibility
- **External encoder backend**: a pull worker for Hetzner/Fly/GPU hosts that reads jobs and talks to R2 over
  the S3 API, for steady high volume
- **Segmented parallel encoding** (split on keyframes, encode in parallel, concat) for long videos and
  real resume points
- HDR → SDR tone mapping
- Optional browser SDK: upload helper with WebCodecs downscaling

## Later
- Integration points for forensic (invisible) watermarking vendors
- HLS output and multiple renditions
- Per-user quotas, usage reporting
- Additional storage backends (S3, GCS)
- A reference dashboard

## Not planned
- Building a forensic watermarking algorithm in-house
- Client-side-only watermarking as an authoritative mark
