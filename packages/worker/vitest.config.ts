import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const stub = (f: string) => fileURLToPath(new URL(`./test/stubs/${f}`, import.meta.url));

// Cloudflare-only modules are stubbed so worker logic runs in plain Node.
// Real-runtime coverage comes from `wrangler dev` and the deploy smoke test (docs/DEPLOYMENT.md).
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": stub("cloudflare-workers.ts"),
      "cloudflare:workflows": stub("cloudflare-workflows.ts"),
      "@cloudflare/containers": stub("containers.ts"),
    },
  },
  test: { include: ["test/**/*.test.ts"] },
});
