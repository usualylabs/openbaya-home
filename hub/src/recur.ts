// RFC 5545 RRULE helpers for chores, built on ical.js.
import ICAL from "ical.js";
import { bad } from "./http";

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
 * First occurrence strictly after `after`, for a series anchored at `anchor`.
 * Dates are YYYY-MM-DD. Returns null when the series has ended.
 */
export function nextOccurrence(rrule: string, anchor: string, after: string): string | null {
  const recur = ICAL.Recur.fromString(rrule);
  const iterator = recur.iterator(ICAL.Time.fromDateString(anchor));
  for (let i = 0; i < 5000; i++) {
    const next = iterator.next();
    if (!next) return null;
    const date = next.toString().slice(0, 10);
    if (date > after) return date;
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
