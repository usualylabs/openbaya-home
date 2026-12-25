// Private accounts: an adult's own accounts, never seen by the other adults. Anything that reads
// a Money record by its id, or lists records, checks here first. A hidden record answers 404, the
// same as one that doesn't exist.
import { HttpError } from "../http";
import type { MoneyCtx } from "./access";
import { snapshot, type Entity, type Row, type Snapshot } from "./store";

/** Accounts this adult can't see: another adult's private ones. */
export async function hiddenAccounts(ctx: MoneyCtx): Promise<Set<string>> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id FROM money_account WHERE household_id = ? AND owner_id IS NOT NULL AND owner_id != ?",
  )
    .bind(ctx.householdId, ctx.personId)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/** Whether an entry, or a repeat's template, touches an account this adult can't see. */
export function touchesHidden(row: Row, hidden: Set<string>): boolean {
  return (
    hidden.has(String(row.account_id ?? "")) || hidden.has(String(row.transfer_account_id ?? ""))
  );
}

/** Whether a record (as it was or as it is) belongs to another adult's private account. */
export function isHidden(
  ctx: MoneyCtx,
  entity: Entity,
  snap: Snapshot | null,
  hidden: Set<string>,
): boolean {
  if (!snap) return false;
  const r = snap.row;
  switch (entity) {
    case "account":
      return hidden.has(String(r.id)) || (r.owner_id != null && r.owner_id !== ctx.personId);
    case "txn":
      return touchesHidden(r, hidden);
    case "recurring":
      return touchesHidden(JSON.parse(String(r.template)) as Row, hidden);
    case "goal":
      return hidden.has(String(r.account_id ?? ""));
    case "iou":
      return r.owner_id != null && r.owner_id !== ctx.personId;
    case "report": // one about a private account says so in its name
      return r.created_by !== ctx.personId && [...hidden].some((id) => String(r.spec).includes(id));
    default:
      return false;
  }
}

/**
 * Shops and people this adult would only know from another adult's private account: used in its
 * entries, never in an entry this adult can see, and never added or changed by this adult.
 */
export async function hiddenPayees(ctx: MoneyCtx, hidden: Set<string>): Promise<Set<string>> {
  if (!hidden.size) return new Set();
  const { results } = await ctx.env.DB.prepare(
    `SELECT DISTINCT p.payee_id AS id FROM money_txn p
      WHERE p.household_id = ?1 AND p.payee_id IS NOT NULL
        AND p.account_id IN (SELECT value FROM json_each(?2))
        AND NOT EXISTS (SELECT 1 FROM money_txn t WHERE t.household_id = ?1 AND t.payee_id = p.payee_id
                          AND t.account_id NOT IN (SELECT value FROM json_each(?2)))
        AND NOT EXISTS (SELECT 1 FROM money_history h WHERE h.entity = 'payee'
                          AND h.entity_id = p.payee_id AND h.person_id = ?3)`,
  )
    .bind(ctx.householdId, JSON.stringify([...hidden]), ctx.personId)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/** A record this adult may see, or 404. */
export async function visible(ctx: MoneyCtx, entity: Entity, id: string): Promise<Snapshot> {
  const [snap, hidden] = await Promise.all([
    snapshot(ctx.env.DB, entity, id, ctx.householdId),
    hiddenAccounts(ctx),
  ]);
  if (!snap || isHidden(ctx, entity, snap, hidden)) throw new HttpError(404, "not_found");
  return snap;
}
