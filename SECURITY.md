# Security policy

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Email **<SECURITY CONTACT EMAIL>** (or use GitHub's private "Report a vulnerability" feature if enabled
on the repository) with:

- what you found and its impact,
- steps or a proof of concept to reproduce,
- the version or commit you tested.

You can expect an acknowledgement within a few working days. We will work with you on a fix and agree a
disclosure date before anything is made public, and credit you if you want that.

## Supported versions

Only the latest release receives security fixes while the project is pre-1.0.

## Scope

In scope: the Worker API, the encoder service, the default authentication, presigned URL handling, and
the ffmpeg argument construction.

Out of scope: vulnerabilities in Cloudflare's platform, ffmpeg itself, or your own deployment's
configuration (for example a leaked `API_KEY`). Report platform issues to the vendor.

See `docs/SECURITY.md` for the threat model and hardening checklist.
