import { POSITIONS, PRESETS, type Options, type Position, type Preset } from "./types";

/** The subset of Env that configuration reads. Kept narrow so it is easy to test. */
export type ConfigEnv = Partial<Record<string, string | undefined>>;

export interface AppConfig {
  maxUploadBytes: number;
  maxDurationSec: number;
  presignTtlSec: number;
  defaultText: string;
  logoKey: string | undefined;
  keepRaw: boolean;
  options: Options;
}

export class ConfigError extends Error {}

function num(env: ConfigEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ConfigError(`${key} must be a number between ${min} and ${max} (got "${raw}")`);
  }
  return n;
}

function oneOf<T extends string>(env: ConfigEnv, key: string, allowed: readonly T[], fallback: T): T {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new ConfigError(`${key} must be one of: ${allowed.join(", ")} (got "${raw}")`);
  }
  return raw as T;
}

/** Reads and validates all tunables. Throws ConfigError with a precise message on bad values. */
export function loadConfig(env: ConfigEnv): AppConfig {
  const maxHeightRaw = env.WM_MAX_HEIGHT;
  const maxHeight =
    maxHeightRaw === "0" || maxHeightRaw === "none" ? null : Math.round(num(env, "WM_MAX_HEIGHT", 1080, 144, 4320));

  return {
    maxUploadBytes: Math.round(num(env, "MAX_UPLOAD_BYTES", 500 * 1024 * 1024, 1, 5 * 1024 ** 3)),
    maxDurationSec: num(env, "MAX_DURATION_SEC", 120, 1, 3600),
    presignTtlSec: Math.round(num(env, "PRESIGN_TTL_SEC", 900, 60, 3600)),
    defaultText: env.DEFAULT_TEXT ?? "ID {userId}",
    logoKey: env.LOGO_KEY || undefined,
    keepRaw: env.KEEP_RAW === "true",
    options: {
      maxHeight,
      crf: Math.round(num(env, "WM_CRF", 23, 16, 35)),
      preset: oneOf<Preset>(env, "WM_PRESET", PRESETS, "veryfast"),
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
