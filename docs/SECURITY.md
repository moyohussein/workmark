# Security

Report vulnerabilities privately; see the root `SECURITY.md`.

## What a watermark does and does not protect

| Mark | Protects against | Does not protect against |
|---|---|---|
| Visible logo / text burned in (this project) | Casual re-sharing, accountability ("this leaked from user X's download") | Cropping, blurring, re-encoding, or covering the mark; screen recording of an edited result |
| Forensic (invisible) watermark | Many tampering attempts; can survive re-encodes | Not provided here; use a specialised vendor |
| Client-side watermarking | Branding on the user's own uploads | Anything adversarial. The client controls the code and can skip the step. **Never rely on it as the authoritative mark** |

Practical tips: place text near the centre with low opacity, vary the position per user, and keep a log
mapping job id → user id so a leaked file can be traced.

## Threat model and mitigations

| Threat | Mitigation |
|---|---|
| Unauthorised API use | Bearer `API_KEY` compared in constant time; keys under 16 chars are refused; pluggable authenticator |
| Browser or app holds the API key | Documented as server-to-server only. Do not ship the key to clients |
| Reading another user's job | Every job is bound to its `x-user-id`; other users get `404` identical to "not found" |
| Path traversal in object keys | Job ids must be UUIDs before they reach any key; keys are built server-side |
| Oversized or endless uploads | `MAX_UPLOAD_BYTES` enforced at three points (complete, Workflow, streaming download in the container); duration and pixel limits via ffprobe; ffmpeg timeout |
| SSRF through the encoder | The encoder only accepts `https` URLs on an exact allow-listed host (your R2 endpoint), refuses redirects and URL credentials. Optional `LOCK_EGRESS` sets `enableInternet=false` and allow-lists only your R2 host at the network layer (not yet exercised on a live account) |
| ffmpeg filter or command injection | ffmpeg is started with an argument array, never a shell. Numeric options are range-checked; enums are allow-listed; user text goes into a **file** read by `drawtext` with `expansion=none`, never into the filter string |
| Malicious image formats (SVG can reference other files) | SVG is detected from the file content (not the name) and refused outright |
| Decompression bombs (tiny file, huge image) | Photo and video resolution is capped (about 8K); logo images over 4096×4096 pixels are rejected; downloads, ffmpeg runs and transfers all have timeouts |
| Malicious media files | Processed in an isolated, non-root container with a temp directory deleted after each job; one container instance per job. Keep ffmpeg updated (rebuild the image regularly) |
| Leaking storage credentials | The container never receives R2 keys, only short-lived presigned URLs. Worker secrets are never logged |
| Information leaks in errors | Encoder and Workflow errors are mapped to a fixed set of public codes and messages; raw errors are only logged |
| Privacy of source files | Source metadata (GPS, device) is stripped from outputs. Raw uploads are deleted after success unless `KEEP_RAW=true` |
| Abuse and cost (spam uploads) | Per-user upload gate (5 / 60 s) plus a stricter encode gate (3 / 60 s) so GPU workers can't be over-subscribed. |

## Hardening checklist

- [ ] Strong random `API_KEY`; rotate periodically with `wrangler secret put`
- [ ] R2 API token scoped to the one bucket, Object Read & Write only
- [ ] R2 lifecycle rules for `raw/` and `out/` (see `docs/DEPLOYMENT.md`)
- [x] Rate limiting in front of `/v1/uploads`
- [ ] `LOCK_EGRESS=true` after verifying the pipeline
- [ ] Rebuild and redeploy the container image regularly to pick up ffmpeg/OS security updates
- [ ] Restrict who can read the Worker's logs
- [ ] Review the first deployment with `wrangler tail` for unexpected errors

## Known gaps

- Presigned URLs are bearer credentials until they expire (default 15 minutes for clients, 1 hour for the
  container). Treat them like secrets and do not log them.
- The default authenticator trusts `x-user-id` from whoever holds the API key. That is the intended design
  for a backend-to-backend call; a stolen key can act as any user.
- Per-user quotas (use Cloudflare Logs + BigQuery for analytics dashboards).
