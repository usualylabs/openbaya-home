// M16 Money: family money. Split a bill, money lent and borrowed, and work claims.
//
// The money that is out sits in a holding account (a wallet marked in meta: "Owed to me",
// "I owe", "Work claims"), moved there by an ordinary transfer. So it never counts as
// spending, balances stay right, and paying back is a transfer home. The money_iou row says
// who owes what. Private accounts get private holding accounts, so one adult's lending stays
// theirs.
import { bad, json, newId, nowIso, optString, readJson, reqString } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { createTxnRow } from "./model";
import * as P from "./plan";
import { commit, snapshot, type Change, type Snapshot } from "./store";

export type Holding = "owed" | "owe" | "claims";
const HOLDING_NAME: Record<Holding, string> = {
  owed: "Owed to me",
  owe: "I owe",
  claims: "Work claims",
};
const KIND_HOLDING: Record<string, Holding> = { lent: "owed", borrowed: "owe", claim: "claims" };
/** Days before an unsettled one is worth a nudge. */
export const NUDGE_DAYS = { lent: 14, borrowed: 14, claim: 30 } as const;

// ---------- split maths ----------

export interface Part {
  amount_minor?: number;
  shares?: number;
}

/**
 * Splits a total into parts that always add up to it exactly. Equally, or by shares (largest
 * remainder: the spare pennies go to the parts that lost most to rounding, earliest first), or
 * by amounts that must already add up.
 */
export function splitAmounts(
  total: number,
  parts: Part[],
  mode: "equal" | "shares" | "amount",
): number[] {
  if (!Number.isInteger(total) || total <= 0) throw new Error("bad_total");
  if (!parts.length || parts.length > 50) throw new Error("bad_parts");
  if (mode === "amount") {
    const a = parts.map((p) => p.amount_minor ?? NaN);
    if (a.some((v) => !Number.isInteger(v) || v < 0)) throw new Error("bad_amount");
    if (a.reduce((x, y) => x + y, 0) !== total) throw new Error("amounts_dont_add_up");
    return a;
  }
  const w = parts.map((p) => (mode === "equal" ? 1 : (p.shares ?? NaN)));
  if (w.some((v) => !(v >= 0) || !Number.isFinite(v))) throw new Error("bad_shares");
  const sum = w.reduce((x, y) => x + y, 0);
  if (!(sum > 0)) throw new Error("bad_shares");
  const exact = w.map((v) => (total * v) / sum);
  const out = exact.map(Math.floor);
  let spare = total - out.reduce((x, y) => x + y, 0);
  const order = exact
    .map((v, i) => ({ i, r: v - Math.floor(v) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; spare > 0; k = (k + 1) % order.length, spare--) out[order[k]!.i]! += 1;
  return out;
}

// ---------- holding accounts ----------

async function account(ctx: MoneyCtx, id: unknown, key = "account_id") {
  if (typeof id !== "string") bad(`bad_${key}`);
  const a = await ctx.env.DB.prepare(
    `SELECT id, currency, owner_id, archived FROM money_account
      WHERE id = ? AND household_id = ? AND (owner_id IS NULL OR owner_id = ?)`,
  )
    .bind(id, ctx.householdId, ctx.personId)
    .first<{ id: string; currency: string; owner_id: string | null; archived: number }>();
  if (!a || a.archived) bad(`bad_${key}`);
  return a!;
}

/** The holding account for this kind, currency and owner; made the first time it's needed. */
export async function holdingAccount(
  ctx: MoneyCtx,
  kind: Holding,
  currency: string,
  ownerId: string | null,
): Promise<string> {
  const found = await ctx.env.DB.prepare(
    `SELECT id FROM money_account WHERE household_id = ? AND type = 'wallet' AND currency = ?
        AND json_extract(meta, '$.holding') = ? AND owner_id IS ? AND archived = 0 LIMIT 1`,
  )
    .bind(ctx.householdId, currency, kind, ownerId)
    .first<{ id: string }>();
  if (found) return found.id;
  const base = await ctx.env.DB.prepare(
    "SELECT base_currency FROM money_settings WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ base_currency: string }>();
  const id = newId();
  const name =
    HOLDING_NAME[kind] + (base && base.base_currency !== currency ? ` (${currency})` : "");
  await commit(ctx, [
    {
      entity: "account",
      id,
      before: null,
      after: {
        row: {
          id,
          household_id: ctx.householdId,
          name,
          type: "wallet",
          currency,
          opening_minor: 0,
          opening_date: todayOf(ctx),
          owner_id: ownerId,
          round_ups: 0,
          in_totals: 1,
          archived: 0,
          sort: 900,
          meta: JSON.stringify({ holding: kind }),
          updated_at: nowIso(),
        },
      },
      summary: name,
    },
  ]);
  return id;
}

/** An ordinary transfer between two of the family's accounts, checked like any other entry. */
async function transfer(
  ctx: MoneyCtx,
  from: string,
  to: string,
  amount: number,
  date: string,
  note: string,
): Promise<Snapshot> {
  return createTxnRow(ctx, {
    type: "transfer",
    account_id: from,
    transfer_account_id: to,
    amount_minor: amount,
    date,
    note: note.slice(0, 500),
  });
}

function iouRow(
  ctx: MoneyCtx,
  v: {
    kind: "lent" | "borrowed" | "claim";
    who: string;
    currency: string;
    amount: number;
    date: string;
    note: string | null;
    holding: string;
    txn: string | null;
    owner: string | null;
  },
) {
  return {
    id: newId(),
    household_id: ctx.householdId,
    kind: v.kind,
    who: v.who,
    currency: v.currency,
    amount_minor: v.amount,
    settled_minor: 0,
    date: v.date,
    note: v.note,
    status: "open",
    claimed_on: null,
    settled_on: null,
    holding_id: v.holding,
    txn_id: v.txn,
    payments: null,
    owner_id: v.owner,
    updated_at: nowIso(),
  };
}

const money = (m: number) => (m / 100).toFixed(2);
const day = (ctx: MoneyCtx, v: unknown, key = "date") => {
  if (v === undefined) return todayOf(ctx);
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad(`bad_${key}`);
  return v as string;
};
const amount = (v: unknown, key = "amount_minor") => {
  if (!Number.isInteger(v) || (v as number) <= 0 || (v as number) > 1e13) bad(`bad_${key}`);
  return v as number;
};

// ---------- routes ----------

/** GET money/ious: open ones first, each with what's left and whether it's due a nudge. */
export async function listIous(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT * FROM money_iou WHERE household_id = ? AND (owner_id IS NULL OR owner_id = ?)
      ORDER BY CASE WHEN status IN ('open','claimed') THEN 0 ELSE 1 END, date DESC LIMIT 500`,
  )
    .bind(ctx.householdId, ctx.personId)
    .all<Record<string, unknown>>();
  const today = todayOf(ctx);
  return json({
    ious: results.map((r) => withState(r, today)),
  });
}

/** What's left, and whether it's waited long enough for a nudge. */
export function withState(r: Record<string, unknown>, today: string) {
  const left = Number(r.amount_minor) - Number(r.settled_minor);
  const payments = r.payments ? (JSON.parse(String(r.payments)) as { date: string }[]) : [];
  const since = String(r.status === "claimed" ? r.claimed_on : (payments.at(-1)?.date ?? r.date));
  const open = r.status === "open" || r.status === "claimed";
  const wait = NUDGE_DAYS[r.kind as keyof typeof NUDGE_DAYS];
  return {
    ...r,
    payments,
    left_minor: left,
    nudge: open && P.addDays(since, wait) <= today,
  };
}

/**
 * POST money/split {txn_id, mode, me, people:[{who, amount_minor?, shares?}]}: your share stays
 * spending on the entry; everyone else's moves to "Owed to me", one row each.
 */
export async function splitBill(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await snapshot(ctx.env.DB, "txn", reqString(body, "txn_id", 40), ctx.householdId);
  if (!before) bad("bad_txn_id");
  const t = before!.row;
  if (t.type !== "expense") bad("only_expenses");
  if (before!.splits?.length) bad("has_category_splits");
  const src = await account(ctx, t.account_id);
  const mode = body.mode === "shares" || body.mode === "amount" ? body.mode : "equal";
  if (!Array.isArray(body.people) || !body.people.length || body.people.length > 20)
    bad("bad_people");
  const people = (body.people as Record<string, unknown>[]).map((p) => ({
    who: reqString(p, "who", 80).trim(),
    amount_minor: p.amount_minor as number | undefined,
    shares: p.shares as number | undefined,
  }));
  const me = (body.me ?? {}) as Part;
  let parts: number[];
  try {
    parts = splitAmounts(Number(t.amount_minor), [me, ...people], mode);
  } catch (e) {
    return bad((e as Error).message);
  }
  const [mine, ...theirs] = parts;
  if (!mine) bad("your_share_is_zero");
  const others = theirs.reduce((a, b) => a + b, 0);
  const holding = await holdingAccount(ctx, "owed", src.currency, src.owner_id);
  const label = String(t.note ?? "") || "a shared bill";
  const move = await transfer(
    ctx,
    src.id,
    holding,
    others,
    String(t.date),
    `Split: ${label} (${people.map((p) => p.who).join(", ")})`,
  );
  const after: Snapshot = structuredClone(before!);
  after.row.amount_minor = mine;
  after.row.shared_with = people.length;
  after.row.updated_at = nowIso();
  const changes: Change[] = [
    { entity: "txn", id: String(t.id), before, after, summary: `Split ${label}` },
    {
      entity: "txn",
      id: String(move.row.id),
      before: null,
      after: move,
      summary: `Owed for ${label}`,
    },
  ];
  const rows = people.map((p, i) =>
    iouRow(ctx, {
      kind: "lent",
      who: p.who,
      currency: src.currency,
      amount: theirs[i]!,
      date: String(t.date),
      note: label,
      holding,
      txn: String(move.row.id),
      owner: src.owner_id,
    }),
  );
  for (const r of rows)
    if (r.amount_minor > 0)
      changes.push({
        entity: "iou",
        id: r.id,
        before: null,
        after: { row: r },
        summary: `${r.who} owes ${money(r.amount_minor)}`,
      });
  await commit(ctx, changes);
  return json({ mine, theirs: rows.filter((r) => r.amount_minor > 0) }, 201);
}

/**
 * POST money/ious {kind, who, amount_minor, account_id, date, note} lends, borrows or starts a
 * claim with new money; {kind:"claim", txn_id} turns an existing expense into a claim.
 */
export async function createIou(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const kind =
    body.kind === "borrowed" || body.kind === "claim"
      ? body.kind
      : body.kind === "lent"
        ? "lent"
        : bad("bad_kind");
  const who = reqString(body, "who", 80).trim();
  const note = optString(body, "note", 200) ?? null;
  const changes: Change[] = [];
  // An expense already entered, paid for work: it becomes a transfer to "Work claims".
  if (kind === "claim" && body.txn_id !== undefined) {
    const before = await snapshot(ctx.env.DB, "txn", String(body.txn_id), ctx.householdId);
    if (!before || before.row.type !== "expense") bad("bad_txn_id");
    const src = await account(ctx, before!.row.account_id);
    const holding = await holdingAccount(ctx, "claims", src.currency, src.owner_id);
    const after: Snapshot = structuredClone(before!);
    Object.assign(after.row, {
      type: "transfer",
      transfer_account_id: holding,
      category_id: null,
      updated_at: nowIso(),
    });
    after.splits = [];
    const row = iouRow(ctx, {
      kind,
      who,
      currency: src.currency,
      amount: Number(before!.row.amount_minor),
      date: String(before!.row.date),
      note: note ?? (before!.row.note as string | null),
      holding,
      txn: String(before!.row.id),
      owner: src.owner_id,
    });
    changes.push(
      { entity: "txn", id: String(before!.row.id), before, after, summary: `To claim from ${who}` },
      { entity: "iou", id: row.id, before: null, after: { row }, summary: `Claim from ${who}` },
    );
    await commit(ctx, changes);
    return json(withState(row, todayOf(ctx)), 201);
  }
  const src = await account(ctx, body.account_id);
  const amt = amount(body.amount_minor);
  const date = day(ctx, body.date);
  const holding = await holdingAccount(ctx, KIND_HOLDING[kind]!, src.currency, src.owner_id);
  // Lent and claims: money leaves the account. Borrowed: money arrives from "I owe".
  const move =
    kind === "borrowed"
      ? await transfer(ctx, holding, src.id, amt, date, `Borrowed from ${who}`)
      : await transfer(
          ctx,
          src.id,
          holding,
          amt,
          date,
          kind === "lent" ? `Lent to ${who}` : `To claim from ${who}`,
        );
  const row = iouRow(ctx, {
    kind,
    who,
    currency: src.currency,
    amount: amt,
    date,
    note,
    holding,
    txn: String(move.row.id),
    owner: src.owner_id,
  });
  changes.push(
    {
      entity: "txn",
      id: String(move.row.id),
      before: null,
      after: move,
      summary: String(move.row.note),
    },
    { entity: "iou", id: row.id, before: null, after: { row }, summary: String(move.row.note) },
  );
  await commit(ctx, changes);
  return json(withState(row, todayOf(ctx)), 201);
}

async function loadIou(ctx: MoneyCtx, id: string) {
  const s = await snapshot(ctx.env.DB, "iou", id, ctx.householdId);
  if (!s || (s.row.owner_id && s.row.owner_id !== ctx.personId)) bad("not_found");
  return s!;
}

/**
 * POST money/ious/{id}/settle {amount_minor?, account_id, date}: paid back in part or in full
 * (the whole of what's left when no amount is given). Lent and claims come home from the
 * holding account; borrowed goes out to it.
 */
export async function settleIou(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await loadIou(ctx, id);
  const r = before.row;
  if (r.status === "settled" || r.status === "written_off") bad("already_settled");
  const left = Number(r.amount_minor) - Number(r.settled_minor);
  const amt = body.amount_minor === undefined ? left : amount(body.amount_minor);
  if (amt > left) bad("more_than_left");
  const dest = await account(ctx, body.account_id);
  if (dest.currency !== r.currency) bad("currency_mismatch");
  const date = day(ctx, body.date);
  const holding = String(r.holding_id);
  const move =
    r.kind === "borrowed"
      ? await transfer(ctx, dest.id, holding, amt, date, `Paid back to ${r.who}`)
      : await transfer(ctx, holding, dest.id, amt, date, `${r.who} paid back`);
  const after: Snapshot = structuredClone(before);
  const payments = r.payments ? JSON.parse(String(r.payments)) : [];
  payments.push({ date, amount_minor: amt, txn_id: move.row.id });
  Object.assign(after.row, {
    settled_minor: Number(r.settled_minor) + amt,
    payments: JSON.stringify(payments),
    status: amt === left ? "settled" : r.status,
    settled_on: amt === left ? date : null,
    updated_at: nowIso(),
  });
  await commit(ctx, [
    {
      entity: "txn",
      id: String(move.row.id),
      before: null,
      after: move,
      summary: String(move.row.note),
    },
    {
      entity: "iou",
      id,
      before,
      after,
      summary: `${amt === left ? "Settled" : "Part paid"}: ${r.who} ${money(amt)}`,
    },
  ]);
  return json(withState(after.row, todayOf(ctx)));
}

/** POST money/ious/{id}/claimed {date}: the claim has been sent to the employer. */
export async function markClaimed(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await loadIou(ctx, id);
  if (before.row.kind !== "claim" || before.row.status !== "open") bad("not_an_open_claim");
  const after: Snapshot = structuredClone(before);
  Object.assign(after.row, {
    status: "claimed",
    claimed_on: day(ctx, body.date),
    updated_at: nowIso(),
  });
  await commit(ctx, [
    { entity: "iou", id, before, after, summary: `Claimed from ${before.row.who}` },
  ]);
  return json(withState(after.row, todayOf(ctx)));
}

/**
 * POST money/ious/{id}/write-off: it won't be paid back. What's left in the holding account
 * becomes spending (lent, claims) or income (borrowed and forgiven), so the holding account
 * comes back to what's really still out.
 */
export async function writeOff(id: string, _request: Request, ctx: MoneyCtx): Promise<Response> {
  const before = await loadIou(ctx, id);
  const r = before.row;
  if (r.status === "settled" || r.status === "written_off") bad("already_settled");
  const left = Number(r.amount_minor) - Number(r.settled_minor);
  const today = todayOf(ctx);
  const entry = await createTxnRow(ctx, {
    type: r.kind === "borrowed" ? "income" : "expense",
    account_id: r.holding_id,
    amount_minor: left,
    date: today,
    note: r.kind === "borrowed" ? `${r.who} let it go` : `Not paid back: ${r.who}`,
  });
  const after: Snapshot = structuredClone(before);
  Object.assign(after.row, { status: "written_off", settled_on: today, updated_at: nowIso() });
  await commit(ctx, [
    {
      entity: "txn",
      id: String(entry.row.id),
      before: null,
      after: entry,
      summary: String(entry.row.note),
    },
    { entity: "iou", id, before, after, summary: `Written off: ${r.who}` },
  ]);
  return json(withState(after.row, today));
}
