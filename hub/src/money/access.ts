// Who may reach Money, checked on the hub for every money route:
// 1. an adult's own phone, tablet or laptop (never a TV, speaker, guest TV or child's device);
// 2. with an unlocked session (passkey or PIN) that hasn't gone idle.
import { isAdultDevice, type Ctx } from "../household";
import { HttpError } from "../http";
import { localDate, isDate } from "../time";
import { sha256Hex } from "../secrets";

export type Handler = (request: Request, ctx: Ctx, params: string[], url: URL) => Promise<Response>;

export interface MoneyCtx extends Ctx {
  personId: string;
}

/** Today where the family lives (or the day the screen asked about), not London's or the server's. */
export function todayOf(ctx: Ctx, q?: URLSearchParams): string {
  const asked = q?.get("today");
  return isDate(asked) ? asked : localDate(new Date(), ctx.tz);
}

export const SESSION_HEADER = "x-money-session";

export async function adultOnly(ctx: Ctx): Promise<MoneyCtx> {
  if (!(await isAdultDevice(ctx)) || !ctx.personId)
    throw new HttpError(403, "adults_only", "Money is only for the adults' own devices");
  return ctx as MoneyCtx;
}

export async function lockMinutes(ctx: Ctx): Promise<number> {
  const row = await ctx.env.DB.prepare(
    "SELECT lock_minutes FROM money_settings WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ lock_minutes: number }>();
  return row?.lock_minutes ?? 5;
}

/**
 * Checks the unlocked session; refreshes its idle timer at most every 30 seconds. `quiet` is the
 * page looking for changes by itself, which mustn't keep Money unlocked.
 */
export async function requireUnlocked(
  request: Request,
  ctx: MoneyCtx,
  quiet = false,
): Promise<void> {
  const token = request.headers.get(SESSION_HEADER) ?? "";
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token))
    throw new HttpError(401, "money_locked", "Unlock Money first");
  const hash = await sha256Hex(token);
  const row = await ctx.env.DB.prepare(
    "SELECT device_id, person_id, last_used_at FROM money_session WHERE token_hash = ?",
  )
    .bind(hash)
    .first<{ device_id: string; person_id: string; last_used_at: string }>();
  if (!row || row.device_id !== ctx.deviceId || row.person_id !== ctx.personId)
    throw new HttpError(401, "money_locked", "Unlock Money first");
  const idle = Date.now() - Date.parse(row.last_used_at);
  if (idle > (await lockMinutes(ctx)) * 60_000) {
    await ctx.env.DB.prepare("DELETE FROM money_session WHERE token_hash = ?").bind(hash).run();
    throw new HttpError(401, "money_locked", "Money locked itself. Unlock it again.");
  }
  if (idle > 30_000 && !quiet)
    await ctx.env.DB.prepare("UPDATE money_session SET last_used_at = ? WHERE token_hash = ?")
      .bind(new Date().toISOString(), hash)
      .run()
      .catch((err) => console.error("money last used not saved", err));
}

/** Wraps a money route: adults only, and unlocked unless `open` (the lock's own routes). */
export function money(
  inner: (request: Request, ctx: MoneyCtx, params: string[], url: URL) => Promise<Response>,
  opts: { open?: boolean; quiet?: boolean } = {},
): Handler {
  return async (request, ctx, params, url) => {
    const m = await adultOnly(ctx);
    if (!opts.open) await requireUnlocked(request, m, opts.quiet);
    return inner(request, m, params, url);
  };
}
