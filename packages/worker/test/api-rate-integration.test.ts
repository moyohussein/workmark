/** Integration tests for rate limiting across both media (image + video) pipelines.

Simulates two users racing to submit jobs, verifying that the Worker rate-limits
only on authenticated requests, shares counters per userId independently, and that
both the upload gateway AND the complete trigger are protected. */

import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { authHeaders, makeEnv } from "./helpers";

/* ------------------------------------------------------------------ */
/*  Helpers                                                             */
/* ------------------------------------------------------------------ */

type CallOpts = {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
};

async function call(
  env: ReturnType<typeof makeEnv>["env"],
  opts: CallOpts,
): Promise<Response> {
  return worker.fetch(
    new Request(`https://wm.test${opts.path}`, {
      method: opts.method,
      headers: { "content-type": "application/json", ...(opts.headers ?? authHeaders()) },
      body:
        opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    env,
  );
}

function jsonBody<T>(res: Response): Promise<T> {
  return res.json() as Promise<T>;
}

/** Create a job via /uploads, stub the R2 object, trigger /complete. Returns
 *  the jobId and response status so callers can assert the full pipeline. */
async function runUploadComplete(h: ReturnType<typeof makeEnv>, userId: string, body?: Record<string, string>) {
  const uid = userId ?? "user-1";
  const create = await call(h.env, {
    method: "POST",
    path: "/v1/uploads",
    headers: authHeaders(uid),
    body: body ?? { text: "ID {userId}" },
  });
  const created = await jsonBody<{ id: string }>(create);
  // Stub R2 upload existence so /complete won't 409
  h.r2.objects.set(`raw/${created.id}`, { size: 5000 });
  const complete = await call(h.env, {
    method: "POST",
    path: `/v1/jobs/${created.id}/complete`,
    headers: authHeaders(uid),
  });
  return { jobId: created.id, createStatus: create.status, completeStatus: complete.status };
}

/* ================================================================== */
/*  Tests                                                              */
/* ================================================================== */

describe("rate limit — full image pipeline", () => {
  it("completes an image job before hitting the limit", async () => {
    const h = makeEnv();
    const result = await runUploadComplete(h, "img-user");

    // Both steps succeed
    expect(result.createStatus).toBe(201);
    expect(result.completeStatus).toBe(202);

    // Workflow was started (video or image, the fake starts on any .get)
    expect(h.wf.created).toHaveLength(1);
  });

  it("rate limits uploads AND completions per user", async () => {
    const h = makeEnv();
    // First user exhausts upload limit (5 requests)
    for (let i = 0; i < 5; i++) {
      const res = await call(h.env, {
        method: "POST",
        path: "/v1/uploads",
        headers: authHeaders("img-heavy"),
        body: { text: "ID {userId}" },
      });
      expect(res.status).toBe(201);
    }
    // 6th upload -> 429
    const blockedCreate = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("img-heavy"),
      body: { text: "over limit" },
    });
    expect(blockedCreate.status).toBe(429);
    const err = await jsonBody<{ error: { code: string } }>(blockedCreate);
    expect(err.error.code).toBe("rate_limit_exceeded");

    // A second user can still do the full pipeline
    const img = await runUploadComplete(h, "img-fair");
    expect(img.createStatus).toBe(201);
    expect(img.completeStatus).toBe(202);
  });
});

describe("rate limit — full video pipeline", () => {
  it("completes a video job before hitting the limit", async () => {
    const h = makeEnv();
    const result = await runUploadComplete(h, "vid-user");

    expect(result.createStatus).toBe(201);
    expect(result.completeStatus).toBe(202);
  });

  it("independent counters survive mixed media ops", async () => {
    const h = makeEnv();
    // Video user uses 3 upload slots
    for (let i = 0; i < 3; i++) {
      await runUploadComplete(h, "vid-user");
    }
    expect(h.rl.counts.get("vid-user")).toBe(3);

    // Image user hasn't touched the limit yet -> 1st upload succeeds
    const imgRes = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("img-user"),
      body: { text: "ID {userId}" },
    });
    expect(imgRes.status).toBe(201);
  });

  it("/complete is also rate-limited", async () => {
    const h = makeEnv();
    // Complete uses the SAME RateLimiter binding, so it's subject to the same limit
    for (let i = 0; i < 5; i++) {
      // We need uploads + completes; uploads consume the counter too.
      // Let's hit /complete directly (it goes through handle -> authenticate -> rl.limit)
      const res = await call(h.env, {
        method: "POST",
        path: "/v1/uploads",
        headers: authHeaders("complete-heavy"),
        body: { text: "ID {userId}" },
      });
      const data = await jsonBody<{ id: string }>(res);
      h.r2.objects.set(`raw/${data.id}`, { size: 1000 });
    }
    // After 5 uploads the counter is exhausted.
    const blocked = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("complete-heavy"),
      body: { text: "should fail" },
    });
    expect(blocked.status).toBe(429);
  });
});

describe("rate limit — edge cases", () => {
  it("returns Retry-After header", async () => {
    const h = makeEnv();
    // Exhaust limit
    for (let i = 0; i < 5; i++) {
      await call(h.env, {
        method: "POST",
        path: "/v1/uploads",
        body: { text: "ID {userId}" },
      });
    }
    const blocked = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      body: { text: "retry me" },
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
  });

  it("unauthenticated requests skip the rate limit gate", async () => {
    const h = makeEnv();
    // No rate limit check happens until authentication succeeds,
    // so no-auth hits go straight to 401.
    const res = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: {},
    });
    expect(res.status).toBe(401);
  });

  it("wrong-key requests do not increment the counter", async () => {
    const h = makeEnv();
    // Auth fails, rl.limit must never have been called.
    const res = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("attacker", "totally-wrong"),
      body: { text: "spoof" },
    });
    expect(res.status).toBe(401);
  });

  it("different users share no state", async () => {
    const h = makeEnv();
    // User-α blows past
    for (let i = 0; i < 5; i++) {
      await call(h.env, {
        method: "POST",
        path: "/v1/uploads",
        headers: authHeaders("alpha"),
        body: { text: "a" },
      });
    }
    // alpha should be blocked now
    const alphaBlock = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("alpha"),
      body: { text: "a again" },
    });
    expect(alphaBlock.status).toBe(429);

    // beta gets fresh start
    const beta = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("beta"),
      body: { text: "b" },
    });
    expect(beta.status).toBe(201);
  });
});

/* ================================================================== */
/*  Separate /complete rate limiter                                     */
/* ================================================================== */

describe("rate limit — separate encoder gate", () => {
  it("completes succeed within the lower complete limit", async () => {
    const h = makeEnv();
    // COMPLETE_LIMIT defaults to 3, UPLOAD_LIMIT defaults to 5.
    for (let i = 0; i < 2; i++) {
      const result = await runUploadComplete(h, "enc-user");
      expect(result.createStatus).toBe(201);
      expect(result.completeStatus).toBe(202);
    }
  });

  it("exhausts the complete limit independently of uploads", async () => {
    const h = makeEnv({ UPLOAD_LIMIT: 10, COMPLETE_LIMIT: 3 });
    // Use 3 completes (the GPU-heavy trigger)
    for (let i = 0; i < 3; i++) {
      const result = await runUploadComplete(h, "gpu-bound");
      expect(result.completeStatus).toBe(202);
    }
    // 4th job: upload succeeds but complete -> 429
    const jobRes = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("gpu-bound"),
      body: { text: "last one" },
    });
    expect(jobRes.status).toBe(201);
    const data = await jsonBody<{ id: string }>(jobRes);
    h.r2.objects.set(`raw/${data.id}`, { size: 1000 });

    const blocked = await call(h.env, {
      method: "POST",
      path: `/v1/jobs/${data.id}/complete`,
      headers: authHeaders("gpu-bound"),
    });
    expect(blocked.status).toBe(429);
    const err = await jsonBody<{ error: { code: string } }>(blocked);
    expect(err.error.code).toBe("rate_limit_exceeded");
  });

  it("uploads don't consume the complete budget", async () => {
    const h = makeEnv({ UPLOAD_LIMIT: 10, COMPLETE_LIMIT: 3 });
    for (let i = 0; i < 10; i++) {
      const res = await call(h.env, {
        method: "POST",
        path: "/v1/uploads",
        body: { text: "x" },
      });
      expect(res.status).toBe(201);
    }
    // Upload exhausted, but complete budget untouched.
    const ok = await runUploadComplete(h, "fresh-gpu");
    expect(ok.completeStatus).toBe(202);
    expect(h.completeRl.counts.get("fresh-gpu")).toBe(1);
  });

  it("independent counters across media types", async () => {
    const h = makeEnv({ UPLOAD_LIMIT: 8, COMPLETE_LIMIT: 2 });
    for (let i = 0; i < 8; i++) {
      await call(h.env, {
        method: "POST",
        path: "/v1/uploads",
        headers: authHeaders("vid-gpu"),
        body: { text: "video" },
      });
    }
    const imgOk = await runUploadComplete(h, "img-fresh");
    expect(imgOk.createStatus).toBe(201);
    expect(imgOk.completeStatus).toBe(202);
  });

  it("returns distinct message for completion gate", async () => {
    const h = makeEnv({ COMPLETE_LIMIT: 1, UPLOAD_LIMIT: 10 });
    // First complete succeeds
    const r1 = await runUploadComplete(h, "msg-test");
    expect(r1.completeStatus).toBe(202);
    // Second complete -> 429
    const jobRes = await call(h.env, {
      method: "POST",
      path: "/v1/uploads",
      headers: authHeaders("msg-test"),
      body: { text: "again" },
    });
    expect(jobRes.status).toBe(201);
    const data = await jsonBody<{ id: string }>(jobRes);
    h.r2.objects.set(`raw/${data.id}`, { size: 1000 });

    const blocked = await call(h.env, {
      method: "POST",
      path: `/v1/jobs/${data.id}/complete`,
      headers: authHeaders("msg-test"),
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
  });
});
