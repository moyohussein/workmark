import type { Options, Position, VideoInfo } from "./types.js";

export interface Dims {
  w: number;
  h: number;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Size of the encoded video: downscaled to maxHeight if taller, always even-sized (required by yuv420p). */
export function outputDims(info: Pick<VideoInfo, "width" | "height">, maxHeight: number | null): Dims {
  if (maxHeight && info.height > maxHeight) {
    const h = even(maxHeight);
    return { w: even((info.width * h) / info.height), h };
  }
  return { w: even(info.width), h: even(info.height) };
}

/** The first filter in the graph: downscale (keeping aspect) or just force even dimensions. */
export function scaleFilter(info: Pick<VideoInfo, "width" | "height">, maxHeight: number | null): string {
  if (maxHeight && info.height > maxHeight) return `scale=-2:${even(maxHeight)}`;
  return "scale=trunc(iw/2)*2:trunc(ih/2)*2";
}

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

export interface GraphInput {
  info: Pick<VideoInfo, "width" | "height">;
  options: Options;
  hasLogo: boolean;
  /** Path to a UTF-8 text file holding the watermark text. */
  textFile?: string;
  fontFile: string;
}

/**
 * Builds the -filter_complex graph. Input 0 is the video, input 1 (if hasLogo) is the logo.
 * The final video stream is always labelled [vout].
 */
export function buildFilterGraph(g: GraphInput): string {
  if (!g.hasLogo && !g.textFile) throw new Error("nothing to render: need a logo, text, or both");
  const { w, h } = outputDims(g.info, g.options.maxHeight);
  const pad = Math.max(8, Math.round(Math.min(w, h) * 0.03));

  const stages: { filter: (inLabel: string, outLabel: string) => string }[] = [];
  const first = `[0:v]${scaleFilter(g.info, g.options.maxHeight)}`;

  const pre: string[] = [];
  if (g.hasLogo) {
    const lw = even(w * g.options.logo.scale);
    const op = g.options.logo.opacity.toFixed(2);
    pre.push(`[1:v]scale=${lw}:-1,format=rgba,colorchannelmixer=aa=${op}[logo]`);
    const { x, y } = overlayXY(g.options.logo.position, pad);
    stages.push({ filter: (i, o) => `[${i}][logo]overlay=${x}:${y}:format=auto[${o}]` });
  }
  if (g.textFile) {
    const fs = Math.max(12, Math.round(h * g.options.text.size));
    const op = g.options.text.opacity.toFixed(2);
    const { x, y } = textXY(g.options.text.position, pad);
    // expansion=none: never interpret %{...} sequences (which can read metadata/time/etc).
    stages.push({
      filter: (i, o) =>
        `[${i}]drawtext=fontfile=${g.fontFile}:textfile=${g.textFile}:expansion=none` +
        `:fontcolor=white@${op}:fontsize=${fs}:x=${x}:y=${y}` +
        `:shadowcolor=black@${(g.options.text.opacity / 2).toFixed(2)}:shadowx=1:shadowy=1[${o}]`,
    });
  }

  const parts: string[] = [];
  let cur = "base";
  parts.push(`${first}[${cur}]`);
  parts.push(...pre);
  stages.forEach((s, idx) => {
    const out = idx === stages.length - 1 ? "vout" : `v${idx + 1}`;
    parts.push(s.filter(cur, out));
    cur = out;
  });
  return parts.join(";");
}

export interface ArgsInput {
  inputPath: string;
  logoPath?: string;
  outputPath: string;
  filterGraph: string;
  options: Pick<Options, "crf" | "preset">;
}

/** Full ffmpeg argv. Always passed to spawn() as an array, never through a shell. */
export function buildFfmpegArgs(a: ArgsInput): string[] {
  const args = ["-y", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", a.inputPath];
  if (a.logoPath) args.push("-i", a.logoPath);
  args.push(
    "-filter_complex", a.filterGraph,
    "-map", "[vout]",
    "-map", "0:a:0?",
    "-map_metadata", "-1",
    "-c:v", "libx264",
    "-preset", a.options.preset,
    "-crf", String(a.options.crf),
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "128k",
    "-movflags", "+faststart",
    "-max_muxing_queue_size", "1024",
    a.outputPath,
  );
  return args;
}
