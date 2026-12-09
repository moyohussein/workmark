import type { JobView, WorkflowResult } from "./types";

/** Subset of the Workflow instance status we depend on. */
export interface InstanceStatus {
  status: string;
  output?: unknown;
  error?: unknown;
}

function isResult(v: unknown): v is WorkflowResult {
  return typeof v === "object" && v !== null && typeof (v as { ok?: unknown }).ok === "boolean";
}

/** Maps a Workflow instance status to the public job view. Never leaks raw internal error text. */
export function toJobView(id: string, s: InstanceStatus): JobView {
  switch (s.status) {
    case "queued":
      return { id, status: "queued" };
    case "complete": {
      if (isResult(s.output)) {
        if (s.output.ok) {
          const { ok: _ok, ...result } = s.output;
          return { id, status: "done", result };
        }
        return { id, status: "failed", error: { code: s.output.code, message: s.output.message } };
      }
      return { id, status: "failed", error: { code: "unknown", message: "job finished without a result" } };
    }
    case "errored":
    case "terminated":
      return { id, status: "failed", error: { code: "workflow_failed", message: "processing did not complete" } };
    default:
      // running, waiting, paused, ...
      return { id, status: "processing" };
  }
}
