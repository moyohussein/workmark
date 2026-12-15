import { spawn } from "node:child_process";
import { config } from "./config.js";
import { permanent } from "./errors.js";
import { readJpegOrientation } from "./exif.js";
import type { MediaInfo } from "./types.js";

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

interface FfprobeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
}

/** "30000/1001" -> 29.97; "0/0" or garbage -> null. */
export function parseFrameRate(v: string | undefined): number | null {
  if (!v) return null;
  const [n, d] = v.split("/").map(Number);
  if (!n || !d || !Number.isFinite(n) || !Number.isFinite(d)) return null;
  const fps = n / d;
  return fps > 0 && fps < 1000 ? fps : null;
}

/**
 * ffprobe reports photos as "image2" (JPEG) or "<codec>_pipe" (PNG, WebP, BMP, TIFF...). Videos,
 * including animated GIF, are anything else. SVG is refused outright: this ffmpeg can render it, and SVG
 * documents may reference other files.
 */
export function classifyFormat(formatName: string): "image" | "video" | "rejected" {
  const names = formatName.split(",").map((n) => n.trim());
  if (names.some((n) => n === "svg" || n === "svg_pipe")) return "rejected";
  if (names.some((n) => n === "image2" || n === "image2pipe" || n.endsWith("_pipe"))) return "image";
  return "video";
}

/**
 * Reads kind, displayed dimensions (rotation / EXIF orientation applied), duration, frame rate and audio.
 * Throws a permanent error for unusable media. Pass requireDuration:false when you already know the
 * file is a still (the logo).
 */
export async function probe(path: string, opts: { requireDuration?: boolean } = {}): Promise<MediaInfo> {
  const requireDuration = opts.requireDuration ?? true;
  const r = await run(config.ffprobePath, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], 30_000);
  if (r.code !== 0) throw permanent("invalid_media", "file could not be read as media");

  let parsed: { streams?: FfprobeStream[]; format?: { duration?: string; format_name?: string } };
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    throw permanent("invalid_media", "file could not be read as media");
  }
  const kind = classifyFormat(parsed.format?.format_name ?? "");
  if (kind === "rejected") throw permanent("invalid_media", "SVG is not supported");

  const streams = parsed.streams ?? [];
  // Cover art in an audio file is a "video" stream flagged attached_pic; it is not a video.
  const video = streams.find((s) => s.codec_type === "video" && s.width && s.height && !s.disposition?.attached_pic);
  if (!video || !video.width || !video.height) throw permanent("invalid_media", "no video or image stream found");

  let width = video.width;
  let height = video.height;
  let orientation = 1;
  if (kind === "image") {
    orientation = await readJpegOrientation(path);
    if (orientation >= 5) [width, height] = [height, width];
    return { kind, width, height, durationSec: 0, hasAudio: false, fps: null, orientation };
  }

  const rotation = Math.abs(video.side_data_list?.find((d) => typeof d.rotation === "number")?.rotation ?? Number(video.tags?.rotate ?? 0)) % 180;
  if (rotation === 90) [width, height] = [height, width];
  const duration = Number(parsed.format?.duration);
  if (requireDuration && (!Number.isFinite(duration) || duration <= 0)) {
    throw permanent("invalid_media", "could not determine duration");
  }
  return {
    kind,
    width,
    height,
    durationSec: Number.isFinite(duration) ? duration : 0,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    fps: parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate),
    orientation,
  };
}

/** Runs ffmpeg, rejecting on non-zero exit or timeout. Returns the tail of stderr on failure via the error message. */
export async function runFfmpeg(args: string[]): Promise<void> {
  const r = await run(config.ffmpegPath, args, config.ffmpegTimeoutMs);
  if (r.code !== 0) {
    console.error("ffmpeg failed", { code: r.code, stderr: r.stderr.slice(-1500) });
    throw new Error(`ffmpeg exited with code ${r.code}`);
  }
}
