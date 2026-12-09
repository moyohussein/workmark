import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";

describe("loadConfig", () => {
  it("has sane defaults", () => {
    const c = loadConfig({});
    expect(c.maxUploadBytes).toBe(500 * 1024 * 1024);
    expect(c.options.maxHeight).toBe(1080);
    expect(c.options.preset).toBe("veryfast");
    expect(c.defaultText).toBe("ID {userId}");
    expect(c.keepRaw).toBe(false);
    expect(c.logoKey).toBeUndefined();
  });
  it("reads overrides", () => {
    const c = loadConfig({ WM_CRF: "20", WM_LOGO_POSITION: "topLeft", LOGO_KEY: "assets/logo.png", KEEP_RAW: "true", MAX_DURATION_SEC: "30" });
    expect(c.options.crf).toBe(20);
    expect(c.options.logo.position).toBe("topLeft");
    expect(c.logoKey).toBe("assets/logo.png");
    expect(c.keepRaw).toBe(true);
    expect(c.maxDurationSec).toBe(30);
  });
  it("allows keeping source resolution", () => {
    expect(loadConfig({ WM_MAX_HEIGHT: "0" }).options.maxHeight).toBeNull();
    expect(loadConfig({ WM_MAX_HEIGHT: "none" }).options.maxHeight).toBeNull();
  });
  it("fails loudly on bad values", () => {
    expect(() => loadConfig({ WM_CRF: "abc" })).toThrow(ConfigError);
    expect(() => loadConfig({ WM_CRF: "99" })).toThrow(/WM_CRF/);
    expect(() => loadConfig({ WM_PRESET: "placebo" })).toThrow(/WM_PRESET/);
    expect(() => loadConfig({ WM_TEXT_POSITION: "middle" })).toThrow(/WM_TEXT_POSITION/);
  });
});
