import { POSITIONS, PRESETS, type Options, type Position, type Preset } from "./types";

/** The subset of Env that configuration reads. Kept narrow so it is easy to test. */
export type ConfigEnv = Partial<Record<string, string | undefined>>;

export interface AppConfig {
  maxUploadBytes: number;
  maxImageBytes: number;
  maxDurationSec: number;
  presignTtlSec: number;
  defaultText: string;
  logoKey: string | undefined;
  keepRaw: boolean;
  /** Where results are publicly readable (R2 custom domain or public bucket), without a trailing slash. */
  publicBaseUrl: string | undefined;
  options: Options;
}

export class ConfigError extends Error {}

const MIB = 1024 * 1024;
const OFF = new Set(["0", "none", "off", "auto", "false"]);

function num(env: ConfigEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ConfigError(`${key} must be a number between ${min} and ${max} (got "${raw}")`);
  }
  return n;
}

/** Like num, but `fallback` may be null and "0"/"none"/"off"/"auto" mean "no limit / automatic". */
function optNum(env: ConfigEnv, key: string, fallback: number | null, min: number, max: number): number | null {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  if (OFF.has(raw.toLowerCase())) return null;
  return Math.round(num(env, key, 0, min, max));
}

function oneOf<T extends string>(env: ConfigEnv, key: string, allowed: readonly T[], fallback: T): T {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new ConfigError(`${key} must be one of: ${allowed.join(", ")} (got "${raw}")`);
  }
  return raw as T;
}

function publicBaseUrl(env: ConfigEnv): string | undefined {
  const raw = env.PUBLIC_BASE_URL;
  if (!raw) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ConfigError(`PUBLIC_BASE_URL must be a valid URL (got "${raw}")`);
  }
  if (u.protocol !== "https:") throw new ConfigError("PUBLIC_BASE_URL must use https");
  if (u.search || u.hash || u.username || u.password) {
    throw new ConfigError("PUBLIC_BASE_URL must not contain a query, fragment or credentials");
  }
  return u.toString().replace(/\/+$/, "");
}

/** Reads and validates all tunables. Throws ConfigError with a precise message on bad values. */
export function loadConfig(env: ConfigEnv): AppConfig {
  return {
    maxUploadBytes: Math.round(num(env, "MAX_UPLOAD_BYTES", 500 * MIB, 1, 5 * 1024 ** 3)),
    maxImageBytes: Math.round(num(env, "MAX_IMAGE_BYTES", 25 * MIB, 1, 5 * 1024 ** 3)),
    maxDurationSec: num(env, "MAX_DURATION_SEC", 120, 1, 3600),
    presignTtlSec: Math.round(num(env, "PRESIGN_TTL_SEC", 900, 60, 3600)),
    defaultText: env.DEFAULT_TEXT ?? "ID {userId}",
    logoKey: env.LOGO_KEY || undefined,
    keepRaw: env.KEEP_RAW === "true",
    publicBaseUrl: publicBaseUrl(env),
    options: {
      video: {
        maxHeight: optNum(env, "WM_MAX_HEIGHT", 1080, 144, 4320),
        crf: Math.round(num(env, "WM_CRF", 24, 16, 35)),
        preset: oneOf<Preset>(env, "WM_PRESET", PRESETS, "veryfast"),
        maxFps: optNum(env, "WM_MAX_FPS", 30, 10, 120),
        maxBitrateKbps: optNum(env, "WM_VIDEO_MAX_KBPS", null, 100, 50_000),
        maxOutputBytes: optNum(env, "VIDEO_MAX_OUTPUT_BYTES", 40 * MIB, 100_000, 10 * 1024 ** 3),
      },
      image: {
        maxEdge: optNum(env, "WM_IMAGE_MAX_EDGE", 2048, 64, 16383),
        quality: Math.round(num(env, "WM_WEBP_QUALITY", 80, 1, 100)),
      },
      logo: {
        position: oneOf<Position>(env, "WM_LOGO_POSITION", POSITIONS, "bottomRight"),
        opacity: num(env, "WM_LOGO_OPACITY", 0.6, 0.05, 1),
        scale: num(env, "WM_LOGO_SCALE", 0.15, 0.03, 0.5),
      },
      text: {
        position: oneOf<Position>(env, "WM_TEXT_POSITION", POSITIONS, "bottomCenter"),
        opacity: num(env, "WM_TEXT_OPACITY", 0.35, 0.05, 1),
        size: num(env, "WM_TEXT_SIZE", 0.03, 0.01, 0.15),
      },
    },
  };
}
