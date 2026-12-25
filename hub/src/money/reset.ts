// Clearing Money, from the bottom of the Data screen: the entries only, or everything. It can't
// be undone, so it asks for the passkey or PIN again and a typed word. What another adult keeps
// private stays theirs: it isn't cleared, and the answer never says there was any.
import { bad, json, newId, nowIso, readJson } from "../http";
import type { MoneyCtx } from "./access";
import { proveAgain } from "./lock";
import { hiddenAccounts } from "./privacy";
import { hiddenImports, rebuildStatement } from "./store";

export const RESET_WORD = "reset";

/** Lines of the history about how Money is set up; clearing the entries leaves them. */
const SETUP_LINES =
  "'account','group','category','tag','payee','settings','rule','recurring','goal','budget','report'";

/** GET money/reset: what there is to clear, for the screen. */
export async function resetPreview(ctx: MoneyCtx): Promise<Response> {
  const hidden = JSON.stringify([...(await hiddenAccounts(ctx))]);
  const n = await ctx.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM money_txn WHERE household_id = ?1 AND NOT ${touches("money_txn", "?2")}) AS entries,
       (SELECT COUNT(*) FROM money_waiting WHERE household_id = ?1 AND state = 'waiting' AND (owner_id IS NULL OR owner_id = ?3)) AS waiting,
       (SELECT COUNT(*) FROM money_account WHERE household_id = ?1 AND (owner_id IS NULL OR owner_id = ?3)) AS accounts`,
  )
    .bind(ctx.householdId, hidden, ctx.personId)
    .first();
  return json(n);
}

const touches = (t: string, list: string) =>
  `(${t}.account_id IN (SELECT value FROM json_each(${list})) OR COALESCE(${t}.transfer_account_id, '') IN (SELECT value FROM json_each(${list})))`;

/** POST money/reset {scope: "entries"|"everything", confirm: "RESET", pin | passkey} */
export async function resetMoney(request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const body = await readJson(request, 16 * 1024);
  const scope = body.scope;
  if (scope !== "entries" && scope !== "everything") bad("bad_scope");
  if (typeof body.confirm !== "string" || body.confirm.trim().toLowerCase() !== RESET_WORD)
    bad("bad_confirm", "Type RESET to confirm");
  await proveAgain(body, ctx, url);

  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const hidden = await hiddenAccounts(ctx);
  // Theirs: another adult's private accounts, and the imports into them.
  const theirs = JSON.stringify([...hidden]);
  const kept = JSON.stringify([...(await hiddenImports(ctx, hidden))]);
  const some = hidden.size > 0;
  const now = nowIso();
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(hh, ...args);
  const THEIRS = "(SELECT value FROM json_each(?2))";

  const stmts: D1PreparedStatement[] = [db.prepare("PRAGMA defer_foreign_keys = true")];
  if (some)
    stmts.push(
      // Money moved between a shared account and a private one: the private one keeps its balance.
      db
        .prepare(
          `UPDATE money_txn SET type = 'adjustment', account_id = transfer_account_id, transfer_account_id = NULL,
              amount_minor = COALESCE(received_minor, amount_minor), received_minor = NULL,
              original_minor = NULL, original_currency = NULL, updated_at = ?3
            WHERE household_id = ?1 AND type = 'transfer' AND transfer_account_id IN ${THEIRS}
              AND account_id NOT IN ${THEIRS}`,
        )
        .bind(hh, theirs, now),
      db
        .prepare(
          `UPDATE money_txn SET type = 'adjustment', transfer_account_id = NULL, amount_minor = -amount_minor,
              received_minor = NULL, original_minor = NULL, original_currency = NULL, updated_at = ?3
            WHERE household_id = ?1 AND type = 'transfer' AND account_id IN ${THEIRS}
              AND transfer_account_id NOT IN ${THEIRS}`,
        )
        .bind(hh, theirs, now),
    );
  const imports = "import_id NOT IN (SELECT value FROM json_each(?2))";
  const mine = "(owner_id IS NULL OR owner_id = ?2)";
  stmts.push(
    // The entries, with their splits, tags and receipts.
    run(
      `DELETE FROM money_iou WHERE household_id = ?1 AND ${mine} AND COALESCE(holding_id, '') NOT IN (SELECT value FROM json_each(?3))`,
      ctx.personId,
      theirs,
    ),
    run(`DELETE FROM money_txn WHERE household_id = ?1 AND account_id NOT IN ${THEIRS}`, theirs),
    run(
      `DELETE FROM money_waiting WHERE household_id = ?1 AND ${mine}
         AND (txn_id IS NULL OR state != 'joined' OR txn_id NOT IN (SELECT id FROM money_txn))`,
      ctx.personId,
    ),
    run(
      `DELETE FROM money_reconcile WHERE household_id = ?1 AND account_id NOT IN ${THEIRS}`,
      theirs,
    ),
    run(
      `DELETE FROM money_detect_skip WHERE household_id = ?1 AND account_id NOT IN ${THEIRS}`,
      theirs,
    ),
    run(`DELETE FROM money_import_part WHERE household_id = ?1 AND ${imports}`, kept),
    run(
      "DELETE FROM money_import WHERE household_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))",
      kept,
    ),
    run(
      `DELETE FROM money_history WHERE household_id = ?1
          ${scope === "entries" ? `AND entity NOT IN (${SETUP_LINES})` : ""}
          AND NOT (entity = 'import' AND entity_id IN (SELECT value FROM json_each(?3)))
          AND NOT EXISTS (SELECT 1 FROM json_each(?2) p
                WHERE instr(COALESCE(before_json, '') || COALESCE(after_json, ''), p.value) > 0)`,
      theirs,
      kept,
    ),
    // Photos set aside with a deleted entry, unless that entry was in a private account.
    some
      ? run(
          `DELETE FROM money_receipt_kept WHERE household_id = ?1
              AND NOT EXISTS (SELECT 1 FROM money_history h WHERE h.household_id = ?1
                AND instr(COALESCE(h.before_json, ''), money_receipt_kept.txn_id) > 0)
              AND NOT EXISTS (SELECT 1 FROM money_import_part p WHERE p.household_id = ?1
                AND instr(p.data, money_receipt_kept.txn_id) > 0)`,
        )
      : run("DELETE FROM money_receipt_kept WHERE household_id = ?1"),
    // What was lent or claimed sat in pots of its own, empty now.
    run(
      `DELETE FROM money_account WHERE household_id = ?1 AND ${mine}
          AND json_extract(COALESCE(meta, '{}'), '$.holding') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM money_txn WHERE money_account.id IN (account_id, transfer_account_id))`,
      ctx.personId,
    ),
  );
  if (scope === "everything") {
    const inRepeat = (t: string) =>
      `EXISTS (SELECT 1 FROM money_recurring r WHERE r.household_id = ?1 AND instr(r.template, ${t}.id) > 0)`;
    const inWaiting = (t: string, c: string) =>
      `EXISTS (SELECT 1 FROM money_waiting w WHERE w.household_id = ?1 AND w.${c} = ${t}.id)`;
    stmts.push(
      run("DELETE FROM money_budget WHERE household_id = ?1"),
      run(
        `DELETE FROM money_goal WHERE household_id = ?1 AND COALESCE(account_id, '') NOT IN ${THEIRS}`,
        theirs,
      ),
      run(
        `DELETE FROM money_report WHERE household_id = ?1 AND NOT EXISTS (
            SELECT 1 FROM json_each(?2) p WHERE instr(spec, p.value) > 0)`,
        theirs,
      ),
      // A repeat between a private account and one that's going can't go on.
      run(
        `DELETE FROM money_recurring WHERE household_id = ?1 AND (
            COALESCE(json_extract(template, '$.account_id'), '') NOT IN ${THEIRS}
            OR COALESCE(json_extract(template, '$.transfer_account_id'), (SELECT value FROM json_each(?2))) NOT IN ${THEIRS})`,
        theirs,
      ),
      run("DELETE FROM money_payee_rule WHERE household_id = ?1"),
      run(
        `DELETE FROM money_rate WHERE household_id = ?1 AND NOT EXISTS (SELECT 1 FROM money_account a
            WHERE a.id IN ${THEIRS} AND a.currency IN (money_rate.currency, money_rate.quote))`,
        theirs,
      ),
      run("DELETE FROM money_word WHERE household_id = ?1"),
      run(
        `DELETE FROM money_import_format WHERE household_id = ?1 AND COALESCE(account_id, '') NOT IN ${THEIRS}`,
        theirs,
      ),
      run(
        "DELETE FROM money_reminder_sent WHERE household_id = ?1 AND person_id = ?2",
        ctx.personId,
      ),
      run(
        "DELETE FROM money_reminder_pref WHERE household_id = ?1 AND person_id = ?2",
        ctx.personId,
      ),
      run("DELETE FROM money_group WHERE household_id = ?1"),
      run(`DELETE FROM money_account WHERE household_id = ?1 AND id NOT IN ${THEIRS}`, theirs),
      // Only what a private account still uses is left of the lists.
      run(
        `DELETE FROM money_payee WHERE household_id = ?1
            AND NOT EXISTS (SELECT 1 FROM money_txn WHERE household_id = ?1 AND payee_id = money_payee.id)
            AND NOT ${inWaiting("money_payee", "payee_id")} AND NOT ${inRepeat("money_payee")}`,
      ),
      run(
        `DELETE FROM money_tag WHERE household_id = ?1
            AND NOT EXISTS (SELECT 1 FROM money_txn_tag WHERE tag_id = money_tag.id) AND NOT ${inRepeat("money_tag")}`,
      ),
      ...["AND parent_id IS NOT NULL", ""].map((level) =>
        run(
          `DELETE FROM money_category WHERE household_id = ?1 ${level}
              AND NOT EXISTS (SELECT 1 FROM money_txn WHERE household_id = ?1 AND category_id = money_category.id)
              AND NOT EXISTS (SELECT 1 FROM money_split WHERE category_id = money_category.id)
              AND NOT EXISTS (SELECT 1 FROM money_payee WHERE default_category_id = money_category.id)
              AND NOT EXISTS (SELECT 1 FROM money_category c WHERE c.parent_id = money_category.id)
              AND NOT ${inWaiting("money_category", "category_id")} AND NOT ${inRepeat("money_category")}`,
        ),
      ),
      // Back to the first-run screen, with every setting as it came.
      run("DELETE FROM money_settings WHERE household_id = ?1"),
    );
  }
  const batch = newId();
  stmts.push(
    rebuildStatement(db, hh),
    // Who did it stays, so the other adult isn't left wondering.
    db
      .prepare(
        `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
           device_id, device_name, person_id, person_name, at)
         SELECT ?1, ?2, 'reset', ?2, 'cleared', ?3, d.id, d.name, p.id, p.display_name, ?6
           FROM device d LEFT JOIN person p ON p.id = ?5 WHERE d.id = ?4`,
      )
      .bind(
        hh,
        batch,
        scope === "entries" ? "Every entry, receipt and import" : "Everything in Money",
        ctx.deviceId,
        ctx.personId,
        now,
      ),
  );
  await db.batch(stmts);
  return json({ ok: true });
}
