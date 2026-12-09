import { spawn } from "node:child_process";
import { config } from "./config.js";
import { permanent } from "./errors.js";
import type { VideoInfo } from "./types.js";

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
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
}

/**
 * Reads dimensions (after display rotation), duration and audio presence. Throws a permanent error for unusable media.
 * Pass requireDuration:false for still images (PNG/JPEG have no duration).
 */
export async function probe(path: string, opts: { requireDuration?: boolean } = {}): Promise<VideoInfo> {
  const requireDuration = opts.requireDuration ?? true;
  const r = await run(config.ffprobePath, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], 30_000);
  if (r.code !== 0) throw permanent("invalid_media", "file could not be read as media");

  let parsed: { streams?: FfprobeStream[]; format?: { duration?: string } };
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    throw permanent("invalid_media", "file could not be read as media");
  }
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video" && s.width && s.height);
  if (!video || !video.width || !video.height) throw permanent("invalid_media", "no video stream found");

  const rotation = Math.abs(video.side_data_list?.find((d) => typeof d.rotation === "number")?.rotation ?? Number(video.tags?.rotate ?? 0)) % 180;
  const swap = rotation === 90;
  const duration = Number(parsed.format?.duration);
  if (requireDuration && (!Number.isFinite(duration) || duration <= 0)) {
    throw permanent("invalid_media", "could not determine duration");
  }

  return {
    width: swap ? video.height : video.width,
    height: swap ? video.width : video.height,
    durationSec: Number.isFinite(duration) ? duration : 0,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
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
