import { describe, expect, it } from "vitest";
import { apiKeyAuth, safeEqual } from "../src/auth";
import { API_KEY } from "./helpers";

const req = (headers: Record<string, string>) => new Request("https://x/", { headers });

describe("safeEqual", () => {
  it("compares strings", async () => {
    expect(await safeEqual("abc", "abc")).toBe(true);
    expect(await safeEqual("abc", "abd")).toBe(false);
    expect(await safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("apiKeyAuth", () => {
  const env = { API_KEY };
  it("accepts a valid key and user id", async () => {
    expect(await apiKeyAuth(req({ authorization: `Bearer ${API_KEY}`, "x-user-id": "u_1" }), env)).toEqual({ userId: "u_1" });
  });
  it("rejects a wrong key, missing key, or missing/invalid user id", async () => {
    expect(await apiKeyAuth(req({ authorization: "Bearer nope", "x-user-id": "u" }), env)).toBeNull();
    expect(await apiKeyAuth(req({ "x-user-id": "u" }), env)).toBeNull();
    expect(await apiKeyAuth(req({ authorization: `Bearer ${API_KEY}` }), env)).toBeNull();
    expect(await apiKeyAuth(req({ authorization: `Bearer ${API_KEY}`, "x-user-id": "bad id!" }), env)).toBeNull();
    expect(await apiKeyAuth(req({ authorization: `Bearer ${API_KEY}`, "x-user-id": "x".repeat(65) }), env)).toBeNull();
  });
  it("refuses to run with a missing or short API_KEY", async () => {
    const h = { authorization: "Bearer short", "x-user-id": "u" };
    expect(await apiKeyAuth(req(h), { API_KEY: "short" })).toBeNull();
    expect(await apiKeyAuth(req(h), { API_KEY: "" })).toBeNull();
  });
});
