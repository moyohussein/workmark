import type { ImageOptions, MediaInfo, Options, Position, VideoOptions } from "./types.js";

export interface Dims {
  w: number;
  h: number;
}
type Size = Pick<MediaInfo, "width" | "height">;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** WebP cannot encode an edge longer than this. */
export const WEBP_MAX_EDGE = 16383;

/* ------------------------------------------------------------------ sizing */

/** Encoded video size: downscaled to maxHeight if taller; always even (required by yuv420p). */
export function outputDims(info: Size, maxHeight: number | null): Dims {
  if (maxHeight && info.height > maxHeight) {
    const h = even(maxHeight);
    return { w: even((info.width * h) / info.height), h };
  }
  return { w: even(info.width), h: even(info.height) };
}

/** First video filter: downscale (keeping aspect) or just force even dimensions. */
export function videoScaleFilter(info: Size, maxHeight: number | null): string {
  if (maxHeight && info.height > maxHeight) return `scale=-2:${even(maxHeight)}`;
  return "scale=trunc(iw/2)*2:trunc(ih/2)*2";
}

/** Photo size: longest edge capped at maxEdge (never upscaled, never above WebP's limit). */
export function fitEdge(info: Size, maxEdge: number | null): Dims {
  const cap = Math.min(maxEdge ?? WEBP_MAX_EDGE, WEBP_MAX_EDGE);
  const longest = Math.max(info.width, info.height);
  if (longest <= cap) return { w: info.width, h: info.height };
  const k = cap / longest;
  return { w: Math.max(1, Math.round(info.width * k)), h: Math.max(1, Math.round(info.height * k)) };
}

export const imageScaleFilter = (d: Dims) => `scale=${d.w}:${d.h}:flags=lanczos`;

/**
 * Filters that turn a pixel array into its displayed orientation (EXIF values 1–8).
 * Verified against Pillow's exif_transpose for every value (see test/e2e.test.ts).
 */
export function orientationFilters(o: number): string[] {
  switch (o) {
    case 2: return ["hflip"];
    case 3: return ["hflip", "vflip"];
    case 4: return ["vflip"];
    case 5: return ["transpose=0"];
    case 6: return ["transpose=1"];
    case 7: return ["transpose=3"];
    case 8: return ["transpose=2"];
    default: return [];
  }
}

/* ------------------------------------------------------------ video budget */

/** Peak bitrate (kbit/s) a browser can comfortably stream at each output height. */
const BITRATE_CAPS: [maxHeight: number, kbps: number][] = [
  [360, 600],
  [480, 1000],
  [720, 2500],
  [1080, 4500],
  [1440, 8000],
  [Infinity, 14000],
];
/** Below this the picture is not worth watching; the size budget stops lowering the bitrate here. */
export const MIN_VIDEO_KBPS = 250;
const AUDIO_KBPS = 128;
/** Share of the byte budget we aim for; the rest absorbs container overhead and rate-control slack. */
const BUDGET_SAFETY = 0.92;
/**
 * VBV buffer size, in seconds of peak bitrate (-bufsize = maxrate x this). Rate control may spend the
 * buffer on top of the steady rate, so a clip can reach (maxrate x (duration + this)) bits, not just
 * maxrate x duration. The size budget below accounts for it; it matters for short clips.
 */
export const VBV_SECONDS = 2;

export const capForHeight = (h: number) => BITRATE_CAPS.find(([max]) => h <= max)![1];

/**
 * Peak video bitrate: the automatic cap for the output height (or the override), lowered when needed so
 * the whole file lands near maxOutputBytes. Rate control is approximate, not a hard guarantee.
 */
export function videoMaxrateKbps(a: {
  outHeight: number;
  durationSec: number;
  hasAudio: boolean;
  maxBitrateKbps: number | null;
  maxOutputBytes: number | null;
}): number {
  const cap = a.maxBitrateKbps ?? capForHeight(a.outHeight);
  if (!a.maxOutputBytes || a.durationSec <= 0) return cap;
  // video bits <= maxrate x (duration + VBV_SECONDS); audio adds a steady AUDIO_KBPS x duration.
  const budgetKbit = (a.maxOutputBytes * BUDGET_SAFETY * 8) / 1000;
  const audioKbit = a.hasAudio ? AUDIO_KBPS * a.durationSec : 0;
  const budget = Math.floor((budgetKbit - audioKbit) / (a.durationSec + VBV_SECONDS));
  return Math.max(MIN_VIDEO_KBPS, Math.min(cap, budget));
}

/* ------------------------------------------------------------- positioning */

function split(pos: Position): { h: "left" | "center" | "right"; v: "top" | "middle" | "bottom" } {
  const v = pos.startsWith("top") ? "top" : pos.startsWith("bottom") ? "bottom" : "middle";
  const h = pos.endsWith("Left") ? "left" : pos.endsWith("Right") ? "right" : "center";
  return { h, v };
}

/** Overlay x:y expressions (W/H = video, w/h = logo). */
export function overlayXY(pos: Position, pad: number): { x: string; y: string } {
  const { h, v } = split(pos);
  return {
    x: h === "left" ? `${pad}` : h === "right" ? `W-w-${pad}` : "(W-w)/2",
    y: v === "top" ? `${pad}` : v === "bottom" ? `H-h-${pad}` : "(H-h)/2",
  };
}

/** drawtext x:y expressions (w/h = video). */
export function textXY(pos: Position, pad: number): { x: string; y: string } {
  const { h, v } = split(pos);
  return {
    x: h === "left" ? `${pad}` : h === "right" ? `w-text_w-${pad}` : "(w-text_w)/2",
    y: v === "top" ? `${pad}` : v === "bottom" ? `h-text_h-${pad}` : "(h-text_h)/2",
  };
}

/* ------------------------------------------------------------ filter graph */

export interface GraphInput {
  /** Final output size; logo and font sizes are computed from it. */
  dims: Dims;
  /** Filters applied before the scale (frame-rate cap, photo orientation). */
  pre: string[];
  scale: string;
  options: Pick<Options, "logo" | "text">;
  hasLogo: boolean;
  /** Path to a UTF-8 text file holding the watermark text. */
  textFile?: string;
  fontFile: string;
}

/**
 * Builds -filter_complex. Input 0 is the media, input 1 (if hasLogo) is the logo.
 * The final stream is always labelled [vout].
 */
export function buildFilterGraph(g: GraphInput): string {
  if (!g.hasLogo && !g.textFile) throw new Error("nothing to render: need a logo, text, or both");
  const { w, h } = g.dims;
  const pad = Math.max(8, Math.round(Math.min(w, h) * 0.03));

  const stages: ((inLabel: string, outLabel: string) => string)[] = [];
  const pre: string[] = [];
  if (g.hasLogo) {
    const lw = even(w * g.options.logo.scale);
    const op = g.options.logo.opacity.toFixed(2);
    pre.push(`[1:v]scale=${lw}:-1,format=rgba,colorchannelmixer=aa=${op}[logo]`);
    const { x, y } = overlayXY(g.options.logo.position, pad);
    stages.push((i, o) => `[${i}][logo]overlay=${x}:${y}:format=auto[${o}]`);
  }
  if (g.textFile) {
    const fs = Math.max(12, Math.round(h * g.options.text.size));
    const op = g.options.text.opacity.toFixed(2);
    const { x, y } = textXY(g.options.text.position, pad);
    // expansion=none: never interpret %{...} sequences (which can read metadata/time/etc).
    stages.push(
      (i, o) =>
        `[${i}]drawtext=fontfile=${g.fontFile}:textfile=${g.textFile}:expansion=none` +
        `:fontcolor=white@${op}:fontsize=${fs}:x=${x}:y=${y}` +
        `:shadowcolor=black@${(g.options.text.opacity / 2).toFixed(2)}:shadowx=1:shadowy=1[${o}]`,
    );
  }

  const parts: string[] = [`[0:v]${[...g.pre, g.scale].join(",")}[base]`, ...pre];
  let cur = "base";
  stages.forEach((stage, idx) => {
    const out = idx === stages.length - 1 ? "vout" : `v${idx + 1}`;
    parts.push(stage(cur, out));
    cur = out;
  });
  return parts.join(";");
}

/* -------------------------------------------------------------------- argv */

interface CommonArgs {
  inputPath: string;
  logoPath?: string;
  outputPath: string;
  filterGraph: string;
}

/** `-noautorotate` is an input option: it must precede the `-i` it applies to. */
function inputs(a: CommonArgs, autorotate: boolean): string[] {
  const args = ["-y", "-hide_banner", "-nostdin", "-loglevel", "error"];
  if (!autorotate) args.push("-noautorotate");
  args.push("-i", a.inputPath);
  // Logos are never rotated: their EXIF (if any) is ignored on every ffmpeg version.
  if (a.logoPath) args.push("-noautorotate", "-i", a.logoPath);
  return args;
}

/** GOP length: a keyframe about every 2 seconds, so seeking in a browser is quick. */
export function gopFor(sourceFps: number | null, maxFps: number | null): number {
  const fps = Math.min(sourceFps ?? 30, maxFps ?? Infinity);
  return Math.max(24, Math.min(240, Math.round(fps * 2)));
}

export interface VideoArgsInput extends CommonArgs {
  video: Pick<VideoOptions, "crf" | "preset">;
  maxrateKbps: number;
  gop: number;
}

/**
 * Web-friendly H.264: High profile, yuv420p, AAC-LC stereo, moov atom first (+faststart) so playback
 * starts before the file finishes downloading, and a peak-bitrate cap (VBV) so no scene can exceed what
 * a browser can stream. Plays in every current browser.
 * Video keeps ffmpeg's default autorotate (display-matrix rotation); this is tested.
 */
export function buildVideoArgs(a: VideoArgsInput): string[] {
  return [
    ...inputs(a, true),
    "-filter_complex", a.filterGraph,
    "-map", "[vout]",
    "-map", "0:a:0?",
    "-map_metadata", "-1",
    "-c:v", "libx264",
    "-profile:v", "high",
    "-preset", a.video.preset,
    "-crf", String(a.video.crf),
    "-maxrate", `${a.maxrateKbps}k`,
    "-bufsize", `${a.maxrateKbps * VBV_SECONDS}k`,
    "-g", String(a.gop),
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", `${AUDIO_KBPS}k`,
    "-ac", "2",
    "-movflags", "+faststart",
    "-max_muxing_queue_size", "1024",
    a.outputPath,
  ];
}

export interface ImageArgsInput extends CommonArgs {
  image: Pick<ImageOptions, "quality">;
}

/** Lossy WebP, one frame, metadata stripped. Orientation is applied in the filter graph, not by ffmpeg. */
export function buildImageArgs(a: ImageArgsInput): string[] {
  return [
    ...inputs(a, false),
    "-filter_complex", a.filterGraph,
    "-map", "[vout]",
    "-frames:v", "1",
    "-map_metadata", "-1",
    "-c:v", "libwebp",
    "-quality", String(a.image.quality),
    "-compression_level", "4",
    "-f", "webp",
    a.outputPath,
  ];
}
