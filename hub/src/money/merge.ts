// Two adults editing the same thing. An edit sends `base`, the values its form was opened with.
// What this adult didn't touch keeps whatever the other one has saved since; what only they
// touched is applied; and what both changed, differently, comes back as a clash to choose from.
import { HttpError } from "../http";
import type { MoneyCtx } from "./access";
import type { Entity, Snapshot } from "./store";

type Values = Record<string, unknown>;

export interface Clash {
  fields: { field: string; base: unknown; theirs: unknown; yours: unknown }[];
  /** What's saved now for every field that goes together with these. */
  now: Values;
}

/** One value in a form that compares: empty is empty, ticks are 0 or 1, kept JSON is read. */
function norm(v: unknown, key = ""): unknown {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    if (/^[[{]/.test(v))
      try {
        return norm(JSON.parse(v), key);
      } catch {
        /* just text */
      }
    return v;
  }
  if (Array.isArray(v)) {
    const out = v.map((x) => norm(x));
    if (key === "tags" || key === "members") out.sort();
    return out.length ? out : null;
  }
  if (typeof v === "object") {
    const out = Object.entries(v)
      .filter(([k]) => k !== "id" && k !== "sort")
      .map(([k, x]) => [k, norm(x)] as const)
      .filter(([, x]) => x !== null)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return out.length ? Object.fromEntries(out) : null;
  }
  return v;
}
const same = (a: unknown, b: unknown, key: string) =>
  JSON.stringify(norm(a, key)) === JSON.stringify(norm(b, key));

/** A record in the shape its form sends. */
export function formView(s: Snapshot): Values {
  const out: Values = { ...s.row };
  if (s.tags) out.tags = s.tags;
  if (s.members) out.members = s.members;
  if (s.splits)
    out.splits = s.splits.map((x) => ({
      category_id: x.category_id ?? null,
      amount_minor: x.amount_minor,
      ...(x.note ? { note: x.note } : {}),
    }));
  for (const k of ["items", "aliases", "meta"])
    if (typeof out[k] === "string") out[k] = JSON.parse(out[k] as string);
  if ("owner_id" in out) out.private = out.owner_id ? 1 : 0;
  return out;
}

/** Fields of an entry that only make sense together. */
function txnUnits(now: Values, base: Values, body: Values): string[][] {
  const kinds = new Set([now.type, base.type ?? now.type, body.type ?? now.type]);
  const parts = [now, base, body].some((x) => norm(x.splits) !== null);
  const units = [["original_minor", "original_currency"]];
  if (kinds.size > 1 || parts || kinds.has("transfer"))
    units.push([
      "type",
      "amount_minor",
      "category_id",
      "splits",
      "transfer_account_id",
      "received_minor",
      ...(kinds.has("transfer") ? ["account_id"] : []),
    ]);
  return units;
}

/**
 * The part of an edit to apply to the record as it is now. Without `base` (a single setting, or
 * an older page) that's all of it. Throws 409 `clash` when both adults changed the same thing.
 */
export async function mergeEdit(
  ctx: MoneyCtx,
  entity: Entity,
  id: string,
  body: Values,
  before: Snapshot,
  now: Values = formView(before),
): Promise<Values> {
  if (!body.base || typeof body.base !== "object") return body;
  const { base: b, ...mine } = body;
  const base = b as Values;
  const together = entity === "txn" ? txnUnits(now, base, mine) : [];
  const alone = Object.keys(mine).filter((k) => !together.some((u) => u.includes(k)));
  const out: Values = {};
  const clashes: Clash[] = [];
  for (const unit of [...together, ...alone.map((k) => [k])]) {
    const keys = unit.filter((k) => k in mine);
    const yours = keys.filter((k) => !same(mine[k], base[k], k));
    if (!yours.length) continue; // left alone: whatever is saved now stays
    const theirs = keys.filter((k) => k in now && !same(now[k], base[k], k));
    const differ = keys.filter((k) => k in now && !same(now[k], mine[k], k));
    if (theirs.length && differ.length)
      clashes.push({
        fields: differ.map((k) => ({
          field: k,
          base: base[k] ?? null,
          theirs: now[k] ?? null,
          yours: mine[k] ?? null,
        })),
        now: Object.fromEntries(keys.map((k) => [k, now[k] ?? null])),
      });
    else for (const k of keys) out[k] = mine[k];
  }
  if (clashes.length) {
    const by = await ctx.env.DB.prepare(
      `SELECT person_name, device_name, at FROM money_history
        WHERE household_id = ? AND entity = ? AND entity_id = ? ORDER BY id DESC LIMIT 1`,
    )
      .bind(ctx.householdId, entity, id)
      .first();
    throw new HttpError(409, "clash", "Someone else changed this while you had it open.", {
      clashes,
      by,
    });
  }
  return out;
}
