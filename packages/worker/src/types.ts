// Mirrors packages/encoder/src/types.ts. The encoder re-validates everything it receives;
// test/contract.test.ts (in the encoder package) fails if these drift apart.
export const POSITIONS = [
  "topLeft", "topCenter", "topRight",
  "centerLeft", "center", "centerRight",
  "bottomLeft", "bottomCenter", "bottomRight",
] as const;
export type Position = (typeof POSITIONS)[number];

export const PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium"] as const;
export type Preset = (typeof PRESETS)[number];

export interface Options {
  maxHeight: number | null;
  crf: number;
  preset: Preset;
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

export type WorkflowResult =
  | { ok: true; outputBytes: number; width: number; height: number; durationSec: number }
  | { ok: false; code: string; message: string };

export interface JobView {
  id: string;
  status: JobStatus;
  result?: { outputBytes: number; width: number; height: number; durationSec: number };
  error?: { code: string; message: string };
}
