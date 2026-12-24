// Housekeeping: removing deleted items for good. A deleted entry, category or account leaves its
// last version in the history, so it can be put back. This lists those, for a copy to be kept,
// and then removes exactly the ones that were listed.
import { HttpError, bad, json, newId, nowIso, readJson } from "../http";
import type { MoneyCtx } from "./access";
import { hiddenAccounts } from "./privacy";
import { historyHidden, type BulkBefore, type Entity } from "./store";

const PAGE = 500;

/** Each kind of record that can be deleted, and its table. */
const TABLES: Partial<Record<Entity, string>> = {
  account: "money_account",
  group: "money_group",
  category: "money_category",
  tag: "money_tag",
  payee: "money_payee",
  txn: "money_txn",
  rule: "money_payee_rule",
  recurring: "money_recurring",
  goal: "money_goal",
  budget: "money_budget",
  report: "money_report",
  iou: "money_iou",
};

/** SQL: whether what history row `h` is about no longer exists. */
const gone = (h: string) => `CASE ${h}.entity ${Object.entries(TABLES)
  .map(([e, t]) => `WHEN '${e}' THEN NOT EXISTS (SELECT 1 FROM ${t} r WHERE r.id = ${h}.entity_id)`)
  .join(" ")}
  WHEN 'bulk' THEN json_extract(${h}.before_json, '$.moves') IS NULL
    AND json_array_length(${h}.before_json, '$.rows.money_txn') > 0
    AND NOT EXISTS (SELECT 1 FROM json_each(${h}.before_json, '$.rows') t
                     WHERE t.key NOT IN ('money_txn', 'money_split') AND json_array_length(t.value) > 0)
    AND NOT EXISTS (SELECT 1 FROM json_each(${h}.before_json, '$.rows.money_txn') t
                      JOIN money_txn r ON r.id = json_extract(t.value, '$.id'))
  ELSE 0 END`;

interface Row {
  id: number;
  batch_id: string;
  entity: string;
  entity_id: string;
  action: string;
  summary: string | null;
  person_name: string | null;
  at: string;
  before_json: string | null;
  after_json: string | null;
}

/** History that is only about deleted items: whole actions, so undoing the rest still works. */
async function deletedRows(ctx: MoneyCtx, only: number[] | null, after: number): Promise<Row[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT h.id, h.batch_id, h.entity, h.entity_id, h.action, h.summary, h.person_name, h.at,
            h.before_json, h.after_json
       FROM money_history h
      WHERE h.household_id = ?1 AND h.id > ?2
        AND (?3 IS NULL OR h.id IN (SELECT value FROM json_each(?3)))
        AND (h.before_json IS NOT NULL OR h.after_json IS NOT NULL)
        AND ${gone("h")}
        AND NOT EXISTS (SELECT 1 FROM money_history o
                         WHERE o.batch_id = h.batch_id AND o.id != h.id AND NOT (${gone("o")}))
      ORDER BY h.id LIMIT ?4`,
  )
    .bind(ctx.householdId, after, only ? JSON.stringify(only) : null, PAGE + 1)
    .all<Row>();
  return results;
}

/** GET money/deleted?after: deleted items still kept in the history, oldest first. */
export async function listDeleted(ctx: MoneyCtx, url: URL): Promise<Response> {
  const after = Number(url.searchParams.get("after") ?? 0) || 0;
  const rows = await deletedRows(ctx, null, after);
  const page = rows.slice(0, PAGE);
  // Another adult's private items aren't listed, so they can't be removed from here either.
  const hidden = await hiddenAccounts(ctx);
  return json({
    deleted: page
      .filter((r) => !historyHidden(ctx, r, hidden))
      .map(({ before_json, after_json, ...r }) => ({
        ...r,
        before: before_json ? (JSON.parse(before_json) as unknown) : null,
        after: after_json ? (JSON.parse(after_json) as unknown) : null,
      })),
    next: rows.length > PAGE ? page.at(-1)!.id : null,
  });
}

/** The entries whose last version a history row holds. */
function lost(r: Row): string[] {
  if (r.entity === "txn") return r.before_json && !r.after_json ? [r.entity_id] : [];
  if (r.entity !== "bulk" || !r.before_json) return [];
  const b = JSON.parse(r.before_json) as BulkBefore;
  return (b.rows.money_txn ?? []).map((t) => String(t.id));
}

/** POST money/deleted/remove {ids}: removes exactly these, after a copy was downloaded. */
export async function removeDeleted(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const ids = body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > PAGE || !ids.every(Number.isInteger))
    bad("bad_ids");
  const hidden = await hiddenAccounts(ctx);
  const rows = (await deletedRows(ctx, ids as number[], 0)).filter(
    (r) => !historyHidden(ctx, r, hidden),
  );
  if (!rows.length)
    throw new HttpError(409, "changed_since", "Those have been put back or removed already.");
  const items = new Set(rows.map((r) => r.entity_id)).size;
  const batch = newId();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `DELETE FROM money_history
        WHERE household_id = ? AND id IN (SELECT value FROM json_each(?))`,
    ).bind(ctx.householdId, JSON.stringify(rows.map((r) => r.id))),
    // An entry that can't be put back any more doesn't keep its receipts.
    ctx.env.DB.prepare(
      `DELETE FROM money_receipt_kept
        WHERE household_id = ? AND txn_id IN (SELECT value FROM json_each(?))`,
    ).bind(ctx.householdId, JSON.stringify(rows.flatMap(lost))),
    // What was done is kept (never what was in them).
    ctx.env.DB.prepare(
      `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
         device_id, device_name, person_id, person_name, at)
       SELECT ?1, ?2, 'deleted', ?2, 'cleared', ?3, d.id, d.name, p.id, p.display_name, ?6
         FROM device d LEFT JOIN person p ON p.id = ?5 WHERE d.id = ?4`,
    ).bind(
      ctx.householdId,
      batch,
      `${items} deleted item${items === 1 ? "" : "s"}`,
      ctx.deviceId,
      ctx.personId,
      nowIso(),
    ),
  ]);
  return json({ removed: rows.length, items });
}
