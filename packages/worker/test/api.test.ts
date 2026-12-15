import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { authHeaders, makeEnv } from "./helpers";

const call = (env: ReturnType<typeof makeEnv>["env"], method: string, path: string, init: { headers?: Record<string, string>; body?: unknown } = {}) =>
  worker.fetch(
    new Request(`https://wm.test${path}`, {
      method,
      headers: { "content-type": "application/json", ...(init.headers ?? authHeaders()) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    env,
  );

describe("auth", () => {
  it("serves /healthz without auth", async () => {
    const { env } = makeEnv();
    expect((await call(env, "GET", "/healthz", { headers: {} })).status).toBe(200);
  });
  it("rejects unauthenticated and wrong-key requests", async () => {
    const { env } = makeEnv();
    expect((await call(env, "POST", "/v1/uploads", { headers: {}, body: {} })).status).toBe(401);
    expect((await call(env, "POST", "/v1/uploads", { headers: authHeaders("u", "wrong-key-wrong-key-xx"), body: {} })).status).toBe(401);
  });
});

describe("POST /v1/uploads", () => {
  it("creates a job with a presigned PUT URL and a templated watermark", async () => {
    const { env, kv } = makeEnv();
    const res = await call(env, "POST", "/v1/uploads", { body: { text: "ID {userId}" } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; upload: { url: string; method: string; maxBytes: number } };
    expect(body.upload.method).toBe("PUT");
    expect(new URL(body.upload.url).pathname).toBe(`/bucket/raw/${body.id}`);
    expect(body.upload.maxBytes).toBe(500 * 1024 * 1024);
    const rec = JSON.parse(kv.store.get(`job:${body.id}`)!);
    expect(rec.text).toBe("ID user-1");
    expect(rec.userId).toBe("user-1");
  });
  it("uses DEFAULT_TEXT when no text is given", async () => {
    const { env, kv } = makeEnv({ DEFAULT_TEXT: "© {userId}" });
    const body = (await (await call(env, "POST", "/v1/uploads", { body: {} })).json()) as { id: string };
    expect(JSON.parse(kv.store.get(`job:${body.id}`)!).text).toBe("© user-1");
  });
  it("rejects a job with nothing to render", async () => {
    const { env } = makeEnv({ DEFAULT_TEXT: "" });
    const res = await call(env, "POST", "/v1/uploads", { body: {} });
    expect(res.status).toBe(400);
  });
  it("rejects non-string text and invalid JSON", async () => {
    const { env } = makeEnv();
    expect((await call(env, "POST", "/v1/uploads", { body: { text: 5 } })).status).toBe(400);
    const bad = await worker.fetch(
      new Request("https://wm.test/v1/uploads", { method: "POST", headers: authHeaders(), body: "{nope" }),
      env,
    );
    expect(bad.status).toBe(400);
  });
});

describe("job lifecycle", () => {
  async function newJob(h: ReturnType<typeof makeEnv>) {
    const res = await call(h.env, "POST", "/v1/uploads", { body: {} });
    return ((await res.json()) as { id: string }).id;
  }

  it("is awaiting_upload until complete is called", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    const res = await call(h.env, "GET", `/v1/jobs/${id}`);
    expect(await res.json()).toEqual({ id, status: "awaiting_upload" });
  });

  it("complete fails with 409 if nothing was uploaded", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    expect((await call(h.env, "POST", `/v1/jobs/${id}/complete`)).status).toBe(409);
    expect(h.wf.created).toHaveLength(0);
  });

  it("complete rejects and deletes oversized uploads", async () => {
    const h = makeEnv({ MAX_UPLOAD_BYTES: "1000" });
    const id = await newJob(h);
    h.r2.objects.set(`raw/${id}`, { size: 5000 });
    expect((await call(h.env, "POST", `/v1/jobs/${id}/complete`)).status).toBe(413);
    expect(h.r2.deleted).toContain(`raw/${id}`);
    expect(h.wf.created).toHaveLength(0);
  });

  it("complete starts the workflow once and is idempotent", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    h.r2.objects.set(`raw/${id}`, { size: 1234 });
    const first = await call(h.env, "POST", `/v1/jobs/${id}/complete`);
    expect(first.status).toBe(202);
    const second = await call(h.env, "POST", `/v1/jobs/${id}/complete`);
    expect(second.status).toBe(202);
    expect(h.wf.created).toHaveLength(1);
    expect(h.wf.created[0]).toEqual({ id, params: { jobId: id, userId: "user-1", text: "ID user-1" } });
  });

  it("does NOT answer 202 when the workflow failed to start for a real reason", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    h.r2.objects.set(`raw/${id}`, { size: 10 });
    h.wf.createError = new Error("workflow service unavailable");
    const res = await call(h.env, "POST", `/v1/jobs/${id}/complete`);
    expect(res.status).toBe(500);
    expect(h.wf.created).toHaveLength(0);
  });

  it("does not disguise a platform error as awaiting_upload", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    h.wf.getError = new Error("internal platform error");
    expect((await call(h.env, "GET", `/v1/jobs/${id}`)).status).toBe(500);
  });

  it("treats the various 'instance not found' errors as awaiting_upload", async () => {
    for (const msg of ["instance.not_found", "Instance not found", "not_found"]) {
      const h = makeEnv();
      const id = await newJob(h);
      h.wf.getError = new Error(msg);
      expect(await (await call(h.env, "GET", `/v1/jobs/${id}`)).json()).toEqual({ id, status: "awaiting_upload" });
    }
  });

  it("download is 409 until done, then returns a presigned GET", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    h.r2.objects.set(`raw/${id}`, { size: 10 });
    await call(h.env, "POST", `/v1/jobs/${id}/complete`);
    expect((await call(h.env, "GET", `/v1/jobs/${id}/download`)).status).toBe(409);

    h.wf.instances.set(id, { status: "complete", output: { ok: true, kind: "video", contentType: "video/mp4", outputBytes: 9, width: 2, height: 2, durationSec: 1 } });
    const res = await call(h.env, "GET", `/v1/jobs/${id}/download`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; kind: string; contentType: string; publicUrl?: string };
    expect(new URL(body.url).pathname).toBe(`/bucket/out/${id}.mp4`);
    expect([body.kind, body.contentType]).toEqual(["video", "video/mp4"]);
    expect(body.publicUrl).toBeUndefined(); // not configured
  });

  it("download serves a photo as WebP", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    h.wf.instances.set(id, { status: "complete", output: { ok: true, kind: "image", contentType: "image/webp", outputBytes: 9, width: 800, height: 600 } });
    const body = (await (await call(h.env, "GET", `/v1/jobs/${id}/download`)).json()) as { url: string; kind: string; contentType: string };
    expect(new URL(body.url).pathname).toBe(`/bucket/out/${id}.webp`);
    expect([body.kind, body.contentType]).toEqual(["image", "image/webp"]);
  });

  it("adds a permanent publicUrl for web pages when PUBLIC_BASE_URL is set", async () => {
    const h = makeEnv({ PUBLIC_BASE_URL: "https://media.example.com/" });
    const id = await newJob(h);
    h.wf.instances.set(id, { status: "complete", output: { ok: true, kind: "image", contentType: "image/webp", outputBytes: 9, width: 8, height: 6 } });
    const body = (await (await call(h.env, "GET", `/v1/jobs/${id}/download`)).json()) as { publicUrl: string };
    expect(body.publicUrl).toBe(`https://media.example.com/out/${id}.webp`);
  });

  it("job view for a finished photo carries kind and size", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    h.wf.instances.set(id, { status: "complete", output: { ok: true, kind: "image", contentType: "image/webp", outputBytes: 9, width: 800, height: 600 } });
    expect(await (await call(h.env, "GET", `/v1/jobs/${id}`)).json()).toEqual({
      id, status: "done", result: { kind: "image", contentType: "image/webp", outputBytes: 9, width: 800, height: 600 },
    });
  });

  it("hides other users' jobs behind 404", async () => {
    const h = makeEnv();
    const id = await newJob(h);
    const other = authHeaders("user-2");
    expect((await call(h.env, "GET", `/v1/jobs/${id}`, { headers: other })).status).toBe(404);
    expect((await call(h.env, "POST", `/v1/jobs/${id}/complete`, { headers: other })).status).toBe(404);
    expect((await call(h.env, "GET", `/v1/jobs/${id}/download`, { headers: other })).status).toBe(404);
  });

  it("rejects malformed ids and unknown routes", async () => {
    const h = makeEnv();
    expect((await call(h.env, "GET", "/v1/jobs/not-a-uuid")).status).toBe(404);
    expect((await call(h.env, "GET", "/v1/jobs/../../etc")).status).toBe(404);
    expect((await call(h.env, "GET", "/v1/nothing")).status).toBe(404);
  });

  it("returns a generic 500 for misconfiguration without leaking details", async () => {
    const h = makeEnv({ WM_CRF: "banana" });
    const res = await call(h.env, "POST", "/v1/uploads", { body: {} });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("banana");
  });
});

describe("POST /v1/uploads — rate limiting", () => {
  it("rejects with 429 after the configured limit", async () => {
    const { env } = makeEnv();
    // Limit hits exactly at 5 (default FakeRateLimiter limit is 5)
    for (let i = 0; i < 5; i++) {
      expect((await call(env, "POST", "/v1/uploads", { body: { text: "test" } })).status).toBe(201);
    }
    const res = await call(env, "POST", "/v1/uploads", { body: { text: "over" } });
    expect(res.status).toBe(429);
    const body = await res.json() as { error: { code: string; message: string } };
    expect(body.error.code).toBe("rate_limit_exceeded");
  });

  it("has independent counters per user", async () => {
    const { env } = makeEnv();
    // Exhaust the first user
    for (let i = 0; i < 5; i++) {
      await call(env, "POST", "/v1/uploads", { headers: authHeaders("user-a"), body: { text: "a" } });
    }
    // Second user still gets through
    const res = await call(env, "POST", "/v1/uploads", { headers: authHeaders("user-b"), body: { text: "b" } });
    expect(res.status).toBe(201);
  });
});
