// Contract between the Worker and the encoder: whatever the Worker can be configured to send,
// the encoder must accept, and the shared enums must match exactly.
// (Excluded from `tsc` because it imports Worker sources that use bundler-style imports;
//  vitest runs it normally.)
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../worker/src/config";
import { POSITIONS as WORKER_POSITIONS, PRESETS as WORKER_PRESETS } from "../../worker/src/types";
import { POSITIONS, PRESETS } from "../src/types.js";
import { parseRequest } from "../src/validate.js";

const urls = {
  inputUrl: "https://acct.r2.cloudflarestorage.com/b/raw/a?X-Amz-Signature=x",
  outputUrls: {
    video: "https://acct.r2.cloudflarestorage.com/b/out/a.mp4?X-Amz-Signature=y",
    image: "https://acct.r2.cloudflarestorage.com/b/out/a.webp?X-Amz-Signature=z",
  },
};

/** Builds exactly what the Worker's workflow sends for a given configuration. */
const workerRequest = (env: Record<string, string>) => {
  const cfg = loadConfig(env);
  return {
    ...urls,
    text: "ID user",
    options: cfg.options,
    limits: { maxInputBytes: cfg.maxUploadBytes, maxImageBytes: cfg.maxImageBytes, maxDurationSec: cfg.maxDurationSec },
  };
};

describe("worker <-> encoder contract", () => {
  it("shares identical enums", () => {
    expect([...WORKER_POSITIONS]).toEqual([...POSITIONS]);
    expect([...WORKER_PRESETS]).toEqual([...PRESETS]);
  });

  const envs: Record<string, Record<string, string>> = {
    defaults: {},
    "lowest bounds": {
      WM_MAX_HEIGHT: "144", WM_CRF: "16", WM_MAX_FPS: "10", WM_VIDEO_MAX_KBPS: "100", VIDEO_MAX_OUTPUT_BYTES: "100000",
      WM_IMAGE_MAX_EDGE: "64", WM_WEBP_QUALITY: "1", WM_LOGO_OPACITY: "0.05", WM_LOGO_SCALE: "0.03",
      WM_TEXT_OPACITY: "0.05", WM_TEXT_SIZE: "0.01", MAX_DURATION_SEC: "1", MAX_UPLOAD_BYTES: "1", MAX_IMAGE_BYTES: "1",
    },
    "highest bounds": {
      WM_MAX_HEIGHT: "4320", WM_CRF: "35", WM_MAX_FPS: "120", WM_VIDEO_MAX_KBPS: "50000", VIDEO_MAX_OUTPUT_BYTES: String(10 * 1024 ** 3),
      WM_IMAGE_MAX_EDGE: "16383", WM_WEBP_QUALITY: "100", WM_LOGO_OPACITY: "1", WM_LOGO_SCALE: "0.5",
      WM_TEXT_OPACITY: "1", WM_TEXT_SIZE: "0.15", MAX_DURATION_SEC: "3600", MAX_UPLOAD_BYTES: String(5 * 1024 ** 3), MAX_IMAGE_BYTES: String(5 * 1024 ** 3),
    },
    "every cap switched off": {
      WM_MAX_HEIGHT: "0", WM_MAX_FPS: "none", VIDEO_MAX_OUTPUT_BYTES: "off", WM_IMAGE_MAX_EDGE: "0", WM_VIDEO_MAX_KBPS: "auto",
    },
  };

  for (const [name, env] of Object.entries(envs)) {
    it(`encoder accepts the worker's request for: ${name}`, () => {
      const sent = workerRequest(env);
      const parsed = parseRequest(sent);
      // Nothing is silently altered on the way through.
      expect(parsed.options).toEqual(sent.options);
      expect(parsed.limits).toEqual(sent.limits);
    });
  }

  it("every position and preset the worker allows is accepted by the encoder", () => {
    for (const p of WORKER_POSITIONS) {
      for (const preset of WORKER_PRESETS) {
        const sent = workerRequest({ WM_LOGO_POSITION: p, WM_TEXT_POSITION: p, WM_PRESET: preset });
        expect(() => parseRequest(sent)).not.toThrow();
      }
    }
  });
});
