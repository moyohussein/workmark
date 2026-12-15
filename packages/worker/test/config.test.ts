import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";

const MIB = 1024 * 1024;

describe("loadConfig defaults", () => {
  const c = loadConfig({});
  it("has sane limits", () => {
    expect(c.maxUploadBytes).toBe(500 * MIB);
    expect(c.maxImageBytes).toBe(25 * MIB);
    expect(c.maxDurationSec).toBe(120);
    expect(c.keepRaw).toBe(false);
    expect(c.logoKey).toBeUndefined();
    expect(c.publicBaseUrl).toBeUndefined();
    expect(c.defaultText).toBe("ID {userId}");
  });
  it("defaults videos to a web-friendly profile", () => {
    expect(c.options.video).toEqual({
      maxHeight: 1080, crf: 24, preset: "veryfast", maxFps: 30, maxBitrateKbps: null, maxOutputBytes: 40 * MIB,
    });
  });
  it("defaults photos to 2048px WebP at quality 80", () => {
    expect(c.options.image).toEqual({ maxEdge: 2048, quality: 80 });
  });
});

describe("loadConfig overrides", () => {
  it("reads video overrides", () => {
    const c = loadConfig({ WM_CRF: "20", WM_MAX_FPS: "60", WM_VIDEO_MAX_KBPS: "3000", VIDEO_MAX_OUTPUT_BYTES: "10000000", WM_PRESET: "fast", WM_MAX_HEIGHT: "720" });
    expect(c.options.video).toEqual({ maxHeight: 720, crf: 20, preset: "fast", maxFps: 60, maxBitrateKbps: 3000, maxOutputBytes: 10_000_000 });
  });
  it("reads photo overrides", () => {
    const c = loadConfig({ WM_IMAGE_MAX_EDGE: "1600", WM_WEBP_QUALITY: "90", MAX_IMAGE_BYTES: "5000000" });
    expect(c.options.image).toEqual({ maxEdge: 1600, quality: 90 });
    expect(c.maxImageBytes).toBe(5_000_000);
  });
  it("reads watermark and behaviour overrides", () => {
    const c = loadConfig({ WM_LOGO_POSITION: "topLeft", LOGO_KEY: "assets/logo.png", KEEP_RAW: "true", MAX_DURATION_SEC: "30" });
    expect(c.options.logo.position).toBe("topLeft");
    expect(c.logoKey).toBe("assets/logo.png");
    expect(c.keepRaw).toBe(true);
    expect(c.maxDurationSec).toBe(30);
  });
  it("lets caps be switched off with 0 / none / off / auto", () => {
    for (const off of ["0", "none", "off", "auto", "NONE"]) {
      const c = loadConfig({ WM_MAX_HEIGHT: off, WM_MAX_FPS: off, VIDEO_MAX_OUTPUT_BYTES: off, WM_IMAGE_MAX_EDGE: off, WM_VIDEO_MAX_KBPS: off });
      expect(c.options.video).toMatchObject({ maxHeight: null, maxFps: null, maxOutputBytes: null, maxBitrateKbps: null });
      expect(c.options.image.maxEdge).toBeNull();
    }
  });
});

describe("loadConfig PUBLIC_BASE_URL", () => {
  it("normalises trailing slashes", () => {
    expect(loadConfig({ PUBLIC_BASE_URL: "https://media.example.com/" }).publicBaseUrl).toBe("https://media.example.com");
    expect(loadConfig({ PUBLIC_BASE_URL: "https://cdn.example.com/media//" }).publicBaseUrl).toBe("https://cdn.example.com/media");
  });
  it("rejects anything that is not a plain https base URL", () => {
    for (const bad of ["media.example.com", "http://media.example.com", "https://m.example.com/?a=1", "https://m.example.com/#x", "https://user:pw@m.example.com"]) {
      expect(() => loadConfig({ PUBLIC_BASE_URL: bad }), bad).toThrow(ConfigError);
    }
  });
});

describe("loadConfig validation", () => {
  it("fails loudly and precisely on bad values", () => {
    expect(() => loadConfig({ WM_CRF: "abc" })).toThrow(ConfigError);
    expect(() => loadConfig({ WM_CRF: "99" })).toThrow(/WM_CRF/);
    expect(() => loadConfig({ WM_PRESET: "placebo" })).toThrow(/WM_PRESET/);
    expect(() => loadConfig({ WM_TEXT_POSITION: "middle" })).toThrow(/WM_TEXT_POSITION/);
    expect(() => loadConfig({ WM_MAX_FPS: "500" })).toThrow(/WM_MAX_FPS/);
    expect(() => loadConfig({ WM_IMAGE_MAX_EDGE: "20000" })).toThrow(/WM_IMAGE_MAX_EDGE/); // WebP limit is 16383
    expect(() => loadConfig({ WM_WEBP_QUALITY: "0" })).toThrow(/WM_WEBP_QUALITY/);
    expect(() => loadConfig({ VIDEO_MAX_OUTPUT_BYTES: "5" })).toThrow(/VIDEO_MAX_OUTPUT_BYTES/);
  });
});
