import { describe, expect, it } from "vitest";
import { toJobView } from "../src/status";

describe("toJobView", () => {
  it("maps in-flight states", () => {
    expect(toJobView("a", { status: "queued" }).status).toBe("queued");
    expect(toJobView("a", { status: "running" }).status).toBe("processing");
    expect(toJobView("a", { status: "waiting" }).status).toBe("processing");
  });
  it("maps success with result and no internal fields", () => {
    const v = toJobView("a", { status: "complete", output: { ok: true, kind: "video", contentType: "video/mp4", outputBytes: 10, width: 2, height: 2, durationSec: 1 } });
    expect(v).toEqual({ id: "a", status: "done", result: { kind: "video", contentType: "video/mp4", outputBytes: 10, width: 2, height: 2, durationSec: 1 } });
  });
  it("maps a photo result", () => {
    const v = toJobView("a", { status: "complete", output: { ok: true, kind: "image", contentType: "image/webp", outputBytes: 9, width: 4, height: 3 } });
    expect(v).toEqual({ id: "a", status: "done", result: { kind: "image", contentType: "image/webp", outputBytes: 9, width: 4, height: 3 } });
  });
  it("maps a structured failure", () => {
    const v = toJobView("a", { status: "complete", output: { ok: false, code: "duration_exceeded", message: "too long" } });
    expect(v).toEqual({ id: "a", status: "failed", error: { code: "duration_exceeded", message: "too long" } });
  });
  it("hides raw error text for crashed workflows", () => {
    const v = toJobView("a", { status: "errored", error: "secret stack trace" });
    expect(v.status).toBe("failed");
    expect(JSON.stringify(v)).not.toContain("secret");
  });
  it("fails safe on a complete instance with no result", () => {
    expect(toJobView("a", { status: "complete" }).status).toBe("failed");
  });
});
