// Coming up (M4, issues #61 and #66): events after today that are within their kind's
// lead time (a birthday a week out, a renewal two months out), or that have prep items
// to do this week. Today's "Coming up" section and the Friday look-ahead push (#60)
// both use this, so they always agree.
import { withPayments } from "./payments";
import type { Env } from "./env";
import { eventsBetween, KINDS, type EventView, type Kind } from "./events";
import type { Ctx } from "./household";
import { json } from "./http";
import { addDays, localDate } from "./time";

/** Days ahead each kind first shows in Coming up. 0 means only when it has prep to do. */
export const DEFAULT_LEADS: Record<Kind, number> = {
  birthday: 7,
  school: 3,
  appointment: 1,
  renewal: 60,
  social: 3,
  observance: 7,
  club: 1,
  vacation: 14,
  bin: 0,
  lunch: 0,
  packed: 1,
  other: 0,
};
export const MAX_LEAD = 90;
/** Anything with prep items shows this far ahead, whatever its kind. */
const PREP_WINDOW = 7;

export interface ComingItem {
  event: EventView;
  date: string; // YYYY-MM-DD, household time
  days: number; // from today: 1 = tomorrow
  prep: { done: number; total: number };
}

export function cleanLeads(value: unknown): Record<Kind, number> {
  const leads = { ...DEFAULT_LEADS };
  if (value && typeof value === "object")
    for (const kind of KINDS) {
      const n = (value as Record<string, unknown>)[kind];
      if (Number.isInteger(n) && (n as number) >= 0 && (n as number) <= MAX_LEAD)
        leads[kind] = n as number;
    }
  return leads;
}

/** The household's lead times, kept on its look-ahead rule so they're edited with reminders. */
export async function householdLeads(env: Env, householdId: string): Promise<Record<Kind, number>> {
  const row = await env.DB.prepare(
    `SELECT trigger_json FROM rule WHERE household_id = ?
      AND json_extract(trigger_json, '$.when') = 'lookahead' LIMIT 1`,
  )
    .bind(householdId)
    .first<{ trigger_json: string }>();
  return cleanLeads(
    row ? (JSON.parse(row.trigger_json) as { lead_days?: unknown }).lead_days : null,
  );
}

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export async function comingUp(
  ctx: Ctx,
  today: string,
  leads: Record<Kind, number>,
): Promise<ComingItem[]> {
  const horizon = Math.max(PREP_WINDOW, ...Object.values(leads));
  const tomorrow = addDays(today, 1);
  // A payment made early has nothing left to come up.
  const events = (await withPayments(ctx, await eventsBetween(ctx, tomorrow, horizon))).filter(
    (e) => !e.payment?.paid_at,
  );
  const dated = events
    .map((event) => {
      const date = event.all_day
        ? event.starts_at.slice(0, 10)
        : localDate(new Date(event.starts_at), ctx.tz);
      return { event, date, days: daysBetween(today, date) };
    })
    .filter((e) => e.days >= 1 && e.days <= horizon);

  // Prep progress for those events; private items count only for their owner.
  const prep = new Map<string, { done: number; total: number }>();
  if (dated.length) {
    const { results } = await ctx.env.DB.prepare(
      `SELECT event_id, COUNT(*) AS total, SUM(done_at IS NOT NULL) AS done FROM chore
        WHERE household_id = ? AND event_id IS NOT NULL
          AND (visibility = 'family' OR created_by = ?)
        GROUP BY event_id`,
    )
      .bind(ctx.householdId, ctx.personId ?? "")
      .all<{ event_id: string; total: number; done: number }>();
    for (const r of results) prep.set(r.event_id, { done: r.done, total: r.total });
  }

  return dated
    .map((e) => ({ ...e, prep: prep.get(e.event.id) ?? { done: 0, total: 0 } }))
    .filter(
      (e) => e.days <= leads[e.event.kind] || (e.prep.total > e.prep.done && e.days <= PREP_WINDOW),
    )
    .sort(
      (a, b) => a.date.localeCompare(b.date) || a.event.starts_at.localeCompare(b.event.starts_at),
    );
}

/** GET /api/v0/coming-up */
export async function getComingUp(ctx: Ctx): Promise<Response> {
  const leads = await householdLeads(ctx.env, ctx.householdId);
  const items = await comingUp(ctx, localDate(new Date(), ctx.tz), leads);
  return json({ leads, items });
}
