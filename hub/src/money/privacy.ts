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
    default:
      return false;
  }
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
