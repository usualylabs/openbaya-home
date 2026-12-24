// Meal plans and meals (M5, issues #68 and #70). A plan is one import; its meals show on
// Today and Week and in the morning summary. Ingredients are worked out from each dish
// with the same built-in list the import screen uses, ready for the shopping list.
import { ingredientsOf, SLOTS, type Ingredient, type Slot } from "./capture/meals";
import { today } from "./events";
import { assertPerson, type Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, oneOf, optString, readJson, reqString } from "./http";
import { addDays, isDate } from "./time";

export interface MealView {
  id: string;
  plan_id: string;
  person_id: string | null;
  date: string;
  slot: Slot;
  dish: string;
  ingredients: Ingredient[];
}

const MAX_MEALS = 200;

function ingredientInserts(ctx: Ctx, meals: { id: string; dish: string }[]): D1PreparedStatement {
  const rows = meals.flatMap((m) =>
    ingredientsOf(m.dish).map((i) => [newId(), m.id, i.name, i.category]),
  );
  return ctx.env.DB.prepare(
    `INSERT INTO meal_ingredient (id, meal_id, name, category)
       SELECT value->>0, value->>1, value->>2, value->>3 FROM json_each(?)`,
  ).bind(JSON.stringify(rows));
}

/** GET /api/v0/meal-plans */
export async function listMealPlans(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT p.id, p.title, p.person_id, p.created_at,
            MIN(m.date) AS first, MAX(m.date) AS last, COUNT(m.id) AS meals
       FROM meal_plan p LEFT JOIN meal m ON m.plan_id = p.id
      WHERE p.household_id = ? GROUP BY p.id ORDER BY first DESC LIMIT 100`,
  )
    .bind(ctx.householdId)
    .all();
  return json(results);
}

/**
 * POST /api/v0/meal-plans {title?, person_id?, replace?, meals: [{date, slot, dish}]}
 * With replace (the default), that person's meals already planned on those dates go,
 * so importing a corrected week doesn't double it up.
 */
export async function createMealPlan(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const title = optString(body, "title", 120) ?? null;
  const personId = optString(body, "person_id", 64) ?? null;
  await assertPerson(ctx.env, ctx.householdId, personId ?? undefined);
  if (!Array.isArray(body.meals) || !body.meals.length) bad("missing_meals");
  if (body.meals.length > MAX_MEALS) bad("bad_meals", `At most ${MAX_MEALS} meals`);
  const meals = body.meals.map((m: unknown) => {
    if (!m || typeof m !== "object") bad("bad_meals");
    const r = m as Record<string, unknown>;
    if (!isDate(r.date)) bad("bad_date", "Use YYYY-MM-DD");
    return { date: r.date, slot: oneOf(r.slot, SLOTS, "slot"), dish: reqString(r, "dish", 200) };
  });

  const db = ctx.env.DB;
  const planId = newId();
  const statements: D1PreparedStatement[] = [];
  if (body.replace !== false) {
    const dates = [...new Set(meals.map((m) => m.date))];
    statements.push(
      db
        .prepare(
          `DELETE FROM meal WHERE household_id = ?1 AND date IN (SELECT value FROM json_each(?2))
              AND plan_id IN (SELECT id FROM meal_plan p WHERE p.household_id = ?1 AND p.person_id IS ?3)`,
        )
        .bind(ctx.householdId, JSON.stringify(dates), personId),
    );
  }
  statements.push(
    db
      .prepare(
        "INSERT INTO meal_plan (id, household_id, title, person_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(planId, ctx.householdId, title, personId, nowIso()),
  );
  // One statement for all the meals and one for their ingredients: a request has 50 at most.
  const rows = meals.map((m) => ({ ...m, id: newId() }));
  statements.push(
    db
      .prepare(
        `INSERT INTO meal (id, household_id, plan_id, date, slot, dish)
           SELECT value->>'id', ?1, ?2, value->>'date', value->>'slot', value->>'dish' FROM json_each(?3)`,
      )
      .bind(ctx.householdId, planId, JSON.stringify(rows)),
    ingredientInserts(ctx, rows),
  );
  // Plans left with no meals after a replace go too.
  statements.push(
    db
      .prepare(
        `DELETE FROM meal_plan WHERE household_id = ? AND id != ?
          AND NOT EXISTS (SELECT 1 FROM meal WHERE meal.plan_id = meal_plan.id)`,
      )
      .bind(ctx.householdId, planId),
  );
  await db.batch(statements);
  return json({ id: planId, title, person_id: personId, meals: meals.length }, 201);
}

/** DELETE /api/v0/meal-plans/{id}: the plan, its meals and their ingredients. */
export async function deleteMealPlan(id: string, ctx: Ctx): Promise<Response> {
  const db = ctx.env.DB;
  const [, , gone] = await db.batch([
    db
      .prepare(
        `DELETE FROM meal_ingredient WHERE meal_id IN
          (SELECT id FROM meal WHERE plan_id = ? AND household_id = ?)`,
      )
      .bind(id, ctx.householdId),
    db.prepare("DELETE FROM meal WHERE plan_id = ? AND household_id = ?").bind(id, ctx.householdId),
    db.prepare("DELETE FROM meal_plan WHERE id = ? AND household_id = ?").bind(id, ctx.householdId),
  ]);
  if (!gone!.meta.changes) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
}

/** Meals from `from` for `days` days, breakfast to snack, with their ingredients. */
export async function mealsBetween(ctx: Ctx, from: string, days: number): Promise<MealView[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT m.id, m.plan_id, p.person_id, m.date, m.slot, m.dish,
            json_group_array(json_object('name', i.name, 'category', i.category))
              FILTER (WHERE i.id IS NOT NULL) AS ingredients
       FROM meal m JOIN meal_plan p ON p.id = m.plan_id
       LEFT JOIN meal_ingredient i ON i.meal_id = m.id
      WHERE m.household_id = ? AND m.date >= ? AND m.date <= ?
      GROUP BY m.id
      ORDER BY m.date, CASE m.slot WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1
               WHEN 'dinner' THEN 2 ELSE 3 END`,
  )
    .bind(ctx.householdId, from, addDays(from, days - 1))
    .all<Omit<MealView, "ingredients"> & { ingredients: string | null }>();
  return results.map((r) => ({
    ...r,
    ingredients: r.ingredients ? (JSON.parse(r.ingredients) as Ingredient[]) : [],
  }));
}

/** GET /api/v0/meals?from=YYYY-MM-DD&days=7 */
export async function getMeals(url: URL, ctx: Ctx): Promise<Response> {
  const from = url.searchParams.get("from") ?? today(ctx);
  if (!isDate(from)) bad("bad_from", "Use YYYY-MM-DD");
  const days = Number(url.searchParams.get("days") ?? "7");
  if (!Number.isInteger(days) || days < 1 || days > 42) bad("bad_days", "1 to 42");
  return json(await mealsBetween(ctx, from, days));
}

/** PATCH /api/v0/meals/{id} {dish}: fixes a dish; its ingredients are worked out again. */
export async function updateMeal(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const dish = reqString(await readJson(request), "dish", 200);
  const db = ctx.env.DB;
  const found = await db
    .prepare("SELECT 1 FROM meal WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .first();
  if (!found) throw new HttpError(404, "not_found");
  await db.batch([
    db.prepare("UPDATE meal SET dish = ? WHERE id = ?").bind(dish, id),
    db.prepare("DELETE FROM meal_ingredient WHERE meal_id = ?").bind(id),
    ingredientInserts(ctx, [{ id, dish }]),
  ]);
  return json({ id, dish, ingredients: ingredientsOf(dish) });
}

/** DELETE /api/v0/meals/{id} */
export async function deleteMeal(id: string, ctx: Ctx): Promise<Response> {
  const db = ctx.env.DB;
  const [, gone] = await db.batch([
    db
      .prepare(
        `DELETE FROM meal_ingredient WHERE meal_id IN
          (SELECT id FROM meal WHERE id = ? AND household_id = ?)`,
      )
      .bind(id, ctx.householdId),
    db.prepare("DELETE FROM meal WHERE id = ? AND household_id = ?").bind(id, ctx.householdId),
  ]);
  if (!gone!.meta.changes) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
}

/** "Dinner is Dosa with chutney." for the morning summary; plans for one person say so. */
export function dinnerLine(meals: MealView[], names: Map<string, string>): string | null {
  const dinners = meals.filter((m) => m.slot === "dinner");
  if (!dinners.length) return null;
  const family = dinners.find((m) => !m.person_id);
  if (family) return `Dinner is ${lower(family.dish)}.`;
  const d = dinners[0]!;
  const who = d.person_id ? names.get(d.person_id) : undefined;
  return who ? `${who}'s dinner is ${lower(d.dish)}.` : `Dinner is ${lower(d.dish)}.`;
}

const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
