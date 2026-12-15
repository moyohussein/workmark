import { config } from "./config.js";
import { badRequest } from "./errors.js";
import { POSITIONS, PRESETS, type Options, type Position, type Preset, type WatermarkRequest } from "./types.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function num(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw badRequest(`${name} must be a number between ${min} and ${max}`);
  }
  return v;
}

function position(v: unknown, name: string): Position {
  if (typeof v !== "string" || !(POSITIONS as readonly string[]).includes(v)) {
    throw badRequest(`${name} must be one of: ${POSITIONS.join(", ")}`);
  }
  return v as Position;
}

/** Throws unless the URL is https (or http when explicitly allowed) and on an allowed host. */
export function assertAllowedUrl(raw: unknown, name: string): string {
  if (typeof raw !== "string" || raw.length > 4096) throw badRequest(`${name} must be a URL string`);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw badRequest(`${name} is not a valid URL`);
  }
  const okProto = u.protocol === "https:" || (config.allowInsecureUrls && u.protocol === "http:");
  if (!okProto) throw badRequest(`${name} must use https`);
  if (u.username || u.password) throw badRequest(`${name} must not contain credentials`);
  const host = u.hostname.toLowerCase();
  const allowed = config.allowedHostSuffixes.some((s) =>
    s.startsWith(".") ? host.endsWith(s) : host === s,
  );
  if (!allowed) throw badRequest(`${name} host is not allowed`);
  return u.toString();
}

/**
 * Removes control/format characters and collapses whitespace so the string is safe to
 * write to a drawtext textfile. Returns "" if nothing printable remains.
 */
export function sanitizeText(input: string, maxLen = 80): string {
  return input
    .replace(/[\p{C}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function nullableNum(v: unknown, name: string, min: number, max: number): number | null {
  if (v === null || v === undefined) return null;
  return num(v, name, min, max);
}

export function parseOptions(v: unknown): Options {
  if (!isObj(v)) throw badRequest("options must be an object");
  const { video, image, logo, text } = v;
  if (!isObj(video)) throw badRequest("options.video must be an object");
  if (!isObj(image)) throw badRequest("options.image must be an object");
  if (!isObj(logo)) throw badRequest("options.logo must be an object");
  if (!isObj(text)) throw badRequest("options.text must be an object");

  const preset = video.preset;
  if (typeof preset !== "string" || !(PRESETS as readonly string[]).includes(preset)) {
    throw badRequest(`options.video.preset must be one of: ${PRESETS.join(", ")}`);
  }
  const round = (n: number | null) => (n === null ? null : Math.round(n));
  return {
    video: {
      maxHeight: round(nullableNum(video.maxHeight, "options.video.maxHeight", 144, 4320)),
      crf: Math.round(num(video.crf, "options.video.crf", 16, 35)),
      preset: preset as Preset,
      maxFps: round(nullableNum(video.maxFps, "options.video.maxFps", 10, 120)),
      maxBitrateKbps: round(nullableNum(video.maxBitrateKbps, "options.video.maxBitrateKbps", 100, 50_000)),
      maxOutputBytes: round(nullableNum(video.maxOutputBytes, "options.video.maxOutputBytes", 100_000, 10 * 1024 ** 3)),
    },
    image: {
      // 16383 is WebP's hard dimension limit.
      maxEdge: round(nullableNum(image.maxEdge, "options.image.maxEdge", 64, 16383)),
      quality: Math.round(num(image.quality, "options.image.quality", 1, 100)),
    },
    logo: {
      position: position(logo.position, "options.logo.position"),
      opacity: num(logo.opacity, "options.logo.opacity", 0.05, 1),
      scale: num(logo.scale, "options.logo.scale", 0.03, 0.5),
    },
    text: {
      position: position(text.position, "options.text.position"),
      opacity: num(text.opacity, "options.text.opacity", 0.05, 1),
      size: num(text.size, "options.text.size", 0.01, 0.15),
    },
  };
}

export function parseRequest(body: unknown): WatermarkRequest {
  if (!isObj(body)) throw badRequest("body must be a JSON object");
  const inputUrl = assertAllowedUrl(body.inputUrl, "inputUrl");
  const out = body.outputUrls;
  if (!isObj(out)) throw badRequest("outputUrls must be an object with video and image URLs");
  const outputUrls = {
    video: assertAllowedUrl(out.video, "outputUrls.video"),
    image: assertAllowedUrl(out.image, "outputUrls.image"),
  };
  const logoUrl = body.logoUrl == null ? undefined : assertAllowedUrl(body.logoUrl, "logoUrl");

  let text: string | undefined;
  if (body.text != null) {
    if (typeof body.text !== "string") throw badRequest("text must be a string");
    text = sanitizeText(body.text) || undefined;
  }
  if (!logoUrl && !text) throw badRequest("provide a logoUrl, text, or both");

  const limits = body.limits;
  if (!isObj(limits)) throw badRequest("limits must be an object");
  return {
    inputUrl,
    outputUrls,
    logoUrl,
    text,
    options: parseOptions(body.options),
    limits: {
      maxInputBytes: Math.round(num(limits.maxInputBytes, "limits.maxInputBytes", 1, 10 * 1024 ** 3)),
      maxImageBytes: Math.round(num(limits.maxImageBytes, "limits.maxImageBytes", 1, 10 * 1024 ** 3)),
      maxDurationSec: num(limits.maxDurationSec, "limits.maxDurationSec", 1, 3600),
    },
  };
}
