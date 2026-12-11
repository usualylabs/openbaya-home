// Shops, stock and the shopping list built from the meal plan (M5, issues #71-#74).
// Shopping items themselves are list items (chores.ts, list = 'shopping').
import { CATEGORIES, ingredientsOf } from "./capture/meals";
import { today } from "./events";
import type { Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, oneOf, readJson, reqString } from "./http";
import { addDays, isDate } from "./time";

export const SHOP_CATEGORIES = [...CATEGORIES, "household"] as const;
export type ShopCategory = (typeof SHOP_CATEGORIES)[number];
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const STATUS = ["in", "low", "out"] as const;

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/** A typed item's aisle, guessed from the same list the meal plan uses. */
export function guessCategory(title: string): ShopCategory | null {
  return ingredientsOf(title)[0]?.category ?? null;
}

export function optCategory(body: Record<string, unknown>): ShopCategory | null | undefined {
  if (body.category === undefined) return undefined;
  if (body.category === null) return null;
  return oneOf(body.category, SHOP_CATEGORIES, "category");
}

// ---- Shops (#72) ----

export async function assertShop(ctx: Ctx, shopId: string | null): Promise<void> {
  if (!shopId) return;
  const found = await ctx.env.DB.prepare("SELECT 1 FROM shop WHERE id = ? AND household_id = ?")
    .bind(shopId, ctx.householdId)
    .first();
  if (!found) bad("bad_shop_id");
}

/** GET /api/v0/shops */
export async function listShops(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, name, usual_day FROM shop WHERE household_id = ? ORDER BY name",
  )
    .bind(ctx.householdId)
    .all();
  return json(results);
}

function readDay(body: Record<string, unknown>): string | null | undefined {
  if (body.usual_day === undefined) return undefined;
  if (body.usual_day === null) return null;
  return oneOf(body.usual_day, DAYS, "usual_day");
}

/** POST /api/v0/shops {name, usual_day?} */
export async function createShop(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const shop = { id: newId(), name: reqString(body, "name", 60), usual_day: readDay(body) ?? null };
  await ctx.env.DB.prepare(
    "INSERT INTO shop (id, household_id, name, usual_day) VALUES (?, ?, ?, ?)",
  )
    .bind(shop.id, ctx.householdId, shop.name, shop.usual_day)
    .run();
  return json(shop, 201);
}

/** PATCH /api/v0/shops/{id} {name?, usual_day?} */
export async function updateShop(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare(
    "SELECT id, name, usual_day FROM shop WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{ id: string; name: string; usual_day: string | null }>();
  if (!row) throw new HttpError(404, "not_found");
  const body = await readJson(request);
  const name = body.name === undefined ? row.name : reqString(body, "name", 60);
  const day = readDay(body);
  const usual_day = day === undefined ? row.usual_day : day;
  await ctx.env.DB.prepare("UPDATE shop SET name = ?, usual_day = ? WHERE id = ?")
    .bind(name, usual_day, id)
    .run();
  return json({ id, name, usual_day });
}

/** DELETE /api/v0/shops/{id}: its items stay on the list, for any shop. */
export async function deleteShop(id: string, ctx: Ctx): Promise<Response> {
  const res = await ctx.env.DB.prepare("DELETE FROM shop WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
}

// ---- Shopping list additions ----

/** Adds items to the shopping list, skipping any already on it. Returns how many were added. */
export async function addToShopping(
  ctx: Ctx,
  items: { title: string; category: ShopCategory | null }[],
): Promise<number> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT title FROM chore WHERE household_id = ? AND list = 'shopping' AND done_at IS NULL
       AND (visibility = 'family' OR created_by = ?)`,
  )
    .bind(ctx.householdId, ctx.personId)
    .all<{ title: string }>();
  const open = new Set(results.map((r) => nameKey(r.title)));
  const fresh = items.filter((i) => {
    const key = nameKey(i.title);
    if (!key || open.has(key)) return false;
    open.add(key);
    return true;
  });
  if (!fresh.length) return 0;
  await ctx.env.DB.batch(
    fresh.map((i) =>
      ctx.env.DB.prepare(
        `INSERT INTO chore (id, household_id, list, visibility, created_by, title, category)
         VALUES (?, ?, 'shopping', 'family', ?, ?, ?)`,
      ).bind(newId(), ctx.householdId, ctx.personId, i.title, i.category),
    ),
  );
  return fresh.length;
}

/** POST /api/v0/shopping/items {items: [{title, category?}]} */
export async function addShoppingItems(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  if (!Array.isArray(body.items) || !body.items.length) bad("missing_items");
  if (body.items.length > 100) bad("bad_items", "At most 100 items");
  const items = body.items.map((raw: unknown) => {
    if (!raw || typeof raw !== "object") bad("bad_items");
    const r = raw as Record<string, unknown>;
    const title = reqString(r, "title", 120);
    return { title, category: optCategory(r) ?? guessCategory(title) };
  });
  return json({ added: await addToShopping(ctx, items) }, 201);
}

/**
 * GET /api/v0/shopping/from-meals?from=YYYY-MM-DD&days=7 (#71): every ingredient the
 * planned meals need, grouped by aisle, with what's already in stock or on the list.
 */
export async function previewFromMeals(url: URL, ctx: Ctx): Promise<Response> {
  const from = url.searchParams.get("from") ?? today(ctx);
  if (!isDate(from)) bad("bad_from", "Use YYYY-MM-DD");
  const days = Number(url.searchParams.get("days") ?? "7");
  if (!Number.isInteger(days) || days < 1 || days > 28) bad("bad_days", "1 to 28");
  const db = ctx.env.DB;
  const [needed, stock, open] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT i.name, i.category, COUNT(DISTINCT m.id) AS meals
           FROM meal m JOIN meal_ingredient i ON i.meal_id = m.id
          WHERE m.household_id = ? AND m.date >= ? AND m.date <= ?
          GROUP BY i.name, i.category ORDER BY i.category, i.name`,
      )
      .bind(ctx.householdId, from, addDays(from, days - 1)),
    db
      .prepare("SELECT name_key FROM stock WHERE household_id = ? AND status = 'in'")
      .bind(ctx.householdId),
    db
      .prepare(
        `SELECT title FROM chore WHERE household_id = ? AND list = 'shopping'
           AND done_at IS NULL AND (visibility = 'family' OR created_by = ?)`,
      )
      .bind(ctx.householdId, ctx.personId),
  ]);
  const inStock = new Set(stock!.results.map((r) => r.name_key as string));
  const onList = new Set(open!.results.map((r) => nameKey(r.title as string)));
  return json({
    from,
    days,
    items: needed!.results.map((r) => {
      const key = nameKey(r.name as string);
      return {
        name: r.name,
        category: r.category,
        meals: r.meals,
        have: inStock.has(key) ? "in_stock" : onList.has(key) ? "on_list" : null,
      };
    }),
  });
}

// ---- Stock (#74) ----

/** Something bought comes into stock (or back in, if it had run out). */
export function stockIn(
  ctx: Ctx,
  name: string,
  category: ShopCategory | null,
): D1PreparedStatement {
  return ctx.env.DB.prepare(
    `INSERT INTO stock (id, household_id, name, name_key, category, status, updated_at)
     VALUES (?, ?, ?, ?, ?, 'in', ?)
     ON CONFLICT (household_id, name_key) DO UPDATE SET status = 'in', updated_at = excluded.updated_at,
       category = COALESCE(?, stock.category)`,
  ).bind(
    newId(),
    ctx.householdId,
    name,
    nameKey(name),
    category ?? "groceries",
    nowIso(),
    category,
  );
}

/** GET /api/v0/stock */
export async function listStock(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, name, category, status, updated_at FROM stock WHERE household_id = ?
      ORDER BY category, status = 'out', name`,
  )
    .bind(ctx.householdId)
    .all();
  return json(results);
}

/** POST /api/v0/stock {name, category?}: something in the cupboard already. */
export async function addStock(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const name = reqString(body, "name", 120);
  await stockIn(ctx, name, optCategory(body) ?? guessCategory(name)).run();
  const row = await ctx.env.DB.prepare(
    "SELECT id, name, category, status, updated_at FROM stock WHERE household_id = ? AND name_key = ?",
  )
    .bind(ctx.householdId, nameKey(name))
    .first();
  return json(row, 201);
}

/**
 * PATCH /api/v0/stock/{id} {status?, category?}: 'out' strikes it off; 'low' also puts
 * it on the shopping list; 'in' when it's back.
 */
export async function updateStock(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare(
    "SELECT id, name, category, status FROM stock WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{ id: string; name: string; category: ShopCategory; status: string }>();
  if (!row) throw new HttpError(404, "not_found");
  const body = await readJson(request);
  const status = body.status === undefined ? row.status : oneOf(body.status, STATUS, "status");
  const category = optCategory(body) ?? row.category;
  await ctx.env.DB.prepare("UPDATE stock SET status = ?, category = ?, updated_at = ? WHERE id = ?")
    .bind(status, category, nowIso(), id)
    .run();
  const added = status === "low" ? await addToShopping(ctx, [{ title: row.name, category }]) : 0;
  return json({ id, name: row.name, category, status, added_to_shopping: added > 0 });
}

/** DELETE /api/v0/stock/{id}: no longer kept at all. */
export async function deleteStock(id: string, ctx: Ctx): Promise<Response> {
  const res = await ctx.env.DB.prepare("DELETE FROM stock WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
}

/**
 * "Eggs are running low" (Alexa): marks the fridge-and-cupboard item low, or out, adding it
 * there if it's new, and puts it on the shopping list. Matches "egg" to "Eggs 2 dozen".
 */
export async function markRunningLow(
  ctx: Ctx,
  said: string,
  status: "low" | "out",
): Promise<{ name: string; added: boolean }> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, name, name_key, category FROM stock WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .all<{ id: string; name: string; name_key: string; category: ShopCategory | null }>();
  const base = (w: string) => w.replace(/(es|s)$/, "");
  const want = nameKey(said).split(" ").map(base);
  const found =
    results.find((r) => r.name_key === nameKey(said)) ??
    results.find((r) => {
      const have = r.name_key.split(" ").map(base);
      return want.every((w) => have.includes(w));
    });
  const name = found?.name ?? said.charAt(0).toUpperCase() + said.slice(1);
  const category = found?.category ?? guessCategory(name);
  if (found) {
    await ctx.env.DB.prepare("UPDATE stock SET status = ?, updated_at = ? WHERE id = ?")
      .bind(status, nowIso(), found.id)
      .run();
  } else {
    await ctx.env.DB.prepare(
      `INSERT INTO stock (id, household_id, name, name_key, category, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(newId(), ctx.householdId, name, nameKey(name), category, status, nowIso())
      .run();
  }
  const added = (await addToShopping(ctx, [{ title: name, category }])) > 0;
  return { name, added };
}
