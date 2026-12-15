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

/** What the input turned out to be. Decided by probing the file, never by its name or a client hint. */
export type MediaKind = "video" | "image";

export interface LogoOptions {
  position: Position;
  /** 0.05 – 1 */
  opacity: number;
  /** Logo width as a fraction of output width. 0.03 – 0.5 */
  scale: number;
}

export interface TextOptions {
  position: Position;
  /** 0.05 – 1 */
  opacity: number;
  /** Font size as a fraction of output height. 0.01 – 0.15 */
  size: number;
}

export interface VideoOptions {
  /** Downscale so height <= this (keeps aspect). null keeps the source size. */
  maxHeight: number | null;
  /** x264 quality, lower is better. 16 – 35 */
  crf: number;
  preset: Preset;
  /** Cap the frame rate (60 fps phone video is halved at 30). null keeps the source rate. */
  maxFps: number | null;
  /** Peak video bitrate in kbit/s. null = automatic, from the output height. */
  maxBitrateKbps: number | null;
  /** Approximate size budget for the whole file. Lowers the bitrate for long videos. null = no budget. */
  maxOutputBytes: number | null;
}

export interface ImageOptions {
  /** Downscale so the longest edge is <= this. null keeps the source size (WebP's 16383 px limit still applies). */
  maxEdge: number | null;
  /** WebP quality, 1 – 100. */
  quality: number;
}

export interface Options {
  video: VideoOptions;
  image: ImageOptions;
  logo: LogoOptions;
  text: TextOptions;
}

export interface Limits {
  /** Largest file the container will download at all (this is the video limit). */
  maxInputBytes: number;
  /** Tighter limit applied once the input is known to be a photo. */
  maxImageBytes: number;
  maxDurationSec: number;
}

export interface WatermarkRequest {
  inputUrl: string;
  /** One presigned PUT per possible result; the encoder uses the one that matches the input. */
  outputUrls: { video: string; image: string };
  logoUrl?: string;
  /** Final text to burn in (already templated by the Worker). */
  text?: string;
  options: Options;
  limits: Limits;
}

export interface MediaInfo {
  kind: MediaKind;
  /** Displayed size: video rotation and photo EXIF orientation are already applied. */
  width: number;
  height: number;
  /** 0 for photos. */
  durationSec: number;
  hasAudio: boolean;
  fps: number | null;
  /** EXIF orientation 1–8 (photos only; 1 otherwise). */
  orientation: number;
}
