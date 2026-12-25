// Gifts received (M10): who gave what to whom, and whether we've given something back.
import { assertPerson, type Ctx } from "./household";
import { bad, HttpError, json, newId, optString, readJson, reqString } from "./http";
import { isDate, localDate } from "./time";

const COLUMNS = `id, to_person_id, from_name, what, occasion, received_on, given_back, given_back_on, notes, thanked_on`;

export interface GiftInput {
  to_person_id: string | null;
  from_name: string;
  what: string;
  occasion: string | null;
  received_on: string;
  given_back: string | null;
  given_back_on: string | null;
  notes: string | null;
  thanked_on: string | null;
}

async function parse(
  ctx: Ctx,
  body: Record<string, unknown>,
  base?: GiftInput,
): Promise<GiftInput> {
  const pick = <K extends keyof GiftInput>(k: K, read: () => GiftInput[K]): GiftInput[K] =>
    body[k] === undefined && base ? base[k] : read();
  const out: GiftInput = {
    to_person_id: pick("to_person_id", () => optString(body, "to_person_id", 64) ?? null),
    from_name: pick("from_name", () => reqString(body, "from_name", 80)),
    what: pick("what", () => reqString(body, "what", 200)),
    occasion: pick("occasion", () => optString(body, "occasion", 80) ?? null),
    received_on: pick("received_on", () => {
      const v = body.received_on ?? localDate(new Date(), ctx.tz);
      if (!isDate(v)) bad("bad_received_on", "Use YYYY-MM-DD");
      return v;
    }),
    given_back: pick("given_back", () => optString(body, "given_back", 200) ?? null),
    given_back_on: pick("given_back_on", () => {
      const v = body.given_back_on ?? null;
      if (v !== null && !isDate(v)) bad("bad_given_back_on", "Use YYYY-MM-DD");
      return v as string | null;
    }),
    notes: pick("notes", () => optString(body, "notes", 1000) ?? null),
    thanked_on: pick("thanked_on", () => {
      const v = body.thanked_on ?? null;
      if (v !== null && !isDate(v)) bad("bad_thanked_on", "Use YYYY-MM-DD");
      return v as string | null;
    }),
  };
  await assertPerson(ctx.env, ctx.householdId, out.to_person_id ?? undefined);
  return out;
}

/** GET /api/v0/gifts: newest first; ?open=1 for ones not yet given back. */
export async function listGifts(url: URL, ctx: Ctx): Promise<Response> {
  const open = url.searchParams.get("open") === "1";
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${COLUMNS} FROM gift WHERE household_id = ? ${open ? "AND given_back IS NULL" : ""}
      ORDER BY received_on DESC, created_at DESC LIMIT 500`,
  )
    .bind(ctx.householdId)
    .all();
  return json(results);
}

/** POST /api/v0/gifts */
export async function addGift(request: Request, ctx: Ctx): Promise<Response> {
  const g = await parse(ctx, await readJson(request));
  const id = newId();
  await ctx.env.DB.prepare(
    `INSERT INTO gift (id, household_id, to_person_id, from_name, what, occasion, received_on, given_back, given_back_on, notes, thanked_on)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      ctx.householdId,
      g.to_person_id,
      g.from_name,
      g.what,
      g.occasion,
      g.received_on,
      g.given_back,
      g.given_back_on,
      g.notes,
      g.thanked_on,
    )
    .run();
  return json({ id, ...g }, 201);
}

async function load(ctx: Ctx, id: string): Promise<GiftInput> {
  const row = await ctx.env.DB.prepare(
    `SELECT ${COLUMNS} FROM gift WHERE id = ? AND household_id = ?`,
  )
    .bind(id, ctx.householdId)
    .first<GiftInput>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

/** PATCH /api/v0/gifts/{id} */
export async function updateGift(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const g = await parse(ctx, await readJson(request), await load(ctx, id));
  await ctx.env.DB.prepare(
    `UPDATE gift SET to_person_id = ?, from_name = ?, what = ?, occasion = ?, received_on = ?,
            given_back = ?, given_back_on = ?, notes = ?, thanked_on = ? WHERE id = ? AND household_id = ?`,
  )
    .bind(
      g.to_person_id,
      g.from_name,
      g.what,
      g.occasion,
      g.received_on,
      g.given_back,
      g.given_back_on,
      g.notes,
      g.thanked_on,
      id,
      ctx.householdId,
    )
    .run();
  return json({ id, ...g });
}

/** DELETE /api/v0/gifts/{id} */
export async function deleteGift(id: string, ctx: Ctx): Promise<Response> {
  await load(ctx, id);
  await ctx.env.DB.prepare("DELETE FROM gift WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .run();
  return new Response(null, { status: 204 });
}

// ---- Gift ideas ----

const IDEA_COLUMNS = `id, for_name, idea, notes, done_on, price`;

/** GET /api/v0/gift-ideas: open ones first; ?for=Priya filters by name (also "Priya's family"). */
export async function listIdeas(url: URL, ctx: Ctx): Promise<Response> {
  const name = url.searchParams.get("for")?.trim().toLowerCase();
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${IDEA_COLUMNS} FROM gift_idea WHERE household_id = ?
       ${name ? "AND (lower(for_name) = ? OR instr(lower(for_name), ? || ' ') = 1 OR instr(lower(for_name), ? || '''s') = 1)" : ""}
     ORDER BY done_on IS NOT NULL, for_name, created_at DESC LIMIT 500`,
  )
    .bind(ctx.householdId, ...(name ? [name, name, name] : []))
    .all();
  return json(results);
}

/** POST /api/v0/gift-ideas */
export async function addIdea(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const idea = {
    for_name: reqString(body, "for_name", 80),
    idea: reqString(body, "idea", 200),
    notes: optString(body, "notes", 1000) ?? null,
    done_on: null as string | null,
    price: readPrice(body.price),
  };
  const id = newId();
  await ctx.env.DB.prepare(
    "INSERT INTO gift_idea (id, household_id, for_name, idea, notes, price) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, ctx.householdId, idea.for_name, idea.idea, idea.notes, idea.price)
    .run();
  return json({ id, ...idea }, 201);
}

/** PATCH /api/v0/gift-ideas/{id}: edit, or {done: true|false}. */
export async function updateIdea(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare(
    `SELECT ${IDEA_COLUMNS} FROM gift_idea WHERE id = ? AND household_id = ?`,
  )
    .bind(id, ctx.householdId)
    .first<{
      for_name: string;
      idea: string;
      notes: string | null;
      done_on: string | null;
      price: number | null;
    }>();
  if (!row) throw new HttpError(404, "not_found");
  const body = await readJson(request);
  const next = {
    for_name: body.for_name === undefined ? row.for_name : reqString(body, "for_name", 80),
    idea: body.idea === undefined ? row.idea : reqString(body, "idea", 200),
    notes: body.notes === undefined ? row.notes : (optString(body, "notes", 1000) ?? null),
    done_on:
      body.done === undefined
        ? row.done_on
        : body.done
          ? (row.done_on ?? localDate(new Date(), ctx.tz))
          : null,
    price: body.price === undefined ? row.price : readPrice(body.price),
  };
  await ctx.env.DB.prepare(
    "UPDATE gift_idea SET for_name = ?, idea = ?, notes = ?, done_on = ?, price = ? WHERE id = ? AND household_id = ?",
  )
    .bind(next.for_name, next.idea, next.notes, next.done_on, next.price, id, ctx.householdId)
    .run();
  return json({ id, ...next });
}

/** DELETE /api/v0/gift-ideas/{id} */
export async function deleteIdea(id: string, ctx: Ctx): Promise<Response> {
  const r = await ctx.env.DB.prepare("DELETE FROM gift_idea WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .run();
  if (!r.meta.changes) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
}

function readPrice(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100_000) bad("bad_price", "A price from 0 to 100000");
  return Math.round(n * 100) / 100;
}

// ---- Gift budgets: how much we'd like to spend on someone ----

/** GET /api/v0/gift-budgets */
export async function listBudgets(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT name, amount FROM gift_budget WHERE household_id = ? ORDER BY name_key",
  )
    .bind(ctx.householdId)
    .all();
  return json(results);
}

/** PUT /api/v0/gift-budgets {name, amount}; amount null removes it. */
export async function setBudget(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const name = reqString(body, "name", 80).trim();
  const amount = readPrice(body.amount);
  if (amount === null) {
    await ctx.env.DB.prepare("DELETE FROM gift_budget WHERE household_id = ? AND name_key = ?")
      .bind(ctx.householdId, name.toLowerCase())
      .run();
  } else {
    await ctx.env.DB.prepare(
      `INSERT INTO gift_budget (household_id, name_key, name, amount) VALUES (?, ?, ?, ?)
       ON CONFLICT (household_id, name_key) DO UPDATE SET name = excluded.name, amount = excluded.amount`,
    )
      .bind(ctx.householdId, name.toLowerCase(), name, amount)
      .run();
  }
  return json({ name, amount });
}
