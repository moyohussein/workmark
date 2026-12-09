export const POSITIONS = [
  "topLeft",
  "topCenter",
  "topRight",
  "centerLeft",
  "center",
  "centerRight",
  "bottomLeft",
  "bottomCenter",
  "bottomRight",
] as const;
export type Position = (typeof POSITIONS)[number];

export const PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"] as const;
export type Preset = (typeof PRESETS)[number];

export interface LogoOptions {
  position: Position;
  /** 0.05 – 1 */
  opacity: number;
  /** Logo width as a fraction of output video width. 0.03 – 0.5 */
  scale: number;
}

export interface TextOptions {
  position: Position;
  /** 0.05 – 1 */
  opacity: number;
  /** Font size as a fraction of output video height. 0.01 – 0.15 */
  size: number;
}

export interface Options {
  /** Downscale so height <= this value (keeps aspect ratio). null keeps the source size. */
  maxHeight: number | null;
  /** x264 quality, lower is better. 16 – 35 */
  crf: number;
  preset: Preset;
  logo: LogoOptions;
  text: TextOptions;
}

export interface Limits {
  maxInputBytes: number;
  maxDurationSec: number;
}

export interface WatermarkRequest {
  inputUrl: string;
  outputUrl: string;
  logoUrl?: string;
  /** Final text to burn in (already templated by the Worker). */
  text?: string;
  options: Options;
  limits: Limits;
}

export interface VideoInfo {
  width: number;
  height: number;
  durationSec: number;
  hasAudio: boolean;
}
