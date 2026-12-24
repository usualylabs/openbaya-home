// Repeats: making one from an entry, and turning one back into an entry on its day. What a repeat
// copied can go stale before its day comes (a category deleted, a rate moved, an amount changed),
// so it's brought up to date here instead of failing or posting a wrong figure.
import { HttpError, newId, nowIso } from "../http";
import type { MoneyCtx } from "./access";
import { allRates, convert, type Rate } from "./everyday";
import { nextDate, repeatDay, repeatKind, templateOf } from "./model";
import { splitByWeights } from "./plan";
import type { Change, Row, Snapshot } from "./store";

/** The change that makes a repeat from an entry, starting from the next one. */
export function repeatChange(ctx: MoneyCtx, s: Snapshot, every: string): Change {
  const id = newId();
  const date = String(s.row.date);
  const day = repeatDay(date, every);
  return {
    entity: "recurring",
    id,
    before: null,
    after: {
      row: {
        id,
        household_id: ctx.householdId,
        template: JSON.stringify(templateOf(s)),
        every,
        day,
        next_date: nextDate(date, every, day),
        active: 1,
        mode: "remind",
        kind: repeatKind(s.row.type),
        updated_at: nowIso(),
      },
    },
    summary: `Repeat ${String(s.row.type)} ${(Number(s.row.amount_minor) / 100).toFixed(2)} on ${date}`,
  };
}

/** A repeat's template for another amount: its parts and what a transfer brings in keep their shares. */
export function withAmount(t: Row, amount: number): Row {
  const was = Number(t.amount_minor);
  const out: Row = { ...t, amount_minor: amount };
  if (amount === was) return out;
  const parts = (t.splits as { category_id: string | null; amount_minor: number }[]) ?? [];
  if (parts.length) {
    const shares = splitByWeights(
      amount,
      parts.map((p) => Number(p.amount_minor)),
    );
    out.splits = parts
      .map((p, i) => ({ ...p, amount_minor: shares[i]! }))
      .filter((p) => p.amount_minor > 0);
  }
  if (t.received_minor != null && was)
    out.received_minor = Math.round((Number(t.received_minor) * amount) / was);
  return out;
}

/** Templates without what's been deleted since: the money still moves, the label is just blank. */
export async function usableTemplates(ctx: MoneyCtx, list: Row[]): Promise<Row[]> {
  const parts = (t: Row) => (t.splits as { category_id: string | null }[]) ?? [];
  const tags = (t: Row) => (t.tags as string[]) ?? [];
  const ids = [
    ...new Set(
      list
        .flatMap((t) => [
          t.category_id,
          t.payee_id,
          ...tags(t),
          ...parts(t).map((p) => p.category_id),
        ])
        .filter(Boolean),
    ),
  ];
  if (!ids.length) return list;
  const { results } = await ctx.env.DB.prepare(
    `SELECT id FROM money_category WHERE household_id = ?1 AND id IN (SELECT value FROM json_each(?2))
     UNION ALL SELECT id FROM money_payee WHERE household_id = ?1 AND id IN (SELECT value FROM json_each(?2))
     UNION ALL SELECT id FROM money_tag WHERE household_id = ?1 AND id IN (SELECT value FROM json_each(?2))`,
  )
    .bind(ctx.householdId, JSON.stringify(ids))
    .all<{ id: string }>();
  const here = new Set(results.map((r) => r.id));
  const ok = (id: unknown) => (id && here.has(String(id)) ? id : null);
  return list.map((t) => ({
    ...t,
    category_id: ok(t.category_id),
    payee_id: ok(t.payee_id),
    tags: tags(t).filter(ok),
    splits: parts(t).map((p) => ({ ...p, category_id: ok(p.category_id) })),
  }));
}

/** What several postings in one request share, so each is read once. */
export interface Posting {
  currency?: Map<string, string>;
  rates?: Rate[];
}

/**
 * The entry a repeat makes on `date`. A transfer between currencies brings in what the latest rate
 * says; without a rate, the same share as when the repeat was made; without either it can't post.
 */
export async function postingOf(
  ctx: MoneyCtx,
  template: Row,
  on: { date: string; amount?: number },
  shared: Posting = {},
): Promise<Row> {
  const t: Row = {
    ...withAmount(template, on.amount ?? Number(template.amount_minor)),
    date: on.date,
  };
  if (t.type !== "transfer") return t;
  shared.currency ??= new Map(
    (
      await ctx.env.DB.prepare("SELECT id, currency FROM money_account WHERE household_id = ?")
        .bind(ctx.householdId)
        .all<{ id: string; currency: string }>()
    ).results.map((a) => [a.id, a.currency]),
  );
  const from = shared.currency.get(String(t.account_id));
  const to = shared.currency.get(String(t.transfer_account_id));
  if (!from || !to || from === to) return t;
  shared.rates ??= await allRates(ctx);
  const received =
    convert(Number(t.amount_minor), from, to, shared.rates, on.date) ??
    (t.received_minor as number | null);
  if (!received)
    throw new HttpError(400, "no_rate", `There's no exchange rate from ${from} to ${to} yet`);
  return { ...t, received_minor: received };
}
