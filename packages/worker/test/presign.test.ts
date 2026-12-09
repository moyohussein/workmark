import { describe, expect, it } from "vitest";
import { presign } from "../src/presign";

const env = { R2_ACCOUNT_ID: "acct123", R2_BUCKET_NAME: "bucket", R2_ACCESS_KEY_ID: "AKID", R2_SECRET_ACCESS_KEY: "s".repeat(32) };

describe("presign", () => {
  it("produces a signed R2 S3 URL with expiry", async () => {
    const u = new URL(await presign(env, "PUT", "raw/abc", 900));
    expect(u.host).toBe("acct123.r2.cloudflarestorage.com");
    expect(u.pathname).toBe("/bucket/raw/abc");
    expect(u.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(u.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(u.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(u.searchParams.get("X-Amz-Credential")).toContain("/auto/s3/aws4_request");
  });
  it("signs GET and PUT differently", async () => {
    const a = new URL(await presign(env, "GET", "k", 60)).searchParams.get("X-Amz-Signature");
    const b = new URL(await presign(env, "PUT", "k", 60)).searchParams.get("X-Amz-Signature");
    expect(a).not.toBe(b);
  });
});
