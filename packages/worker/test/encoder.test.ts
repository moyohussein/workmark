import { describe, expect, it } from "vitest";
import { Encoder } from "../src/encoder";
import { makeEnv } from "./helpers";

const make = (over: Record<string, unknown> = {}) => {
  const { env } = makeEnv(over);
  return new Encoder({} as never, env) as unknown as {
    enableInternet: boolean;
    allowedHosts?: string[];
    envVars: Record<string, string>;
    defaultPort: number;
  };
};

describe("Encoder container class", () => {
  it("pins the encoder to this account's R2 host and listens on 8080", () => {
    const e = make();
    expect(e.defaultPort).toBe(8080);
    expect(e.envVars.ALLOWED_HOST_SUFFIXES).toBe("acct123.r2.cloudflarestorage.com");
  });
  it("keeps internet enabled and sets no host list by default", () => {
    const e = make();
    expect(e.enableInternet).toBe(true);
    expect(e.allowedHosts).toBeUndefined();
  });
  it("LOCK_EGRESS=true disables internet and allow-lists only the R2 host", () => {
    const e = make({ LOCK_EGRESS: "true" });
    expect(e.enableInternet).toBe(false);
    expect(e.allowedHosts).toEqual(["acct123.r2.cloudflarestorage.com"]);
  });
  it("any other LOCK_EGRESS value does not lock", () => {
    expect(make({ LOCK_EGRESS: "yes" }).enableInternet).toBe(true);
  });
});
