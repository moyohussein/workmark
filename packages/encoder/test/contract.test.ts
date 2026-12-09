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
  outputUrl: "https://acct.r2.cloudflarestorage.com/b/out/a.mp4?X-Amz-Signature=y",
};

describe("worker <-> encoder contract", () => {
  it("shares identical enums", () => {
    expect([...WORKER_POSITIONS]).toEqual([...POSITIONS]);
    expect([...WORKER_PRESETS]).toEqual([...PRESETS]);
  });

  const envs: Record<string, Record<string, string>> = {
    defaults: {},
    "lowest bounds": { WM_MAX_HEIGHT: "144", WM_CRF: "16", WM_LOGO_OPACITY: "0.05", WM_LOGO_SCALE: "0.03", WM_TEXT_OPACITY: "0.05", WM_TEXT_SIZE: "0.01", MAX_DURATION_SEC: "1", MAX_UPLOAD_BYTES: "1" },
    "highest bounds": { WM_MAX_HEIGHT: "4320", WM_CRF: "35", WM_LOGO_OPACITY: "1", WM_LOGO_SCALE: "0.5", WM_TEXT_OPACITY: "1", WM_TEXT_SIZE: "0.15", MAX_DURATION_SEC: "3600", MAX_UPLOAD_BYTES: String(5 * 1024 ** 3) },
    "source resolution": { WM_MAX_HEIGHT: "0" },
  };

  for (const [name, env] of Object.entries(envs)) {
    it(`encoder accepts the worker's request for: ${name}`, () => {
      const cfg = loadConfig(env);
      const req = parseRequest({
        ...urls,
        text: "ID user",
        options: cfg.options,
        limits: { maxInputBytes: cfg.maxUploadBytes, maxDurationSec: cfg.maxDurationSec },
      });
      expect(req.options.maxHeight).toBe(cfg.options.maxHeight);
    });
  }

  it("every position and preset the worker allows is accepted by the encoder", () => {
    for (const p of WORKER_POSITIONS) {
      for (const preset of WORKER_PRESETS) {
        const cfg = loadConfig({ WM_LOGO_POSITION: p, WM_TEXT_POSITION: p, WM_PRESET: preset });
        expect(() => parseRequest({ ...urls, text: "x", options: cfg.options, limits: { maxInputBytes: 1, maxDurationSec: 1 } })).not.toThrow();
      }
    }
  });
});
