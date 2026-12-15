import { getContainer } from "@cloudflare/containers";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { loadConfig } from "./config";
import type { Env } from "./env";
import { inputKey, outputKey } from "./keys";
import { presign } from "./presign";
import type { MediaKind, WorkflowParams, WorkflowResult } from "./types";

/** Error codes that are safe and useful to show to API clients. */
const PUBLIC_ERRORS: Record<string, string> = {
  upload_missing: "The video was not found. Upload it before calling complete.",
  input_too_large: "The video is larger than the allowed size.",
  duration_exceeded: "The video is longer than the allowed duration.",
  invalid_media: "The file is not a supported video.",
  bad_request: "The job configuration was rejected.",
  download_failed: "The video could not be read from storage.",
  encode_failed: "Encoding failed. Try again later.",
  upload_failed: "The result could not be saved. Try again later.",
};

function toPublicError(e: unknown): { code: string; message: string } {
  const text = e instanceof Error ? e.message : String(e);
  // Longest codes first so "input_too_large" is not shadowed by a shorter substring.
  const code = Object.keys(PUBLIC_ERRORS).sort((a, b) => b.length - a.length).find((c) => text.includes(c));
  return code ? { code, message: PUBLIC_ERRORS[code]! } : { code: "encode_failed", message: PUBLIC_ERRORS.encode_failed! };
}

interface EncoderOk {
  ok: true;
  kind: MediaKind;
  contentType: string;
  width: number;
  height: number;
  durationSec?: number;
  outputBytes: number;
}
interface EncoderFail {
  ok: false;
  code: string;
  retryable?: boolean;
}

export class WatermarkWorkflow extends WorkflowEntrypoint<Env, WorkflowParams> {
  async run(event: Readonly<WorkflowEvent<WorkflowParams>>, step: WorkflowStep): Promise<WorkflowResult> {
    const { jobId, text } = event.payload;
    const cfg = loadConfig(this.env as unknown as Record<string, string | undefined>);
    const inKey = inputKey(jobId);

    try {
      await step.do("validate-upload", async () => {
        const head = await this.env.VIDEOS.head(inKey);
        if (!head) throw new NonRetryableError("upload_missing");
        if (head.size > cfg.maxUploadBytes) throw new NonRetryableError("input_too_large");
        return { size: head.size };
      });

      const encoded = await step.do(
        "encode",
        { retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "15 minutes" },
        async () => {
          // Presign inside the step so every retry gets fresh URLs.
          const ttl = 3600;
          // The kind of file is only known after the container probes it, so offer a target for each.
          const [inputUrl, videoUrl, imageUrl, logoUrl] = await Promise.all([
            presign(this.env, "GET", inKey, ttl),
            presign(this.env, "PUT", outputKey(jobId, "video"), ttl),
            presign(this.env, "PUT", outputKey(jobId, "image"), ttl),
            cfg.logoKey ? presign(this.env, "GET", cfg.logoKey, ttl) : Promise.resolve(undefined),
          ]);

          const res = await getContainer(this.env.ENCODER, jobId).fetch("http://encoder/watermark", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              inputUrl,
              outputUrls: { video: videoUrl, image: imageUrl },
              logoUrl,
              text: text || undefined,
              options: cfg.options,
              limits: {
                maxInputBytes: cfg.maxUploadBytes,
                maxImageBytes: cfg.maxImageBytes,
                maxDurationSec: cfg.maxDurationSec,
              },
            }),
          });
          const body = (await res.json().catch(() => null)) as EncoderOk | EncoderFail | null;

          if (res.ok && body?.ok) return body;
          // Problems with the input itself cannot be fixed by retrying.
          if (body && !body.ok && body.retryable === false) throw new NonRetryableError(body.code);
          // 5xx / busy / unknown: let the step retry with backoff.
          throw new Error(`encoder returned ${res.status}${body && !body.ok ? ` (${body.code})` : ""}`);
        },
      );

      if (!cfg.keepRaw) {
        await step.do("cleanup-raw", async () => {
          await this.env.VIDEOS.delete(inKey);
        });
      }

      return {
        ok: true,
        kind: encoded.kind,
        contentType: encoded.contentType,
        outputBytes: encoded.outputBytes,
        width: encoded.width,
        height: encoded.height,
        ...(encoded.durationSec !== undefined ? { durationSec: encoded.durationSec } : {}),
      };
    } catch (e) {
      // Return (rather than throw) so the instance completes with a structured, sanitized failure.
      return { ok: false, ...toPublicError(e) };
    }
  }
}
