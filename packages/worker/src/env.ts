import type { Encoder } from "./encoder";
import type { WorkflowParams } from "./types";

export interface Env {
  // Bindings
  VIDEOS: R2Bucket;
  JOBS: KVNamespace;
  ENCODER: DurableObjectNamespace<Encoder>;
  WATERMARK: Workflow<WorkflowParams>;

  // Secrets (wrangler secret put ...)
  API_KEY: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;

  // Vars (wrangler.jsonc). All strings; see docs/CONFIGURATION.md.
  R2_ACCOUNT_ID: string;
  R2_BUCKET_NAME: string;
  MAX_UPLOAD_BYTES?: string;
  MAX_DURATION_SEC?: string;
  PRESIGN_TTL_SEC?: string;
  DEFAULT_TEXT?: string;
  LOGO_KEY?: string;
  KEEP_RAW?: string;
  LOCK_EGRESS?: string;
  WM_MAX_HEIGHT?: string;
  WM_CRF?: string;
  WM_PRESET?: string;
  WM_LOGO_POSITION?: string;
  WM_LOGO_OPACITY?: string;
  WM_LOGO_SCALE?: string;
  WM_TEXT_POSITION?: string;
  WM_TEXT_OPACITY?: string;
  WM_TEXT_SIZE?: string;
}
