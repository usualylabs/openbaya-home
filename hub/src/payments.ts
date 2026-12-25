// Payments: events ticked as one are reminded several times a day, from the day they're due,
// until someone marks them paid. Each person can snooze, or stop their own reminders.
import { dedupeKey, type EventView } from "./events";
import { personRole, type Ctx } from "./household";
import type { Env } from "./env";
import { bad, HttpError, json, newId, readJson, reqString } from "./http";
import { deliver, type Notice, type Row } from "./notify";
import { safeEqual } from "./secrets";
import { addDays, clock, isDate, isInstant, localDate, shortDay, zonedToUtc } from "./time";

/** How far back an unpaid one is still chased. */
const LOOK_BACK_DAYS = 366;
/** Linked calendars keep a week of the past; older unpaid ones come from payment_state. */
const LINKED_PAST_DAYS = 6;
const CATCH_UP_MS = 10 * 60_000;
export const PAY_BEFORE = [0, 1, 2, 3, 7] as const;
export const PAY_SNOOZE = [15, 30, 60, 120, 180] as const;
export const MAX_TIMES = 6;

export interface PaySettings {
  pay_times: number;
  pay_from: string;
  pay_to: string;
  pay_before: number;
  pay_snooze: number;
}

interface Payment {
  item: string;
  title: string;
  starts_at: string;
  all_day: boolean;
  /** The local day it's due. */
  day: string;
  for_ids: string[];
  times: number | null;
}

const timesOf = (v: unknown): number | null =>
  Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_TIMES ? (v as number) : null;

/** What a payment is known by: its own id, or its name and time on a linked calendar. */
export const payItem = (e: Pick<EventView, "id" | "source" | "title" | "starts_at">): string =>
  e.source === "native" ? `id:${e.id}` : `key:${dedupeKey(e.title, e.starts_at)}`;

const dayOf = (e: { all_day: boolean; starts_at: string }, tz: string) =>
  e.all_day ? e.starts_at.slice(0, 10) : localDate(e.starts_at, tz);

function at(date: string, time: string, tz: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = time.split(":").map(Number) as [number, number];
  return zonedToUtc(y, m, d, hh, mm, 0, tz).getTime();
}

/** The day's reminder times, spread evenly from the first to the last: "09:00", "14:30", "20:00". */
export function slotsFor(times: number, from: string, to: string): string[] {
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const a = mins(from);
  const step = times > 1 ? (mins(to) - a) / (times - 1) : 0;
  return Array.from({ length: times }, (_, i) => {
    const m = Math.round(a + step * i);
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  });
}

async function settings(env: Env, householdId: string) {
  return (await env.DB.prepare(
    `SELECT pay_times, pay_from, pay_to, pay_before, pay_snooze,
            (SELECT MIN(snooze_until) FROM payment_alert a WHERE a.household_id = h.id) AS snoozed
       FROM household h WHERE id = ?`,
  )
    .bind(householdId)
    .first<PaySettings & { snoozed: number | null }>())!;
}

/** Every payment not yet paid that's due by `upto`, the oldest first. */
async function openPayments(
  ctx: Ctx,
  today: string,
  upto: string,
): Promise<{ open: Payment[]; saved: Set<string>; gone: string[] }> {
  const db = ctx.env.DB;
  const [own, linked, state] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT id, title, starts_at, all_day, owner_id, also_for,
                json_extract(meta, '$.pay_times') AS times
           FROM event INDEXED BY event_payment
          WHERE household_id = ?1 AND json_extract(meta, '$.payment') = 1
            AND starts_at >= ?2 AND starts_at < ?3 AND source_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM payment_state s
                             WHERE s.household_id = ?1 AND s.item = 'id:' || event.id
                               AND s.starts_at = event.starts_at AND s.paid_at IS NOT NULL)
          ORDER BY starts_at LIMIT 200`,
      )
      .bind(ctx.householdId, addDays(today, -LOOK_BACK_DAYS), addDays(upto, 2)),
    db
      .prepare(
        `SELECT e.title, e.starts_at, e.all_day, e.owner_id, s.person_id, m.times
           FROM payment_mark m
           JOIN event e ON e.household_id = m.household_id
                       AND e.dedupe_key >= m.title_key || '|' AND e.dedupe_key < m.title_key || '}'
           JOIN calendar_source s ON s.id = e.source_id
          WHERE m.household_id = ? AND e.starts_at < ?
            AND CASE WHEN m.starts_at = '' THEN e.starts_at >= m.from_date
                     ELSE e.dedupe_key = m.title_key || '|' || m.starts_at END
          ORDER BY m.starts_at DESC LIMIT 200`,
      )
      .bind(ctx.householdId, addDays(upto, 2)),
    db
      .prepare(
        "SELECT * FROM payment_state WHERE household_id = ? AND item >= 'key:' AND item < 'key;'",
      )
      .bind(ctx.householdId),
  ]);
  const found = new Map<string, Payment>();
  const add = (p: Omit<Payment, "day">) => {
    const key = dedupeKey(p.title, p.starts_at);
    const day = dayOf(p, ctx.tz);
    if (!found.has(key) && day <= upto) found.set(key, { ...p, day });
  };
  for (const r of own!.results)
    add({
      item: `id:${r.id}`,
      title: String(r.title),
      starts_at: String(r.starts_at),
      all_day: r.all_day === 1,
      for_ids: [
        ...new Set([
          ...(r.owner_id ? [String(r.owner_id)] : []),
          ...(r.also_for ? (JSON.parse(String(r.also_for)) as string[]) : []),
        ]),
      ],
      times: timesOf(r.times),
    });
  const rows = new Map(state!.results.map((r) => [String(r.item), r]));
  const live = new Set<string>();
  for (const r of linked!.results) {
    const item = `key:${dedupeKey(String(r.title), String(r.starts_at))}`;
    live.add(item);
    if (rows.get(item)?.paid_at) continue;
    const who = r.owner_id ?? r.person_id;
    add({
      item,
      title: String(r.title),
      starts_at: String(r.starts_at),
      all_day: r.all_day === 1,
      for_ids: who ? [String(who)] : [],
      times: timesOf(r.times),
    });
  }
  // Gone from the linked calendar: too old for it to list, or deleted there.
  const gone: string[] = [];
  for (const r of state!.results) {
    if (r.paid_at || live.has(String(r.item))) continue;
    const p = { all_day: r.all_day === 1, starts_at: String(r.starts_at) };
    const day = dayOf(p, ctx.tz);
    if (day >= addDays(today, -LINKED_PAST_DAYS)) gone.push(String(r.item));
    else if (day >= addDays(today, -LOOK_BACK_DAYS))
      add({
        ...p,
        item: String(r.item),
        title: String(r.title),
        for_ids: JSON.parse(String(r.for_ids)) as string[],
        times: timesOf(r.times),
      });
  }
  return {
    open: [...found.values()].sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
    saved: new Set(rows.keys()),
    gone,
  };
}

interface AlertRow {
  id: string;
  item: string;
  starts_at: string;
  person_id: string;
  act_key: string;
  last_at: number;
  snooze_until: number | null;
  stopped_at: string | null;
}

async function alertsFor(ctx: Ctx, items: string[]): Promise<AlertRow[]> {
  if (!items.length) return [];
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, item, starts_at, person_id, act_key, last_at, snooze_until, stopped_at
       FROM payment_alert WHERE household_id = ? AND item IN (SELECT value FROM json_each(?))`,
  )
    .bind(ctx.householdId, JSON.stringify(items))
    .all<AlertRow>();
  return results;
}

const alertKey = (a: { item: string; starts_at: string }, person: string) =>
  `${a.item} ${a.starts_at} ${person}`;

function randomKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(18))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function dueWords(p: Payment, today: string, tz: string): string {
  const time = p.all_day ? "" : `, ${clock(p.starts_at, tz)}`;
  if (p.day === today) return `Due today${time}`;
  if (p.day === addDays(today, 1)) return `Due tomorrow${time}`;
  return p.day > today ? `Due ${shortDay(p.day)}` : `Overdue: was due ${shortDay(p.day)}`;
}

/** Cron, every minute: reminds about unpaid payments at the day's times, and after a snooze. */
export async function runPayments(env: Env, ctx: Ctx, now: number): Promise<number> {
  const hh = await settings(env, ctx.householdId);
  const today = localDate(new Date(now), ctx.tz);
  const snoozeDue = hh.snoozed !== null && hh.snoozed <= now;
  // Outside the day's hours there's nothing to send, unless a snooze has run out.
  if (
    !snoozeDue &&
    (now < at(today, hh.pay_from, ctx.tz) || now >= at(today, hh.pay_to, ctx.tz) + CATCH_UP_MS)
  )
    return 0;
  const { open, saved, gone } = await openPayments(ctx, today, addDays(today, hh.pay_before));
  if (gone.length)
    await env.DB.prepare(
      `DELETE FROM payment_state WHERE household_id = ? AND paid_at IS NULL
          AND item IN (SELECT value FROM json_each(?))`,
    )
      .bind(ctx.householdId, JSON.stringify(gone))
      .run();
  if (!open.length) {
    // Snoozes for things since deleted or unticked would otherwise wake this every minute.
    if (snoozeDue) await dropSnoozes(env, ctx.householdId, now);
    return 0;
  }
  const keep = open.filter((p) => p.item.startsWith("key:") && !saved.has(p.item));
  if (keep.length)
    await env.DB.batch(keep.map((p) => saveState(env, ctx.householdId, p, null, null)));

  const { results: people } = await env.DB.prepare(
    `SELECT p.id, p.role, EXISTS (SELECT 1 FROM device d JOIN push_subscription s ON s.device_id = d.id
                                   WHERE d.person_id = p.id) AS reachable
       FROM person p WHERE p.household_id = ?`,
  )
    .bind(ctx.householdId)
    .all<{ id: string; role: string; reachable: number }>();
  const adults = people.filter((p) => p.role === "adult");
  const alerts = new Map(
    (await alertsFor(ctx, [...new Set(open.map((p) => p.item))])).map((a) => [
      alertKey(a, a.person_id),
      a,
    ]),
  );
  let sent = 0;
  for (const p of open) {
    const slot = slotsFor(p.times ?? hh.pay_times, hh.pay_from, hh.pay_to)
      .map((t) => at(today, t, ctx.tz))
      .filter((t) => t <= now && now - t < CATCH_UP_MS)
      .pop();
    // The adults it's for who have a phone to ring, else every adult.
    const mine = adults.filter((a) => p.for_ids.includes(a.id) && a.reachable);
    for (const person of mine.length ? mine : adults) {
      const a = alerts.get(alertKey(p, person.id));
      if (a?.stopped_at) continue;
      if (a?.snooze_until ? a.snooze_until > now : slot === undefined || (a?.last_at ?? 0) >= slot)
        continue;
      const id = a?.id ?? newId();
      const key = a?.act_key ?? randomKey();
      // Claimed before it's sent, so two overlapping runs never both send it.
      const claim = a
        ? await env.DB.prepare(
            `UPDATE payment_alert SET last_at = ?1, snooze_until = NULL
              WHERE id = ?2 AND last_at = ?3 AND snooze_until IS ?4 AND stopped_at IS NULL`,
          )
            .bind(now, id, a.last_at, a.snooze_until)
            .run()
        : await env.DB.prepare(
            `INSERT INTO payment_alert (id, household_id, item, starts_at, person_id, act_key, last_at)
             VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
            .bind(id, ctx.householdId, p.item, p.starts_at, person.id, key, now)
            .run();
      if (claim.meta.changes !== 1) continue;
      const notice: Notice = {
        title: `💳 ${p.title.slice(0, 100)}`,
        body: `${dueWords(p, today, ctx.tz)}. Mark it paid, or snooze`,
        url: `/#pay=${encodeURIComponent(p.item)}`,
        tag: `pay:${id}`,
        pay: {
          act: `/api/v0/payments/act?id=${id}&key=${key}`,
          snooze: hh.pay_snooze,
        },
      };
      const { results: subs } = await env.DB.prepare(
        `SELECT s.id, s.endpoint, s.p256dh, s.auth
           FROM push_subscription s JOIN device d ON d.id = s.device_id
          WHERE d.household_id = ? AND d.person_id = ?`,
      )
        .bind(ctx.householdId, person.id)
        .all<Row>();
      sent += (await deliver(env, subs, notice)).sent;
    }
  }
  if (snoozeDue) await dropSnoozes(env, ctx.householdId, now);
  return sent;
}

/** Any snooze that has run out and wasn't for something still to pay. */
const dropSnoozes = (env: Env, householdId: string, now: number) =>
  env.DB.prepare(
    "UPDATE payment_alert SET snooze_until = NULL WHERE household_id = ? AND snooze_until <= ?",
  )
    .bind(householdId, now)
    .run();

function saveState(
  env: Env,
  householdId: string,
  p: Pick<Payment, "item" | "title" | "starts_at" | "all_day" | "for_ids" | "times">,
  paidAt: string | null,
  paidBy: string | null,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO payment_state (household_id, item, title, starts_at, all_day, for_ids, times, paid_at, paid_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT (household_id, item) DO UPDATE SET starts_at = ?4,
       paid_at = CASE WHEN starts_at = ?4 THEN COALESCE(paid_at, ?8) ELSE ?8 END,
       paid_by = CASE WHEN starts_at = ?4 AND paid_at IS NOT NULL THEN paid_by ELSE ?9 END`,
  ).bind(
    householdId,
    p.item,
    p.title,
    p.starts_at,
    p.all_day ? 1 : 0,
    JSON.stringify(p.for_ids),
    p.times,
    paidAt,
    paidBy,
  );
}

/** One payment by what it's known by, paid or not. Null when it's gone or isn't one any more. */
async function findPayment(
  env: Env,
  householdId: string,
  tz: string,
  item: string,
): Promise<Payment | null> {
  const own = item.startsWith("id:");
  const row = await (
    own
      ? env.DB.prepare(
          `SELECT title, starts_at, all_day FROM event
            WHERE household_id = ? AND id = ? AND json_extract(meta, '$.payment') = 1`,
        ).bind(householdId, item.slice(3))
      : env.DB.prepare(
          `SELECT title, starts_at, all_day FROM payment_state WHERE household_id = ?1 AND item = ?2
           UNION ALL
           SELECT e.title, e.starts_at, e.all_day FROM event e JOIN payment_mark m
                ON m.household_id = e.household_id
               AND e.dedupe_key >= m.title_key || '|' AND e.dedupe_key < m.title_key || '}'
               AND CASE WHEN m.starts_at = '' THEN e.starts_at >= m.from_date
                        ELSE e.dedupe_key = m.title_key || '|' || m.starts_at END
            WHERE e.household_id = ?1 AND e.dedupe_key = ?3 AND e.source_id IS NOT NULL
           LIMIT 1`,
        ).bind(householdId, item, item.slice(4))
  ).first<{ title: string; starts_at: string; all_day: number }>();
  if (!row) return null;
  const p = { title: row.title, starts_at: row.starts_at, all_day: row.all_day === 1 };
  return { ...p, item, day: dayOf(p, tz), for_ids: [], times: null };
}

/** Which of these are paid, for the date they have now: moved to another date, one is due again. */
export async function paidItems(
  env: Env,
  householdId: string,
  list: { item: string; starts_at: string }[],
): Promise<Map<string, { paid_at: string; paid_by: string | null }>> {
  if (!list.length) return new Map();
  const { results } = await env.DB.prepare(
    `SELECT s.item, s.starts_at, s.paid_at, p.display_name AS paid_by FROM payment_state s
       LEFT JOIN person p ON p.id = s.paid_by
      WHERE s.household_id = ? AND s.paid_at IS NOT NULL
        AND s.item IN (SELECT value FROM json_each(?))`,
  )
    .bind(householdId, JSON.stringify(list.map((x) => x.item)))
    .all<{ item: string; starts_at: string; paid_at: string; paid_by: string | null }>();
  const at = new Map(list.map((x) => [x.item, x.starts_at]));
  return new Map(results.filter((r) => at.get(r.item) === r.starts_at).map((r) => [r.item, r]));
}

const DOS = ["paid", "unpaid", "snooze", "stop"] as const;

async function act(
  env: Env,
  who: { householdId: string; tz: string; personId: string | null },
  item: string,
  what: unknown,
  wait: unknown,
): Promise<Response> {
  if (!DOS.includes(what as (typeof DOS)[number])) bad("bad_do", `One of ${DOS.join(", ")}`);
  const db = env.DB;
  const p = await findPayment(env, who.householdId, who.tz, item);
  if (!p) throw new HttpError(404, "not_found", "That payment isn't there any more");
  const now = Date.now();
  if (what === "paid") {
    await db.batch([
      saveState(env, who.householdId, p, new Date(now).toISOString(), who.personId),
      db
        .prepare("UPDATE payment_alert SET snooze_until = NULL WHERE household_id = ? AND item = ?")
        .bind(who.householdId, item),
    ]);
    return json({ paid: true });
  }
  if (what === "unpaid") {
    await db.batch([
      db
        .prepare(
          "UPDATE payment_state SET paid_at = NULL, paid_by = NULL WHERE household_id = ? AND item = ?",
        )
        .bind(who.householdId, item),
      db
        .prepare("UPDATE payment_alert SET stopped_at = NULL WHERE household_id = ? AND item = ?")
        .bind(who.householdId, item),
    ]);
    return json({ paid: false });
  }
  // Someone else has paid it since this notification arrived: there's nothing left to put off.
  if ((await paidItems(env, who.householdId, [p])).has(item)) return json({ paid: true });
  // A snooze or a stop is one person's own: everyone else it's for still hears.
  if (!who.personId) bad("no_person", "Say whose phone this is first: Family, then tap the person");
  const hh = await settings(env, who.householdId);
  let until: number | null = null;
  if (what === "snooze") {
    if (wait === "tomorrow")
      until = at(addDays(localDate(new Date(now), who.tz), 1), hh.pay_from, who.tz);
    else {
      const mins = wait === undefined || wait === null ? hh.pay_snooze : Number(wait);
      if (!PAY_SNOOZE.includes(mins as (typeof PAY_SNOOZE)[number]))
        bad("bad_minutes", `One of ${PAY_SNOOZE.join(", ")}, or tomorrow`);
      until = now + mins * 60_000;
    }
  }
  await db
    .prepare(
      `INSERT INTO payment_alert (id, household_id, item, starts_at, person_id, act_key, last_at, snooze_until, stopped_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8)
       ON CONFLICT (household_id, item, starts_at, person_id)
       DO UPDATE SET snooze_until = ?7, stopped_at = ?8`,
    )
    .bind(
      newId(),
      who.householdId,
      item,
      p.starts_at,
      who.personId,
      randomKey(),
      until,
      what === "stop" ? new Date(now).toISOString() : null,
    )
    .run();
  return json(until ? { snoozed_until: new Date(until).toISOString() } : { stopped: true });
}

/**
 * POST /api/v0/payments/act?id=…&key=…&do=paid|snooze: a notification's own button. The key,
 * known only to that phone's notification, is the permission.
 */
export async function actFromNotice(env: Env, url: URL): Promise<Response> {
  const q = url.searchParams;
  const row = await env.DB.prepare(
    `SELECT a.household_id, a.item, a.person_id, a.act_key, h.timezone
       FROM payment_alert a JOIN household h ON h.id = a.household_id WHERE a.id = ?`,
  )
    .bind(q.get("id") ?? "")
    .first<{
      household_id: string;
      item: string;
      person_id: string;
      act_key: string;
      timezone: string;
    }>();
  if (!row || !(await safeEqual(q.get("key") ?? "", row.act_key)))
    throw new HttpError(404, "not_found");
  const what = q.get("do");
  if (what !== "paid" && what !== "snooze") bad("bad_do", "paid or snooze");
  return act(
    env,
    { householdId: row.household_id, tz: row.timezone, personId: row.person_id },
    row.item,
    what,
    null,
  );
}

/** Bills are for the adults: not a child's phone, and not a TV. */
async function mayPay(ctx: Ctx): Promise<boolean> {
  return (
    ctx.kind !== "tv" &&
    (await personRole(ctx.env, ctx.householdId, ctx.personId ?? null)) !== "child"
  );
}
async function adultsOnly(ctx: Ctx): Promise<void> {
  if (!(await mayPay(ctx)))
    throw new HttpError(403, "adults_only", "Only an adult's phone can do this");
}

/** POST /api/v0/payments {item, do: paid|unpaid|snooze|stop, minutes?} from the app. */
export async function actOnPayment(request: Request, ctx: Ctx): Promise<Response> {
  await adultsOnly(ctx);
  const body = await readJson(request);
  const item = reqString(body, "item", 400);
  if (!/^(id|key):/.test(item)) bad("bad_item");
  return act(ctx.env, ctx, item, body.do, body.minutes);
}

/** GET /api/v0/payments: what's still to pay, for Today, with this person's own snooze or stop. */
export async function listPayments(ctx: Ctx): Promise<Response> {
  if (!(await mayPay(ctx))) return json({ payments: [] });
  const today = localDate(new Date(), ctx.tz);
  const hh = await settings(ctx.env, ctx.householdId);
  const { open } = await openPayments(ctx, today, addDays(today, hh.pay_before));
  const alerts = new Map(
    (
      await alertsFor(
        ctx,
        open.map((p) => p.item),
      )
    ).map((a) => [alertKey(a, a.person_id), a]),
  );
  return json({
    payments: open.map((p) => {
      const a = alerts.get(alertKey(p, ctx.personId ?? ""));
      return {
        item: p.item,
        title: p.title,
        day: p.day,
        overdue: p.day < today,
        due: dueWords(p, today, ctx.tz),
        snoozed_until:
          a?.snooze_until && a.snooze_until > Date.now()
            ? new Date(a.snooze_until).toISOString()
            : null,
        stopped: Boolean(a?.stopped_at),
      };
    }),
  });
}

/**
 * PUT /api/v0/payments/mark {title, starts_at, on, times?, all?}: ticks an event from a linked
 * calendar, which can't be changed itself. `all` covers every later one of the same name.
 */
export async function markLinked(request: Request, ctx: Ctx): Promise<Response> {
  await adultsOnly(ctx);
  const body = await readJson(request);
  const title = reqString(body, "title", 500);
  const starts = body.starts_at;
  if (!isDate(starts) && !isInstant(starts)) bad("bad_starts_at");
  if (typeof body.on !== "boolean") bad("bad_on", "true or false");
  if (body.times !== undefined && body.times !== null && timesOf(body.times) === null)
    bad("bad_times", `A whole number from 1 to ${MAX_TIMES}`);
  const key = dedupeKey(title, starts as string);
  const cut = key.lastIndexOf("|");
  const name = key.slice(0, cut);
  const start = key.slice(cut + 1);
  const db = ctx.env.DB;
  const steps = [
    db
      .prepare(
        "DELETE FROM payment_mark WHERE household_id = ? AND title_key = ? AND starts_at IN ('', ?)",
      )
      .bind(ctx.householdId, name, start),
    // Unpaid ones already being chased are read again from the calendar at the next reminder.
    db
      .prepare(
        "DELETE FROM payment_state WHERE household_id = ? AND paid_at IS NULL AND item >= ? AND item < ?",
      )
      .bind(ctx.householdId, `key:${name}|`, `key:${name}}`),
  ];
  if (body.on)
    steps.push(
      db
        .prepare(
          "INSERT INTO payment_mark (household_id, title_key, starts_at, from_date, times) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(
          ctx.householdId,
          name,
          body.all === true ? "" : start,
          start.slice(0, 10),
          timesOf(body.times),
        ),
    );
  await db.batch(steps);
  return json({ on: body.on });
}

/** Adds `payment` to the events that are one: whether it's paid, by whom, and how often it reminds. */
export async function withPayments<E extends EventView>(ctx: Ctx, events: E[]): Promise<E[]> {
  if (!events.length) return events;
  const db = ctx.env.DB;
  const { results: marks } = await db
    .prepare(
      "SELECT title_key, starts_at, from_date, times FROM payment_mark WHERE household_id = ?",
    )
    .bind(ctx.householdId)
    .all<{ title_key: string; starts_at: string; from_date: string; times: number | null }>();
  if (!marks.length && !events.some((e) => e.meta?.payment === true)) return events;
  const done = await paidItems(
    ctx.env,
    ctx.householdId,
    events.map((e) => ({ item: payItem(e), starts_at: e.starts_at })),
  );
  return events.map((e) => {
    const item = payItem(e);
    let times: number | null = null;
    let all = false;
    if (e.source === "native") {
      if (e.meta?.payment !== true) return e;
      times = timesOf(e.meta.pay_times);
    } else {
      const key = item.slice(4);
      const m = marks.find(
        (r) =>
          key === `${r.title_key}|${r.starts_at}` ||
          (r.starts_at === "" && key.startsWith(`${r.title_key}|`) && e.starts_at >= r.from_date),
      );
      if (!m) return e;
      times = timesOf(m.times);
      all = m.starts_at === "";
    }
    const p = done.get(item);
    return {
      ...e,
      payment: { item, times, all, paid_at: p?.paid_at ?? null, paid_by: p?.paid_by ?? null },
    };
  });
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The payment settings in PATCH /household, checked: [column, value] pairs to save. */
export function readPaySettings(
  body: Record<string, unknown>,
  now: { pay_from: string; pay_to: string },
): [string, string | number][] {
  const out: [string, string | number][] = [];
  if (body.pay_times !== undefined) {
    if (timesOf(body.pay_times) === null)
      bad("bad_pay_times", `A whole number from 1 to ${MAX_TIMES}`);
    out.push(["pay_times", body.pay_times as number]);
  }
  for (const [k, list] of [
    ["pay_before", PAY_BEFORE],
    ["pay_snooze", PAY_SNOOZE],
  ] as const)
    if (body[k] !== undefined) {
      if (!(list as readonly unknown[]).includes(body[k]))
        bad(`bad_${k}`, `One of ${list.join(", ")}`);
      out.push([k, body[k] as number]);
    }
  if (body.pay_from !== undefined || body.pay_to !== undefined) {
    const from = body.pay_from ?? now.pay_from;
    const to = body.pay_to ?? now.pay_to;
    if (typeof from !== "string" || typeof to !== "string" || !TIME.test(from) || !TIME.test(to))
      bad("bad_pay_hours", "Times like 09:00 and 20:00");
    if (from >= to) bad("bad_pay_hours", "The last reminder has to be after the first");
    out.push(["pay_from", from], ["pay_to", to]);
  }
  return out;
}
