import { describe, expect, it } from "vitest";
import { assertAllowedUrl, parseRequest, sanitizeText } from "../src/validate.js";

const options = {
  video: { maxHeight: 1080, crf: 24, preset: "veryfast", maxFps: 30, maxBitrateKbps: null, maxOutputBytes: 40_000_000 },
  image: { maxEdge: 2048, quality: 80 },
  logo: { position: "bottomRight", opacity: 0.6, scale: 0.15 },
  text: { position: "bottomCenter", opacity: 0.35, size: 0.03 },
};
const good = {
  inputUrl: "https://acct.r2.cloudflarestorage.com/b/raw/a?X-Amz-Signature=x",
  outputUrls: {
    video: "https://acct.r2.cloudflarestorage.com/b/out/a.mp4?X-Amz-Signature=y",
    image: "https://acct.r2.cloudflarestorage.com/b/out/a.webp?X-Amz-Signature=z",
  },
  text: "ID user-1",
  options,
  limits: { maxInputBytes: 500_000_000, maxImageBytes: 25_000_000, maxDurationSec: 120 },
};

describe("assertAllowedUrl", () => {
  it("accepts R2 hosts", () => {
    expect(() => assertAllowedUrl(good.inputUrl, "u")).not.toThrow();
  });
  it("rejects other hosts (SSRF guard)", () => {
    expect(() => assertAllowedUrl("https://evil.example.com/x", "u")).toThrow(/not allowed/);
    expect(() => assertAllowedUrl("https://169.254.169.254/latest/meta-data", "u")).toThrow(/not allowed/);
    expect(() => assertAllowedUrl("https://r2.cloudflarestorage.com.evil.com/x", "u")).toThrow(/not allowed/);
  });
  it("rejects credentials in URL and non-URLs", () => {
    expect(() => assertAllowedUrl("https://u:p@a.r2.cloudflarestorage.com/x", "u")).toThrow();
    expect(() => assertAllowedUrl("not a url", "u")).toThrow();
    expect(() => assertAllowedUrl(42, "u")).toThrow();
  });
});

describe("sanitizeText", () => {
  it("strips control characters and collapses whitespace", () => {
    expect(sanitizeText("a\nb\u0000c\t  d")).toBe("a b c d");
  });
  it("truncates", () => {
    expect(sanitizeText("x".repeat(500)).length).toBe(80);
  });
  it("keeps drawtext expansion syntax as inert text (expansion=none handles it)", () => {
    expect(sanitizeText("%{localtime}")).toBe("%{localtime}");
  });
});

describe("parseRequest", () => {
  it("accepts a valid request", () => {
    expect(parseRequest(good).text).toBe("ID user-1");
  });
  it("accepts null for every optional cap", () => {
    const r = parseRequest({
      ...good,
      options: { ...options, video: { ...options.video, maxHeight: null, maxFps: null, maxOutputBytes: null }, image: { ...options.image, maxEdge: null } },
    });
    expect(r.options.video.maxHeight).toBeNull();
    expect(r.options.image.maxEdge).toBeNull();
  });
  it("requires a logo or text", () => {
    expect(() => parseRequest({ ...good, text: undefined })).toThrow(/logoUrl, text/);
  });
  it("requires both output URLs and validates their hosts", () => {
    expect(() => parseRequest({ ...good, outputUrls: undefined })).toThrow(/outputUrls/);
    expect(() => parseRequest({ ...good, outputUrls: { video: good.outputUrls.video } })).toThrow(/outputUrls.image/);
    expect(() => parseRequest({ ...good, outputUrls: { ...good.outputUrls, image: "https://evil.example.com/x" } })).toThrow(/not allowed/);
  });
  it("rejects out-of-range video options", () => {
    const v = (o: object) => ({ ...good, options: { ...options, video: { ...options.video, ...o } } });
    expect(() => parseRequest(v({ crf: 2 }))).toThrow(/crf/);
    expect(() => parseRequest(v({ preset: "placebo" }))).toThrow(/preset/);
    expect(() => parseRequest(v({ maxFps: 500 }))).toThrow(/maxFps/);
    expect(() => parseRequest(v({ maxBitrateKbps: 5 }))).toThrow(/maxBitrateKbps/);
    expect(() => parseRequest(v({ maxOutputBytes: 10 }))).toThrow(/maxOutputBytes/);
  });
  it("rejects out-of-range image options (WebP is limited to 16383 px)", () => {
    const i = (o: object) => ({ ...good, options: { ...options, image: { ...options.image, ...o } } });
    expect(() => parseRequest(i({ quality: 0 }))).toThrow(/quality/);
    expect(() => parseRequest(i({ quality: 101 }))).toThrow(/quality/);
    expect(() => parseRequest(i({ maxEdge: 20000 }))).toThrow(/maxEdge/);
    expect(() => parseRequest(i({ maxEdge: 10 }))).toThrow(/maxEdge/);
  });
  it("rejects bad logo positions and missing option groups", () => {
    expect(() => parseRequest({ ...good, options: { ...options, logo: { ...options.logo, position: "nowhere" } } })).toThrow(/position/);
    expect(() => parseRequest({ ...good, options: { ...options, image: undefined } })).toThrow(/options.image/);
  });
  it("requires limits.maxImageBytes", () => {
    expect(() => parseRequest({ ...good, limits: { maxInputBytes: 1, maxDurationSec: 1 } })).toThrow(/maxImageBytes/);
  });
  it("rejects non-object bodies", () => {
    expect(() => parseRequest(null)).toThrow();
    expect(() => parseRequest([])).toThrow();
  });
});
