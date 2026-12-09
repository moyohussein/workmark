import { Container } from "@cloudflare/containers";
import type { Env } from "./env";
import { r2Host } from "./presign";

/**
 * The ffmpeg container. One instance per job (named by job id); max concurrency is capped by
 * `max_instances` in wrangler.jsonc.
 */
export class Encoder extends Container<Env> {
  defaultPort = 8080;
  // Must exceed the longest encode: the in-flight request is what keeps the instance alive.
  sleepAfter = "10m";

  constructor(ctx: DurableObjectState, env: Env) {
    // The cast bridges two copies of the workers-types DurableObjectState generic.
    super(ctx as ConstructorParameters<typeof Container<Env>>[0], env);
    // Optional hardening (LOCK_EGRESS=true): block all outbound traffic except your R2 endpoint.
    // Off by default until you have confirmed the pipeline works end to end.
    // `allowedHosts` is read by the base class right after construction (it deliberately yields so
    // subclass fields land first), and hosts on the list are allowed even when enableInternet is false.
    if (env.LOCK_EGRESS === "true") {
      this.enableInternet = false;
      this.allowedHosts = [r2Host(env)];
    }
    // The encoder only talks to this account's R2 endpoint (exact host match = SSRF guard).
    this.envVars = { ALLOWED_HOST_SUFFIXES: r2Host(env) };
  }
}
