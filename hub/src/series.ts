import { kindColumn, kindExt } from "./kinds";
// Repeating native events. Each repeat is its own event row linked to an event_series, so
// everything that reads events (agenda, TV, Alexa, reminders) works unchanged, and skipping
// one week or a run of holiday weeks is just deleting those rows. A cron tops series up so
// there are always repeats a year ahead; repeats already deleted are never brought back.
import type { Env } from "./env";
import { bad } from "./http";
import { seriesDates } from "./recur";
import { addDays, clock, isDate, localDate, zonedToUtc } from "./time";

export const REPEATS = {
  daily: "FREQ=DAILY",
  weekly: "FREQ=WEEKLY",
  fortnightly: "FREQ=WEEKLY;INTERVAL=2",
  monthly: "FREQ=MONTHLY",
  yearly: "FREQ=YEARLY",
} as const;
export type Repeat = keyof typeof REPEATS;

/** How far ahead repeats are kept. */
export const HORIZON_DAYS = 366;

export interface Template {
  owner_id: string | null;
  title: string;
  location: string | null;
  kind: string;
  notes: string | null;
  all_day: boolean;
  remind?: string | null;
  meta?: string | null;
  also_for?: string | null;
  /** Timed events: local start "HH:MM" and length in minutes (0 = no end). */
  time?: string;
  minutes?: number;
  /** All-day events: how many days each repeat spans (0 = no end date). */
  days?: number;
}

export interface SeriesEventInput {
  owner_id: string | null;
  title: string;
  location: string | null;
  kind: string;
  notes: string | null;
  all_day: boolean;
  remind?: string | null;
  meta?: string | null;
  also_for?: string | null;
  starts_at: string;
  ends_at: string | null;
}

export function readRepeat(
  body: Record<string, unknown>,
): { rrule: string; until: string | null } | null {
  const value = body.repeat;
  if (value === undefined || value === null || value === "none") return null;
  if (typeof value !== "string" || !Object.hasOwn(REPEATS, value))
    bad("bad_repeat", "daily, weekly, fortnightly, monthly or yearly");
  const until = body.repeat_until ?? null;
  if (until !== null && !isDate(until)) bad("bad_repeat_until", "Use YYYY-MM-DD");
  return { rrule: REPEATS[value as Repeat], until: until as string | null };
}

export function templateOf(e: SeriesEventInput, tz: string): Template {
  const base = {
    owner_id: e.owner_id,
    title: e.title,
    location: e.location,
    kind: e.kind,
    notes: e.notes,
    all_day: e.all_day,
    remind: e.remind ?? null,
    meta: e.meta ?? null,
    also_for: e.also_for ?? null,
  };
  if (e.all_day) {
    const days = e.ends_at
      ? Math.round((Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 86_400_000)
      : 0;
    return { ...base, days };
  }
  const minutes = e.ends_at
    ? Math.round((Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 60_000)
    : 0;
  return { ...base, time: clock(e.starts_at, tz).padStart(5, "0"), minutes };
}

/** The local date an event starts on. */
export function startDate(e: { all_day: boolean; starts_at: string }, tz: string): string {
  return e.all_day ? e.starts_at.slice(0, 10) : localDate(e.starts_at, tz);
}

/** Start and end of a repeat on a local date, keeping the local time across clock changes. */
export function timesOn(
  t: Template,
  date: string,
  tz: string,
): { starts_at: string; ends_at: string | null } {
  if (t.all_day) return { starts_at: date, ends_at: t.days ? addDays(date, t.days) : null };
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = (t.time ?? "09:00").split(":").map(Number) as [number, number];
  const start = zonedToUtc(y, m, d, hh, mm, 0, tz);
  return {
    starts_at: start.toISOString(),
    ends_at: t.minutes ? new Date(start.getTime() + t.minutes * 60_000).toISOString() : null,
  };
}

/** Dates of the series anchored at `anchor`, strictly after `after` and up to `to`. */
export function datesBetween(rrule: string, anchor: string, after: string, to: string): string[] {
  const out: string[] = [];
  let i = 0;
  for (const date of seriesDates(rrule, anchor)) {
    if (date > to || ++i > 2000) break;
    if (date > after) out.push(date);
  }
  return out;
}

function dedupe(title: string, startsAt: string): string {
  const norm = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return `${norm}|${startsAt.length === 10 ? startsAt : startsAt.slice(0, 16)}`;
}

/** Insert statements for repeats of a series on the given dates. */
export function repeatRows(
  db: D1Database,
  householdId: string,
  seriesId: string,
  t: Template,
  dates: string[],
  tz: string,
): D1PreparedStatement[] {
  const now = new Date().toISOString();
  return dates.map((date) => {
    const { starts_at, ends_at } = timesOn(t, date, tz);
    return db
      .prepare(
        `INSERT INTO event (id, household_id, source_id, owner_id, title, location, starts_at, ends_at, all_day,
                            kind, kind_ext, notes, dedupe_key, updated_at, series_id, remind, meta, also_for)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        householdId,
        t.owner_id,
        t.title,
        t.location,
        starts_at,
        ends_at,
        t.all_day ? 1 : 0,
        kindColumn(t.kind),
        kindExt(t.kind),
        t.notes,
        dedupe(t.title, starts_at),
        now,
        seriesId,
        t.remind ?? null,
        t.meta ?? null,
        t.also_for ?? null,
      );
  });
}

/** Starts a series from an event that has just been saved, and adds its repeats. */
export async function createSeries(
  env: Env,
  householdId: string,
  firstEventId: string,
  e: SeriesEventInput,
  repeat: { rrule: string; until: string | null },
  tz: string,
): Promise<void> {
  const anchor = startDate(e, tz);
  const horizon = addDays(localDate(new Date(), tz), HORIZON_DAYS);
  const to = repeat.until && repeat.until < horizon ? repeat.until : horizon;
  const t = templateOf(e, tz);
  const id = crypto.randomUUID();
  const db = env.DB;
  await db.batch([
    db
      .prepare(
        "INSERT INTO event_series (id, household_id, rrule, until, generated_to, template) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(id, householdId, `${repeat.rrule}`, repeat.until, to, JSON.stringify({ ...t, anchor })),
    db.prepare("UPDATE event SET series_id = ? WHERE id = ?").bind(id, firstEventId),
    ...repeatRows(db, householdId, id, t, datesBetween(repeat.rrule, anchor, anchor, to), tz),
  ]);
}

/** Monthly repeats made before short months counted get the ones they missed, from today, once. */
async function addShortMonths(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.household_id, s.rrule, s.generated_to, s.template, h.timezone
       FROM event_series s JOIN household h ON h.id = s.household_id WHERE s.short_months = 0`,
  ).all<{
    id: string;
    household_id: string;
    rrule: string;
    generated_to: string;
    template: string;
    timezone: string;
  }>();
  for (const s of results)
    try {
      const t = JSON.parse(s.template) as Template & { anchor: string };
      const yesterday = addDays(localDate(new Date(), s.timezone), -1);
      const missed = datesBetween(s.rrule, t.anchor, yesterday, s.generated_to).filter(
        (d) => d > t.anchor && d.slice(8) !== t.anchor.slice(8),
      );
      await env.DB.batch([
        ...repeatRows(env.DB, s.household_id, s.id, t, missed, s.timezone),
        env.DB.prepare("UPDATE event_series SET short_months = 1 WHERE id = ?").bind(s.id),
      ]);
    } catch (err) {
      console.error("short months failed", s.id, err);
    }
}

/** Cron: keeps every open series a year ahead. */
export async function topUpSeries(env: Env): Promise<void> {
  await addShortMonths(env);
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.household_id, s.rrule, s.until, s.generated_to, s.template, h.timezone
       FROM event_series s JOIN household h ON h.id = s.household_id
      WHERE s.until IS NULL OR s.generated_to < s.until`,
  ).all<{
    id: string;
    household_id: string;
    rrule: string;
    until: string | null;
    generated_to: string;
    template: string;
    timezone: string;
  }>();
  for (const s of results)
    try {
      const horizon = addDays(localDate(new Date(), s.timezone), HORIZON_DAYS);
      const to = s.until && s.until < horizon ? s.until : horizon;
      if (to <= s.generated_to) continue;
      const t = JSON.parse(s.template) as Template & { anchor: string };
      const dates = datesBetween(s.rrule, t.anchor, s.generated_to, to);
      await env.DB.batch([
        ...repeatRows(env.DB, s.household_id, s.id, t, dates, s.timezone),
        env.DB.prepare("UPDATE event_series SET generated_to = ? WHERE id = ?").bind(to, s.id),
      ]);
    } catch (err) {
      console.error("repeating event failed", s.id, err);
    }
}
