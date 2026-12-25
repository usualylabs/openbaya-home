// Dates are 'YYYY-MM-DD' in the household's timezone; instants are ISO 8601 UTC.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Making a date formatter costs far more than using one, and a request on Cloudflare's free plan
 * has about 10 ms of computing: each is made once and kept.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(name: string, locale: string, options: Intl.DateTimeFormatOptions) {
  const key = `${name}|${options.timeZone}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(locale, options)));
  return f;
}

export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

export function isInstant(value: unknown): value is string {
  return typeof value === "string" && INSTANT_RE.test(value) && !Number.isNaN(Date.parse(value));
}

/** Normalises any accepted instant to UTC with seconds, e.g. 2026-12-04T08:15:00Z. */
export function toUtcIso(value: string): string {
  return new Date(Date.parse(value)).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Calendar date of an instant in a timezone. */
export function localDate(instant: Date | string, tz: string): string {
  const d = typeof instant === "string" ? new Date(instant) : instant;
  return formatter("date", "en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** Offset of tz from UTC at an instant, in minutes (Europe/London in summer = 60). */
export function offsetMinutes(instantMs: number, tz: string): number {
  const parts = formatter("offset", "en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return Math.round((asUtc - Math.floor(instantMs / 1000) * 1000) / 60000);
}

/** The UTC instant of a wall-clock time in tz. Times skipped by a DST jump resolve forward. */
export function zonedToUtc(
  y: number,
  m: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  tz: string,
): Date {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  let result = guess - offsetMinutes(guess, tz) * 60000;
  const second = guess - offsetMinutes(result, tz) * 60000;
  if (second !== result) result = second;
  return new Date(result);
}

/** Start of a local day, as a UTC instant. */
export function startOfDay(date: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, 0, 0, 0, tz);
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** e.g. "Fri 4 Dec" */
export function shortDay(date: string): string {
  return formatter("shortDay", "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));
}

/** e.g. "8:15" or "17:30" in tz. */
export function clock(instant: string, tz: string): string {
  return formatter("clock", "en-GB", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(instant));
}
