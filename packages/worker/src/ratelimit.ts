/** Per-user rate limiter for /v1/uploads. */

export interface RateLimiter {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

/** Check whether the user may proceed. Returns `true` if within limits. */
export async function allowUpload(rl: RateLimiter, userId: string): Promise<boolean> {
  const res = await rl.limit({ key: userId });
  return res.success;
}
