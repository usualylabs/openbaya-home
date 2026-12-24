// Critical items (events and to-dos): the notification repeats, up to the family's
// alert_repeats times alert_gap seconds apart, until someone taps "Got it".
import { safeEqual } from "./secrets";
import type { Env } from "./env";
import type { Ctx } from "./household";
import { bad, HttpError, json, newId, readJson } from "./http";
import { deliver, type Notice, type Row } from "./notify";
import { voiceOut } from "./voice";
import { localDate } from "./time";

export const GAPS = [30, 60, 120, 300] as const;

function randomKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(
    /[+/=]/g,
    (c) => ({ "+": "-", "/": "_" })[c] ?? "",
  );
}

/**
 * Starts repeating alerts for one item, once: to each person it's for who has notifications on
 * a device, else to the adults. Returns how many people it was started for (0 if already started).
 */
export async function startCritical(
  env: Env,
  householdId: string,
  itemKey: string,
  personIds: string[],
  notice: { title: string; body?: string; url?: string },
  now: number,
  /** A private item: only ever to these people, never to the other adults instead. */
  only = false,
): Promise<number> {
  const { results: people } = await env.DB.prepare(
    `SELECT p.id, p.role,
            EXISTS (SELECT 1 FROM device d JOIN push_subscription s ON s.device_id = d.id
                     WHERE d.person_id = p.id AND d.critical_alerts = 1) AS reachable
       FROM person p WHERE p.household_id = ?`,
  )
    .bind(householdId)
    .all<{ id: string; role: string; reachable: number }>();
  const adults = people.filter((p) => p.role === "adult").map((p) => p.id);
  const to = new Set<string>();
  if (only) personIds.forEach((id) => to.add(id));
  else
    for (const id of personIds.length ? personIds : adults) {
      const p = people.find((x) => x.id === id);
      if (p?.reachable) to.add(id);
      else adults.forEach((a) => to.add(a));
    }
  if (!to.size && !only) adults.forEach((a) => to.add(a));
  let started = 0;
  for (const person of to) {
    const r = await env.DB.prepare(
      `INSERT INTO critical_alert (id, household_id, item_key, person_id, title, body, url, ack_key, next_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (item_key, person_id) DO NOTHING`,
    )
      .bind(
        newId(),
        householdId,
        itemKey,
        person,
        notice.title.slice(0, 120),
        notice.body?.slice(0, 200) ?? null,
        notice.url ?? "/#today",
        randomKey(),
        now,
      )
      .run();
    started += r.meta.changes ?? 0;
  }
  return started;
}

interface AlertRow {
  id: string;
  household_id: string;
  item_key: string;
  person_id: string;
  title: string;
  body: string | null;
  url: string | null;
  ack_key: string;
  sends: number;
  repeats: number;
  gap: number;
}

/** Sends every alert that is due now. Returns the number sent. */
export async function sendDueCritical(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.household_id, a.item_key, a.person_id, a.title, a.body, a.url, a.ack_key, a.sends,
            h.alert_repeats AS repeats, h.alert_gap AS gap
       FROM critical_alert a JOIN household h ON h.id = a.household_id
      WHERE a.acked_at IS NULL AND a.next_at <= ? AND a.sends < h.alert_repeats`,
  )
    .bind(now)
    .all<AlertRow>();
  let sent = 0;
  for (const a of results) {
    if (!(await stillCritical(env, a.item_key))) {
      await env.DB.prepare("UPDATE critical_alert SET acked_at = ? WHERE id = ?")
        .bind(new Date(now).toISOString(), a.id)
        .run();
      continue;
    }
    const left = a.repeats - a.sends - 1;
    const notice: Notice = {
      title: `‼️ ${a.title}`,
      body: [a.body, left ? `Tap Got it to stop (${left} more)` : "Last reminder"]
        .filter(Boolean)
        .join(" · "),
      url: a.url ?? "/#today",
      tag: `critical:${a.item_key}`,
      critical: true,
      ack: `/api/v0/alerts/ack?id=${a.id}&key=${a.ack_key}`,
    };
    await env.DB.prepare("UPDATE critical_alert SET sends = sends + 1, next_at = ? WHERE id = ?")
      .bind(now + a.gap * 1000, a.id)
      .run();
    const { results: subs } = await env.DB.prepare(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth
         FROM push_subscription s JOIN device d ON d.id = s.device_id
        WHERE d.household_id = ? AND d.person_id = ? AND d.critical_alerts = 1`,
    )
      .bind(a.household_id, a.person_id)
      .all<Row>();
    sent += (await deliver(env, subs, notice)).sent;
    // The Echos say it once, not every repeat.
    if (a.sends === 0 && !(await isPrivate(env, a.item_key)))
      await voiceOut(
        env,
        a.household_id,
        { title: a.title, body: a.body ?? undefined },
        { critical: true },
      ).catch((err) => console.error("voice failed", err));
  }
  return sent;
}

/** Whether an alert is for someone's private to-do: never said aloud or shown to the others. */
async function isPrivate(env: Env, itemKey: string): Promise<boolean> {
  const [kind, id] = itemKey.split(":");
  if (kind !== "chore") return false;
  return Boolean(
    await env.DB.prepare("SELECT 1 FROM chore WHERE id = ? AND visibility = 'private'")
      .bind(id)
      .first(),
  );
}

/** False once the item is deleted, done, or no longer marked critical. */
async function stillCritical(env: Env, itemKey: string): Promise<boolean> {
  const [kind, id] = itemKey.split(":");
  if (kind === "chore")
    return Boolean(
      await env.DB.prepare("SELECT 1 FROM chore WHERE id = ? AND critical = 1 AND done_at IS NULL")
        .bind(id)
        .first(),
    );
  if (kind === "test") return true;
  if (kind === "event")
    return Boolean(
      await env.DB.prepare(
        "SELECT 1 FROM event WHERE id = ? AND json_extract(meta, '$.critical') = 1",
      )
        .bind(id)
        .first(),
    );
  return true;
}

/** The next time an alert is due, if any is still running. */
async function nextDue(env: Env): Promise<number | null> {
  const row = await env.DB.prepare(
    `SELECT MIN(a.next_at) AS at FROM critical_alert a JOIN household h ON h.id = a.household_id
      WHERE a.acked_at IS NULL AND a.sends < h.alert_repeats`,
  ).first<{ at: number | null }>();
  return row?.at ?? null;
}

/**
 * The cron runs once a minute; gaps can be 30 seconds. So this keeps sending through the
 * minute, sleeping until the next one is due, and stops before the next cron run starts.
 */
export async function runCritical(
  env: Env,
  start = Date.now(),
  budgetMs = 55_000,
): Promise<number> {
  let sent = await sendDueCritical(env, Date.now());
  for (;;) {
    const at = await nextDue(env);
    if (at === null || at - start > budgetMs) return sent;
    const wait = at - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    sent += await sendDueCritical(env, Date.now());
  }
}

/** To-dos marked critical start alerting on their due day (or at once when undated). */
export async function runCriticalChores(env: Env, ctx: Ctx, now: number): Promise<number> {
  const today = localDate(new Date(now), ctx.tz);
  const { results } = await env.DB.prepare(
    `SELECT id, title, assignee_id, due_on, visibility, created_by FROM chore
      WHERE household_id = ? AND critical = 1 AND done_at IS NULL
        AND (due_on IS NULL OR due_on <= ?)`,
  )
    .bind(ctx.householdId, today)
    .all<{
      id: string;
      title: string;
      assignee_id: string | null;
      due_on: string | null;
      visibility: string;
      created_by: string | null;
    }>();
  let started = 0;
  for (const c of results) {
    const own = c.visibility === "private";
    if (own && !c.created_by) continue;
    started += await startCritical(
      env,
      ctx.householdId,
      `chore:${c.id}:${c.due_on ?? ""}`,
      own ? [c.created_by!] : c.assignee_id ? [c.assignee_id] : [],
      { title: c.title, body: "To do", url: "/#chores" },
      now,
      own,
    );
  }
  return started;
}

/**
 * POST /api/v0/alerts/ack?id=…&key=… (from the notification, no sign-in) or
 * POST /api/v0/alerts/{id}/ack (signed in): stops the alert for everyone it went to.
 */
export async function ackAlert(
  env: Env,
  id: string,
  key: string | null,
  ctx?: Ctx,
): Promise<Response> {
  const row = await env.DB.prepare(
    "SELECT household_id, item_key, ack_key, person_id FROM critical_alert WHERE id = ?",
  )
    .bind(id)
    .first<{ household_id: string; item_key: string; ack_key: string; person_id: string }>();
  if (!row) throw new HttpError(404, "not_found");
  if (ctx ? ctx.householdId !== row.household_id : !(await safeEqual(key ?? "", row.ack_key)))
    throw new HttpError(404, "not_found");
  await env.DB.prepare(
    `UPDATE critical_alert SET acked_at = ?, acked_by = ?
      WHERE household_id = ? AND item_key = ? AND acked_at IS NULL`,
  )
    .bind(new Date().toISOString(), ctx?.personId ?? row.person_id, row.household_id, row.item_key)
    .run();
  return json({ acked: true });
}

/** GET /api/v0/alerts: critical alerts still running in the family, for the app's banner. */
export async function listAlerts(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT MIN(a.id) AS id, a.item_key, a.title, a.body, a.url, MAX(a.sends) AS sends,
            group_concat(p.display_name, ', ') AS sent_to
       FROM critical_alert a JOIN household h ON h.id = a.household_id
       LEFT JOIN person p ON p.id = a.person_id
      WHERE a.household_id = ?1 AND a.acked_at IS NULL AND a.sends < h.alert_repeats
        AND NOT EXISTS (SELECT 1 FROM chore c
                         WHERE c.household_id = ?1 AND c.visibility = 'private'
                           AND c.created_by IS NOT ?2
                           AND substr(a.item_key, 1, length(c.id) + 7) = 'chore:' || c.id || ':')
      GROUP BY a.item_key, a.title, a.body, a.url`,
  )
    .bind(ctx.householdId, ctx.personId)
    .all();
  return json({ alerts: results });
}

export function readGap(value: unknown): number {
  if (!GAPS.includes(value as (typeof GAPS)[number]))
    bad("bad_alert_gap", `One of ${GAPS.join(", ")}`);
  return value as number;
}

/** PUT /api/v0/events/{id}/source {text?, image?}: what the event was read from. */
export async function putSource(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const own = await ctx.env.DB.prepare("SELECT 1 FROM event WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .first();
  if (!own) throw new HttpError(404, "not_found");
  const body = await readJson(request, 1_600_000);
  const text = typeof body.text === "string" ? body.text.slice(0, 20_000) : null;
  const image = typeof body.image === "string" ? body.image : null;
  if (
    image &&
    (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image) ||
      image.length > 1_500_000)
  )
    bad("bad_image", "A JPEG, PNG or WebP under about 1 MB");
  if (!text && !image) bad("empty_source");
  await ctx.env.DB.prepare(
    `INSERT INTO event_source (event_id, household_id, text, image) VALUES (?, ?, ?, ?)
     ON CONFLICT (event_id) DO UPDATE SET text = excluded.text, image = excluded.image`,
  )
    .bind(id, ctx.householdId, text, image)
    .run();
  return json({ saved: true }, 201);
}

/** GET /api/v0/events/{id}/source */
export async function getSource(id: string, ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare(
    "SELECT text, image, created_at FROM event_source WHERE event_id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first();
  if (!row) throw new HttpError(404, "not_found");
  return json(row);
}

/** Stops every alert whose item starts with this, e.g. "chore:<id>:" or "event:<id>:". */
export async function stopCritical(env: Env, householdId: string, prefix: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE critical_alert SET acked_at = ? WHERE household_id = ? AND acked_at IS NULL
        AND substr(item_key, 1, ?) = ?`,
  )
    .bind(new Date().toISOString(), householdId, prefix.length, prefix)
    .run();
}

/**
 * POST /api/v0/alerts/test {person_id?}: a real critical alert titled as a test, to one person
 * (or the adults). It repeats like any other until someone taps Got it.
 */
export async function testCritical(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const person = typeof body.person_id === "string" ? body.person_id : null;
  const now = Date.now();
  const started = await startCritical(
    ctx.env,
    ctx.householdId,
    `test:${newId()}`,
    person ? [person] : [],
    { title: "Test critical alert", body: "Just a test. Tap Got it to stop it", url: "/#family" },
    now,
  );
  const sent = await sendDueCritical(ctx.env, now);
  const { results } = await ctx.env.DB.prepare(
    `SELECT DISTINCT p.display_name AS name FROM critical_alert a JOIN person p ON p.id = a.person_id
      WHERE a.household_id = ? AND a.item_key LIKE 'test:%' AND a.acked_at IS NULL
        AND a.created_at >= ?`,
  )
    .bind(ctx.householdId, new Date(now - 5000).toISOString())
    .all<{ name: string }>();
  return json({ started, sent, to: results.map((r) => r.name) });
}
