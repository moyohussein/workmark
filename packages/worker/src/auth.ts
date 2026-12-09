import type { Env } from "./env";

export interface Principal {
  userId: string;
}

/**
 * Replace this to plug in your own auth (JWT, Cloudflare Access, mTLS...).
 * Return null to reject with 401.
 */
export type Authenticator = (req: Request, env: Pick<Env, "API_KEY">) => Promise<Principal | null>;

const USER_ID = /^[A-Za-z0-9_.@-]{1,64}$/;

const enc = new TextEncoder();

/** Constant-time string comparison (compares SHA-256 digests so lengths do not leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/**
 * Default authenticator: a shared secret in `Authorization: Bearer <API_KEY>`, plus the end
 * user's id in `x-user-id`. It is intended for SERVER-TO-SERVER use: your backend holds the key
 * and vouches for the user id. Never ship the API key to a browser or mobile app.
 */
export const apiKeyAuth: Authenticator = async (req, env) => {
  if (!env.API_KEY || env.API_KEY.length < 16) return null; // refuse to run with a weak/missing key
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  if (!match || !(await safeEqual(match[1]!, env.API_KEY))) return null;

  const userId = req.headers.get("x-user-id") ?? "";
  if (!USER_ID.test(userId)) return null;
  return { userId };
};
