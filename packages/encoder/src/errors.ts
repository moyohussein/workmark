export type ErrorCode =
  | "bad_request"
  | "input_too_large"
  | "duration_exceeded"
  | "invalid_media"
  | "download_failed"
  | "encode_failed"
  | "upload_failed"
  | "busy";

/**
 * Errors carry whether the caller should retry. `retryable: false` means the
 * input itself is the problem and retrying cannot help.
 */
export class JobError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly httpStatus: number,
  ) {
    super(message);
    this.name = "JobError";
  }
}

export const badRequest = (m: string) => new JobError("bad_request", m, false, 400);
export const permanent = (code: ErrorCode, m: string) => new JobError(code, m, false, 422);
export const transient = (code: ErrorCode, m: string) => new JobError(code, m, true, 502);
