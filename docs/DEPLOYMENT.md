# Deployment

Estimated time: 20–30 minutes the first time.

> **Heads up:** the Cloudflare-specific parts (Containers, Workflows, R2 presigned URLs) were validated
> against type definitions and a bundling dry run, but not against a live account when v0.1 was written.
> Step 9 (the smoke test) is how you confirm everything works. Please report anything that does not.

## Prerequisites

- Cloudflare account on the **Workers Paid** plan (Containers requires it)
- Node.js 20+ and npm
- **Docker running locally.** `wrangler deploy` builds the container image with it (the image must be
  `linux/amd64`; Wrangler handles this)
- `npx wrangler login`

## 1. Install and test

```bash
npm install
npm run typecheck
npm test
```

## 2. Create the R2 bucket

```bash
npx wrangler r2 bucket create workmark-videos
```

If you choose another name, change it in both `vars.R2_BUCKET_NAME` and `r2_buckets[0].bucket_name`.

## 3. Create an R2 API token

Dashboard → **R2** → **Manage API tokens** → **Create API token**:

- Permission: **Object Read & Write**
- Scope: only the `workmark-videos` bucket

Save the **Access Key ID** and **Secret Access Key** (shown once). Also note your **Account ID**.

## 4. Create the KV namespace

```bash
npx wrangler kv namespace create JOBS
```

Copy the printed `id` into `kv_namespaces[0].id` in `packages/worker/wrangler.jsonc`.

## 5. Edit `wrangler.jsonc`

Set `vars.R2_ACCOUNT_ID`. Adjust limits and watermark settings (see `docs/CONFIGURATION.md`). Remove any
`REPLACE_WITH_…` placeholder left behind.

## 6. (Optional) Upload a logo

```bash
npx wrangler r2 object put workmark-videos/assets/logo.png --file ./logo.png --remote
```

Then add `"LOGO_KEY": "assets/logo.png"` to `vars`. Use a transparent PNG under 2 MB.

## 7. Deploy

```bash
npm run deploy
```

This bundles the Worker, builds the encoder image with Docker, pushes it, and creates the Workflow and
Container application. The first deploy takes a few minutes; container rollout can take longer. You will
see a "Legacy container scheduling" deprecation warning; see `docs/ARCHITECTURE.md` (Scheduling policy).

## 8. Set secrets

```bash
cd packages/worker
openssl rand -base64 32 | npx wrangler secret put API_KEY      # note the value for your backend
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
```

## 9. Smoke test

```bash
export WORKMARK_URL=https://workmark.<your-subdomain>.workers.dev
export WORKMARK_API_KEY=<the API_KEY you set>
./examples/scripts/smoke-test.sh path/to/short-video.mp4
```

Expected: the script uploads the file, starts the job, polls until `done`, downloads `watermarked.mp4`.
Open it and check the watermark. In another terminal, `npx wrangler tail` shows logs.

If something fails, see `docs/TROUBLESHOOTING.md`.

## 10. Production hardening

Do these before real traffic (details in `docs/SECURITY.md`):

- [ ] **R2 lifecycle rules.** Expire `raw/` after 1 day and `out/` after your retention period (dashboard →
      bucket → Settings → Object lifecycle rules). Failed jobs keep their raw upload, and nothing else
      deletes old results
- [ ] **Rate limit** `/v1/uploads` (Cloudflare WAF rate limiting rules, or the Workers Rate Limiting binding)
- [ ] **Restrict the Worker URL** or put it on a custom domain behind your own network controls
- [ ] **CORS on the bucket** if browsers upload directly (below)
- [ ] Consider `LOCK_EGRESS=true` once the pipeline is confirmed working
- [ ] Set up alerts on Worker errors and container failures

### CORS for direct browser uploads

Your backend calls the API; the browser only `PUT`s to the presigned URL. In the dashboard (bucket →
Settings → CORS policy) allow your site:

```json
[
  {
    "AllowedOrigins": ["https://your-site.example"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3600
  }
]
```

Downloads via presigned GET usually need no CORS unless you fetch them with JavaScript.

## Local development

```bash
cp packages/worker/.dev.vars.example packages/worker/.dev.vars   # fill it in
npm run dev:worker
```

`wrangler dev` runs the Worker locally and builds the container with Docker. R2 presigned URLs point at the
real R2 endpoint, so local runs still need a real bucket and token.

## Updating

Pull the latest version, run the tests, and `npm run deploy` again. Image changes roll out as a container
rollout; in-flight jobs may be retried by the Workflow.

## Uninstalling

```bash
cd packages/worker && npx wrangler delete
npx wrangler r2 bucket delete workmark-videos     # must be empty first
npx wrangler kv namespace delete --namespace-id <id>
```
