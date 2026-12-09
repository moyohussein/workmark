import os from "node:os";

/** Runtime configuration, read once from the environment. */
export const config = {
  port: Number(process.env.PORT ?? 8080),
  /**
   * Hosts the service may download from / upload to. A suffix starting with "."
   * matches subdomains; otherwise it must match the host exactly.
   * This is the SSRF guard: the service only ever talks to your R2 endpoint.
   */
  allowedHostSuffixes: (process.env.ALLOWED_HOST_SUFFIXES ?? ".r2.cloudflarestorage.com")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  /** Allow http:// URLs. Only for local development and tests. */
  allowInsecureUrls: process.env.ALLOW_INSECURE_URLS === "1",
  ffmpegPath: process.env.FFMPEG_PATH ?? "ffmpeg",
  ffprobePath: process.env.FFPROBE_PATH ?? "ffprobe",
  fontFile: process.env.FONT_FILE ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  ffmpegTimeoutMs: Number(process.env.FFMPEG_TIMEOUT_MS ?? 600_000),
  /** Reject inputs larger than this many pixels per frame (8K-ish). */
  maxPixels: 8192 * 4320,
  maxLogoBytes: 2 * 1024 * 1024,
  /** Logos above this many pixels are rejected (a tiny PNG can decode to gigabytes). */
  maxLogoPixels: 4096 * 4096,
  /** Whole-download limit, and idle limit for uploads. Stops a stalled transfer holding the container. */
  transferTimeoutMs: Number(process.env.TRANSFER_TIMEOUT_MS ?? 600_000),
  tmpRoot: process.env.TMPDIR_ROOT ?? os.tmpdir(),
};
