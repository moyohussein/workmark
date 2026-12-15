// Mirrors packages/encoder/src/types.ts. The encoder re-validates everything it receives;
// packages/encoder/test/contract.test.ts fails if these drift apart.
export const POSITIONS = [
  "topLeft", "topCenter", "topRight",
  "centerLeft", "center", "centerRight",
  "bottomLeft", "bottomCenter", "bottomRight",
] as const;
export type Position = (typeof POSITIONS)[number];

export const PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"] as const;
export type Preset = (typeof PRESETS)[number];

/** Decided by the encoder from the file's contents. */
export type MediaKind = "video" | "image";

export interface Options {
  video: {
    maxHeight: number | null;
    crf: number;
    preset: Preset;
    maxFps: number | null;
    maxBitrateKbps: number | null;
    maxOutputBytes: number | null;
  };
  image: { maxEdge: number | null; quality: number };
  logo: { position: Position; opacity: number; scale: number };
  text: { position: Position; opacity: number; size: number };
}

export type JobStatus = "awaiting_upload" | "queued" | "processing" | "done" | "failed";

export interface JobRecord {
  id: string;
  userId: string;
  /** Final watermark text with placeholders already filled in (may be empty if logo-only). */
  text: string;
  createdAt: string;
}

export interface WorkflowParams {
  jobId: string;
  userId: string;
  text: string;
}

export interface JobResultInfo {
  kind: MediaKind;
  contentType: string;
  /** Output size in bytes. */
  outputBytes: number;
  /** Output dimensions in pixels. */
  width: number;
  height: number;
  /** Videos only. */
  durationSec?: number;
}

export type WorkflowResult = ({ ok: true } & JobResultInfo) | { ok: false; code: string; message: string };

export interface JobView {
  id: string;
  status: JobStatus;
  result?: JobResultInfo;
  error?: { code: string; message: string };
}
