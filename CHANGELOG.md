# Changelog

All notable changes are documented here. Format based on [Keep a Changelog](https://keepachangelog.com/),
versioning follows [SemVer](https://semver.org/).

## [Unreleased]

## [0.1.0]

First release.

### Added
- **Photo support**: JPEG/PNG/WebP/BMP/TIFF in, **WebP** out; resized to a max edge, transparency kept,
  EXIF orientation applied by our own parser (identical on every ffmpeg version; tested for all 8 values).
- **Web-optimized video**: height-based peak-bitrate caps, a 30 fps cap, a size budget that accounts for the
  VBV buffer, `faststart`, High profile at the default preset, stereo AAC. Animated GIF becomes MP4.
- The encoder decides photo vs video from the file itself; SVG and cover-art audio are rejected.
- `PUBLIC_BASE_URL` for permanent URLs to embed results on a web page; `/download` returns `kind`,
  `contentType` and (when configured) `publicUrl`. Job results report the output size and dimensions.
- Worker API: presigned direct-to-R2 uploads, job creation, completion, status, presigned download.
- Cloudflare Workflow orchestrating validate -> encode -> cleanup, with retries and non-retryable failures.
- ffmpeg encoder container: logo overlay and per-user text overlay, downscaling, metadata stripping.
- Pluggable authentication (default: server-to-server API key plus user id).
- SSRF guard (encoder only talks to your R2 host), size and duration limits, optional egress lock.
- Unit, contract and end-to-end (real ffmpeg) tests; CI; full documentation.

### Fixed during pre-release audit
- Dockerfile runtime stage now ships `package.json` (it relied on Node guessing the module format).
- `Workflow.create` errors are no longer swallowed (only "already exists" is treated as success).
- A platform error reading Workflow status is no longer reported as `awaiting_upload`.
- Encoder claims its busy slot when a request arrives, not after its body is read.
- Egress lock uses the declarative `allowedHosts` field instead of a runtime override.
- Added download/upload timeouts and a pixel cap for logo images.
- Added `npm run test:runtime`, which runs the Worker in real `workerd`.

### Known limitations
See `docs/LIMITATIONS.md`.
