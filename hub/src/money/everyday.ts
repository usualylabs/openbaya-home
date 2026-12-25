// M12 Money: everyday entry and accounts. Suggestions, several entries at once (transfer
// shortcuts), bulk edit, merges, the money calendar, account trends, payee rules, repeats,
// exchange rates, reconciling with a statement, receipt photos and taught words.
import { isDate } from "../time";
import type { Ctx } from "../household";
import { isReceiptRecord } from "../capture/money";
import { HttpError, bad, json, newId, nowIso, readJson, reqString } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { createTxnRow, nextDate, readSettings, repeatDay } from "./model";
import { EVERY, type Every } from "./plan";
import { hiddenAccounts, hiddenPayees, touchesHidden, visible } from "./privacy";
import { postingOf, repeatChange, usableTemplates, withAmount } from "./repeat";
import {
  commit,
  commitBulk,
  keepReceipts,
  noteStatement,
  onlyIf,
  snapshot,
  itemsStatement,
  skipsStatement,
  swapStatement,
  type BulkBefore,
  type Change,
  type Row,
  type Snapshot,
} from "./store";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

// ---------- suggestions and type-ahead ----------

export interface Combo {
  payee_id: string | null;
  category_id: string | null;
  account_id: string;
  type: string;
  n: number;
  last_date: string;
  same_weekday: number;
  near_day_of_month: number;
  near_hour: number;
  near_amount: number;
  last_amount: number;
  last_tags: string;
  due_soon: number;
}

/**
 * Ranks past combinations of payee, category and account for quick add: how often and how
 * lately, the time of day, day of week and day of month, a typed amount, and bills due soon.
 */
export function scoreCombo(c: Combo, today: string): number {
  const age = Math.max(0, daysBetween(c.last_date, today));
  return (
    Math.log2(1 + c.n) +
    2 * Math.exp(-age / 30) +
    0.8 * (c.same_weekday / c.n) +
    0.8 * (c.near_day_of_month / c.n) +
    0.8 * (c.near_hour / c.n) +
    1.5 * (c.near_amount / c.n) +
    3 * c.due_soon
  );
}

/** GET money/suggest?q&amount_minor&type&hour: the best guesses for quick add. */
export async function suggest(_request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const q = url.searchParams;
  const today = todayOf(ctx, q);
  const hour = Math.min(23, Math.max(0, Number(q.get("hour") ?? new Date().getUTCHours()) || 0));
  const amount = Number(q.get("amount_minor") ?? 0) || 0;
  const type = q.get("type") ?? "expense";
  const text = (q.get("q") ?? "").trim().toLowerCase();
  const d = new Date(`${today}T12:00:00Z`);
  const since = iso(new Date(d.getTime() - 400 * 86400000));
  const db = ctx.env.DB;
  const hidden = await hiddenAccounts(ctx);
  const [combos, notes] = await db.batch([
    db
      .prepare(
        `SELECT payee_id, category_id, account_id, type, COUNT(*) AS n, MAX(date) AS last_date,
                SUM(strftime('%w', date) = ?4) AS same_weekday,
                SUM(abs(CAST(substr(date, 9, 2) AS INTEGER) - ?5) <= 2) AS near_day_of_month,
                SUM(abs(CAST(substr(created_at, 12, 2) AS INTEGER) - ?6) <= 2) AS near_hour,
                SUM(?7 > 0 AND abs(amount_minor - ?7) <= ?7 / 5) AS near_amount,
                0 AS last_amount, '[]' AS last_tags,
                (SELECT COUNT(*) FROM money_recurring r WHERE r.household_id = ?1 AND r.active = 1
                   AND r.next_date BETWEEN ?8 AND ?9
                   AND json_extract(r.template, '$.payee_id') IS t.payee_id
                   AND json_extract(r.template, '$.account_id') NOT IN (SELECT value FROM json_each(?10))
                   AND COALESCE(json_extract(r.template, '$.transfer_account_id'), '') NOT IN (SELECT value FROM json_each(?10))) AS due_soon
           FROM money_txn t
          WHERE t.household_id = ?1 AND t.date >= ?2 AND t.type = ?3 AND t.to_finish = 0
            AND t.account_id NOT IN (SELECT value FROM json_each(?10))
            AND COALESCE(t.transfer_account_id, '') NOT IN (SELECT value FROM json_each(?10))
          GROUP BY payee_id, category_id, account_id
           ORDER BY n DESC LIMIT 300`,
      )
      .bind(
        ctx.householdId,
        since,
        type,
        String(d.getUTCDay()),
        d.getUTCDate(),
        hour,
        amount,
        iso(new Date(d.getTime() - 3 * 86400000)),
        iso(new Date(d.getTime() + 5 * 86400000)),
        JSON.stringify([...hidden]),
      ),
    db
      .prepare(
        `SELECT note, COUNT(*) AS n FROM money_txn
          WHERE household_id = ?1 AND date >= ?2 AND note IS NOT NULL AND note != '' AND instr(lower(note), ?3) > 0
            AND account_id NOT IN (SELECT value FROM json_each(?4))
            AND COALESCE(transfer_account_id, '') NOT IN (SELECT value FROM json_each(?4))
          GROUP BY note ORDER BY n DESC LIMIT 5`,
      )
      .bind(ctx.householdId, text ? since : "9999", text, JSON.stringify([...hidden])),
  ]);
  let list = combos!.results as unknown as Combo[];
  if (text) {
    const { results: payees } = await db
      .prepare(
        `SELECT id FROM money_payee WHERE household_id = ? AND hidden = 0
           AND (instr(lower(name), ?2) > 0 OR instr(lower(aliases), ?2) > 0)`,
      )
      .bind(ctx.householdId, text)
      .all<{ id: string }>();
    const match = new Set(payees.map((p) => p.id));
    list = list.filter((c) => c.payee_id && match.has(c.payee_id));
  }
  const top = list
    .map((c) => ({ ...c, score: scoreCombo(c, today) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
  // The last entry of each, for its amount and tags.
  const { results: lasts } = top.length
    ? await db
        .prepare(
          `SELECT c.key AS k,
                  (SELECT json_object('amount', t.amount_minor,
                          'tags', (SELECT json_group_array(tag_id) FROM money_txn_tag WHERE txn_id = t.id))
                     FROM money_txn t
                    WHERE t.household_id = ?1 AND t.type = ?2 AND t.to_finish = 0
                      AND t.payee_id IS json_extract(c.value, '$.p')
                      AND t.category_id IS json_extract(c.value, '$.c')
                      AND t.account_id = json_extract(c.value, '$.a')
                      AND COALESCE(t.transfer_account_id, '') NOT IN (SELECT value FROM json_each(?4))
                    ORDER BY t.date DESC, t.created_at DESC LIMIT 1) AS last
             FROM json_each(?3) c`,
        )
        .bind(
          ctx.householdId,
          type,
          JSON.stringify(top.map((c) => ({ p: c.payee_id, c: c.category_id, a: c.account_id }))),
          JSON.stringify([...hidden]),
        )
        .all<{ k: number; last: string | null }>()
    : { results: [] };
  const ranked = top.map(({ score, ...c }, i) => {
    const last = JSON.parse(lasts.find((l) => Number(l.k) === i)?.last ?? "{}") as {
      amount?: number;
      tags?: string | string[];
    };
    const tags =
      typeof last.tags === "string" ? (JSON.parse(last.tags) as string[]) : (last.tags ?? []);
    return {
      ...c,
      last_amount: last.amount ?? 0,
      last_tags: tags,
      score: Math.round(score * 100) / 100,
    };
  });
  return json({
    suggestions: ranked,
    notes: (notes!.results as { note: string }[]).map((n) => n.note),
  });
}

/** GET money/payees/{id}/recent: a payee's past entries, for the one-line strip in quick add. */
export async function payeeRecent(id: string, ctx: MoneyCtx): Promise<Response> {
  const hidden = await hiddenAccounts(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, type, account_id, amount_minor, date, category_id, note FROM money_txn
      WHERE household_id = ?1 AND payee_id = ?2
        AND account_id NOT IN (SELECT value FROM json_each(?3))
        AND COALESCE(transfer_account_id, '') NOT IN (SELECT value FROM json_each(?3))
      ORDER BY date DESC, created_at DESC LIMIT 8`,
  )
    .bind(ctx.householdId, id, JSON.stringify([...hidden]))
    .all<Row>();
  return json({ txns: results });
}

// ---------- several entries as one step (transfer shortcuts, fees) ----------

/** POST money/txns/batch {txns: [...]} up to 4 entries, saved and undone together. */
export async function createTxnBatch(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, 32 * 1024);
  if (!Array.isArray(body.txns) || !body.txns.length || body.txns.length > 4) bad("bad_txns");
  const changes: Change[] = [];
  for (const t of body.txns) {
    if (!t || typeof t !== "object") bad("bad_txns");
    const s = await createTxnRow(ctx, t as Record<string, unknown>);
    changes.push({
      entity: "txn",
      id: String(s.row.id),
      before: null,
      after: s,
      summary: summaryLine(s),
    });
    const every = (t as Record<string, unknown>).repeat;
    if (every === undefined || every === null) continue;
    if (!EVERY.includes(every as Every)) bad("bad_repeat");
    changes.push(repeatChange(ctx, s, String(every)));
  }
  const batch = await commit(ctx, changes);
  return json(
    { ids: changes.filter((c) => c.entity === "txn").map((c) => c.id), batch_id: batch },
    201,
  );
}

function summaryLine(s: Snapshot): string {
  return `${String(s.row.type)} ${(Number(s.row.amount_minor) / 100).toFixed(2)} on ${String(s.row.date)}`;
}

// ---------- bulk edit ----------

const BULK_MAX = 500;
const BULK_SET = ["category_id", "payee_id", "account_id", "person_id", "status"] as const;

async function readIds(ctx: MoneyCtx, v: unknown): Promise<string[]> {
  if (!Array.isArray(v) || !v.length) bad("bad_ids", "Choose some entries");
  if (v.length > BULK_MAX) bad("too_many", `Up to ${BULK_MAX} entries at a time`);
  const ids = [...new Set(v.map(String))];
  const hidden = await hiddenAccounts(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, account_id, transfer_account_id FROM money_txn
      WHERE household_id = ? AND id IN (SELECT value FROM json_each(?))`,
  )
    .bind(ctx.householdId, JSON.stringify(ids))
    .all<{ id: string; account_id: string; transfer_account_id: string | null }>();
  if (
    results.length !== ids.length ||
    results.some((r) => hidden.has(r.account_id) || hidden.has(r.transfer_account_id ?? ""))
  )
    bad("bad_ids", "Some of those entries aren't here");
  return ids;
}

async function txnRows(ctx: MoneyCtx, ids: string[]) {
  const db = ctx.env.DB;
  const idj = JSON.stringify(ids);
  const [rows, splits, tags] = await db.batch([
    db.prepare("SELECT * FROM money_txn WHERE id IN (SELECT value FROM json_each(?))").bind(idj),
    db
      .prepare("SELECT * FROM money_split WHERE txn_id IN (SELECT value FROM json_each(?))")
      .bind(idj),
    db
      .prepare(
        "SELECT txn_id, tag_id FROM money_txn_tag WHERE txn_id IN (SELECT value FROM json_each(?))",
      )
      .bind(idj),
  ]);
  return {
    rows: rows!.results as Row[],
    splits: splits!.results as Row[],
    tags: tags!.results as { txn_id: string; tag_id: string }[],
  };
}

/** Moving entries to another account: not onto a transfer's other side, nor across currencies. */
async function checkMove(ctx: MoneyCtx, rows: Row[], to: string): Promise<void> {
  if (rows.some((r) => r.transfer_account_id === to))
    bad("bad_account_id", "One of those is a transfer to that account already");
  const { results } = await ctx.env.DB.prepare(
    "SELECT DISTINCT currency FROM money_account WHERE id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify([to, ...new Set(rows.map((r) => String(r.account_id)))]))
    .all<{ currency: string }>();
  if (results.length > 1)
    bad("bad_account_id", "Those accounts are in different currencies. Change them one by one.");
}

/**
 * POST money/txns/bulk {ids, set?: {category_id, payee_id, account_id, person_id, status},
 * add_tags?, remove_tags?, delete?}: one step, one Undo for all of them.
 */
export async function bulkTxns(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, 64 * 1024);
  const ids = await readIds(ctx, body.ids);
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const idj = JSON.stringify(ids);
  const now = nowIso();
  const cur = await txnRows(ctx, ids);
  if (
    !body.delete &&
    cur.rows.some((r) => r.status === "reconciled") &&
    [undefined, "reconciled"].includes((body.set as Row | undefined)?.status as string | undefined)
  )
    bad("reconciled", "Some of those are reconciled with a statement. Un-reconcile them first.");
  const before: BulkBefore = { rows: { money_txn: cur.rows }, tags: cur.tags, tagTxns: ids };
  const op: D1PreparedStatement[] = [];
  let summary: string;
  if (body.delete === true) {
    before.rows.money_split = cur.splits;
    op.push(
      keepReceipts(db, ids),
      db.prepare("DELETE FROM money_txn WHERE id IN (SELECT value FROM json_each(?))").bind(idj),
    );
    summary = `Deleted ${ids.length} entries`;
  } else {
    const set = (body.set ?? {}) as Record<string, unknown>;
    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const k of BULK_SET) {
      if (set[k] === undefined) continue;
      let v = set[k];
      if (k === "status") {
        if (!["pending", "cleared", "reconciled"].includes(String(v))) bad("bad_status");
      } else if (v !== null) {
        const table = {
          category_id: "money_category",
          payee_id: "money_payee",
          account_id: "money_account",
          person_id: "person",
        }[k];
        const ok = await db
          .prepare(`SELECT 1 FROM ${table} WHERE id = ? AND household_id = ?`)
          .bind(v, hh)
          .first();
        if (!ok || (k === "account_id" && (await hiddenAccounts(ctx)).has(String(v))))
          bad(`bad_${k}`);
      } else if (k === "account_id") bad("bad_account_id");
      if (k === "account_id") await checkMove(ctx, cur.rows, String(v));
      if (k === "category_id") v = v ?? null;
      cols.push(k);
      vals.push(v);
    }
    if (cols.includes("category_id")) {
      // A category for the whole entry replaces its split; transfers keep none.
      before.rows.money_split = cur.splits;
      op.push(
        db
          .prepare("DELETE FROM money_split WHERE txn_id IN (SELECT value FROM json_each(?))")
          .bind(idj),
      );
    }
    if (cols.length)
      op.push(
        db
          .prepare(
            `UPDATE money_txn SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ?
              WHERE id IN (SELECT value FROM json_each(?))${cols.includes("category_id") ? " AND type != 'transfer'" : ""}`,
          )
          .bind(...vals, now, idj),
      );
    const tagList = async (v: unknown) => {
      if (v === undefined) return [];
      if (!Array.isArray(v) || v.length > 20) bad("bad_tags");
      for (const t of v)
        if (
          !(await db
            .prepare("SELECT 1 FROM money_tag WHERE id = ? AND household_id = ?")
            .bind(t, hh)
            .first())
        )
          bad("bad_tags");
      return v.map(String);
    };
    const add = await tagList(body.add_tags);
    const remove = await tagList(body.remove_tags);
    if (remove.length)
      op.push(
        db
          .prepare(
            `DELETE FROM money_txn_tag WHERE txn_id IN (SELECT value FROM json_each(?))
               AND tag_id IN (SELECT value FROM json_each(?))`,
          )
          .bind(idj, JSON.stringify(remove)),
      );
    if (add.length)
      op.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO money_txn_tag (txn_id, tag_id)
               SELECT a.value, b.value FROM json_each(?) a, json_each(?) b`,
          )
          .bind(idj, JSON.stringify(add)),
      );
    if (add.length || remove.length)
      op.push(
        db
          .prepare(
            "UPDATE money_txn SET updated_at = ? WHERE id IN (SELECT value FROM json_each(?))",
          )
          .bind(now, idj),
      );
    if (!op.length) bad("nothing_to_change");
    summary = `Changed ${ids.length} entries`;
  }
  const stamps = Object.fromEntries(ids.map((id) => [id, body.delete === true ? null : now]));
  const batch = await commitBulk(ctx, op, before, { stamps: { money_txn: stamps } }, summary, {
    action: body.delete === true ? "deleted" : "changed",
  });
  return json({ batch_id: batch, count: ids.length });
}

// ---------- merges ----------

/** POST money/categories/{id}/merge {into}: moves its entries, parts, sub-categories and rules. */
export async function mergeCategory(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const body = await readJson(request);
  const into = reqString(body, "into", 64);
  if (into === id) bad("bad_into", "Choose a different category");
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const [src, dst] = await Promise.all([
    db
      .prepare("SELECT * FROM money_category WHERE id = ? AND household_id = ?")
      .bind(id, hh)
      .first<Row>(),
    db
      .prepare("SELECT * FROM money_category WHERE id = ? AND household_id = ?")
      .bind(into, hh)
      .first<Row>(),
  ]);
  if (!src) throw new HttpError(404, "not_found");
  if (!dst) bad("bad_into");
  if (src.kind !== dst.kind) bad("bad_into", "Spending and income categories can't be merged");
  if (dst.parent_id === id) bad("bad_into", "Choose a category outside this one");
  const [txns, splits, kids, rules, payees, repeats, budgets, reports, bought] = await db.batch([
    db.prepare("SELECT id FROM money_txn WHERE category_id = ? AND household_id = ?").bind(id, hh),
    db.prepare("SELECT id FROM money_split WHERE category_id = ?").bind(id),
    db
      .prepare("SELECT id FROM money_category WHERE parent_id = ? AND household_id = ?")
      .bind(id, hh),
    db
      .prepare("SELECT id FROM money_payee_rule WHERE category_id = ? AND household_id = ?")
      .bind(id, hh),
    db
      .prepare("SELECT id FROM money_payee WHERE default_category_id = ? AND household_id = ?")
      .bind(id, hh),
    db
      .prepare(
        "SELECT id, template AS text FROM money_recurring WHERE household_id = ? AND instr(template, ?) > 0",
      )
      .bind(hh, id),
    // Its budget lines, and the target's for the same periods.
    db
      .prepare(
        `SELECT * FROM money_budget b WHERE household_id = ?1 AND target_type = 'category' AND target_id IN (?2, ?3)
            AND EXISTS (SELECT 1 FROM money_budget s WHERE s.household_id = ?1 AND s.target_type = 'category'
                           AND s.target_id = ?2 AND s.period_kind = b.period_kind AND s.start = b.start)`,
      )
      .bind(hh, id, into),
    db
      .prepare(
        "SELECT id, spec AS text FROM money_report WHERE household_id = ? AND instr(spec, ?) > 0",
      )
      .bind(hh, id),
    // Receipt items in it. Where an entry has items in both, the text is kept to tell them apart.
    db
      .prepare(
        `SELECT id, CASE WHEN instr(items, ?3) > 0 THEN items END AS text FROM money_txn
          WHERE household_id = ?1 AND items IS NOT NULL AND instr(items, ?2) > 0`,
      )
      .bind(hh, id, into),
  ]);
  const both = (bought!.results as { id: string; text: string | null }[]).filter((x) => x.text);
  const items = {
    ids: (bought!.results as { id: string; text: string | null }[])
      .filter((x) => !x.text)
      .map((x) => x.id),
    from: id,
    to: into,
  };
  const list = (r: D1Result | undefined) => (r!.results as { id: string }[]).map((x) => x.id);
  const txnIds = list(txns);
  const splitIds = list(splits);
  const now = nowIso();
  const swaps = [
    swapsOf("money_recurring", "template", repeats!, id, into),
    swapsOf("money_report", "spec", reports!, id, into),
    swapsOf("money_txn", "items", { ...bought!, results: both }, id, into),
  ].filter((s) => s.items.length);
  const plan = budgets!.results as Row[];
  const inPeriod = (l: Row, target: string) =>
    plan.some(
      (x) => x.target_id === target && x.period_kind === l.period_kind && x.start === l.start,
    );
  // Sub-categories go under the target if it's top level; otherwise they move up beside it.
  const newParent = dst.parent_id ? dst.parent_id : into;
  const before: BulkBefore = {
    rows: { money_category: [src], money_budget: plan },
    moves: [
      { table: "money_txn", column: "category_id", value: id, to: into, ids: txnIds },
      { table: "money_split", column: "category_id", value: id, to: into, ids: splitIds },
      { table: "money_category", column: "parent_id", value: id, to: newParent, ids: list(kids) },
      { table: "money_payee_rule", column: "category_id", value: id, to: into, ids: list(rules) },
      {
        table: "money_payee",
        column: "default_category_id",
        value: id,
        to: into,
        ids: list(payees),
      },
    ].map((m) => ({ ...m, to: String(m.to) })),
    swaps,
    ...(items.ids.length ? { items } : {}),
  };
  const op = [
    db
      .prepare("UPDATE money_txn SET category_id = ? WHERE id IN (SELECT value FROM json_each(?))")
      .bind(into, JSON.stringify(txnIds)),
    db
      .prepare(
        "UPDATE money_split SET category_id = ? WHERE id IN (SELECT value FROM json_each(?))",
      )
      .bind(into, JSON.stringify(splitIds)),
    db
      .prepare(
        "UPDATE money_category SET parent_id = ?, updated_at = ? WHERE parent_id = ? AND household_id = ?",
      )
      .bind(newParent, now, id, hh),
    db
      .prepare(
        "UPDATE money_payee_rule SET category_id = ?, updated_at = ? WHERE category_id = ? AND household_id = ?",
      )
      .bind(into, now, id, hh),
    db.prepare("UPDATE money_waiting SET category_id = ? WHERE category_id = ?").bind(into, id),
    db
      .prepare(
        "UPDATE money_payee SET default_category_id = ?, updated_at = ? WHERE default_category_id = ? AND household_id = ?",
      )
      .bind(into, now, id, hh),
    ...swaps.map((s) => swapStatement(db, s.table, s.column, s.items, now)),
  ];
  if (items.ids.length) op.push(itemsStatement(db, items));
  if (plan.length) {
    // A period that plans for both gets one line for the two amounts together. A category's own
    // plan already covers its sub-categories, so merging one of those into it adds nothing.
    if (src.parent_id !== into)
      op.push(
        db
          .prepare(
            `UPDATE money_budget SET updated_at = ?4, planned_minor = planned_minor +
                (SELECT s.planned_minor FROM money_budget s WHERE s.household_id = ?1 AND s.target_type = 'category'
                    AND s.target_id = ?2 AND s.period_kind = money_budget.period_kind AND s.start = money_budget.start)
              WHERE household_id = ?1 AND target_type = 'category' AND target_id = ?3
                AND EXISTS (SELECT 1 FROM money_budget s WHERE s.household_id = ?1 AND s.target_type = 'category'
                    AND s.target_id = ?2 AND s.period_kind = money_budget.period_kind AND s.start = money_budget.start)`,
          )
          .bind(hh, id, into, now),
      );
    op.push(
      db
        .prepare(
          `DELETE FROM money_budget WHERE household_id = ?1 AND target_type = 'category' AND target_id = ?2
              AND EXISTS (SELECT 1 FROM money_budget d WHERE d.household_id = ?1 AND d.target_type = 'category'
                  AND d.target_id = ?3 AND d.period_kind = money_budget.period_kind AND d.start = money_budget.start)`,
        )
        .bind(hh, id, into),
      db
        .prepare(
          `UPDATE money_budget SET target_id = ?3, updated_at = ?4
            WHERE household_id = ?1 AND target_type = 'category' AND target_id = ?2`,
        )
        .bind(hh, id, into, now),
    );
  }
  op.push(db.prepare("DELETE FROM money_category WHERE id = ?").bind(id));
  const stamps = {
    money_category: { [id]: null },
    money_budget: Object.fromEntries(
      plan.map((l) => {
        if (l.target_id === id) return [String(l.id), inPeriod(l, into) ? null : now];
        return [String(l.id), src.parent_id === into ? String(l.updated_at) : now];
      }),
    ),
  };
  const batch = await commitBulk(
    ctx,
    op,
    before,
    { stamps },
    `Merged ${String(src.name)} into ${String(dst.name)}`,
    { totals: false }, // no amount or account changes
  );
  return json({ batch_id: batch, moved: txnIds.length + splitIds.length });
}

/** Rows whose text names `id`, and what each says once it names `into` instead. */
function swapsOf(table: string, column: string, r: D1Result, id: string, into: string) {
  return {
    table,
    column,
    items: (r.results as { id: string; text: string }[]).map((x) => ({
      id: x.id,
      from: x.text,
      to: x.text.replaceAll(`"${id}"`, `"${into}"`),
    })),
  };
}

/** POST money/payees/{id}/merge {into}: its entries and rules move, its names become aliases. */
export async function mergePayee(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const into = reqString(body, "into", 64);
  if (into === id) bad("bad_into", "Choose a different payee");
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const [src, dst] = await Promise.all([
    db
      .prepare("SELECT * FROM money_payee WHERE id = ? AND household_id = ?")
      .bind(id, hh)
      .first<Row>(),
    db
      .prepare("SELECT * FROM money_payee WHERE id = ? AND household_id = ?")
      .bind(into, hh)
      .first<Row>(),
  ]);
  if (!src) throw new HttpError(404, "not_found");
  if (!dst) bad("bad_into");
  const [txns, rules, repeats, reports, prefs, ignored] = await db.batch([
    db.prepare("SELECT id FROM money_txn WHERE payee_id = ? AND household_id = ?").bind(id, hh),
    db
      .prepare("SELECT id FROM money_payee_rule WHERE payee_id = ? AND household_id = ?")
      .bind(id, hh),
    db
      .prepare(
        "SELECT id, template AS text FROM money_recurring WHERE household_id = ? AND instr(template, ?) > 0",
      )
      .bind(hh, id),
    db
      .prepare(
        "SELECT id, spec AS text FROM money_report WHERE household_id = ? AND instr(spec, ?) > 0",
      )
      .bind(hh, id),
    db.prepare("SELECT * FROM money_item_pref WHERE payee_id = ?").bind(id),
    db
      .prepare(
        `SELECT account_id FROM money_detect_skip s WHERE household_id = ?1 AND key = ?2
            AND NOT EXISTS (SELECT 1 FROM money_detect_skip d WHERE d.household_id = ?1
                               AND d.key = ?3 AND d.account_id = s.account_id)`,
      )
      .bind(hh, id, into),
  ]);
  const skips = {
    from: id,
    to: into,
    accounts: (ignored!.results as { account_id: string }[]).map((x) => x.account_id),
  };
  const txnIds = (txns!.results as { id: string }[]).map((r) => r.id);
  const now = nowIso();
  const swaps = [
    swapsOf("money_recurring", "template", repeats!, id, into),
    swapsOf("money_report", "spec", reports!, id, into),
  ].filter((s) => s.items.length);
  const aliases = [
    ...new Set([
      ...(JSON.parse(String(dst.aliases)) as string[]),
      String(src.name),
      ...(JSON.parse(String(src.aliases)) as string[]),
    ]),
  ].filter((a) => a.toLowerCase() !== String(dst.name).toLowerCase());
  const before: BulkBefore = {
    rows: { money_payee: [src, dst] },
    moves: [
      { table: "money_txn", column: "payee_id", value: id, to: into, ids: txnIds },
      {
        table: "money_payee_rule",
        column: "payee_id",
        value: id,
        to: into,
        ids: (rules!.results as { id: string }[]).map((r) => r.id),
      },
    ],
    swaps,
    ...(skips.accounts.length ? { skips } : {}),
    ...(prefs!.results.length ? { links: { money_item_pref: prefs!.results as Row[] } } : {}),
  };
  const op = [
    db
      .prepare("UPDATE money_txn SET payee_id = ? WHERE id IN (SELECT value FROM json_each(?))")
      .bind(into, JSON.stringify(txnIds)),
    db
      .prepare(
        "UPDATE money_payee_rule SET payee_id = ?, updated_at = ? WHERE payee_id = ? AND household_id = ?",
      )
      .bind(into, now, id, hh),
    db
      .prepare(
        `UPDATE money_payee SET aliases = ?, updated_at = ?,
           default_category_id = COALESCE(default_category_id, ?),
           default_account_id = COALESCE(default_account_id, ?) WHERE id = ?`,
      )
      .bind(
        JSON.stringify(aliases),
        now,
        src.default_category_id ?? null,
        src.default_account_id ?? null,
        into,
      ),
    ...swaps.map((s) => swapStatement(db, s.table, s.column, s.items, now)),
    db
      .prepare("UPDATE OR IGNORE money_item_pref SET payee_id = ? WHERE payee_id = ?")
      .bind(into, id),
    db.prepare("UPDATE money_waiting SET payee_id = ? WHERE payee_id = ?").bind(into, id),
    ...(skips.accounts.length ? [skipsStatement(db, hh, skips)] : []),
    db.prepare("DELETE FROM money_payee WHERE id = ?").bind(id),
  ];
  const batch = await commitBulk(
    ctx,
    op,
    before,
    { stamps: { money_payee: { [id]: null, [into]: now } } },
    `Merged ${String(src.name)} into ${String(dst.name)}`,
    { totals: false }, // no amount or account changes
  );
  return json({ batch_id: batch, moved: txnIds.length });
}

// ---------- the money calendar ----------

/** GET money/calendar?month=YYYY-MM: each day's spending, income days, bills to come. */
export async function calendar(_request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const month = url.searchParams.get("month") ?? todayOf(ctx).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) bad("bad_month");
  const from = `${month}-01`;
  const end = new Date(`${from}T12:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const to = iso(end);
  const settings = await readSettings(ctx);
  const db = ctx.env.DB;
  const hidden = await hiddenAccounts(ctx);
  const [days, due] = await db.batch([
    db
      .prepare(
        `SELECT t.date,
                SUM(CASE WHEN t.type = 'expense' AND a.currency = ?4 THEN t.amount_minor ELSE 0 END) AS spent,
                SUM(t.type = 'income') AS income, COUNT(*) AS n
           FROM money_txn t JOIN money_account a ON a.id = t.account_id
          WHERE t.household_id = ?1 AND t.date >= ?2 AND t.date < ?3
            AND t.account_id NOT IN (SELECT value FROM json_each(?5))
            AND COALESCE(t.transfer_account_id, '') NOT IN (SELECT value FROM json_each(?5))
          GROUP BY t.date`,
      )
      .bind(ctx.householdId, from, to, settings.base_currency, JSON.stringify([...hidden])),
    db
      .prepare(
        `SELECT id, template, every, day, next_date FROM money_recurring
          WHERE household_id = ? AND active = 1 AND next_date < ?`,
      )
      .bind(ctx.householdId, to),
  ]);
  // Repeats can fall more than once in a month (weekly ones): list each date in this month.
  const bills: {
    date: string;
    recurring_id: string;
    amount_minor: number;
    payee_id: string | null;
    type: string;
  }[] = [];
  for (const r of due!.results as {
    id: string;
    template: string;
    every: string;
    day: number | null;
    next_date: string;
  }[]) {
    const t = JSON.parse(r.template) as Row;
    if (touchesHidden(t, hidden)) continue;
    for (
      let dte = r.next_date, guard = 0;
      dte < to && guard < 60;
      dte = nextDate(dte, r.every, r.day), guard++
    )
      if (dte >= from)
        bills.push({
          date: dte,
          recurring_id: r.id,
          amount_minor: Number(t.amount_minor),
          payee_id: (t.payee_id as string) ?? null,
          type: String(t.type),
        });
  }
  return json({ month, currency: settings.base_currency, days: days!.results, bills });
}

// ---------- account detail ----------

/** GET money/accounts/{id}/trend: month-end balances for a year, upcoming repeats, card or loan use. */
export async function accountTrend(id: string, ctx: MoneyCtx): Promise<Response> {
  const db = ctx.env.DB;
  const acc = await db
    .prepare(
      `SELECT id, type, owner_id, opening_minor, opening_date, opening_minor + moved_minor AS balance, meta
         FROM money_account WHERE id = ? AND household_id = ?`,
    )
    .bind(id, ctx.householdId)
    .first<Row>();
  if (!acc || (acc.owner_id && acc.owner_id !== ctx.personId))
    throw new HttpError(404, "not_found");
  const today = new Date(`${todayOf(ctx)}T00:00:00Z`);
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i + 1, 1));
    months.push(iso(d)); // first day of the next month: the balance at the end of this one
  }
  const { results } = await db
    .prepare(
      `SELECT substr(t.date, 1, 7) AS month,
              SUM(CASE WHEN t.account_id = ?1 THEN
                    (CASE WHEN t.type IN ('income','adjustment') THEN t.amount_minor ELSE -t.amount_minor END)
                  ELSE COALESCE(t.received_minor, t.amount_minor) END) AS moved
         FROM money_txn t
        WHERE (t.account_id = ?1 AND t.date >= ?2)
           OR (t.transfer_account_id = ?1 AND t.type = 'transfer' AND t.date >= ?2)
        GROUP BY 1`,
    )
    .bind(id, months[0])
    .all<{ month: string; moved: number }>();
  // Back from today's balance, taking off what has moved since: only the last year is read.
  const balances = months.map((before) => ({
    before,
    balance: results
      .filter((r) => `${r.month}-01` >= before)
      .reduce((left, r) => left - r.moved, Number(acc.balance)),
  }));
  const upcoming = (
    await db
      .prepare(
        `SELECT id, template, every, next_date FROM money_recurring
          WHERE household_id = ?1 AND active = 1
            AND (json_extract(template, '$.account_id') = ?2 OR json_extract(template, '$.transfer_account_id') = ?2)
            AND json_extract(template, '$.account_id') NOT IN (SELECT value FROM json_each(?3))
            AND COALESCE(json_extract(template, '$.transfer_account_id'), '') NOT IN (SELECT value FROM json_each(?3))
          ORDER BY next_date LIMIT 10`,
      )
      .bind(ctx.householdId, id, JSON.stringify([...(await hiddenAccounts(ctx))]))
      .all<Row>()
  ).results.map((r) => ({ ...r, template: JSON.parse(String(r.template)) }));
  const meta = acc.meta ? (JSON.parse(String(acc.meta)) as Row) : {};
  const out: Record<string, unknown> = {
    id,
    balance_minor: acc.balance,
    months: balances.map((r) => ({
      month: iso(new Date(Date.parse(`${r.before}T12:00:00Z`) - 86400000)).slice(0, 7),
      balance_minor: r.balance,
    })),
    upcoming,
  };
  if (acc.type === "credit_card" && typeof meta.limit_minor === "number")
    out.card = { limit_minor: meta.limit_minor, used_minor: Math.max(0, -Number(acc.balance)) };
  if ((acc.type === "loan" || acc.type === "mortgage") && Number(acc.opening_minor) < 0)
    out.loan = {
      borrowed_minor: -Number(acc.opening_minor),
      left_minor: Math.max(0, -Number(acc.balance)),
    };
  return json(out);
}

// ---------- payee rules ----------

export async function listRules(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, contains, payee_id, category_id, sort FROM money_payee_rule WHERE household_id = ? ORDER BY sort, contains",
  )
    .bind(ctx.householdId)
    .all<{ payee_id: string }>();
  const shops = await hiddenPayees(ctx, await hiddenAccounts(ctx));
  return json({ rules: results.filter((r) => !shops.has(r.payee_id)) });
}

async function ruleFields(ctx: MoneyCtx, body: Record<string, unknown>, r: Row) {
  const db = ctx.env.DB;
  if (body.contains !== undefined) r.contains = reqString(body, "contains", 80);
  for (const [k, table] of [
    ["payee_id", "money_payee"],
    ["category_id", "money_category"],
  ] as const) {
    if (body[k] === undefined) continue;
    if (body[k] === null) r[k] = null;
    else if (
      await db
        .prepare(`SELECT 1 FROM ${table} WHERE id = ? AND household_id = ?`)
        .bind(body[k], ctx.householdId)
        .first()
    )
      r[k] = body[k];
    else bad(`bad_${k}`);
  }
  if (body.sort !== undefined) r.sort = Number(body.sort) || 0;
  if (!r.payee_id && !r.category_id) bad("bad_rule", "Choose a payee, a category or both");
}

export async function createRule(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const id = newId();
  const row: Row = {
    id,
    household_id: ctx.householdId,
    contains: "",
    payee_id: null,
    category_id: null,
    sort: 0,
    updated_at: nowIso(),
  };
  if (body.contains === undefined) bad("missing_contains");
  await ruleFields(ctx, body, row);
  const batch = await commit(ctx, [
    { entity: "rule", id, before: null, after: { row }, summary: `Rule: ${String(row.contains)}` },
  ]);
  return json({ ...row, batch_id: batch }, 201);
}

export async function updateRule(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await snapshot(ctx.env.DB, "rule", id, ctx.householdId);
  if (!before) throw new HttpError(404, "not_found");
  const after: Snapshot = { row: { ...before.row } };
  await ruleFields(ctx, body, after.row);
  after.row.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "rule", id, before, after, summary: `Rule: ${String(after.row.contains)}` },
  ]);
  return json({ ...after.row, batch_id: batch });
}

export async function deleteRule(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await snapshot(ctx.env.DB, "rule", id, ctx.householdId);
  if (!before) throw new HttpError(404, "not_found");
  const batch = await commit(ctx, [
    { entity: "rule", id, before, after: null, summary: `Rule: ${String(before.row.contains)}` },
  ]);
  return json({ id, batch_id: batch });
}

// ---------- repeats ----------

export async function listRecurring(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const hidden = await hiddenAccounts(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, template, every, day, next_date, active, mode, kind, name, trial_end, prices, goal_id
       FROM money_recurring WHERE household_id = ? ORDER BY next_date`,
  )
    .bind(ctx.householdId)
    .all<Row>();
  return json({
    recurring: results
      .map((r) => ({ ...r, template: JSON.parse(String(r.template)) as Row }))
      .filter((r) => !touchesHidden(r.template, hidden)),
  });
}

/** PATCH money/recurring/{id} {every?, next_date?, active?, amount_minor?} */
export async function updateRecurring(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const body = await readJson(request);
  const before = await visible(ctx, "recurring", id);
  const after: Snapshot = { row: { ...before.row } };
  const r = after.row;
  if (body.every !== undefined) {
    if (!EVERY.includes(body.every as Every)) bad("bad_every");
    r.every = body.every;
    r.day = repeatDay(String(r.next_date), String(body.every));
  }
  if (body.next_date !== undefined) {
    if (!isDate(body.next_date)) bad("bad_next_date");
    r.next_date = body.next_date;
  }
  if (body.active !== undefined) r.active = body.active ? 1 : 0;
  if (body.amount_minor !== undefined) {
    if (
      typeof body.amount_minor !== "number" ||
      !Number.isSafeInteger(body.amount_minor) ||
      body.amount_minor <= 0
    )
      bad("bad_amount_minor");
    r.template = JSON.stringify(
      withAmount(JSON.parse(String(r.template)) as Row, body.amount_minor),
    );
  }
  r.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "recurring", id, before, after, summary: "Repeat changed" },
  ]);
  return json({ ...r, template: JSON.parse(String(r.template)), batch_id: batch });
}

export async function deleteRecurring(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await visible(ctx, "recurring", id);
  const batch = await commit(ctx, [
    { entity: "recurring", id, before, after: null, summary: "Repeat stopped" },
  ]);
  return json({ id, batch_id: batch });
}

/** POST money/recurring/{id}/add {amount_minor?, date?}: adds the next one and moves the date on. */
export async function addRecurring(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await visible(ctx, "recurring", id);
  const t = JSON.parse(String(before.row.template)) as Row;
  const [use] = await usableTemplates(ctx, [t]);
  const s = await createTxnRow(ctx, {
    ...(await postingOf(ctx, use!, {
      date: String(body.date ?? before.row.next_date),
      amount: Number(body.amount_minor ?? t.amount_minor),
    })),
    source: "recurring",
  });
  const after: Snapshot = {
    row: {
      ...before.row,
      next_date: nextDate(
        String(before.row.next_date),
        String(before.row.every),
        before.row.day as number | null,
      ),
      updated_at: nowIso(),
    },
  };
  const batch = await commit(ctx, [
    { entity: "txn", id: String(s.row.id), before: null, after: s, summary: summaryLine(s) },
    { entity: "recurring", id, before, after, summary: "Repeat added" },
  ]);
  return json({ id: s.row.id, next_date: after.row.next_date, batch_id: batch }, 201);
}

/** POST money/txns/{id}/repeat {every}: make a repeat from an existing entry. */
export async function repeatTxn(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const every = String(body.every ?? "month");
  if (!EVERY.includes(every as Every)) bad("bad_every");
  const s = await visible(ctx, "txn", id);
  const change = repeatChange(ctx, s, every);
  const batch = await commit(ctx, [change]);
  const row = change.after!.row;
  return json({ ...row, template: JSON.parse(String(row.template)), batch_id: batch }, 201);
}

// ---------- exchange rates ----------

export interface Rate {
  currency: string;
  quote: string;
  date: string;
  rate: number;
}

/**
 * Converts with the latest rate on or before `on`, either way round. Returns null when there's
 * no rate: such amounts are listed apart, never guessed.
 */
export function convert(
  minor: number,
  from: string,
  to: string,
  rates: Rate[],
  on: string,
): number | null {
  if (from === to) return minor;
  let best: { date: string; factor: number } | null = null;
  for (const r of rates) {
    if (r.date > on) continue;
    let factor: number | null = null;
    if (r.currency === from && r.quote === to) factor = r.rate;
    else if (r.currency === to && r.quote === from) factor = 1 / r.rate;
    if (factor !== null && (!best || r.date > best.date)) best = { date: r.date, factor };
  }
  return best ? Math.round(minor * best.factor) : null;
}

export async function allRates(ctx: Ctx): Promise<Rate[]> {
  return (
    await ctx.env.DB.prepare(
      "SELECT currency, quote, date, rate FROM money_rate WHERE household_id = ? ORDER BY date",
    )
      .bind(ctx.householdId)
      .all<Rate>()
  ).results;
}

export async function listRates(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT currency, quote, date, rate, source FROM money_rate WHERE household_id = ? ORDER BY date DESC, currency LIMIT 500",
  )
    .bind(ctx.householdId)
    .all();
  return json({ rates: results });
}

function readRate(v: unknown, source: string): Rate & { source: string } {
  if (!v || typeof v !== "object") bad("bad_rates");
  const r = v as Row;
  const cur = String(r.currency ?? "").toUpperCase();
  const quote = String(r.quote ?? "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur) || !/^[A-Z]{3}$/.test(quote) || cur === quote)
    bad("bad_currency", "Use codes like EUR and GBP");
  if (!isDate(r.date)) bad("bad_date");
  const rate = Number(r.rate);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1e7) bad("bad_rate");
  return { currency: cur, quote, date: r.date, rate, source };
}

/** PUT money/rates {rates: [...], source: 'hand'|'csv'}: up to 100 rows at a time. */
export async function putRates(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, 32 * 1024);
  const source = body.source === "csv" ? "csv" : "hand";
  if (!Array.isArray(body.rates) || !body.rates.length || body.rates.length > 100)
    bad("bad_rates", "Send 1 to 100 rates at a time");
  const rows = body.rates.map((r) => readRate(r, source));
  const one = rows[0]!;
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT OR REPLACE INTO money_rate (household_id, currency, quote, date, rate, source)
       SELECT ?, json_extract(value,'$.currency'), json_extract(value,'$.quote'), json_extract(value,'$.date'),
              json_extract(value,'$.rate'), json_extract(value,'$.source') FROM json_each(?)`,
    ).bind(ctx.householdId, JSON.stringify(rows)),
    noteStatement(
      ctx,
      "rate",
      `${one.currency}|${one.quote}|${one.date}`,
      "changed",
      rows.length === 1
        ? `1 ${one.currency} = ${one.rate} ${one.quote} from ${one.date}`
        : `${rows.length} rates`,
    ),
  ]);
  return json({ saved: rows.length });
}

/** DELETE money/rates?currency&quote&date */
export async function deleteRate(_request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const q = url.searchParams;
  const res = await ctx.env.DB.prepare(
    "DELETE FROM money_rate WHERE household_id = ? AND currency = ? AND quote = ? AND date = ?",
  )
    .bind(ctx.householdId, q.get("currency"), q.get("quote"), q.get("date"))
    .run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  const [cur, quote, date] = ["currency", "quote", "date"].map((k) => q.get(k));
  await noteStatement(
    ctx,
    "rate",
    `${cur}|${quote}|${date}`,
    "deleted",
    `${cur} to ${quote} from ${date}`,
  ).run();
  return new Response(null, { status: 204 });
}

/**
 * POST money/rates/refresh: today's rates from the European Central Bank's published reference
 * rates (via frankfurter.app). Off unless an adult turns it on; only currency codes are sent.
 */
export async function refreshRates(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const settings = await readSettings(ctx);
  if (!settings.rates_online)
    throw new HttpError(403, "rates_offline", "Online rates are switched off in Money's settings");
  const base = String(settings.base_currency);
  const others = (settings.currencies as string[]).filter(
    (c) => c !== base && /^[A-Z]{3}$/.test(c),
  );
  const { results: used } = await ctx.env.DB.prepare(
    "SELECT DISTINCT currency FROM money_account WHERE household_id = ? AND currency != ?",
  )
    .bind(ctx.householdId, base)
    .all<{ currency: string }>();
  const want = [...new Set([...others, ...used.map((u) => u.currency)])];
  if (!want.length) return json({ saved: 0 });
  const res = await fetch(
    `https://api.frankfurter.app/latest?from=${encodeURIComponent(base)}&to=${want.map(encodeURIComponent).join(",")}`,
  );
  if (!res.ok)
    throw new HttpError(
      502,
      "rates_unavailable",
      "Couldn't get today's rates. Try later, or enter them by hand.",
    );
  const data = (await res.json()) as { date: string; rates: Record<string, number> };
  // frankfurter gives 1 base = x other; store 1 other = 1/x base.
  const rows = Object.entries(data.rates)
    .filter(([c, r]) => /^[A-Z]{3}$/.test(c) && r > 0)
    .map(([c, r]) => ({
      currency: c,
      quote: base,
      date: data.date,
      rate: 1 / r,
      source: "online",
    }));
  if (rows.length)
    await ctx.env.DB.prepare(
      `INSERT OR REPLACE INTO money_rate (household_id, currency, quote, date, rate, source)
         SELECT ?, json_extract(value,'$.currency'), json_extract(value,'$.quote'), json_extract(value,'$.date'),
                json_extract(value,'$.rate'), 'online' FROM json_each(?)`,
    )
      .bind(ctx.householdId, JSON.stringify(rows))
      .run();
  return json({ saved: rows.length, date: data.date });
}

// ---------- reconciling with a statement ----------

/** GET money/reconcile/{account}?to=YYYY-MM-DD: what's not yet reconciled, and the start balance. */
export async function reconcileStart(account: string, ctx: MoneyCtx, url: URL): Promise<Response> {
  const db = ctx.env.DB;
  const acc = await db
    .prepare(
      "SELECT id, owner_id, opening_minor FROM money_account WHERE id = ? AND household_id = ?",
    )
    .bind(account, ctx.householdId)
    .first<Row>();
  if (!acc || (acc.owner_id && acc.owner_id !== ctx.personId))
    throw new HttpError(404, "not_found");
  const to = url.searchParams.get("to") ?? todayOf(ctx);
  if (!isDate(to)) bad("bad_to");
  const [rec, open, last] = await db.batch([
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN account_id = ?1 THEN
            (CASE WHEN type IN ('income','adjustment') THEN amount_minor ELSE -amount_minor END)
          ELSE COALESCE(received_minor, amount_minor) END), 0) AS sum
           FROM money_txn WHERE status = 'reconciled'
            AND (account_id = ?1 OR (transfer_account_id = ?1 AND type = 'transfer'))`,
      )
      .bind(account),
    db
      .prepare(
        `SELECT id, type, account_id, transfer_account_id, amount_minor, received_minor, date, payee_id, category_id, note, status
           FROM money_txn WHERE status != 'reconciled' AND date <= ?2
            AND (account_id = ?1 OR (transfer_account_id = ?1 AND type = 'transfer'))
          ORDER BY date, created_at LIMIT 500`,
      )
      .bind(account, to),
    db
      .prepare(
        "SELECT statement_date, closing_minor FROM money_reconcile WHERE account_id = ? ORDER BY statement_date DESC LIMIT 1",
      )
      .bind(account),
  ]);
  // The other side of another adult's private transfer: its amount is on this account's statement,
  // so it has to be ticked off, but where it went and what was written on it stay private.
  const hidden = await hiddenAccounts(ctx);
  const txns = (open!.results as Row[]).map((t) =>
    touchesHidden(t, hidden)
      ? {
          ...t,
          account_id: hidden.has(String(t.account_id)) ? null : t.account_id,
          transfer_account_id: hidden.has(String(t.transfer_account_id))
            ? null
            : t.transfer_account_id,
          payee_id: null,
          category_id: null,
          note: null,
          private: true,
        }
      : t,
  );
  return json({
    start_minor: Number(acc.opening_minor) + Number((rec!.results[0] as { sum: number }).sum),
    last: last!.results[0] ?? null,
    txns,
  });
}

/** POST money/reconcile/{account} {statement_date, closing_minor, ids}: marks them reconciled. */
export async function reconcileFinish(
  account: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const body = await readJson(request, 64 * 1024);
  const db = ctx.env.DB;
  if (!isDate(body.statement_date)) bad("bad_statement_date");
  if (typeof body.closing_minor !== "number" || !Number.isSafeInteger(body.closing_minor))
    bad("bad_closing_minor");
  const start = (await (
    await reconcileStart(account, ctx, new URL(`https://x/?to=${body.statement_date}`))
  ).json()) as {
    start_minor: number;
    txns: Row[];
  };
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(String))] : [];
  if (ids.length > 500) bad("too_many");
  const open = new Map(start.txns.map((t) => [String(t.id), t]));
  let sum = start.start_minor;
  for (const id of ids) {
    const t = open.get(id);
    if (!t) bad("bad_ids", "Some of those aren't open on this account");
    sum +=
      t.account_id === account
        ? t.type === "income" || t.type === "adjustment"
          ? Number(t.amount_minor)
          : -Number(t.amount_minor)
        : Number(t.received_minor ?? t.amount_minor);
  }
  if (sum !== body.closing_minor)
    throw new HttpError(
      409,
      "not_balanced",
      `Still ${((body.closing_minor - sum) / 100).toFixed(2)} out`,
    );
  const now = nowIso();
  // Only the ticks are kept for Undo, not the entries: one may be the other adult's private transfer.
  const was = (status: string) => ids.filter((id) => open.get(id)!.status === status);
  const moves = ["pending", "cleared"]
    .map((value) => ({
      table: "money_txn",
      column: "status",
      value,
      to: "reconciled",
      ids: was(value),
    }))
    .filter((m) => m.ids.length);
  const op = [
    db
      .prepare(
        "UPDATE money_txn SET status = 'reconciled', updated_at = ? WHERE id IN (SELECT value FROM json_each(?))",
      )
      .bind(now, JSON.stringify(ids)),
    db
      .prepare(
        "INSERT INTO money_reconcile (id, household_id, account_id, statement_date, closing_minor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(newId(), ctx.householdId, account, body.statement_date, body.closing_minor, now),
  ];
  const batch = await commitBulk(
    ctx,
    op,
    { rows: {}, moves },
    { stamps: { money_txn: Object.fromEntries(ids.map((id) => [id, now])) } },
    `Reconciled ${ids.length} entries to ${body.statement_date}`,
    {
      // Two adults finishing the same statement: the second is told, not counted twice.
      guard: onlyIf(
        db,
        "(SELECT COUNT(*) FROM money_txn WHERE status != 'reconciled' AND id IN (SELECT value FROM json_each(?))) = ?",
        JSON.stringify(ids),
        ids.length,
      ),
      totals: false,
    },
  );
  return json({ batch_id: batch, count: ids.length });
}

// ---------- receipt photos ----------

const RECEIPT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const RECEIPT_MAX = 1.5 * 1024 * 1024;
const RECORD_MAX = 32 * 1024;

/** A receipt photo or record sent as the body, checked, with room left to keep it. */
export async function receiptBody(
  request: Request,
  ctx: MoneyCtx,
): Promise<{ mime: string; data: ArrayBuffer }> {
  const mime = (request.headers.get("content-type") ?? "").split(";")[0]!.trim();
  const isRecord = mime === "application/json";
  if (!isRecord && !RECEIPT_TYPES.has(mime))
    bad("bad_type", "A receipt is a JPEG, PNG or WebP photo, or a receipt record");
  const data = await request.arrayBuffer();
  if (!data.byteLength) bad("empty");
  if (isRecord) {
    // A receipt record (what was read: shop, date, items, total, lines), a few KB, not HTML:
    // the app draws it, so nothing stored here is ever put on a page as markup.
    if (data.byteLength > RECORD_MAX)
      throw new HttpError(413, "file_too_large", "A receipt record can be up to 32 KB");
    let rec: unknown = null;
    try {
      rec = JSON.parse(new TextDecoder().decode(data));
    } catch {
      /* checked below */
    }
    if (!isReceiptRecord(rec)) bad("bad_record", "That isn't a receipt record");
  }
  if (data.byteLength > RECEIPT_MAX)
    throw new HttpError(413, "file_too_large", "Receipt photos can be up to 1.5 MB");
  const settings = await readSettings(ctx);
  const used = await ctx.env.DB.prepare(
    `SELECT (SELECT COALESCE(SUM(size), 0) FROM money_receipt WHERE household_id = ?1)
          + (SELECT COALESCE(SUM(size), 0) FROM money_receipt_kept WHERE household_id = ?1)
          + (SELECT COALESCE(SUM(size), 0) FROM money_waiting_file WHERE household_id = ?1) AS n`,
  )
    .bind(ctx.householdId)
    .first<{ n: number }>();
  if ((used?.n ?? 0) + data.byteLength > Number(settings.receipt_cap_mb) * 1024 * 1024)
    throw new HttpError(
      413,
      "receipts_full",
      `Receipt photos are full (${String(settings.receipt_cap_mb)} MB). Remove some, or clear deleted entries under Settings, Housekeeping.`,
    );
  return { mime, data };
}

/** POST money/txns/{id}/receipts (the image as the body) */
export async function addReceipt(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  await visible(ctx, "txn", id);
  const { mime, data } = await receiptBody(request, ctx);
  const rid = newId();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      "INSERT INTO money_receipt (id, household_id, txn_id, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(rid, ctx.householdId, id, mime, data.byteLength, new Uint8Array(data), nowIso()),
    ...(await receiptNote(ctx, id, "Receipt photo added")),
  ]);
  return json({ id: rid, size: data.byteLength }, 201);
}

export async function listReceipts(id: string, ctx: MoneyCtx): Promise<Response> {
  await visible(ctx, "txn", id);
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, mime, size, created_at FROM money_receipt WHERE txn_id = ? AND household_id = ? ORDER BY created_at",
  )
    .bind(id, ctx.householdId)
    .all();
  return json({ receipts: results });
}

/** The entry a receipt belongs to, when this adult may see it. */
async function receiptTxn(ctx: MoneyCtx, rid: string): Promise<string> {
  const r = await ctx.env.DB.prepare(
    "SELECT txn_id FROM money_receipt WHERE id = ? AND household_id = ?",
  )
    .bind(rid, ctx.householdId)
    .first<{ txn_id: string }>();
  if (!r) throw new HttpError(404, "not_found");
  await visible(ctx, "txn", r.txn_id);
  return r.txn_id;
}

/**
 * A receipt added or removed, on its entry's history. Not for a private account's entry: only its
 * owner can touch that, and the other adult mustn't hear of it.
 */
async function receiptNote(ctx: MoneyCtx, txn: string, what: string) {
  const own = await ctx.env.DB.prepare(
    `SELECT 1 FROM money_txn t JOIN money_account a ON a.id IN (t.account_id, t.transfer_account_id)
      WHERE t.id = ? AND a.owner_id IS NOT NULL`,
  )
    .bind(txn)
    .first();
  return own ? [] : [noteStatement(ctx, "txn", txn, "changed", what)];
}

export async function getReceipt(rid: string, ctx: MoneyCtx): Promise<Response> {
  await receiptTxn(ctx, rid);
  const r = await ctx.env.DB.prepare(
    "SELECT mime, data FROM money_receipt WHERE id = ? AND household_id = ?",
  )
    .bind(rid, ctx.householdId)
    .first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!r) throw new HttpError(404, "not_found");
  return new Response(new Uint8Array(r.data as ArrayBuffer), {
    headers: {
      "content-type": r.mime,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function deleteReceipt(rid: string, ctx: MoneyCtx): Promise<Response> {
  const txn = await receiptTxn(ctx, rid);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM money_receipt WHERE id = ? AND household_id = ?").bind(
      rid,
      ctx.householdId,
    ),
    ...(await receiptNote(ctx, txn, "Receipt photo removed")),
  ]);
  return new Response(null, { status: 204 });
}

/** PUT money/payees/{id}/receipt-hint {hint}: this shop's wording, "total line\ndate line". */
export async function setReceiptHint(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const body = await readJson(request);
  const hint = body.hint === null ? null : reqString(body, "hint", 101);
  const res = await ctx.env.DB.prepare(
    "UPDATE money_payee SET receipt_hint = ? WHERE id = ? AND household_id = ?",
  )
    .bind(hint, id, ctx.householdId)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return json({ id, receipt_hint: hint });
}

// ---------- taught words for speaking an entry ----------

export async function listWords(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT heard, means FROM money_word WHERE household_id = ? ORDER BY heard",
  )
    .bind(ctx.householdId)
    .all();
  return json({ words: results });
}

export async function putWord(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const heard = reqString(body, "heard", 60).toLowerCase();
  const means = reqString(body, "means", 80);
  await ctx.env.DB.prepare(
    "INSERT OR REPLACE INTO money_word (household_id, heard, means) VALUES (?, ?, ?)",
  )
    .bind(ctx.householdId, heard, means)
    .run();
  return json({ heard, means });
}

export async function deleteWord(_request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  await ctx.env.DB.prepare("DELETE FROM money_word WHERE household_id = ? AND heard = ?")
    .bind(ctx.householdId, (url.searchParams.get("heard") ?? "").toLowerCase())
    .run();
  return new Response(null, { status: 204 });
}
