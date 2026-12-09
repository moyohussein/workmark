export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export const apiError = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

/** Reads a small JSON body. Returns {} for an empty body; throws a Response on bad input. */
export async function readJson(req: Request, maxBytes = 4096): Promise<Record<string, unknown>> {
  const raw = await req.text();
  if (raw.length === 0) return {};
  if (raw.length > maxBytes) throw apiError(413, "body_too_large", "Request body is too large.");
  try {
    const v = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw apiError(400, "invalid_json", "Request body must be a JSON object.");
  }
}
