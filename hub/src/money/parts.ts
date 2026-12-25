// Undoing and redoing imports. Before an import is undone, the rows it made (and the ones it
// filled in) are copied as they stand into money_import_part, all inside the database, so a long
// history costs this worker nothing. Redo puts them back.
//
// Imports are a stack, like the steps in an editor: the newest is undone first, the oldest undone
// one is put back first, and importing something new lets go of whatever was undone.
import { HttpError } from "../http";
import type { MoneyCtx } from "./access";
import { hiddenAccounts } from "./privacy";
import { hiddenImports } from "./store";

/** Each table's columns, in the order they're kept. D1 takes at most 32 arguments in a function. */
export const COLUMNS = {
  money_account:
    "id household_id name type currency opening_minor opening_date owner_id round_ups in_totals archived sort meta updated_at",
  money_category: "id household_id kind parent_id name icon colour hidden sort fixed updated_at",
  money_tag: "id household_id name colour starter hidden updated_at",
  money_payee:
    "id household_id name kind aliases default_category_id default_account_id hidden receipt_hint updated_at",
  money_payee_rule: "id household_id contains payee_id category_id sort updated_at",
  money_recurring:
    "id household_id template every day next_date active mode kind name trial_end prices goal_id updated_at",
  money_rate: "household_id currency quote date rate source",
  money_txn:
    "id household_id type account_id transfer_account_id amount_minor received_minor original_minor original_currency date payee_id category_id person_id note status source import_id created_at updated_at to_finish return_by warranty_until items shared_with description import_key goal_id return_state",
  money_split: "id txn_id category_id amount_minor note sort",
  money_txn_tag: "txn_id tag_id",
  money_group_member: "group_id account_id",
  money_reconcile: "id household_id account_id statement_date closing_minor batch_id created_at",
  money_import_format: "id household_id account_id name header_sig mapping updated_at",
  money_item_pref: "household_id payee_id item_key choice updated_at",
} as const;
export type KeptTable = keyof typeof COLUMNS;
export const columnsOf = (t: KeptTable): string[] => COLUMNS[t].split(" ");

/** What a column points at. One that's gone by the time of a Redo is left empty. */
const POINTS: Record<string, string> = {
  owner_id: "person",
  person_id: "person",
  parent_id: "money_category",
  category_id: "money_category",
  default_category_id: "money_category",
  payee_id: "money_payee",
  default_account_id: "money_account",
};
/** Rows that mean nothing without what they point at. */
const NEEDS: Partial<Record<KeptTable, [string, string][]>> = {
  money_split: [["txn_id", "money_txn"]],
  money_txn_tag: [
    ["txn_id", "money_txn"],
    ["tag_id", "money_tag"],
  ],
  money_group_member: [
    ["group_id", "money_group"],
    ["account_id", "money_account"],
  ],
  money_reconcile: [["account_id", "money_account"]],
  money_import_format: [["account_id", "money_account"]],
  money_item_pref: [["payee_id", "money_payee"]],
};

const PIECE = 100; // rows to a piece: well under D1's 2 MB for one value

/** Copies the rows `where` picks (alias `t`) into the import's parts. */
export function keepRows(
  db: D1Database,
  hh: string,
  importId: string,
  table: KeptTable,
  where: string,
  args: unknown[] = [],
  kind = `redo:${table}`,
): D1PreparedStatement {
  // ?1 household, ?2 import, ?3 kind; `where` has its own from ?4.
  return db
    .prepare(
      `INSERT INTO money_import_part (household_id, import_id, kind, n, data)
         SELECT ?1, ?2, ?3, n, json_group_array(json(o)) FROM (
           SELECT (row_number() OVER (ORDER BY t.rowid) - 1) / ${PIECE} AS n,
                  json_array(${columnsOf(table)
                    .map((c) => `t.${c}`)
                    .join(", ")}) AS o
             FROM ${table} t WHERE ${where})
          GROUP BY n`,
    )
    .bind(hh, importId, kind, ...args);
}

/** Puts kept rows back. One that's there already is left as it is. */
export function putBackRows(
  db: D1Database,
  importId: string,
  table: KeptTable,
  only = "",
): D1PreparedStatement {
  const cols = columnsOf(table);
  const at = (c: string) => `json_extract(j.value, '$[${cols.indexOf(c)}]')`;
  const needs = (NEEDS[table] ?? []).map(
    ([c, t]) => `EXISTS (SELECT 1 FROM ${t} WHERE id = ${at(c)})`,
  );
  const pick = (c: string) =>
    POINTS[c] && !needs.some((n) => n.includes(`= ${at(c)})`))
      ? `(SELECT id FROM ${POINTS[c]} WHERE id = ${at(c)})`
      : at(c);
  if (only) needs.push(only.replace(/\{(\w+)\}/g, (_, c: string) => at(c)));
  return db
    .prepare(
      `INSERT OR IGNORE INTO ${table} (${cols.join(", ")})
         SELECT ${cols.map(pick).join(", ")}
           FROM money_import_part p, json_each(p.data) j
          WHERE p.import_id = ?1 AND p.kind = 'redo:${table}'${needs.map((n) => ` AND ${n}`).join("")}`,
    )
    .bind(importId);
}

/** SQL: one kept entry's own column, for the statements that need them. */
export const kept = (table: KeptTable, column: string, value = "j.value") =>
  `json_extract(${value}, '$[${columnsOf(table).indexOf(column)}]')`;

/** Whether an import left anything in Money. A week that was all there already changed nothing. */
const LEFT_SOMETHING = `(source = 'Setup workbook'
  OR json_array_length(COALESCE(merged, '[]')) > 0 OR json_array_length(COALESCE(bills, '[]')) > 0
  OR EXISTS (SELECT 1 FROM money_txn t WHERE t.import_id = money_import.id)
  OR EXISTS (SELECT 1 FROM json_each(COALESCE(created, '{}')) c
              WHERE c.type = 'array' AND json_array_length(c.value) > 0))`;

interface Step {
  id: string;
  matters: number;
  file_name: string;
  state: string;
  can_redo: number;
}
/** Every finished import this adult can see, newest first, and which can be put back. */
export async function steps(ctx: MoneyCtx): Promise<Step[]> {
  const hidden = await hiddenImports(ctx, await hiddenAccounts(ctx));
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, file_name, state, state = 'done' AND ${LEFT_SOMETHING} AS matters,
            state = 'undone' AND EXISTS (SELECT 1 FROM money_import_part p
              WHERE p.import_id = money_import.id AND p.kind LIKE 'redo:%') AS can_redo
       FROM money_import WHERE household_id = ? AND finished_at IS NOT NULL
      ORDER BY finished_at DESC, created_at DESC, id DESC`,
  )
    .bind(ctx.householdId)
    .all<Step>();
  return results.filter((r) => !hidden.has(r.id));
}

/** The newest is undone first: a later import may rest on what an earlier one made. */
export async function nothingLater(ctx: MoneyCtx, id: string): Promise<void> {
  const all = await steps(ctx);
  const later = all
    .slice(
      0,
      Math.max(
        0,
        all.findIndex((s) => s.id === id),
      ),
    )
    .filter((s) => s.matters);
  if (later.length)
    throw new HttpError(
      409,
      "later_first",
      `${later.length === 1 ? `${later[0]!.file_name} was` : `${later.length} files were`} imported after this one. Undo it from Money, Data, which takes ${later.length === 1 ? "that" : "those"} out as well.`,
    );
}

/** The oldest undone one is put back first. */
export async function nothingBefore(ctx: MoneyCtx, id: string): Promise<void> {
  const all = await steps(ctx);
  const at = all.findIndex((s) => s.id === id);
  if (!all[at]?.can_redo)
    throw new HttpError(
      409,
      "cant_redo",
      "This can't be put back any more: something new was imported since. Import the file again instead.",
    );
  const before = all.slice(at + 1).filter((s) => s.can_redo);
  if (before.length)
    throw new HttpError(409, "earlier_first", `Put back ${before.at(-1)!.file_name} first.`);
}

/** Whether this import, finishing now, brought anything. */
export async function broughtSomething(db: D1Database, id: string): Promise<boolean> {
  return Boolean(
    (
      await db
        .prepare(`SELECT ${LEFT_SOMETHING} AS yes FROM money_import WHERE id = ?`)
        .bind(id)
        .first<{ yes: number }>()
    )?.yes,
  );
}

/**
 * Something new was imported, so what was undone can't be put back any more: it would count the
 * same weeks twice. Another adult's private imports are left alone.
 */
export async function letGo(ctx: MoneyCtx): Promise<D1PreparedStatement[]> {
  const ids = JSON.stringify((await steps(ctx)).filter((s) => s.can_redo).map((s) => s.id));
  if (ids === "[]") return [];
  const db = ctx.env.DB;
  return [
    db
      .prepare(
        `DELETE FROM money_receipt_kept WHERE household_id = ?1 AND txn_id IN (
           SELECT ${kept("money_txn", "id")} FROM money_import_part p, json_each(p.data) j
            WHERE p.kind = 'redo:money_txn' AND p.import_id IN (SELECT value FROM json_each(?2)))`,
      )
      .bind(ctx.householdId, ids),
    db
      .prepare(
        "DELETE FROM money_import_part WHERE household_id = ?1 AND import_id IN (SELECT value FROM json_each(?2))",
      )
      .bind(ctx.householdId, ids),
  ];
}

const NOTE = `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
     before_json, device_id, device_name, person_id, person_name, at)
   VALUES (?1, ?2, 'import', ?3, ?4, ?5, ?6, ?7, (SELECT name FROM device WHERE id = ?7), ?8,
     (SELECT display_name FROM person WHERE id = ?8), ?9)`;
/** The import's line in the history. One with `undoable` can be undone from there too. */
export function importNote(
  ctx: MoneyCtx,
  batchId: string,
  id: string,
  action: "added" | "undone",
  summary: string,
  now: string,
): D1PreparedStatement {
  return ctx.env.DB.prepare(NOTE).bind(
    ctx.householdId,
    batchId,
    id,
    action,
    summary,
    action === "added" ? JSON.stringify({ import_id: id }) : null,
    ctx.deviceId,
    ctx.personId,
    now,
  );
}

/** Removes what an import made, except what's in use by now. */
export function dropUnused(
  db: D1Database,
  hh: string,
  ids: Partial<
    Record<"accounts" | "categories" | "payees" | "tags" | "rules" | "recurring", string[]>
  >,
): D1PreparedStatement[] {
  const list = (k: keyof typeof ids) => JSON.stringify(ids[k] ?? []);
  const some = (k: keyof typeof ids) => (ids[k] ?? []).length > 0;
  const inRepeat = (t: string) =>
    `NOT EXISTS (SELECT 1 FROM money_recurring r WHERE r.household_id = ?1 AND instr(r.template, ${t}.id) > 0)`;
  const mine = "household_id = ?1 AND id IN (SELECT value FROM json_each(?2))";
  const unusedCategory = `${mine}
     AND NOT EXISTS (SELECT 1 FROM money_txn WHERE household_id = ?1 AND category_id = money_category.id)
     AND NOT EXISTS (SELECT 1 FROM money_split WHERE category_id = money_category.id)
     AND NOT EXISTS (SELECT 1 FROM money_payee WHERE default_category_id = money_category.id)
     AND NOT EXISTS (SELECT 1 FROM money_payee_rule WHERE category_id = money_category.id)
     AND NOT EXISTS (SELECT 1 FROM money_waiting WHERE category_id = money_category.id AND state = 'waiting')
     AND NOT EXISTS (SELECT 1 FROM money_budget WHERE target_type = 'category' AND target_id = money_category.id)
     AND ${inRepeat("money_category")}`;
  const out: D1PreparedStatement[] = [];
  const run = (k: keyof typeof ids, sql: string) => {
    if (some(k)) out.push(db.prepare(sql).bind(hh, list(k)));
  };
  run("rules", `DELETE FROM money_payee_rule WHERE ${mine}`);
  run("recurring", `DELETE FROM money_recurring WHERE ${mine}`);
  run(
    "tags",
    `DELETE FROM money_tag WHERE ${mine}
       AND NOT EXISTS (SELECT 1 FROM money_txn_tag WHERE tag_id = money_tag.id)
       AND NOT EXISTS (SELECT 1 FROM money_budget WHERE target_type = 'tag' AND target_id = money_tag.id)
       AND ${inRepeat("money_tag")}`,
  );
  run(
    "payees",
    `DELETE FROM money_payee WHERE ${mine}
       AND NOT EXISTS (SELECT 1 FROM money_txn WHERE household_id = ?1 AND payee_id = money_payee.id)
       AND NOT EXISTS (SELECT 1 FROM money_payee_rule WHERE payee_id = money_payee.id)
       AND NOT EXISTS (SELECT 1 FROM money_waiting WHERE payee_id = money_payee.id AND state = 'waiting')
       AND ${inRepeat("money_payee")}`,
  );
  run("categories", `DELETE FROM money_category WHERE ${unusedCategory} AND parent_id IS NOT NULL`);
  run(
    "categories",
    `DELETE FROM money_category WHERE ${unusedCategory}
       AND NOT EXISTS (SELECT 1 FROM money_category c WHERE c.parent_id = money_category.id)`,
  );
  run(
    "accounts",
    `DELETE FROM money_account WHERE ${mine}
       AND NOT EXISTS (SELECT 1 FROM money_txn WHERE account_id = money_account.id OR transfer_account_id = money_account.id)
       AND NOT EXISTS (SELECT 1 FROM money_iou WHERE holding_id = money_account.id)
       AND NOT EXISTS (SELECT 1 FROM money_goal WHERE account_id = money_account.id)
       AND NOT EXISTS (SELECT 1 FROM money_payee WHERE default_account_id = money_account.id)
       AND ${inRepeat("money_account")}`,
  );
  return out;
}
