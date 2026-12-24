// M16 Money: returns and warranties, and the usual items at a shop.
import { bad, json, nowIso, readJson } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { itemKey } from "./insights";
import { createTxnRow } from "./model";
import * as P from "./plan";
import { visible } from "./privacy";
import { commit, snapshot, type Change, type Snapshot } from "./store";

/** Days before a return date when it's worth a reminder. */
export const RETURN_WARN_DAYS = 3;

// ---------- returns and warranties ----------

/**
 * GET money/returns: purchases still waiting on a return decision, and warranties still running,
 * soonest first; "soon" when a return date is three days away or less.
 */
export async function listReturns(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const today = todayOf(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.id, t.date, t.amount_minor, t.note, t.return_by, t.warranty_until, t.return_state,
            t.account_id, a.currency, p.name AS payee,
            (SELECT r.id FROM money_receipt r WHERE r.txn_id = t.id ORDER BY r.created_at LIMIT 1) AS receipt_id
       FROM money_txn t JOIN money_account a ON a.id = t.account_id
       LEFT JOIN money_payee p ON p.id = t.payee_id
      WHERE t.household_id = ? AND (a.owner_id IS NULL OR a.owner_id = ?)
        AND ((t.return_by IS NOT NULL AND t.return_state IS NULL AND t.return_by >= ?)
             OR (t.warranty_until IS NOT NULL AND t.warranty_until >= ? AND COALESCE(t.return_state, '') <> 'returned'))
      ORDER BY COALESCE(CASE WHEN t.return_state IS NULL THEN t.return_by END, t.warranty_until)
      LIMIT 300`,
  )
    .bind(ctx.householdId, ctx.personId, P.addDays(today, -1), today)
    .all<Record<string, unknown>>();
  return json({ items: results.map((r) => returnState(r, today)) });
}

/** How long is left, and whether the return date is close enough for a reminder. */
export function returnState(r: Record<string, unknown>, today: string) {
  const days = (d: unknown) =>
    typeof d === "string"
      ? Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000)
      : null;
  const returnOpen = r.return_by && !r.return_state;
  const returnDays = returnOpen ? days(r.return_by) : null;
  return {
    ...r,
    return_days: returnDays,
    warranty_days: days(r.warranty_until),
    soon: returnDays !== null && returnDays >= 0 && returnDays <= RETURN_WARN_DAYS,
  };
}

/**
 * POST money/txns/{id}/return {state:"returned"|"kept", refund_minor?, account_id?, date?}:
 * the decision; a refund adds the money coming back as income ("Refunds", when there is one).
 */
export async function setReturn(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const state = body.state === "returned" || body.state === "kept" ? body.state : bad("bad_state");
  const before = await visible(ctx, "txn", id);
  if (before.row.type !== "expense") bad("bad_txn_id");
  const after: Snapshot = structuredClone(before!);
  after.row.return_state = state;
  after.row.updated_at = nowIso();
  const changes: Change[] = [
    {
      entity: "txn",
      id,
      before,
      after,
      summary:
        state === "returned"
          ? `Returned: ${before!.row.note ?? "a purchase"}`
          : `Kept: ${before!.row.note ?? "a purchase"}`,
    },
  ];
  if (state === "returned" && body.refund_minor !== undefined) {
    const refunds = await ctx.env.DB.prepare(
      "SELECT id FROM money_category WHERE household_id = ? AND kind = 'income' AND name = 'Refunds' LIMIT 1",
    )
      .bind(ctx.householdId)
      .first<{ id: string }>();
    const refund = await createTxnRow(ctx, {
      type: "income",
      account_id: body.account_id ?? before!.row.account_id,
      amount_minor: body.refund_minor,
      date: body.date ?? todayOf(ctx),
      payee_id: before!.row.payee_id ?? null,
      category_id: refunds?.id ?? null,
      note: `Refund: ${before!.row.note ?? "a returned purchase"}`.slice(0, 500),
    });
    changes.push({
      entity: "txn",
      id: String(refund.row.id),
      before: null,
      after: refund,
      summary: String(refund.row.note),
    });
  }
  await commit(ctx, changes);
  return json({ ok: true, state });
}

// ---------- the usual items at a shop ----------

export interface UsualItem {
  key: string;
  name: string;
  price_minor: number;
  category_id: string | null;
  times: number;
  choice: "always" | null;
}

/**
 * The usual items from a shop's recent receipts (newest first): an item bought on two or more
 * of them, or one marked "always", at its latest price; never one marked "never". Offered only
 * after two receipts with items.
 */
export function usualFrom(
  receipts: { name: string; price_minor: number; category_id?: string | null }[][],
  prefs: Map<string, "always" | "never">,
): UsualItem[] {
  if (receipts.length < 2) return [];
  const seen = new Map<string, UsualItem>();
  for (const items of receipts) {
    const once = new Set<string>();
    for (const it of items) {
      if (!it?.name || !(it.price_minor > 0)) continue;
      const key = itemKey(it.name);
      if (!key || once.has(key)) continue;
      once.add(key);
      const s = seen.get(key);
      if (s) s.times++;
      else
        seen.set(key, {
          key,
          name: it.name,
          price_minor: it.price_minor,
          category_id: it.category_id ?? null,
          times: 1,
          choice: null,
        });
    }
  }
  return [...seen.values()]
    .filter((x) => prefs.get(x.key) !== "never" && (x.times >= 2 || prefs.get(x.key) === "always"))
    .map((x) => ({ ...x, choice: prefs.get(x.key) === "always" ? ("always" as const) : null }))
    .sort(
      (a, b) =>
        (b.choice ? 1 : 0) - (a.choice ? 1 : 0) ||
        b.times - a.times ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 40);
}

async function payeeOf(ctx: MoneyCtx, id: string) {
  const p = await ctx.env.DB.prepare(
    "SELECT id, name FROM money_payee WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{ id: string; name: string }>();
  if (!p) bad("bad_payee_id");
  return p!;
}

/** GET money/payees/{id}/usual */
export async function usualItems(id: string, ctx: MoneyCtx): Promise<Response> {
  await payeeOf(ctx, id);
  const [recent, prefs] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `SELECT t.items FROM money_txn t JOIN money_account a ON a.id = t.account_id
        WHERE t.household_id = ? AND t.payee_id = ? AND t.items IS NOT NULL
          AND (a.owner_id IS NULL OR a.owner_id = ?)
        ORDER BY t.date DESC, t.created_at DESC LIMIT 10`,
    ).bind(ctx.householdId, id, ctx.personId),
    ctx.env.DB.prepare(
      "SELECT item_key, choice FROM money_item_pref WHERE household_id = ? AND payee_id = ?",
    ).bind(ctx.householdId, id),
  ]);
  const receipts = (recent!.results as { items: string }[])
    .map((r) => {
      try {
        const v = JSON.parse(r.items);
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    })
    .filter((x) => x.length);
  const pref = new Map(
    (prefs!.results as { item_key: string; choice: "always" | "never" }[]).map((p) => [
      p.item_key,
      p.choice,
    ]),
  );
  return json({ items: usualFrom(receipts, pref), receipts: receipts.length });
}

/** PUT money/payees/{id}/usual {name, choice: "always"|"never"|null} */
export async function setUsualPref(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  await payeeOf(ctx, id);
  if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 120) bad("bad_name");
  const key = itemKey(String(body.name));
  if (body.choice === null) {
    await ctx.env.DB.prepare(
      "DELETE FROM money_item_pref WHERE household_id = ? AND payee_id = ? AND item_key = ?",
    )
      .bind(ctx.householdId, id, key)
      .run();
    return json({ ok: true });
  }
  if (body.choice !== "always" && body.choice !== "never") bad("bad_choice");
  await ctx.env.DB.prepare(
    `INSERT INTO money_item_pref (household_id, payee_id, item_key, choice, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (household_id, payee_id, item_key) DO UPDATE SET choice = excluded.choice, updated_at = excluded.updated_at`,
  )
    .bind(ctx.householdId, id, key, body.choice, nowIso())
    .run();
  return json({ ok: true });
}
