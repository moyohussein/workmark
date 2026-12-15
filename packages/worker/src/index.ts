import { apiKeyAuth, type Authenticator, type Principal } from "./auth";
import { ConfigError, loadConfig } from "./config";
import type { Env } from "./env";
import { apiError, json, readJson } from "./http";
import { inputKey, jobKvKey, outputKey, UUID } from "./keys";
import { allowUpload } from "./ratelimit";
import { presign } from "./presign";
import { toJobView } from "./status";
import { renderTemplate } from "./text";
import type { JobRecord, JobView } from "./types";

export { Encoder } from "./encoder";
export { WatermarkWorkflow } from "./workflow";

/** Swap this for your own authenticator. See docs/SECURITY.md. */
const authenticate: Authenticator = apiKeyAuth;

const JOB_TTL_SEC = 7 * 24 * 3600;

async function getRecord(env: Env, id: string, who: Principal): Promise<JobRecord | null> {
  const rec = await env.JOBS.get<JobRecord>(jobKvKey(id), "json");
  // Not found and not-yours look identical so ids cannot be probed.
  return rec && rec.userId === who.userId ? rec : null;
}

const isNotFound = (e: unknown) => e instanceof Error && /not[_ .-]?found/i.test(e.message);

async function viewFor(env: Env, rec: JobRecord): Promise<JobView> {
  let instance;
  try {
    instance = await env.WATERMARK.get(rec.id);
  } catch (e) {
    // "Not found" means /complete has not been called yet. Anything else is a real failure and
    // must not be disguised as a normal state.
    if (isNotFound(e)) return { id: rec.id, status: "awaiting_upload" };
    throw e;
  }
  return toJobView(rec.id, await instance.status());
}

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (req.method === "GET" && path === "/healthz") return json({ ok: true });

  const who = await authenticate(req, env);
  if (!who) return apiError(401, "unauthorized", "Missing or invalid credentials.");

  const cfg = loadConfig(env as unknown as Record<string, string | undefined>);

  // POST /v1/uploads  -> create a job and a presigned upload URL
  if (req.method === "POST" && path === "/v1/uploads") {
    if (!await allowUpload(env.UPLOAD_RATE_LIMITER, who.userId)) {
      return json(
        { error: { code: "rate_limit_exceeded", message: "Too many upload requests. Retry after 60 s." } },
        429,
        { "Retry-After": "60" },
      );
    }

    const body = await readJson(req);
    if (body.text !== undefined && typeof body.text !== "string") {
      return apiError(400, "invalid_text", "text must be a string.");
    }
    const id = crypto.randomUUID();
    const template = (body.text as string | undefined) ?? cfg.defaultText;
    const text = renderTemplate(template, { userId: who.userId, jobId: id });
    if (!text && !cfg.logoKey) {
      return apiError(400, "nothing_to_render", "Provide text, or configure LOGO_KEY, so there is something to render.");
    }

    const record: JobRecord = { id, userId: who.userId, text, createdAt: new Date().toISOString() };
    await env.JOBS.put(jobKvKey(id), JSON.stringify(record), { expirationTtl: JOB_TTL_SEC });
    const uploadUrl = await presign(env, "PUT", inputKey(id), cfg.presignTtlSec);
    return json(
      { id, upload: { method: "PUT", url: uploadUrl, expiresInSec: cfg.presignTtlSec, maxBytes: cfg.maxUploadBytes } },
      201,
    );
  }

  const m = /^\/v1\/jobs\/([^/]+)(?:\/(complete|download))?$/.exec(path);
  if (m) {
    const [, id, action] = m;
    if (!id || !UUID.test(id)) return apiError(404, "not_found", "Job not found.");
    const rec = await getRecord(env, id, who);
    if (!rec) return apiError(404, "not_found", "Job not found.");

    // GET /v1/jobs/:id
    if (req.method === "GET" && !action) return json(await viewFor(env, rec));

    // POST /v1/jobs/:id/complete -> verify upload, start the workflow (idempotent)
    if (req.method === "POST" && action === "complete") {
      if (!await allowUpload(env.COMPLETE_RATE_LIMITER, who.userId)) {
        return json(
          { error: { code: "rate_limit_exceeded", message: "Too many encode requests. Retry after 60 s." } },
          429,
          { "Retry-After": "60" },
        );
      }

      const head = await env.VIDEOS.head(inputKey(id));
      if (!head) return apiError(409, "upload_missing", "No uploaded file found. PUT the video to the upload URL first.");
      if (head.size > cfg.maxUploadBytes) {
        await env.VIDEOS.delete(inputKey(id));
        return apiError(413, "input_too_large", `Video exceeds ${cfg.maxUploadBytes} bytes.`);
      }
      try {
        await env.WATERMARK.create({ id, params: { jobId: id, userId: rec.userId, text: rec.text } });
      } catch (e) {
        // A duplicate call is fine (the instance already exists). Any other failure means the job
        // did NOT start, so surface it instead of answering 202.
        const exists = await env.WATERMARK.get(id).then(() => true, () => false);
        if (!exists) throw e;
      }
      return json(await viewFor(env, rec), 202);
    }

    // GET /v1/jobs/:id/download -> short-lived presigned URL
    if (req.method === "GET" && action === "download") {
      const view = await viewFor(env, rec);
      if (view.status !== "done" || !view.result) return apiError(409, "not_ready", `Job is ${view.status}.`);
      const { kind, contentType } = view.result;
      const key = outputKey(id, kind);
      return json({
        id,
        kind,
        contentType,
        url: await presign(env, "GET", key, cfg.presignTtlSec),
        expiresInSec: cfg.presignTtlSec,
        // Permanent address for embedding on a web page (only when PUBLIC_BASE_URL is configured).
        ...(cfg.publicBaseUrl ? { publicUrl: `${cfg.publicBaseUrl}/${key}` } : {}),
      });
    }
  }

  return apiError(404, "not_found", "Route not found.");
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await handle(req, env);
    } catch (e) {
      if (e instanceof Response) return e; // thrown by readJson
      if (e instanceof ConfigError) {
        console.error("config error:", e.message);
        return apiError(500, "misconfigured", "The service is misconfigured.");
      }
      console.error("unhandled error:", e);
      return apiError(500, "internal_error", "Something went wrong.");
    }
  },
} satisfies ExportedHandler<Env>;
