# Contributing

Thanks for helping! This guide gets you from clone to pull request.

## Setup

Requirements: Node.js 20+ (22 recommended), npm. For the end-to-end tests: `ffmpeg` and `ffprobe` on your
PATH plus the DejaVu Bold font (`fonts-dejavu-core` on Debian/Ubuntu). To build the container image or
run `wrangler dev` with containers: Docker.

```bash
git clone <your fork>
cd workmark
npm install
npm run typecheck
npm test
```

To exercise the Worker in the real Workers runtime (no account or Docker needed, but `jq` and `ffmpeg` are):

```bash
npm run test:runtime -w packages/worker
```

The end-to-end test in `packages/encoder/test/e2e.test.ts` skips itself when ffmpeg or the font is
missing, so a bare checkout still passes. CI installs both, so it always runs there.

## Repository map

| Path | What it is |
|---|---|
| `packages/worker` | Cloudflare Worker: API, Workflow, Container class |
| `packages/encoder` | Node service that runs ffmpeg inside the container |
| `docs/` | Documentation |
| `examples/` | Smoke test script |

### Test fixtures

`packages/encoder/test/fixtures/o1.jpg … o8.jpg` are 64×32 JPEGs with EXIF orientation 1–8 and four coloured
quadrants (red, green, blue, yellow). The expected result for each orientation comes from Pillow's
`ImageOps.exif_transpose`, written into `test/e2e.test.ts`. If you ever regenerate them, re-derive that table
from Pillow rather than from this code.

## Making changes

1. Open an issue first for anything bigger than a bug fix, so we can agree on direction.
2. Branch from `main`. Keep pull requests focused.
3. Add or update tests. Bug fixes need a test that fails without the fix.
4. Update docs and `CHANGELOG.md` (under `[Unreleased]`) when behaviour changes.
5. Run `npm run typecheck && npm test` before pushing.

### Adding a new watermark option

An option crosses both packages. Touch, in this order:

1. `packages/encoder/src/types.ts` and `validate.ts` (type, bounds, validation)
2. `packages/encoder/src/ffmpeg.ts` (use it) and `test/ffmpeg.test.ts`
3. `packages/worker/src/types.ts` and `config.ts` (env var, default, bounds) and `test/config.test.ts`
4. `packages/encoder/test/contract.test.ts` should pass unchanged; extend it if the option has new bounds
5. `docs/CONFIGURATION.md`

The encoder validates everything it receives and never trusts the Worker. Keep it that way.

## Ground rules for the encoder

- ffmpeg is always started with an **argument array**, never through a shell.
- Anything that reaches a filter graph must be a number we validated, an enum member, or a path we created.
  User-provided text goes through a **text file** with `expansion=none`, never into the filter string.
- Network access is limited to the allowed host list. Do not add redirects or arbitrary URL fetching.
- Errors say whether retrying can help (`retryable`). Bad input must be non-retryable.

## Commit messages and PRs

Use clear, imperative commit messages ("Add topCenter text position"). Describe what changed and why in
the PR, and note how you tested it. Be kind in reviews, in line with the Code of Conduct.

## Reporting bugs

Use the issue templates. For security issues, follow `SECURITY.md` instead.

## License

By contributing you agree that your contributions are licensed under the MIT License.
