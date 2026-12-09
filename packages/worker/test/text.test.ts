import { describe, expect, it } from "vitest";
import { renderTemplate, sanitizeText } from "../src/text";

describe("renderTemplate", () => {
  const vars = { userId: "alice@example.com", jobId: "12345678-aaaa-bbbb-cccc-1234567890ab" };
  it("fills placeholders", () => {
    expect(renderTemplate("ID {userId} · {jobId} · {date}", vars, new Date("2026-12-06T10:00:00Z"))).toBe(
      "ID alice@example.com · 12345678 · 2026-12-06",
    );
  });
  it("leaves unknown placeholders as text", () => {
    expect(renderTemplate("{nope}", vars)).toBe("{nope}");
  });
  it("sanitizes the result", () => {
    expect(renderTemplate("a\nb\u0007c", vars)).toBe("a b c");
  });
  it("returns empty string for empty templates", () => {
    expect(renderTemplate("   ", vars)).toBe("");
  });
});

describe("sanitizeText", () => {
  it("truncates to 80 chars", () => {
    expect(sanitizeText("x".repeat(200))).toHaveLength(80);
  });
});
