// ICS feed parsing and recurrence expansion (issue #10).
import ICAL from "ical.js";
import { zonedToUtc } from "./time";

export interface Occurrence {
  external_id: string; // UID plus occurrence start, stable across syncs
  title: string;
  location: string | null;
  starts_at: string; // YYYY-MM-DD when all_day, else UTC instant
  ends_at: string | null;
  all_day: boolean;
}

export interface Window {
  from: Date;
  to: Date;
}

export const MAX_OCCURRENCES = 1000;
const MAX_ITERATIONS = 20000;

/**
 * Expands every VEVENT in an iCalendar text into occurrences that overlap the window.
 * Floating times, and TZIDs the feed doesn't define, are read as wall-clock time in `tz`.
 */
export function expandIcs(text: string, window: Window, tz: string): Occurrence[] {
  const root = new ICAL.Component(ICAL.parse(text));
  const zones = new Map<string, ICAL.Timezone>();
  for (const vtz of root.getAllSubcomponents("vtimezone")) {
    const zone = new ICAL.Timezone(vtz);
    if (zone.tzid) zones.set(zone.tzid, zone);
  }

  // Masters and their overrides (RECURRENCE-ID), grouped by UID.
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  for (const vevent of root.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(vevent);
    if (!event.uid || !event.startDate) continue;
    if (vevent.getFirstPropertyValue("status") === "CANCELLED" && !event.isRecurrenceException())
      continue;
    if (event.isRecurrenceException()) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  for (const ex of exceptions) {
    const master = masters.get(ex.uid);
    if (master) master.relateException(ex);
    else masters.set(ex.uid + "#" + ex.recurrenceId.toString(), ex); // orphan override: a one-off
  }

  const toIso = (time: ICAL.Time): string => {
    if (time.isDate) return time.toString().slice(0, 10);
    const tzid = time.zone?.tzid;
    if (tzid === "UTC" || tzid === "Z")
      return time
        .toJSDate()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
    const zone = tzid ? zones.get(tzid) : undefined;
    if (zone) {
      const utc = time.convertToZone(ICAL.Timezone.utcTimezone);
      return new Date(Date.UTC(utc.year, utc.month - 1, utc.day, utc.hour, utc.minute, utc.second))
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
    }
    // Floating, or a TZID the feed didn't define: use the IANA name if valid, else the household zone.
    let zoneName = tz;
    if (tzid && tzid !== "floating") {
      try {
        new Intl.DateTimeFormat("en-GB", { timeZone: tzid });
        zoneName = tzid;
      } catch {
        // keep household zone
      }
    }
    return zonedToUtc(
      time.year,
      time.month,
      time.day,
      time.hour,
      time.minute,
      time.second,
      zoneName,
    )
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
  };

  const fromMs = window.from.getTime();
  const toMs = window.to.getTime();
  const sortKey = (iso: string) =>
    iso.length === 10 ? Date.parse(iso + "T00:00:00Z") : Date.parse(iso);

  const out: Occurrence[] = [];
  const push = (uid: string, item: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null) => {
    const startsAt = toIso(start);
    const endsAt = end ? toIso(end) : null;
    const startMs = sortKey(startsAt);
    const endMs = endsAt ? sortKey(endsAt) : startMs + (start.isDate ? 86_400_000 : 0);
    // Wide check (±1 day covers all-day dates in any zone); the agenda does the exact bucketing.
    if (endMs < fromMs - 86_400_000 || startMs > toMs + 86_400_000) return;
    if (item.component.getFirstPropertyValue("status") === "CANCELLED") return;
    out.push({
      external_id: `${uid}|${startsAt}`,
      title: (item.summary || "(no title)").slice(0, 200),
      location: item.location ? String(item.location).slice(0, 200) : null,
      starts_at: startsAt,
      ends_at: endsAt,
      all_day: start.isDate,
    });
  };

  for (const [uid, event] of masters) {
    if (out.length >= MAX_OCCURRENCES) break;
    if (!event.isRecurring()) {
      push(uid, event, event.startDate, event.endDate ?? null);
      continue;
    }
    const iterator = event.iterator();
    for (let i = 0; i < MAX_ITERATIONS && out.length < MAX_OCCURRENCES; i++) {
      const next = iterator.next();
      if (!next) break;
      if (sortKey(toIso(next)) > toMs + 86_400_000) break;
      const details = event.getOccurrenceDetails(next);
      push(uid, details.item, details.startDate, details.endDate ?? null);
    }
  }
  return out;
}
