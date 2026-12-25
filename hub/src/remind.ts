// Per-event reminders ("notify before"), chosen on each event. Codes:
//   start, 15m, 30m, 1h, 2h, 4h, 1d, 1w  before the start (all-day events count from 9 am)
//   eve       7 pm the evening before
//   morning   8 am on the day
import type { Env } from "./env";
import { eventsBetween, type EventView } from "./events";
import type { Ctx } from "./household";
import { bad, newId } from "./http";
import { notifyPerson, type Notice } from "./notify";
import { paidItems, payItem } from "./payments";
import { startCritical } from "./critical";
import { addDays, clock, localDate, zonedToUtc } from "./time";

export const REMIND_CODES = [
  "start",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "1d",
  "1w",
  "eve",
  "morning",
] as const;
export type RemindCode = (typeof REMIND_CODES)[number];
const MINUTES: Record<string, number> = {
  start: 0,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "2h": 120,
  "4h": 240,
  "1d": 1440,
  "1w": 10080,
};
/** A reminder that comes due while the cron was not running is still sent within this window. */
const CATCH_UP_MS = 10 * 60_000;

/** Validates a list of reminder codes from a request; null clears them. */
/** The adults an event is for, or null when it's for no adult. */
export function forAdults(
  e: { for_ids: string[] },
  people: { id: string; role: string }[],
): string[] | null {
  const ids = e.for_ids.filter((id) => people.find((p) => p.id === id)?.role !== "child");
  return ids.length ? ids : null;
}

export function readRemind(value: unknown): string | null {
  if (value === null) return null;
  if (
    !Array.isArray(value) ||
    value.length > REMIND_CODES.length ||
    !value.every((v) => REMIND_CODES.includes(v))
  )
    bad("bad_remind", `A list of: ${REMIND_CODES.join(", ")}`);
  return value.length ? JSON.stringify([...new Set(value)]) : null;
}

function at(date: string, hh: number, mm: number, tz: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, hh, mm, 0, tz).getTime();
}

/** When a reminder is due, in ms. */
export function dueAt(
  e: Pick<EventView, "starts_at" | "all_day">,
  code: string,
  tz: string,
): number {
  const day = e.all_day ? e.starts_at.slice(0, 10) : localDate(e.starts_at, tz);
  if (code === "eve") return at(addDays(day, -1), 19, 0, tz);
  if (code === "morning") return at(day, 8, 0, tz);
  const start = e.all_day ? at(day, 9, 0, tz) : Date.parse(e.starts_at);
  return start - (MINUTES[code] ?? 0) * 60_000;
}

function lead(code: string): string {
  return (
    {
      start: "now",
      "15m": "in 15 min",
      "30m": "in 30 min",
      "1h": "in 1 hour",
      "2h": "in 2 hours",
      "4h": "in 4 hours",
      "1d": "tomorrow",
      "1w": "in a week",
      eve: "tomorrow",
      morning: "today",
    } as Record<string, string>
  )[code]!;
}

/** "Priya's birthday" → "Priya". */
export function birthdayName(title: string): string | null {
  const m = /^(.+?)(?:'s|’s|s')?\s+birthday\b/i.exec(title.trim());
  return m ? m[1]!.trim() : null;
}

/** Gifts from this person we haven't given back yet, for their birthday reminder. */
export async function giftsOwed(env: Env, householdId: string, name: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT what FROM gift WHERE household_id = ? AND given_back IS NULL
        AND (lower(from_name) = lower(?) OR instr(lower(from_name), lower(?) || ' ') = 1
             OR instr(lower(from_name), lower(?) || '''s') = 1)
      ORDER BY received_on DESC LIMIT 3`,
  )
    .bind(householdId, name, name, name)
    .all<{ what: string }>();
  return results.map((r) => r.what);
}

function noticeFor(e: EventView, code: string, tz: string, owed: string[] = []): Notice {
  const birthday = e.kind === "birthday";
  return {
    title: birthday
      ? `🎂 ${e.title} ${lead(code) === "now" ? "today" : lead(code)}${e.turns != null ? `: turns ${e.turns}` : ""}`
      : `${e.title} ${lead(code)}`,
    body: birthday
      ? owed.length
        ? `They gave you ${owed.join(", ")}. Time to give back the love.`
        : "Time for a card, a call or a present."
      : [e.all_day ? null : clock(e.starts_at, tz), e.owner?.display_name, e.location]
          .filter(Boolean)
          .join(" · "),
    url: "/#today",
    tag: `remind-${e.id}-${code}`,
  };
}

async function claim(env: Env, key: string): Promise<boolean> {
  const r = await env.DB.prepare(
    `INSERT INTO notification_log (id, rule_id, target_key)
     SELECT ?, NULL, ? WHERE NOT EXISTS
       (SELECT 1 FROM notification_log WHERE rule_id IS NULL AND target_key = ?)`,
  )
    .bind(newId(), key, key)
    .run();
  return r.meta.changes === 1;
}

/** Cron, every minute: sends each event's own reminders as they come due. */
export async function runEventAlerts(env: Env, ctx: Ctx, now: number): Promise<number> {
  const today = localDate(new Date(now), ctx.tz);
  const events = (await eventsBetween(ctx, addDays(today, -1), 9)).filter(
    (e) => e.remind?.length || e.meta?.critical === true,
  );
  if (!events.length) return 0;
  // Paid early: its own reminders have nothing left to say.
  const paid = await paidItems(
    env,
    ctx.householdId,
    events
      .filter((e) => e.meta?.payment === true)
      .map((e) => ({ item: payItem(e), starts_at: e.starts_at })),
  );
  const { results: people } = await env.DB.prepare(
    "SELECT id, role FROM person WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .all<{ id: string; role: string }>();
  const adults = people.filter((p) => p.role === "adult").map((p) => p.id);
  let sent = 0;
  for (const e of events) {
    if (paid.has(payItem(e))) continue;
    // A critical event with no reminder chosen alerts when it starts.
    const critical = e.meta?.critical === true;
    const codes = e.remind?.length ? e.remind : critical ? ["start"] : [];
    for (const code of codes) {
      const due = dueAt(e, code, ctx.tz);
      if (due > now || due <= now - CATCH_UP_MS) continue;
      if (critical) {
        const n = noticeFor(e, code, ctx.tz, []);
        await startCritical(
          env,
          ctx.householdId,
          `event:${e.id}:${e.starts_at}`,
          e.for_ids,
          n,
          now,
        );
        continue;
      }
      if (!(await claim(env, `remind:${e.id}:${e.starts_at}:${code}`))) continue;
      // Birthdays go to every adult; otherwise the owner (if an adult), else the adults.
      const owner = forAdults(e, people);
      const to = e.kind === "birthday" || !owner ? adults : owner;
      const name = e.kind === "birthday" ? birthdayName(e.title) : null;
      const owed = name ? await giftsOwed(env, ctx.householdId, name) : [];
      for (const p of to)
        sent += (await notifyPerson(env, ctx.householdId, p, noticeFor(e, code, ctx.tz, owed)))
          .sent;
    }
  }
  return sent;
}

/**
 * Thank-you nudge: from 6 pm the day after a gift arrives (up to three days on), tell the
 * adults once if nobody has marked it thanked. Old gifts typed in later aren't nudged.
 */
export async function runThankYous(env: Env, ctx: Ctx, now: number): Promise<number> {
  const today = localDate(new Date(now), ctx.tz);
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  if (now < zonedToUtc(y, m, d, 18, 0, 0, ctx.tz).getTime()) return 0;
  const { results: gifts } = await env.DB.prepare(
    `SELECT g.id, g.what, g.from_name, p.display_name AS to_name FROM gift g
       LEFT JOIN person p ON p.id = g.to_person_id
      WHERE g.household_id = ? AND g.thanked_on IS NULL AND g.received_on BETWEEN ? AND ?`,
  )
    .bind(ctx.householdId, addDays(today, -3), addDays(today, -1))
    .all<{ id: string; what: string; from_name: string; to_name: string | null }>();
  if (!gifts.length) return 0;
  const { results: adults } = await env.DB.prepare(
    "SELECT id FROM person WHERE household_id = ? AND role = 'adult'",
  )
    .bind(ctx.householdId)
    .all<{ id: string }>();
  let sent = 0;
  for (const g of gifts) {
    if (!(await claim(env, `thanks:${g.id}`))) continue;
    const notice: Notice = {
      title: `💌 Say thank you to ${g.from_name}`,
      body: `For the ${g.what}${g.to_name ? ` they gave ${g.to_name}` : ""}. Tick Said thanks on the gift once you have.`,
      url: "/#chores",
      tag: `thanks-${g.id}`,
    };
    for (const a of adults) sent += (await notifyPerson(env, ctx.householdId, a.id, notice)).sent;
  }
  return sent;
}
