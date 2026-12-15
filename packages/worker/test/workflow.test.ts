import { afterEach, describe, expect, it } from "vitest";
import { WatermarkWorkflow } from "../src/workflow";
import { makeEnv } from "./helpers";

const VIDEO_OK = { ok: true, kind: "video", contentType: "video/mp4", durationSec: 2, width: 640, height: 360, outputBytes: 555 };
const IMAGE_OK = { ok: true, kind: "image", contentType: "image/webp", width: 800, height: 600, outputBytes: 77 };

const step = {
  // Runs the callback once, like a workflow step that succeeds on its first attempt.
  do: async (...args: unknown[]) => {
    const fn = args[args.length - 1] as () => Promise<unknown>;
    return fn();
  },
};
const event = (jobId = "11111111-1111-4111-8111-111111111111") => ({ payload: { jobId, userId: "u", text: "ID u" } });

function runWorkflow(h: ReturnType<typeof makeEnv>, encoderResponse: () => Response | Promise<Response>, jobId?: string) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  (globalThis as Record<string, unknown>).__getContainer = () => ({
    fetch: async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return encoderResponse();
    },
  });
  const wf = new WatermarkWorkflow({} as never, h.env as never);
  return { promise: wf.run(event(jobId) as never, step as never), calls };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__getContainer;
});

describe("WatermarkWorkflow", () => {
  const id = "11111111-1111-4111-8111-111111111111";

  it("happy path: validates, calls encoder with presigned URLs, deletes raw, returns result", async () => {
    const h = makeEnv({ LOGO_KEY: "assets/logo.png" });
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise, calls } = runWorkflow(h, () => Response.json(VIDEO_OK));
    expect(await promise).toEqual({ ok: true, kind: "video", contentType: "video/mp4", outputBytes: 555, width: 640, height: 360, durationSec: 2 });

    const sent = calls[0]!.body as { inputUrl: string; outputUrls: { video: string; image: string }; logoUrl: string; text: string; limits: unknown; options: unknown };
    expect(new URL(sent.inputUrl).pathname).toBe(`/bucket/raw/${id}`);
    // A target for EACH kind: the container only knows which applies after probing the file.
    expect(new URL(sent.outputUrls.video).pathname).toBe(`/bucket/out/${id}.mp4`);
    expect(new URL(sent.outputUrls.image).pathname).toBe(`/bucket/out/${id}.webp`);
    expect(new URL(sent.logoUrl).pathname).toBe("/bucket/assets/logo.png");
    expect(sent.text).toBe("ID u");
    expect(sent.limits).toEqual({ maxInputBytes: 500 * 1024 * 1024, maxImageBytes: 25 * 1024 * 1024, maxDurationSec: 120 });
    expect(sent.options).toMatchObject({ video: { maxFps: 30 }, image: { maxEdge: 2048, quality: 80 } });
    expect(h.r2.deleted).toEqual([`raw/${id}`]);
  });

  it("reports a photo result with its kind and no duration", async () => {
    const h = makeEnv();
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise } = runWorkflow(h, () => Response.json(IMAGE_OK));
    const out = await promise;
    expect(out).toEqual({ ok: true, kind: "image", contentType: "image/webp", outputBytes: 77, width: 800, height: 600 });
    expect("durationSec" in out).toBe(false);
  });

  it("keeps the raw upload when KEEP_RAW=true", async () => {
    const h = makeEnv({ KEEP_RAW: "true" });
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise } = runWorkflow(h, () => Response.json(VIDEO_OK));
    await promise;
    expect(h.r2.deleted).toEqual([]);
  });

  it("omits logoUrl when no LOGO_KEY is configured", async () => {
    const h = makeEnv();
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise, calls } = runWorkflow(h, () => Response.json(VIDEO_OK));
    await promise;
    expect(calls[0]!.body.logoUrl).toBeUndefined();
  });

  it("reports a missing upload without calling the encoder", async () => {
    const h = makeEnv();
    const { promise, calls } = runWorkflow(h, () => Response.json({ ok: true }));
    expect(await promise).toMatchObject({ ok: false, code: "upload_missing" });
    expect(calls).toHaveLength(0);
  });

  it("reports an oversized upload", async () => {
    const h = makeEnv({ MAX_UPLOAD_BYTES: "10" });
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise } = runWorkflow(h, () => Response.json({ ok: true }));
    expect(await promise).toMatchObject({ ok: false, code: "input_too_large" });
  });

  it("maps non-retryable encoder failures to a public error", async () => {
    const h = makeEnv();
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise } = runWorkflow(h, () =>
      Response.json({ ok: false, code: "duration_exceeded", message: "internal detail", retryable: false }, { status: 422 }),
    );
    const out = await promise;
    expect(out).toMatchObject({ ok: false, code: "duration_exceeded" });
    expect(JSON.stringify(out)).not.toContain("internal detail");
  });

  it("surfaces retryable encoder failures as a generic encode_failed (after step retries are exhausted)", async () => {
    const h = makeEnv();
    h.r2.objects.set(`raw/${id}`, { size: 1000 });
    const { promise } = runWorkflow(h, () => new Response("boom", { status: 500 }));
    expect(await promise).toMatchObject({ ok: false, code: "encode_failed" });
    expect(h.r2.deleted).toEqual([]); // raw is kept so a failed job can be inspected or retried
  });
});

