// Money records: reading a record whole, writing it with its history in one batch, keeping each
// account's running total (moved_minor) right, and undoing a whole batch.
import { HttpError, newId, nowIso } from "../http";
import type { MoneyCtx } from "./access";
import { calendarOf, movedStarts } from "./plan";
import { hiddenAccounts, isHidden, touchesHidden } from "./privacy";

export type Entity =
  | "account"
  | "group"
  | "category"
  | "tag"
  | "payee"
  | "txn"
  | "settings"
  | "rule"
  | "recurring"
  | "goal"
  | "budget"
  | "report"
  | "iou";

const TABLE: Record<Entity, string> = {
  account: "money_account",
  group: "money_group",
  category: "money_category",
  tag: "money_tag",
  payee: "money_payee",
  txn: "money_txn",
  settings: "money_settings",
  rule: "money_payee_rule",
  recurring: "money_recurring",
  goal: "money_goal",
  budget: "money_budget",
  report: "money_report",
  iou: "money_iou",
};
const KEY: Record<Entity, string> = {
  account: "id",
  group: "id",
  category: "id",
  tag: "id",
  payee: "id",
  txn: "id",
  settings: "household_id",
  rule: "id",
  recurring: "id",
  goal: "id",
  budget: "id",
  report: "id",
  iou: "id",
};
/** Columns worked out by the hub, never restored by undo. */
const DERIVED = new Set(["moved_minor"]);

export type Row = Record<string, unknown>;
export interface Snapshot {
  row: Row;
  splits?: Row[];
  tags?: string[];
  members?: string[];
  /** What pointed at a deleted record, so putting it back joins them up again. */
  links?: Links;
}
export interface Links {
  /** Fields the delete empties: these rows' `column` was this record. */
  fields?: { table: string; column: string; ids: string[] }[];
  /** Rows the delete takes with it. */
  rows?: Record<string, Row[]>;
}

export async function snapshot(
  db: D1Database,
  entity: Entity,
  id: string,
  householdId: string,
): Promise<Snapshot | null> {
  const row = await db
    .prepare(`SELECT * FROM ${TABLE[entity]} WHERE ${KEY[entity]} = ? AND household_id = ?`)
    .bind(id, householdId)
    .first<Row>();
  if (!row) return null;
  for (const k of DERIVED) delete row[k];
  const snap: Snapshot = { row };
  if (entity === "txn") {
    snap.splits = (
      await db
        .prepare(
          "SELECT id, category_id, amount_minor, note, sort FROM money_split WHERE txn_id = ? ORDER BY sort",
        )
        .bind(id)
        .all<Row>()
    ).results;
    snap.tags = (
      await db
        .prepare("SELECT tag_id FROM money_txn_tag WHERE txn_id = ? ORDER BY tag_id")
        .bind(id)
        .all<{ tag_id: string }>()
    ).results.map((r) => r.tag_id);
  }
  if (entity === "group") {
    snap.members = (
      await db
        .prepare("SELECT account_id FROM money_group_member WHERE group_id = ? ORDER BY account_id")
        .bind(id)
        .all<{ account_id: string }>()
    ).results.map((r) => r.account_id);
  }
  return snap;
}

const LINK_FIELDS: Partial<Record<Entity, [string, string][]>> = {
  category: [["money_payee", "default_category_id"]],
  account: [
    ["money_payee", "default_account_id"],
    ["money_goal", "account_id"],
  ],
};
const LINK_ROWS: Partial<Record<Entity, [string, string][]>> = {
  account: [
    ["money_group_member", "account_id"],
    ["money_reconcile", "account_id"],
    ["money_import_format", "account_id"],
  ],
  payee: [["money_item_pref", "payee_id"]],
};
const LINK_TABLES = new Set(Object.values(LINK_ROWS).flatMap((l) => l!.map(([t]) => t)));
const LINK_COLUMNS = new Set(
  Object.values(LINK_FIELDS).flatMap((l) => l!.map(([t, c]) => `${t}.${c}`)),
);

/** What deleting a record would cut loose or take with it (read before it's deleted). */
export async function linksOf(
  db: D1Database,
  entity: Entity,
  id: string,
): Promise<Links | undefined> {
  const fields = LINK_FIELDS[entity] ?? [];
  const rows = LINK_ROWS[entity] ?? [];
  if (!fields.length && !rows.length) return undefined;
  const got = await db.batch([
    ...fields.map(([t, c]) => db.prepare(`SELECT id FROM ${t} WHERE ${c} = ?`).bind(id)),
    ...rows.map(([t, c]) => db.prepare(`SELECT * FROM ${t} WHERE ${c} = ?`).bind(id)),
  ]);
  const out: Links = { fields: [], rows: {} };
  fields.forEach(([table, column], i) => {
    const ids = (got[i]!.results as { id: string }[]).map((r) => r.id);
    if (ids.length) out.fields!.push({ table, column, ids });
  });
  rows.forEach(([table], i) => {
    const r = got[fields.length + i]!.results as Row[];
    if (r.length) out.rows![table] = r;
  });
  return out.fields!.length || Object.keys(out.rows!).length ? out : undefined;
}

/** Puts rows back that a delete took with it, unless something is there now. */
function linkRowStatements(db: D1Database, rows: Record<string, Row[]>): D1PreparedStatement[] {
  return Object.entries(rows)
    .filter(([t, r]) => LINK_TABLES.has(t) && r.length)
    .map(([t, r]) => {
      const cols = Object.keys(r[0]!).filter((c) => /^[a-z_]+$/.test(c));
      return db
        .prepare(
          `INSERT OR IGNORE INTO ${t} (${cols.join(", ")})
             SELECT ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?)
              WHERE ${t === "money_group_member" ? "json_extract(value, '$.group_id') IN (SELECT id FROM money_group)" : "1"}`,
        )
        .bind(JSON.stringify(r));
    });
}

function linkStatements(db: D1Database, id: string, links: Links): D1PreparedStatement[] {
  return [
    ...(links.fields ?? [])
      .filter((f) => LINK_COLUMNS.has(`${f.table}.${f.column}`))
      .map((f) =>
        db
          .prepare(
            `UPDATE ${f.table} SET ${f.column} = ?
              WHERE ${f.column} IS NULL AND id IN (SELECT value FROM json_each(?))`,
          )
          .bind(id, JSON.stringify(f.ids)),
      ),
    ...linkRowStatements(db, links.rows ?? {}),
  ];
}

const RECEIPT = "id, household_id, txn_id, mime, size, data, created_at";
/** A deleted entry's receipts are set aside until Housekeeping removes the entry for good. */
export function keepReceipts(db: D1Database, ids: string[]): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR REPLACE INTO money_receipt_kept (${RECEIPT})
         SELECT ${RECEIPT} FROM money_receipt WHERE txn_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(ids));
}
/** And come back with it when the delete is undone. */
function returnReceipts(db: D1Database, ids: string[]): D1PreparedStatement[] {
  const list = JSON.stringify(ids);
  return [
    db
      .prepare(
        `INSERT OR IGNORE INTO money_receipt (${RECEIPT})
           SELECT ${RECEIPT} FROM money_receipt_kept WHERE txn_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(list),
    db
      .prepare(
        "DELETE FROM money_receipt_kept WHERE txn_id IN (SELECT id FROM money_txn WHERE id IN (SELECT value FROM json_each(?)))",
      )
      .bind(list),
  ];
}

// ---------- receipts waiting for the bank statement ----------
//
// A waiting receipt keeps its photos in its own table; joining an entry moves them to that entry
// (same ids, remembered in `files`), so an Undo can bring them back.

export interface Join {
  id: string; // the waiting receipt
  txn_id: string;
}
/** Statements that give waiting receipts to their entries, all or nothing. */
export function joinStatements(
  db: D1Database,
  joins: Join[],
  by: { batch_id: string } | { import_id: string },
  now: string,
): D1PreparedStatement[] {
  if (!joins.length) return [];
  const list = JSON.stringify(joins);
  const ids = "SELECT json_extract(value, '$.id') FROM json_each(?1)";
  return [
    // Two adults at once: the second is told, not given a receipt that's already gone.
    onlyIf(
      db,
      `(SELECT COUNT(*) FROM money_waiting WHERE state = 'waiting' AND id IN (${ids})) = ?2`,
      list,
      new Set(joins.map((j) => j.id)).size,
    ),
    db
      .prepare(
        `UPDATE money_waiting SET state = 'joined', updated_at = ?2, batch_id = ?3, import_id = ?4,
            txn_id = (SELECT json_extract(value, '$.txn_id') FROM json_each(?1)
                       WHERE json_extract(value, '$.id') = money_waiting.id),
            past = json_insert(COALESCE(past, '[]'), '$[#]',
                       (SELECT json_extract(value, '$.txn_id') FROM json_each(?1)
                         WHERE json_extract(value, '$.id') = money_waiting.id)),
            files = (SELECT json_group_array(f.id) FROM money_waiting_file f WHERE f.waiting_id = money_waiting.id)
          WHERE id IN (${ids})`,
      )
      .bind(
        list,
        now,
        "batch_id" in by ? by.batch_id : null,
        "import_id" in by ? by.import_id : null,
      ),
    db
      .prepare(
        `INSERT INTO money_receipt (${RECEIPT})
           SELECT f.id, f.household_id, w.txn_id, f.mime, f.size, f.data, f.created_at
             FROM money_waiting_file f JOIN money_waiting w ON w.id = f.waiting_id
            WHERE w.id IN (${ids})`,
      )
      .bind(list),
    db.prepare(`DELETE FROM money_waiting_file WHERE waiting_id IN (${ids})`).bind(list),
  ];
}

/** And statements that take them back: they wait again, with whatever photos are still there. */
export function unjoinStatements(
  db: D1Database,
  ids: string[],
  batchId: string | null,
  now: string,
): D1PreparedStatement[] {
  if (!ids.length) return [];
  const list = JSON.stringify(ids);
  const files = `SELECT j.value FROM money_waiting w, json_each(COALESCE(w.files, '[]')) j
                  WHERE w.id IN (SELECT value FROM json_each(?1))`;
  const back = (table: string) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO money_waiting_file (id, household_id, waiting_id, mime, size, data, created_at)
           SELECT r.id, r.household_id, w.id, r.mime, r.size, r.data, r.created_at
             FROM money_waiting w, json_each(COALESCE(w.files, '[]')) j JOIN ${table} r ON r.id = j.value
            WHERE w.id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(list);
  return [
    back("money_receipt"),
    back("money_receipt_kept"), // its entry was deleted, now or before
    db.prepare(`DELETE FROM money_receipt WHERE id IN (${files})`).bind(list),
    db.prepare(`DELETE FROM money_receipt_kept WHERE id IN (${files})`).bind(list),
    db
      .prepare(
        `UPDATE money_waiting SET state = 'waiting', import_id = NULL, batch_id = ?2, files = NULL, updated_at = ?3
          WHERE id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(list, batchId, now),
  ];
}

/**
 * Undoing the action that joined a receipt sends it back to waiting; undoing that joins it again.
 * One changed, removed or joined elsewhere since has forgotten the action, so it stays as it is.
 */
async function turnJoins(
  ctx: MoneyCtx,
  batchId: string,
  next: string,
  /** Entries this brings back from nothing. */
  again: string[],
): Promise<D1PreparedStatement[]> {
  const db = ctx.env.DB;
  if (again.length) {
    // The receipt has gone on to another entry (or is being looked at afresh): bringing its old
    // entry back would count the purchase twice.
    const gone = await db
      .prepare(
        `SELECT 1 FROM money_waiting w, json_each(COALESCE(w.past, '[]')) p
          WHERE w.household_id = ?1 AND p.value IN (SELECT value FROM json_each(?2))
            AND (w.state = 'joined' OR (w.state = 'waiting' AND w.batch_id IS NOT ?3)) LIMIT 1`,
      )
      .bind(ctx.householdId, JSON.stringify(again), batchId)
      .first();
    if (gone)
      throw new HttpError(
        409,
        "changed_since",
        "Its receipt has been used or changed since, so this would count it twice.",
      );
  }
  const { results } = await db
    .prepare(
      "SELECT id, state, txn_id FROM money_waiting WHERE batch_id = ? AND household_id = ? AND state != 'removed'",
    )
    .bind(batchId, ctx.householdId)
    .all<{ id: string; state: string; txn_id: string }>();
  const now = nowIso();
  return [
    ...unjoinStatements(
      db,
      results.filter((w) => w.state === "joined").map((w) => w.id),
      next,
      now,
    ),
    ...joinStatements(
      db,
      results.filter((w) => w.state === "waiting"),
      { batch_id: next },
      now,
    ),
  ];
}

/** What a transaction does to each account's running total. */
export function effect(row: Row | undefined | null): Map<string, number> {
  const out = new Map<string, number>();
  if (!row) return out;
  const add = (acc: unknown, n: number) => {
    if (typeof acc !== "string" || !n) return;
    out.set(acc, (out.get(acc) ?? 0) + n);
  };
  const amount = Number(row.amount_minor);
  switch (row.type) {
    case "income":
    case "adjustment":
      add(row.account_id, amount);
      break;
    case "expense":
      add(row.account_id, -amount);
      break;
    case "transfer":
      add(row.account_id, -amount);
      add(
        row.transfer_account_id,
        row.received_minor == null ? amount : Number(row.received_minor),
      );
      break;
  }
  return out;
}

/** Statements that write a record to look like `snap` (or remove it when null). */
export function writeStatements(
  db: D1Database,
  entity: Entity,
  id: string,
  existed: boolean,
  snap: Snapshot | null,
): D1PreparedStatement[] {
  const table = TABLE[entity];
  const key = KEY[entity];
  const out: D1PreparedStatement[] = [];
  if (!snap) {
    if (entity === "txn") out.push(keepReceipts(db, [id]));
    out.push(db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).bind(id));
    return out;
  }
  const cols = Object.keys(snap.row).filter((c) => !DERIVED.has(c) && /^[a-z_]+$/.test(c));
  const vals = cols.map((c) => snap.row[c] ?? null);
  if (existed) {
    const sets = cols.filter((c) => c !== key);
    out.push(
      db
        .prepare(`UPDATE ${table} SET ${sets.map((c) => `${c} = ?`).join(", ")} WHERE ${key} = ?`)
        .bind(...sets.map((c) => snap.row[c] ?? null), id),
    );
  } else {
    out.push(
      db
        .prepare(
          `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
        )
        .bind(...vals),
    );
    if (snap.links) out.push(...linkStatements(db, id, snap.links));
  }
  if (entity === "txn") {
    out.push(db.prepare("DELETE FROM money_split WHERE txn_id = ?").bind(id));
    out.push(db.prepare("DELETE FROM money_txn_tag WHERE txn_id = ?").bind(id));
    for (const s of snap.splits ?? [])
      out.push(
        db
          .prepare(
            "INSERT INTO money_split (id, txn_id, category_id, amount_minor, note, sort) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(s.id, id, s.category_id ?? null, s.amount_minor, s.note ?? null, s.sort ?? 0),
      );
    for (const t of snap.tags ?? [])
      out.push(db.prepare("INSERT INTO money_txn_tag (txn_id, tag_id) VALUES (?, ?)").bind(id, t));
  }
  if (entity === "group") {
    out.push(db.prepare("DELETE FROM money_group_member WHERE group_id = ?").bind(id));
    for (const a of snap.members ?? [])
      out.push(
        db
          .prepare("INSERT INTO money_group_member (group_id, account_id) VALUES (?, ?)")
          .bind(id, a),
      );
  }
  return out;
}

/** Keeps running totals right when a transaction goes from `before` to `after`. */
export function totalStatements(
  db: D1Database,
  before: Snapshot | null,
  after: Snapshot | null,
): D1PreparedStatement[] {
  const delta = new Map<string, number>();
  for (const [a, n] of effect(before?.row)) delta.set(a, (delta.get(a) ?? 0) - n);
  for (const [a, n] of effect(after?.row)) delta.set(a, (delta.get(a) ?? 0) + n);
  return [...delta]
    .filter(([, n]) => n !== 0)
    .map(([a, n]) =>
      db.prepare("UPDATE money_account SET moved_minor = moved_minor + ? WHERE id = ?").bind(n, a),
    );
}

export interface Change {
  entity: Entity;
  id: string;
  before: Snapshot | null;
  after: Snapshot | null;
  summary?: string;
}

/** Who is acting, for the history. */
async function actor(ctx: MoneyCtx) {
  return ctx.env.DB.prepare(
    `SELECT d.name AS device_name, p.display_name AS person_name
       FROM device d LEFT JOIN person p ON p.id = ? WHERE d.id = ?`,
  )
    .bind(ctx.personId, ctx.deviceId)
    .first<{ device_name: string | null; person_name: string | null }>();
}

/**
 * Stops the batch when a record isn't as it was read: another device changed or removed it in
 * the moment between. Without this the later write would silently win, and an entry's effect on
 * its account's total could be counted twice. (json() of anything but JSON fails the statement,
 * and a failed statement rolls the whole batch back.)
 */
function unchangedStatement(db: D1Database, changes: Change[]): D1PreparedStatement | null {
  const checks = changes.filter((c) => c.before);
  if (!checks.length) return null;
  const sql = checks.map(
    (c) => `(SELECT updated_at FROM ${TABLE[c.entity]} WHERE ${KEY[c.entity]} = ?) IS ?`,
  );
  return db
    .prepare(`SELECT json(CASE WHEN ${sql.join(" AND ")} THEN '1' ELSE 'stale' END)`)
    .bind(...checks.flatMap((c) => [c.id, c.before!.row.updated_at ?? null]));
}

export async function runBatch(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/malformed JSON/i.test(e instanceof Error ? e.message : String(e)))
      throw new HttpError(
        409,
        "changed_since",
        "Someone changed this at the same moment. Open it to see the latest.",
      );
    throw e;
  }
}

/** A statement that stops the batch (409) unless `sql` is true: something moved on meanwhile. */
export function onlyIf(db: D1Database, sql: string, ...args: unknown[]): D1PreparedStatement {
  return db.prepare(`SELECT json(CASE WHEN ${sql} THEN '1' ELSE 'stale' END)`).bind(...args);
}

const MAX_STATEMENTS = 45; // D1 allows 50 queries per request on the free tier

/**
 * Applies changes as one user action: the records, the running totals and the history, in one
 * batch (so all of it happens or none of it). Returns the batch id, used to undo it.
 */
export async function commit(
  ctx: MoneyCtx,
  changes: Change[],
  opts: {
    action?: string;
    batchId?: string;
    undoneBatch?: string;
    guard?: D1PreparedStatement;
    /** More to do in the same step, after the records are written. */
    also?: D1PreparedStatement[];
  } = {},
): Promise<string> {
  const db = ctx.env.DB;
  const batchId = opts.batchId ?? newId();
  const who = await actor(ctx);
  const stmts: D1PreparedStatement[] = [db.prepare("PRAGMA defer_foreign_keys = true")];
  const unchanged = unchangedStatement(db, changes);
  if (unchanged) stmts.push(unchanged);
  if (opts.guard) stmts.push(opts.guard);
  for (const c of changes) {
    stmts.push(...writeStatements(db, c.entity, c.id, c.before !== null, c.after));
    // Only an entry put back can have receipts waiting for it.
    if (c.entity === "txn" && opts.undoneBatch && !c.before && c.after)
      stmts.push(...returnReceipts(db, [c.id]));
    if (c.entity === "txn") stmts.push(...totalStatements(db, c.before, c.after));
    const action =
      opts.action ?? (c.before === null ? "added" : c.after === null ? "deleted" : "changed");
    stmts.push(
      db
        .prepare(
          `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
             before_json, after_json, device_id, device_name, person_id, person_name, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          ctx.householdId,
          batchId,
          c.entity,
          c.id,
          action,
          c.summary ?? null,
          c.before ? JSON.stringify(c.before) : null,
          c.after ? JSON.stringify(c.after) : null,
          ctx.deviceId,
          who?.device_name ?? null,
          ctx.personId,
          who?.person_name ?? null,
          nowIso(),
        ),
    );
  }
  if (opts.also) stmts.push(...opts.also);
  if (opts.undoneBatch)
    stmts.push(
      db
        .prepare("UPDATE money_history SET undone_by = ? WHERE batch_id = ? AND household_id = ?")
        .bind(batchId, opts.undoneBatch, ctx.householdId),
    );
  if (stmts.length > MAX_STATEMENTS)
    throw new HttpError(
      413,
      "too_many_changes",
      "Too many changes at once: send them in smaller parts",
    );
  await runBatch(db, stmts);
  return batchId;
}

/** What the database fills in by itself when a new row doesn't say. */
const FILLED_IN: Row = {
  mode: "remind",
  carry: "none",
  budget_kind: "month",
  aliases: "[]",
  currencies: "[]",
};

function same(a: Snapshot | null, b: Snapshot | null): boolean {
  const norm = (s: Snapshot | null) => {
    if (!s) return null;
    const row = { ...s.row };
    delete row.updated_at;
    // Empty fields don't count, so a column added later or filled in by the database isn't a change.
    return JSON.stringify({
      ...s,
      links: undefined,
      row: Object.fromEntries(
        Object.entries(row)
          .filter(([k, v]) => v !== null && v !== undefined && v !== 0 && v !== FILLED_IN[k])
          .sort(),
      ),
    });
  };
  return norm(a) === norm(b);
}

/** Whether a line of the history is about another adult's private account. */
export function historyHidden(
  ctx: MoneyCtx,
  h: { entity: unknown; before_json: unknown; after_json: unknown },
  hidden: Set<string>,
): boolean {
  if (h.entity === "import") return false; // checked by its entries (hiddenImports)
  if (h.entity === "bulk") {
    if (!hidden.size || !h.before_json) return false;
    const b = JSON.parse(String(h.before_json)) as BulkBefore;
    return (
      (b.rows?.money_txn ?? []).some((r) => touchesHidden(r, hidden)) ||
      (b.accounts ?? []).some((a) => hidden.has(a))
    );
  }
  return [h.before_json, h.after_json]
    .filter(Boolean)
    .some((j) => isHidden(ctx, h.entity as Entity, JSON.parse(String(j)) as Snapshot, hidden));
}

/**
 * Imports into another adult's private account: by their entries, and once those are gone (undone)
 * by what the import noted about itself. One from before that was noted, with no entries left,
 * can't be told apart, so only the person who ran it sees it while there are private accounts.
 */
export async function hiddenImports(
  ctx: MoneyCtx,
  hidden: Set<string>,
  only: string | null = null,
): Promise<Set<string>> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT i.id FROM money_import i
      WHERE i.household_id = ?1 AND i.person_id IS NOT ?3 AND (?4 IS NULL OR i.id = ?4)
        AND (COALESCE(json_extract(i.created, '$.private'), 0) = 1
          OR (json_array_length(?2) > 0 AND json_type(i.created, '$.private') IS NULL
              AND NOT EXISTS (SELECT 1 FROM money_txn t WHERE t.import_id = i.id)))
     UNION
     SELECT i.id FROM money_import i
      WHERE i.household_id = ?1 AND json_array_length(?2) > 0 AND (?4 IS NULL OR i.id = ?4)
        AND EXISTS (SELECT 1 FROM money_txn t WHERE t.import_id = i.id
                      AND (t.account_id IN (SELECT value FROM json_each(?2))
                        OR t.transfer_account_id IN (SELECT value FROM json_each(?2))))`,
  )
    .bind(ctx.householdId, JSON.stringify([...hidden]), ctx.personId, only)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/**
 * Undoes a whole batch, last change first. If someone has changed one of its records since,
 * nothing is undone and the answer says so (409), so one adult never silently loses another's
 * later edit.
 */
export async function undoBatch(ctx: MoneyCtx, batchId: string): Promise<string> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT entity, entity_id, summary, before_json, after_json, undone_by, at FROM money_history
      WHERE batch_id = ? AND household_id = ? ORDER BY id DESC`,
  )
    .bind(batchId, ctx.householdId)
    .all<{
      entity: Entity;
      entity_id: string;
      summary: string | null;
      before_json: string | null;
      after_json: string | null;
      undone_by: string | null;
      at: string;
    }>();
  if (!results.length) throw new HttpError(404, "not_found");
  // Another adult's private entries can't be undone, or found out about, from here.
  const hidden = await hiddenAccounts(ctx);
  for (const r of results) if (historyHidden(ctx, r, hidden)) throw new HttpError(404, "not_found");
  if (results.some((r) => r.undone_by))
    throw new HttpError(409, "already_undone", "That was undone already");
  if (results[0]!.entity === ("bulk" as Entity)) return undoBulk(ctx, batchId, results[0]!);
  if (results[0]!.entity === ("import" as Entity)) {
    if (!results[0]!.before_json)
      throw new HttpError(409, "cant_undo", "Undoing an import can't itself be undone");
    if ((await hiddenImports(ctx, hidden, results[0]!.entity_id)).has(results[0]!.entity_id))
      throw new HttpError(404, "not_found");
    const { undoImport } = await import("./imports");
    return undoImport(ctx, results[0]!.entity_id);
  }
  if (results.every((r) => !r.before_json && !r.after_json))
    throw new HttpError(409, "cant_undo", "Setting up Money can't be undone");
  if (results.some((r) => r.undone_by))
    throw new HttpError(409, "already_undone", "That was undone already");
  const changes: Change[] = [];
  for (const r of results) {
    const now = await snapshot(ctx.env.DB, r.entity, r.entity_id, ctx.householdId);
    const after = r.after_json ? (JSON.parse(r.after_json) as Snapshot) : null;
    if (!same(now, after))
      throw new HttpError(
        409,
        "changed_since",
        "Someone has changed this since. Open it to see the latest.",
      );
    const before = r.before_json ? (JSON.parse(r.before_json) as Snapshot) : null;
    if (!before && (await inUse(ctx.env.DB, r.entity, r.entity_id)))
      throw new HttpError(
        409,
        "in_use",
        "It has entries now, so it can't be undone. Hide it instead.",
      );
    if (before) before.row.updated_at = nowIso();
    else if (now) now.links = await linksOf(ctx.env.DB, r.entity, r.entity_id);
    changes.push({
      entity: r.entity,
      id: r.entity_id,
      before: now,
      after: before,
      summary: r.summary ?? undefined,
    });
  }
  const next = newId();
  const undone = await commit(ctx, changes, {
    action: "undone",
    undoneBatch: batchId,
    batchId: next,
    also: await turnJoins(
      ctx,
      batchId,
      next,
      changes.filter((c) => c.entity === "txn" && !c.before && c.after).map((c) => c.id),
    ),
  });
  const settings = changes.find((c) => c.entity === "settings");
  if (settings)
    await alignBudgets(
      ctx.env.DB,
      ctx.householdId,
      settings.before?.row ?? {},
      settings.after?.row ?? {},
    );
  return undone;
}

/** When the pay day or a period's own dates change, each period's plan moves with it. */
export async function alignBudgets(
  db: D1Database,
  householdId: string,
  before: Row,
  after: Row,
): Promise<void> {
  const [was, is] = [calendarOf(before), calendarOf(after)];
  if (JSON.stringify(was) === JSON.stringify(is)) return;
  const { results } = await db
    .prepare(
      "SELECT DISTINCT start FROM money_budget WHERE household_id = ? AND period_kind = 'month' ORDER BY start",
    )
    .bind(householdId)
    .all<{ start: string }>();
  const moved = movedStarts(
    results.map((r) => r.start),
    was,
    is,
  );
  if (!moved.size) return;
  // In two steps, so a plan moving to where another one still is doesn't meet it.
  await db.batch([
    db
      .prepare(
        `UPDATE money_budget SET start = '>' || (SELECT value FROM json_each(?2) WHERE key = start)
          WHERE household_id = ?1 AND period_kind = 'month' AND start IN (SELECT key FROM json_each(?2))`,
      )
      .bind(householdId, JSON.stringify(Object.fromEntries(moved))),
    db
      .prepare(
        "UPDATE money_budget SET start = substr(start, 2) WHERE household_id = ? AND period_kind = 'month' AND start LIKE '>%'",
      )
      .bind(householdId),
  ]);
}

/** Whether transactions or other records still point at it (so removing it would lose them). */
export async function inUse(db: D1Database, entity: Entity, id: string): Promise<boolean> {
  const q: Partial<Record<Entity, string[]>> = {
    account: [
      "money_txn WHERE account_id = ?1 OR transfer_account_id = ?1",
      "money_recurring WHERE instr(template, ?1) > 0",
    ],
    category: [
      "money_txn WHERE category_id = ?1",
      "money_split WHERE category_id = ?1",
      "money_category WHERE parent_id = ?1",
      "money_recurring WHERE instr(template, ?1) > 0",
      "money_budget WHERE target_type = 'category' AND target_id = ?1",
      "money_payee_rule WHERE category_id = ?1",
    ],
    tag: [
      "money_txn_tag WHERE tag_id = ?1",
      "money_recurring WHERE instr(template, ?1) > 0",
      "money_budget WHERE target_type = 'tag' AND target_id = ?1",
    ],
    payee: [
      "money_txn WHERE payee_id = ?1",
      "money_recurring WHERE instr(template, ?1) > 0",
      "money_payee_rule WHERE payee_id = ?1",
    ],
  };
  const where = q[entity];
  if (!where) return false;
  // One EXISTS each: D1 allows no more than five SELECTs joined by UNION.
  const sql = where.map((w) => `EXISTS (SELECT 1 FROM ${w})`).join(" OR ");
  return Boolean(
    (await db.prepare(`SELECT ${sql} AS used`).bind(id).first<{ used: number }>())?.used,
  );
}

// ---------- many records at once (bulk edits, merges, reconciling) ----------
//
// One history row of entity "bulk" holds what the records looked like before (whole rows of the
// small tables, and for moved transactions only their ids), and when each was last changed by
// this action, so Undo can refuse if someone has changed one since.

export interface BulkBefore {
  rows: Record<string, Row[]>; // table → rows as they were (rows the action removed included)
  tags?: { txn_id: string; tag_id: string }[]; // money_txn_tag rows of `tagTxns`
  tagTxns?: string[];
  /** Rows whose `column` went from `value` to `to`: put back only where it's still `to`. */
  moves?: { table: string; column: string; value: string; to?: string; ids: string[] }[];
  /** Texts changed one by one (a repeat's template): put back only where they're still `to`. */
  swaps?: { table: string; column: string; items: Swap[] }[];
  /** Receipt items of these entries went from one category to another. */
  items?: { ids: string[]; from: string; to: string };
  /** Payments not to suggest as repeats that went from one payee to another, by account. */
  skips?: { from: string; to: string; accounts: string[] };
  /** Rows the action made: undoing it removes them. */
  added?: Record<string, string[]>;
  /** Rows that went with what was deleted. */
  links?: Record<string, Row[]>;
  /** Accounts of the entries, when the rows themselves aren't here: for hiding private ones. */
  accounts?: string[];
}
export interface Swap {
  id: string;
  from: string;
  to: string;
}
export interface BulkAfter {
  stamps: Record<string, Record<string, string | null>>; // table → id → updated_at (null: removed)
}

const BULK_TABLES = new Set([
  "money_txn",
  "money_split",
  "money_category",
  "money_payee",
  "money_payee_rule",
  "money_tag",
  "money_recurring",
  "money_budget",
  "money_report",
]);
/** Entries and their parts keep their own times: merging isn't editing them. */
const STAMPED = (table: string) => table !== "money_txn" && table !== "money_split";

/** Sets one text column, row by row, where it still says what it said. */
export function swapStatement(
  db: D1Database,
  table: string,
  column: string,
  items: Swap[],
  now: string,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE ${table} SET ${column} = (SELECT json_extract(value, '$.to') FROM json_each(?1)
                                      WHERE json_extract(value, '$.id') = ${table}.id)${STAMPED(table) ? ", updated_at = ?2" : ""}
        WHERE EXISTS (SELECT 1 FROM json_each(?1) WHERE json_extract(value, '$.id') = ${table}.id
                         AND json_extract(value, '$.from') = ${table}.${column})`,
    )
    .bind(JSON.stringify(items), ...(STAMPED(table) ? [now] : []));
}

/** Moves receipt items from one category to another, on these entries. */
export function itemsStatement(
  db: D1Database,
  m: NonNullable<BulkBefore["items"]>,
): D1PreparedStatement {
  return db
    .prepare(
      "UPDATE money_txn SET items = replace(items, ?1, ?2) WHERE id IN (SELECT value FROM json_each(?3))",
    )
    .bind(JSON.stringify(m.from), JSON.stringify(m.to), JSON.stringify(m.ids));
}

/** Moves "don't suggest this" from one payee to another, for these accounts. */
export function skipsStatement(
  db: D1Database,
  householdId: string,
  m: NonNullable<BulkBefore["skips"]>,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE OR IGNORE money_detect_skip SET key = ?1 WHERE household_id = ?2 AND key = ?3
          AND account_id IN (SELECT value FROM json_each(?4))`,
    )
    .bind(m.to, householdId, m.from, JSON.stringify(m.accounts));
}

/** Brings the household's running totals back in line with the transactions. */
export function rebuildStatement(db: D1Database, householdId: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE money_account SET moved_minor = COALESCE((
          SELECT SUM(CASE WHEN t.type IN ('income','adjustment') THEN t.amount_minor ELSE -t.amount_minor END)
            FROM money_txn t WHERE t.account_id = money_account.id), 0)
        + COALESCE((SELECT SUM(COALESCE(t.received_minor, t.amount_minor))
            FROM money_txn t WHERE t.transfer_account_id = money_account.id AND t.type = 'transfer'), 0)
       WHERE household_id = ?`,
    )
    .bind(householdId);
}

/** Statements that put rows back as they were: re-adding removed ones, then setting every column. */
function restoreStatements(
  db: D1Database,
  householdId: string,
  before: BulkBefore,
  at: string,
  now: string,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (const [table, rows] of Object.entries(before.rows)) {
    if (!BULK_TABLES.has(table) || !rows.length) continue;
    const cols = Object.keys(rows[0]!).filter((c) => /^[a-z_]+$/.test(c) && !DERIVED.has(c));
    const pick = cols.map((c) => `json_extract(value, '$.${c}')`).join(", ");
    const json = JSON.stringify(rows);
    out.push(
      db
        .prepare(
          `INSERT INTO ${table} (${cols.join(", ")}) SELECT ${pick} FROM json_each(?1)
            WHERE json_extract(value, '$.id') NOT IN (SELECT id FROM ${table})`,
        )
        .bind(json),
    );
    const sets = cols
      .filter((c) => c !== "id")
      .map(
        (c) =>
          `${c} = (SELECT json_extract(value, '$.${c}') FROM json_each(?1) WHERE json_extract(value, '$.id') = ${table}.id)`,
      );
    out.push(
      db
        .prepare(
          `UPDATE ${table} SET ${sets.join(", ")}
            WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`,
        )
        .bind(json),
    );
  }
  for (const m of before.moves ?? []) {
    if (!BULK_TABLES.has(m.table) || !/^[a-z_]+$/.test(m.column)) continue;
    // One made before `to` was kept: only what hasn't been touched since.
    const still =
      m.to !== undefined
        ? `${m.column} IS ?3`
        : m.table === "money_split"
          ? "txn_id IN (SELECT id FROM money_txn WHERE updated_at <= ?3)"
          : "updated_at <= ?3";
    out.push(
      db
        .prepare(
          `UPDATE ${m.table} SET ${m.column} = ?1${STAMPED(m.table) ? ", updated_at = ?4" : ""}
            WHERE id IN (SELECT value FROM json_each(?2)) AND ${still}`,
        )
        .bind(m.value, JSON.stringify(m.ids), m.to ?? at, ...(STAMPED(m.table) ? [now] : [])),
    );
  }
  for (const s of before.swaps ?? [])
    if (BULK_TABLES.has(s.table) && /^[a-z_]+$/.test(s.column) && s.items.length)
      out.push(swapStatement(db, s.table, s.column, s.items.map(back), now));
  if (before.items) out.push(itemsStatement(db, turned(before.items)));
  if (before.skips) out.push(skipsStatement(db, householdId, turned(before.skips)));
  if (before.links) out.push(...linkRowStatements(db, before.links));
  const entries = (before.rows.money_txn ?? []).map((r) => String(r.id));
  if (entries.length) out.push(...returnReceipts(db, entries));
  if (before.tagTxns?.length) {
    out.push(
      db
        .prepare("DELETE FROM money_txn_tag WHERE txn_id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(before.tagTxns)),
    );
    out.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO money_txn_tag (txn_id, tag_id)
             SELECT json_extract(value, '$.txn_id'), json_extract(value, '$.tag_id') FROM json_each(?)
              WHERE json_extract(value, '$.txn_id') IN (SELECT id FROM money_txn)`,
        )
        .bind(JSON.stringify(before.tags ?? [])),
    );
  }
  for (const [table, ids] of Object.entries(before.added ?? {})) {
    if (!BULK_TABLES.has(table) || !ids.length) continue;
    if (table === "money_txn") out.push(keepReceipts(db, ids));
    out.push(
      db
        .prepare(`DELETE FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify(ids)),
    );
  }
  return out;
}
const turned = <T extends { from: string; to: string }>(m: T): T => ({
  ...m,
  from: m.to,
  to: m.from,
});
const back = (s: Swap): Swap => ({ id: s.id, from: s.to, to: s.from });

/** Runs a many-record action and records it as one undoable step. */
/**
 * Who did something that isn't kept as a before and after (a receipt photo, an exchange rate): a
 * line in the history without Undo.
 */
export function noteStatement(
  ctx: MoneyCtx,
  entity: Entity | "rate" | "waiting",
  id: string,
  action: "added" | "changed" | "deleted",
  summary: string,
): D1PreparedStatement {
  return ctx.env.DB.prepare(
    `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
       device_id, device_name, person_id, person_name)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, (SELECT name FROM device WHERE id = ?7), ?8,
       (SELECT display_name FROM person WHERE id = ?8))`,
  ).bind(ctx.householdId, newId(), entity, id, action, summary, ctx.deviceId, ctx.personId);
}

export async function commitBulk(
  ctx: MoneyCtx,
  op: D1PreparedStatement[],
  before: BulkBefore,
  after: BulkAfter,
  summary: string,
  opts: {
    action?: string;
    undoneBatch?: string;
    guard?: D1PreparedStatement;
    /** False when no entry changes, so the totals needn't be worked out again. */
    totals?: boolean;
  } = {},
): Promise<string> {
  const db = ctx.env.DB;
  const batchId = newId();
  const who = await actor(ctx);
  const stmts = [
    db.prepare("PRAGMA defer_foreign_keys = true"),
    ...(opts.guard ? [opts.guard] : []),
    ...op,
    ...(opts.totals === false ? [] : [rebuildStatement(db, ctx.householdId)]),
    db
      .prepare(
        `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
           before_json, after_json, device_id, device_name, person_id, person_name, at)
         VALUES (?, ?, 'bulk', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        ctx.householdId,
        batchId,
        batchId,
        opts.action ?? "changed",
        summary,
        JSON.stringify(before),
        JSON.stringify(after),
        ctx.deviceId,
        who?.device_name ?? null,
        ctx.personId,
        who?.person_name ?? null,
        nowIso(),
      ),
  ];
  if (opts.undoneBatch)
    stmts.push(
      db
        .prepare("UPDATE money_history SET undone_by = ? WHERE batch_id = ? AND household_id = ?")
        .bind(batchId, opts.undoneBatch, ctx.householdId),
    );
  if (stmts.length > MAX_STATEMENTS)
    throw new HttpError(
      413,
      "too_many_changes",
      "Too many changes at once: send them in smaller parts",
    );
  await runBatch(db, stmts);
  return batchId;
}

async function undoBulk(
  ctx: MoneyCtx,
  batchId: string,
  r: { summary: string | null; before_json: string | null; after_json: string | null; at: string },
): Promise<string> {
  const db = ctx.env.DB;
  const before = JSON.parse(r.before_json ?? "{}") as BulkBefore;
  const after = JSON.parse(r.after_json ?? "{}") as BulkAfter;
  for (const [table, stamps] of Object.entries(after.stamps ?? {})) {
    if (!BULK_TABLES.has(table)) continue;
    const ids = Object.keys(stamps);
    if (!ids.length) continue;
    const { results } = await db
      .prepare(`SELECT id, updated_at FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(ids))
      .all<{ id: string; updated_at: string }>();
    const now = new Map(results.map((x) => [x.id, x.updated_at]));
    for (const id of ids)
      if ((now.get(id) ?? null) !== stamps[id])
        throw new HttpError(409, "changed_since", "Someone has changed one of these since.");
  }
  // What the undo itself changes, so it can be undone too.
  const tables: Record<string, Row[]> = {};
  const stampsNow: BulkAfter["stamps"] = {};
  const stamp = nowIso();
  const again: Record<string, string[]> = {}; // rows this puts back: undoing that removes them
  for (const table of new Set([...Object.keys(before.rows), ...Object.keys(before.added ?? {})])) {
    const rows = before.rows[table] ?? [];
    const made = before.added?.[table] ?? [];
    if (!BULK_TABLES.has(table) || (!rows.length && !made.length)) continue;
    const ids = [...new Set([...rows.map((x) => String(x.id)), ...made])];
    tables[table] = (
      await db
        .prepare(`SELECT * FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify(ids))
        .all<Row>()
    ).results;
    const here = new Set(tables[table].map((x) => String(x.id)));
    const missing = ids.filter((id) => !here.has(id) && !made.includes(id));
    if (missing.length) again[table] = missing;
    if ((rows[0] && "updated_at" in rows[0]) || made.length)
      stampsNow[table] = Object.fromEntries(
        // As they were, time and all, so an earlier step can be undone next.
        [...rows.map((x) => [x.id, x.updated_at]), ...made.map((id) => [id, null])],
      );
  }
  const undo: BulkBefore = { rows: tables };
  if (Object.keys(again).length) undo.added = again;
  if (before.moves)
    undo.moves = before.moves
      .filter((m) => m.to !== undefined)
      .map((m) => ({ ...m, value: m.to!, to: m.value }));
  if (before.items) undo.items = turned(before.items);
  if (before.skips) undo.skips = turned(before.skips);
  if (before.swaps) undo.swaps = before.swaps.map((s) => ({ ...s, items: s.items.map(back) }));
  const accounts = [
    ...new Set([
      ...(before.accounts ?? []),
      ...(before.rows.money_txn ?? []).flatMap((t) =>
        [t.account_id, t.transfer_account_id].filter(Boolean).map(String),
      ),
    ]),
  ];
  if (accounts.length) undo.accounts = accounts;
  if (before.tagTxns?.length) {
    undo.tagTxns = before.tagTxns;
    undo.tags = (
      await db
        .prepare(
          "SELECT txn_id, tag_id FROM money_txn_tag WHERE txn_id IN (SELECT value FROM json_each(?))",
        )
        .bind(JSON.stringify(before.tagTxns))
        .all<{ txn_id: string; tag_id: string }>()
    ).results;
  }
  return commitBulk(
    ctx,
    restoreStatements(db, ctx.householdId, before, r.at, stamp),
    undo,
    { stamps: stampsNow },
    r.summary ?? "",
    {
      action: "undone",
      undoneBatch: batchId,
    },
  );
}
