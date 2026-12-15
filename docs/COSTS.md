# Costs

You pay Cloudflare directly. Prices and included allowances change, so **check the current pricing pages**
before budgeting: [Containers](https://developers.cloudflare.com/containers/pricing/),
[Workflows](https://developers.cloudflare.com/workflows/reference/pricing/),
[Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[R2](https://developers.cloudflare.com/r2/pricing/), [KV](https://developers.cloudflare.com/kv/platform/pricing/).

The numbers below were read from those pages when this project was written (December 2026).

## What costs money

| Item | How it is charged | Notes |
|---|---|---|
| Workers Paid plan | $5/month base | Required for Containers |
| **Container compute** | Per 10 ms of active time. CPU is billed on **active use**; memory and disk on **provisioned** size | By far the dominant cost. Includes monthly allowances (375 vCPU-minutes, 25 GiB-hours memory, 200 GB-hours disk at the time of writing) and about $0.000020 per vCPU-second beyond them |
| Workflows | Same CPU/request billing as Workers; idle waiting is free | Negligible: the Workflow mostly waits on the container |
| R2 storage and operations | Per GB-month and per request | No egress fees from R2 itself |
| Container network egress | A free allowance, then per GB | The container only talks to R2 |
| KV, Worker requests | Per operation | Negligible at this scale |

## Estimating your encode cost

```
CPU cost ≈ vCPUs × encode seconds × $0.000020
```

Example: a job that keeps 2 vCPUs busy for 3 minutes is 2 × 180 × 0.00002 ≈ **$0.007** of CPU, before the
included allowance. Add memory and disk for the provisioned time from the pricing page. Rough rule: small
clips cost a few cents or less each at list price; the included allowance covers dozens of them per month.

## Photos are cheap, video is not

A photo encode takes a second or two of CPU, so photos cost a small fraction of a video and are dominated by the
container start-up. The per-job cold start (booting the instance) matters more for photos than the encode itself.
If you process mostly photos, a warm pool (on the roadmap) would cut latency more than cost.

The video size budget also lowers your storage and delivery costs: smaller outputs mean less R2 storage and
less bandwidth when you serve them.

## Measure, do not guess

Encode time depends on resolution × duration, codec, and `WM_PRESET`. To get your real numbers:

1. Run the smoke test with 3–5 representative files, including your largest and highest-resolution.
2. Note the job duration (`status` timestamps, or `wrangler tail`) and the container usage in the dashboard.
3. Multiply by your expected volume.

## Reducing cost

- **Downscale.** `WM_MAX_HEIGHT=1080` for 4K sources is the biggest saving; encode time scales with pixel count.
- **Faster preset.** `veryfast`/`superfast` trade a little file size for much less CPU time.
- **Reject early.** Keep `MAX_UPLOAD_BYTES` and `MAX_DURATION_SEC` as tight as your product allows.
- **Expire storage.** Lifecycle rules on `raw/` and `out/` keep R2 storage from growing.
- **At high steady volume**, a cheaper CPU or GPU host may beat per-second container pricing. The roadmap
  includes an external encoder backend for this.
