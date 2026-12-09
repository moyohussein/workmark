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

export function parseOptions(v: unknown): Options {
  if (!isObj(v)) throw badRequest("options must be an object");
  const logo = v.logo;
  const text = v.text;
  if (!isObj(logo)) throw badRequest("options.logo must be an object");
  if (!isObj(text)) throw badRequest("options.text must be an object");

  let maxHeight: number | null = null;
  if (v.maxHeight !== null && v.maxHeight !== undefined) {
    maxHeight = Math.round(num(v.maxHeight, "options.maxHeight", 144, 4320));
  }
  const preset = v.preset;
  if (typeof preset !== "string" || !(PRESETS as readonly string[]).includes(preset)) {
    throw badRequest(`options.preset must be one of: ${PRESETS.join(", ")}`);
  }
  return {
    maxHeight,
    crf: Math.round(num(v.crf, "options.crf", 16, 35)),
    preset: preset as Preset,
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
  const outputUrl = assertAllowedUrl(body.outputUrl, "outputUrl");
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
    outputUrl,
    logoUrl,
    text,
    options: parseOptions(body.options),
    limits: {
      maxInputBytes: Math.round(num(limits.maxInputBytes, "limits.maxInputBytes", 1, 10 * 1024 ** 3)),
      maxDurationSec: num(limits.maxDurationSec, "limits.maxDurationSec", 1, 3600),
    },
  };
}
