import { describe, expect, it } from "vitest";
import { assertAllowedUrl, parseRequest, sanitizeText } from "../src/validate.js";

const options = {
  maxHeight: 1080,
  crf: 23,
  preset: "veryfast",
  logo: { position: "bottomRight", opacity: 0.6, scale: 0.15 },
  text: { position: "bottomCenter", opacity: 0.35, size: 0.03 },
};
const good = {
  inputUrl: "https://acct.r2.cloudflarestorage.com/b/raw/a.mp4?X-Amz-Signature=x",
  outputUrl: "https://acct.r2.cloudflarestorage.com/b/out/a.mp4?X-Amz-Signature=y",
  text: "ID user-1",
  options,
  limits: { maxInputBytes: 500_000_000, maxDurationSec: 120 },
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
  it("requires a logo or text", () => {
    expect(() => parseRequest({ ...good, text: undefined })).toThrow(/logoUrl, text/);
  });
  it("rejects out-of-range options", () => {
    expect(() => parseRequest({ ...good, options: { ...options, crf: 2 } })).toThrow(/crf/);
    expect(() => parseRequest({ ...good, options: { ...options, preset: "placebo" } })).toThrow(/preset/);
    expect(() => parseRequest({ ...good, options: { ...options, logo: { ...options.logo, position: "nowhere" } } })).toThrow(/position/);
  });
  it("rejects non-object bodies", () => {
    expect(() => parseRequest(null)).toThrow();
    expect(() => parseRequest([])).toThrow();
  });
});
