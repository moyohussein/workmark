# Third-party software

Workmark's own code is MIT-licensed (see `LICENSE`). It depends on the software below.
This file is informational, not legal advice.

## npm dependencies

| Package | License | Used for |
|---|---|---|
| `aws4fetch` | MIT | Presigned R2 (S3-compatible) URLs |
| `@cloudflare/containers` | MIT OR Apache-2.0 | `Container` class for the encoder |
| `wrangler` (dev) | MIT OR Apache-2.0 | Build and deploy |
| `typescript` (dev) | Apache-2.0 | Type checking and encoder build |
| `vitest` (dev) | MIT | Tests |

Run `npm ls --all` and a license checker for the full transitive list before a release.

## Installed into the encoder image at build time

The `Dockerfile` installs these from Debian with `apt-get`. **This repository does not
contain or redistribute their binaries.**

| Software | License | Note |
|---|---|---|
| FFmpeg (Debian build) | Debian's build enables libx264, which makes the combined binary **GPL** (v2 or later) | See below |
| x264 (libx264) | GPL-2.0-or-later | H.264 encoder |
| libwebp (linked into Debian's ffmpeg) | BSD-3-Clause | WebP encoder for photos |
| DejaVu fonts (`fonts-dejavu-core`) | Bitstream Vera license + public domain additions (free to use and redistribute) | Text watermark font |
| Node.js | MIT | Encoder runtime |

### If you publish a built container image

A built image contains GPL-licensed binaries. Publishing it (for example to a public registry) means you
take on GPL distribution obligations for those components, including offering corresponding source.
Running the image privately inside your own Cloudflare account is not distribution. If you want to avoid
GPL, build the image with an LGPL-only FFmpeg and a different H.264 encoder (for example hardware or
OpenH264), and adjust the ffmpeg arguments in `packages/encoder/src/ffmpeg.ts`.

H.264 is also covered by patents in some jurisdictions. Check your situation with a qualified lawyer.
