import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    env: { ALLOW_INSECURE_URLS: "1", ALLOWED_HOST_SUFFIXES: "localhost,127.0.0.1,.r2.cloudflarestorage.com" },
    testTimeout: 60_000,
  },
});
