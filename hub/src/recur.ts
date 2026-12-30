// RFC 5545 RRULE helpers for chores, built on ical.js.
import ICAL from "ical.js";
import { bad } from "./http";
import { addMonths } from "./money/plan";

const ALLOWED_FREQ = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

/** Validates and normalises an RRULE (with or without the "RRULE:" prefix). */
export function parseRrule(value: string): string {
  const text = value
    .replace(/^RRULE:/i, "")
    .trim()
    .toUpperCase();
  if (text.length > 200) bad("bad_recurrence");
  let recur: ICAL.Recur;
  try {
    recur = ICAL.Recur.fromString(text);
  } catch {
    bad("bad_recurrence", "Not a valid RRULE");
  }
  if (!recur.freq || !ALLOWED_FREQ.includes(recur.freq))
    bad("bad_recurrence", "FREQ must be DAILY, WEEKLY, MONTHLY or YEARLY");
  return recur.toString();
}

/**
 * Every date of a series, the anchor's own first. "Every month" on the 29th, 30th or 31st falls on
 * the last day of a shorter month (RFC 5545 would miss that month out). `day` is the day it goes
 * back to, when the anchor itself is in a shorter month.
 */
export function* seriesDates(rrule: string, anchor: string, day?: number | null) {
  const recur = ICAL.Recur.fromString(rrule);
  const want = day ?? Number(anchor.slice(8, 10));
  if (recur.freq === "MONTHLY" && want > 28 && !Object.keys(recur.parts).length) {
    const until = recur.until?.toString().slice(0, 10);
    for (let i = 0; !recur.count || i < recur.count; i++) {
      const date = addMonths(anchor, i * recur.interval, want);
      if (until && date > until) return;
      yield date;
    }
    return;
  }
  const iterator = recur.iterator(ICAL.Time.fromDateString(anchor));
  for (let next = iterator.next(); next; next = iterator.next()) yield next.toString().slice(0, 10);
}

/** The day a monthly to-do has to remember: 29 to 31, or null when its date is enough. */
export function monthDay(rrule: string | null, due: string | null): number | null {
  const day = Number(due?.slice(8, 10));
  return rrule?.startsWith("FREQ=MONTHLY") && day > 28 ? day : null;
}

/**
 * First occurrence strictly after `after`, for a series anchored at `anchor`.
 * Dates are YYYY-MM-DD. Returns null when the series has ended.
 */
export function nextOccurrence(
  rrule: string,
  anchor: string,
  after: string,
  day?: number | null,
): string | null {
  let i = 0;
  for (const date of seriesDates(rrule, anchor, day)) {
    if (date > after) return date;
    if (++i >= 5000) break;
  }
  return null;
}

/** First occurrence on or after `from`, used to set a sensible due date for a new recurring chore. */
export function firstOnOrAfter(rrule: string, from: string): string | null {
  const recur = ICAL.Recur.fromString(rrule);
  // Anchor on `from`; for BYDAY rules ical.js yields `from` itself first even when it doesn't match,
  // so skip it unless it satisfies the rule.
  const iterator = recur.iterator(ICAL.Time.fromDateString(from));
  const first = iterator.next();
  if (!first) return null;
  const firstDate = first.toString().slice(0, 10);
  if (matches(recur, firstDate)) return firstDate;
  const next = iterator.next();
  return next ? next.toString().slice(0, 10) : null;
}

function matches(recur: ICAL.Recur, date: string): boolean {
  const parts = recur.parts as Record<string, unknown[] | undefined>;
  const byday = parts.BYDAY;
  if (!byday || byday.length === 0) return true;
  const names = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  const dow = names[new Date(date + "T00:00:00Z").getUTCDay()]!;
  return byday.some((d) => String(d).endsWith(dow));
}
