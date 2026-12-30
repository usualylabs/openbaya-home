export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function error(status: number, code: string, message?: string): Response {
  return json(message ? { error: code, message } : { error: code }, status);
}

/**
 * Cloudflare's free plan allows so many rows a day; past that the database refuses until
 * midnight UTC. Its wording has changed before, so this looks for the gist of it.
 */
export function isDailyLimit(err: unknown): boolean {
  const text = String(err);
  return /\bdaily\b/i.test(text) && /\blimits?\b/i.test(text) && /\b(D1|free|rows?)\b/i.test(text);
}

export const DAILY_LIMIT =
  "Today's free Cloudflare allowance is used up, so nothing new can be saved until midnight UTC. Your family's information is safe.";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    /** More for the app to show, sent beside the error. */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message ?? code);
  }
}

export function bad(code: string, message?: string): never {
  throw new HttpError(400, code, message);
}

/** Parses a JSON object body (max 64 KiB) or throws a 400. */
export async function readJson(
  request: Request,
  limit = 64 * 1024,
): Promise<Record<string, unknown>> {
  // Bytes, not letters: "é" is two and "அ" is three. One that says it's too long isn't read at all.
  if (Number(request.headers.get("content-length") ?? 0) > limit) bad("body_too_large");
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > limit) bad("body_too_large");
  const text = new TextDecoder().decode(bytes);
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // fall through
  }
  bad("bad_json", "Expected a JSON object");
}

export function optString(
  body: Record<string, unknown>,
  key: string,
  max = 200,
): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") bad("bad_" + key);
  // Control characters can't be typed or seen, and break the text for whatever reads it next.
  // eslint-disable-next-line no-control-regex
  const trimmed = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (trimmed.length > max) bad("bad_" + key, `${key} is longer than ${max} characters`);
  return trimmed === "" ? undefined : trimmed;
}

export function reqString(body: Record<string, unknown>, key: string, max = 200): string {
  const value = optString(body, key, max);
  if (value === undefined) bad("missing_" + key);
  return value;
}

/** A list whose every entry is an object, or a 400. */
export function objects(value: unknown, code: string): Record<string, unknown>[] {
  if (
    !Array.isArray(value) ||
    !value.every((x) => x !== null && typeof x === "object" && !Array.isArray(x))
  )
    bad(code);
  return value as Record<string, unknown>[];
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], key: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value))
    bad("bad_" + key);
  return value as T;
}

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}
