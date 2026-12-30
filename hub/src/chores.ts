// List items: chores (issue #12) plus the car park, shopping and thinking-leaf lists (M2.5).
// Private items are only visible to devices that belong to the person who created them.
import { stopCritical } from "./critical";
import { today, loadPeople, type Person } from "./events";
import { assertPerson, type Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, oneOf, optString, readJson, reqString } from "./http";
import { firstOnOrAfter, monthDay, nextOccurrence, parseRrule } from "./recur";
import {
  assertShop,
  guessCategory,
  nameKey,
  optCategory,
  stockIn,
  type ShopCategory,
} from "./shopping";
import { isDate } from "./time";

export const LISTS = ["chores", "carpark", "shopping", "thinking"] as const;
export type ListName = (typeof LISTS)[number];
const VISIBILITY = ["family", "private"] as const;

export interface ChoreRow {
  id: string;
  title: string;
  list: ListName;
  visibility: "family" | "private";
  created_by: string | null;
  assignee_id: string | null;
  recurrence: string | null;
  due_on: string | null;
  done_at: string | null;
  last_done_at: string | null;
  event_id: string | null;
  category: ShopCategory | null;
  shop_id: string | null;
  critical: number;
  /** Shopping items: when it was last bought, and where (#73). */
  last_bought: string | null;
  event_title: string | null;
  event_starts_at: string | null;
}

export type ChoreView = Omit<
  ChoreRow,
  "event_title" | "event_starts_at" | "last_bought" | "critical"
> & {
  critical: boolean;
  last_bought: { on: string; shop: string | null } | null;
  assignee: Person | null;
  event: { id: string; title: string; starts_at: string } | null;
};

const SELECT = `SELECT c.id, c.title, c.list, c.visibility, c.created_by, c.assignee_id, c.recurrence,
       c.due_on, c.done_at, c.last_done_at, c.event_id, c.category, c.shop_id, c.critical,
       CASE WHEN c.list = 'shopping' THEN
         (SELECT json_object('on', p.bought_on, 'shop', s.name) FROM purchase p
            LEFT JOIN shop s ON s.id = p.shop_id
           WHERE p.household_id = c.household_id AND p.name_key = lower(trim(c.title))
             AND (p.chore_id IS NULL OR p.chore_id != c.id)
           ORDER BY p.bought_on DESC LIMIT 1)
       END AS last_bought,
       e.title AS event_title, e.starts_at AS event_starts_at
  FROM chore c LEFT JOIN event e ON e.id = c.event_id`;

/** SQL that hides other people's private items. Bind ctx.personId after it. */
const VISIBLE = "(c.visibility = 'family' OR c.created_by = ?)";

export function choreView(row: ChoreRow, people: Map<string, Person>): ChoreView {
  const { event_title, event_starts_at, last_bought, ...rest } = row;
  return {
    ...rest,
    critical: Boolean(row.critical),
    last_bought: last_bought ? JSON.parse(last_bought) : null,
    assignee: row.assignee_id ? (people.get(row.assignee_id) ?? null) : null,
    event:
      row.event_id && event_title && event_starts_at
        ? { id: row.event_id, title: event_title, starts_at: event_starts_at }
        : null,
  };
}

/** GET /api/v0/chores?status=open|done|all&list=chores|carpark|shopping|thinking */
export async function listChores(url: URL, ctx: Ctx): Promise<Response> {
  const status = url.searchParams.get("status") ?? "open";
  const where =
    status === "open"
      ? "AND c.done_at IS NULL"
      : status === "done"
        ? "AND c.done_at IS NOT NULL"
        : status === "all"
          ? ""
          : bad("bad_status");
  const listParam = url.searchParams.get("list");
  const list = listParam === null ? null : oneOf(listParam, LISTS, "list");
  const eventId = url.searchParams.get("event_id");
  // A shop's view: its own items and the ones not tied to any shop (#72).
  const shop = url.searchParams.get("shop");
  const filters = [
    list ? "AND c.list = ?" : "",
    eventId ? "AND c.event_id = ?" : "",
    shop ? "AND (c.shop_id = ? OR c.shop_id IS NULL)" : "",
  ].join(" ");
  const order =
    status === "done"
      ? "c.done_at DESC"
      : list === "shopping"
        ? "c.category IS NULL, c.category, c.title"
        : "c.due_on IS NULL, c.due_on, c.title";
  const { results } = await ctx.env.DB.prepare(
    `${SELECT} WHERE c.household_id = ? AND ${VISIBLE} ${where} ${filters}
      ORDER BY ${order} LIMIT 500`,
  )
    .bind(
      ...[
        ctx.householdId,
        ctx.personId,
        ...(list ? [list] : []),
        ...(eventId ? [eventId] : []),
        ...(shop ? [shop] : []),
      ],
    )
    .all<ChoreRow>();
  const people = await loadPeople(ctx);
  return json(results.map((r) => choreView(r, people)));
}

/**
 * Open items for the agenda and morning summary, due on or before `upTo`:
 * every chore (undated ones count as today) and car park items that have a date.
 */
export async function openChores(ctx: Ctx, upTo: string): Promise<ChoreView[]> {
  const { results } = await ctx.env.DB.prepare(
    `${SELECT} WHERE c.household_id = ? AND ${VISIBLE} AND c.done_at IS NULL
        AND (c.list = 'chores' OR (c.list = 'carpark' AND c.due_on IS NOT NULL))
        AND (c.due_on IS NULL OR c.due_on <= ?)
      ORDER BY c.due_on IS NULL, c.due_on, c.title LIMIT 500`,
  )
    .bind(ctx.householdId, ctx.personId, upTo)
    .all<ChoreRow>();
  const people = await loadPeople(ctx);
  return results.map((r) => choreView(r, people));
}

async function getChore(ctx: Ctx, id: string): Promise<ChoreRow> {
  const row = await ctx.env.DB.prepare(
    `${SELECT} WHERE c.id = ? AND c.household_id = ? AND ${VISIBLE}`,
  )
    .bind(id, ctx.householdId, ctx.personId)
    .first<ChoreRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

async function assertEvent(ctx: Ctx, eventId: string | null): Promise<void> {
  if (!eventId) return;
  const found = await ctx.env.DB.prepare("SELECT 1 FROM event WHERE id = ? AND household_id = ?")
    .bind(eventId, ctx.householdId)
    .first();
  if (!found) bad("bad_event_id");
}

/** Private items belong to this device's person and can only be assigned to them. */
function checkPrivate(ctx: Ctx, visibility: string, assigneeId: string | null): void {
  if (visibility !== "private") return;
  if (!ctx.personId) bad("bad_visibility", "Say whose phone this is before adding private items");
  if (assigneeId && assigneeId !== ctx.personId)
    bad("bad_assignee_id", "A private item can only be assigned to yourself");
}

function readDue(body: Record<string, unknown>): string | null | undefined {
  if (body.due_on === null) return null;
  const due = optString(body, "due_on", 10);
  if (due !== undefined && !isDate(due)) bad("bad_due_on", "Use YYYY-MM-DD");
  return due;
}

export async function createChore(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const title = reqString(body, "title", 120);
  const list = body.list === undefined ? "chores" : oneOf(body.list, LISTS, "list");
  const visibility =
    body.visibility === undefined ? "family" : oneOf(body.visibility, VISIBILITY, "visibility");
  const assigneeId = optString(body, "assignee_id", 64) ?? null;
  await assertPerson(ctx.env, ctx.householdId, assigneeId ?? undefined);
  checkPrivate(ctx, visibility, assigneeId);
  const eventId = optString(body, "event_id", 64) ?? null;
  await assertEvent(ctx, eventId);
  const recurrenceText = optString(body, "recurrence", 200);
  const recurrence = recurrenceText ? parseRrule(recurrenceText) : null;
  let dueOn = readDue(body) ?? null;
  if (recurrence && !dueOn) dueOn = firstOnOrAfter(recurrence, today(ctx));
  const category = optCategory(body) ?? (list === "shopping" ? guessCategory(title) : null) ?? null;
  const shopId = optString(body, "shop_id", 64) ?? null;
  await assertShop(ctx, shopId);
  const critical = body.critical === true ? 1 : 0;

  const id = newId();
  await ctx.env.DB.prepare(
    `INSERT INTO chore (id, household_id, list, visibility, created_by, assignee_id, title, recurrence, due_on, month_day, event_id, category, shop_id, critical)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      ctx.householdId,
      list,
      visibility,
      ctx.personId,
      assigneeId,
      title,
      recurrence,
      dueOn,
      monthDay(recurrence, dueOn),
      eventId,
      category,
      shopId,
      critical,
    )
    .run();
  return json(choreView(await getChore(ctx, id), await loadPeople(ctx)), 201);
}

/** PATCH /api/v0/chores/{id}: rename, date or undate, reassign, move list, make private or family. */
export async function updateChore(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await getChore(ctx, id);
  const body = await readJson(request);
  const title = body.title === undefined ? row.title : reqString(body, "title", 120);
  const list = body.list === undefined ? row.list : oneOf(body.list, LISTS, "list");
  const visibility =
    body.visibility === undefined
      ? row.visibility
      : oneOf(body.visibility, VISIBILITY, "visibility");
  // Only the person who parked a private item can share it with the family.
  if (row.visibility === "private" && row.created_by !== ctx.personId)
    throw new HttpError(404, "not_found");
  let assigneeId = row.assignee_id;
  if (body.assignee_id !== undefined) {
    assigneeId = body.assignee_id === null ? null : (optString(body, "assignee_id", 64) ?? null);
    await assertPerson(ctx.env, ctx.householdId, assigneeId ?? undefined);
  }
  if (visibility === "private" && row.visibility === "family" && row.created_by !== ctx.personId)
    bad("bad_visibility", "Only whoever added it can make it private");
  checkPrivate(ctx, visibility, assigneeId);
  const due = readDue(body);
  let dueOn = due === undefined ? row.due_on : due;
  let recurrence = row.recurrence;
  if (body.recurrence !== undefined) {
    const text = body.recurrence === null ? null : optString(body, "recurrence", 200);
    recurrence = text ? parseRrule(text) : null;
    // A new pattern starts from its first day from today; ticking moves it on from there.
    if (recurrence && recurrence !== row.recurrence && due === undefined)
      dueOn = firstOnOrAfter(recurrence, today(ctx));
  }
  const cat = optCategory(body);
  const category = cat === undefined ? row.category : cat;
  let shopId = row.shop_id;
  if (body.shop_id !== undefined) {
    shopId = body.shop_id === null ? null : (optString(body, "shop_id", 64) ?? null);
    await assertShop(ctx, shopId);
  }
  const critical = body.critical === undefined ? row.critical : body.critical === true ? 1 : 0;

  await ctx.env.DB.prepare(
    `UPDATE chore SET title = ?, list = ?, visibility = ?, assignee_id = ?, due_on = ?, recurrence = ?,
        month_day = CASE WHEN ? THEN month_day ELSE ? END, category = ?, shop_id = ?, critical = ?
      WHERE id = ? AND household_id = ?`,
  )
    .bind(
      title,
      list,
      visibility,
      assigneeId,
      dueOn,
      recurrence,
      dueOn === row.due_on && recurrence === row.recurrence ? 1 : 0, // the same turn keeps its day
      monthDay(recurrence, dueOn),
      category,
      shopId,
      critical,
      id,
      ctx.householdId,
    )
    .run();
  if (!critical) await stopCritical(ctx.env, ctx.householdId, `chore:${id}:`);
  return json(choreView(await getChore(ctx, id), await loadPeople(ctx)));
}

/** One-off items are marked done. Recurring ones move to the next occurrence after today (or after due, if done early). */
export async function completeChore(id: string, ctx: Ctx, url?: URL): Promise<Response> {
  const chore = await getChore(ctx, id);
  const now = nowIso();
  if (chore.done_at) return json(choreView(chore, await loadPeople(ctx)));
  // ?due= is the turn that was ticked. When another phone has ticked it already, the to-do has
  // moved on: ticking again would skip the next one.
  const turn = url?.searchParams.get("due");
  if (turn && chore.recurrence && chore.due_on !== turn)
    return json(choreView(chore, await loadPeople(ctx)));
  // A repeating to-do only moves its date on, so its alert has to be stopped by name.
  await stopCritical(ctx.env, ctx.householdId, `chore:${id}:`);
  if (chore.recurrence) {
    const anchor = chore.due_on ?? today(ctx);
    const after = chore.due_on && chore.due_on > today(ctx) ? chore.due_on : today(ctx);
    const kept = await ctx.env.DB.prepare("SELECT month_day FROM chore WHERE id = ?")
      .bind(id)
      .first<{ month_day: number | null }>();
    const next = nextOccurrence(chore.recurrence, anchor, after, kept?.month_day);
    await ctx.env.DB.prepare(
      "UPDATE chore SET due_on = ?, last_done_at = ?, done_at = ? WHERE id = ? AND household_id = ?",
    )
      .bind(next ?? chore.due_on, now, next ? null : now, id, ctx.householdId)
      .run();
  } else {
    const db = ctx.env.DB;
    const tick = db
      .prepare("UPDATE chore SET done_at = ?, last_done_at = ? WHERE id = ? AND household_id = ?")
      .bind(now, now, id, ctx.householdId);
    // Ticking in the shop records the purchase and puts it in the cupboard (#73, #74).
    // ?shop= says which shop's view it was ticked in.
    const atShop = url?.searchParams.get("shop") || null;
    if (atShop) await assertShop(ctx, atShop);
    if (chore.list === "shopping")
      await db.batch([
        tick,
        db
          .prepare(
            `INSERT INTO purchase (id, household_id, name, name_key, shop_id, chore_id, bought_on)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            newId(),
            ctx.householdId,
            chore.title,
            nameKey(chore.title),
            atShop ?? chore.shop_id,
            id,
            today(ctx),
          ),
        stockIn(ctx, chore.title, chore.category),
      ]);
    else await tick.run();
  }
  return json(choreView(await getChore(ctx, id), await loadPeople(ctx)));
}

/** POST /api/v0/chores/{id}/reopen: undo a tick on a one-off item. */
/** Un-ticks a to-do. A repeating one goes back to the turn that was ticked: ?due= says which. */
export async function reopenChore(id: string, ctx: Ctx, url?: URL): Promise<Response> {
  const chore = await getChore(ctx, id);
  if (chore.recurrence) {
    const turn = url?.searchParams.get("due");
    if (!turn || !isDate(turn)) bad("recurring", "Say which day to put back");
    // Only back, and only just after ticking: an old Undo never moves a to-do that has gone on.
    const justNow = chore.last_done_at && Date.now() - Date.parse(chore.last_done_at) < 10 * 60_000;
    if (!justNow || (!chore.done_at && chore.due_on && turn! >= chore.due_on))
      bad("too_late", "It has moved on since");
    await ctx.env.DB.prepare(
      "UPDATE chore SET due_on = ?, done_at = NULL, last_done_at = NULL WHERE id = ? AND household_id = ?",
    )
      .bind(turn, id, ctx.householdId)
      .run();
    return json(choreView(await getChore(ctx, id), await loadPeople(ctx)));
  }
  const db = ctx.env.DB;
  await db.batch([
    db
      .prepare("UPDATE chore SET done_at = NULL WHERE id = ? AND household_id = ?")
      .bind(id, ctx.householdId),
    // A mistaken tick wasn't a purchase.
    db
      .prepare("DELETE FROM purchase WHERE chore_id = ? AND household_id = ?")
      .bind(id, ctx.householdId),
  ]);
  return json(choreView(await getChore(ctx, id), await loadPeople(ctx)));
}

/** POST /api/v0/chores/clear?list=shopping: deletes ticked items on a list that this device can see. */
export async function clearDone(url: URL, ctx: Ctx): Promise<Response> {
  const list = oneOf(url.searchParams.get("list"), LISTS, "list");
  const res = await ctx.env.DB.prepare(
    `DELETE FROM chore AS c WHERE c.household_id = ? AND ${VISIBLE}
       AND c.list = ? AND c.done_at IS NOT NULL RETURNING id`,
  )
    .bind(ctx.householdId, ctx.personId, list)
    .all();
  // Count the items, not the rows that go with them (their history).
  return json({ deleted: res.results.length });
}

export async function deleteChore(id: string, ctx: Ctx): Promise<Response> {
  await getChore(ctx, id);
  await ctx.env.DB.prepare("DELETE FROM chore WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .run();
  await stopCritical(ctx.env, ctx.householdId, `chore:${id}:`);
  return new Response(null, { status: 204 });
}
