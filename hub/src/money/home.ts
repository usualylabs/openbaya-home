// M16 Money: the pulse at the top of Money's home (and "Spent this month" on Today, for adults
// with Money unlocked): spent so far this period, what's left of the plan, and the same point
// last period.
import { json } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { allRates, convert } from "./everyday";
import { readSettings } from "./model";
import * as P from "./plan";
import { getBudget } from "./planning";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Days from a to b. */
const between = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** How this period compares with the same point last period, as a whole percentage. */
export function pace(now: number, last: number): number | null {
  if (last <= 0) return null;
  return Math.round(((now - last) / last) * 100);
}

/** GET money/pulse */
export async function getPulse(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const today = q.get("today") && DATE_RE.test(q.get("today")!) ? q.get("today")! : todayOf(ctx);
  const budget = (await (
    await getBudget(
      new Request(`https://hub.local/api/v0/money/budget?date=${today}&today=${today}`),
      ctx,
    )
  ).json()) as {
    period: { start: string; end: string };
    spent_minor: number;
    lines: unknown[];
    overall: { planned: number; left: number; used_pct: number; safe_per_day: number | null };
  };
  const period = budget.period;
  const prev = (await (
    await getBudget(
      new Request(`https://hub.local/api/v0/money/budget?date=${P.addDays(period.start, -1)}`),
      ctx,
    )
  ).json()) as { period: { start: string; end: string } };
  // Last period up to the same day (or its end, when it was shorter).
  const sameDay = P.addDays(prev.period.start, between(period.start, today));
  const lastTo = sameDay > prev.period.end ? prev.period.end : sameDay;
  const settings = await readSettings(ctx);
  const base = String(settings.base_currency);
  const rates = await allRates(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT a.currency AS cur, SUM(t.amount_minor) AS amt
       FROM money_txn t JOIN money_account a ON a.id = t.account_id
      WHERE t.household_id = ?1 AND (a.owner_id IS NULL OR a.owner_id = ?2)
        AND t.type = 'expense' AND t.to_finish = 0 AND t.date BETWEEN ?3 AND ?4
      GROUP BY a.currency`,
  )
    .bind(ctx.householdId, ctx.personId, prev.period.start, lastTo)
    .all<{ cur: string; amt: number }>();
  const last = results.reduce((a, r) => a + (convert(r.amt, r.cur, base, rates, lastTo) ?? 0), 0);
  const hasPlan = budget.lines.length > 0;
  return json({
    currency: base,
    period,
    spent_minor: budget.spent_minor,
    last_minor: last,
    last_to: lastTo,
    pace_pct: pace(budget.spent_minor, last),
    plan: hasPlan
      ? {
          planned_minor: budget.overall.planned,
          left_minor: budget.overall.left,
          used_pct: budget.overall.used_pct,
          safe_per_day: budget.overall.safe_per_day,
        }
      : null,
  });
}
