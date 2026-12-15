// School lunch menus (two or three weeks, repeated through the term). The whole menu is kept
// so weeks can be swapped and special days added; from it the hub makes calendar entries:
// a "lunch" entry each school day (a kind hidden until switched on) and a "packed" entry on
// the days marked for a packed lunch, which the evening-before reminder announces.
import { dedupeKey } from "./events";
import type { Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, readJson } from "./http";
import { kindColumn, kindExt } from "./kinds";
import { addDays, localDate } from "./time";

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"] as const;
type Weekday = (typeof WEEKDAYS)[number];

interface Week {
  label: string;
  days: Record<Weekday, string[]>;
  /** The weekdays the children take a packed lunch, on every run of this week. */
  packed: Weekday[];
}
interface Special {
  date: string;
  dishes: string[];
  packed: boolean;
}
interface Menu {
  id: string;
  name: string;
  weeks: Week[];
  schedule: { start: string; week: number }[];
  specials: Special[];
  for_ids: string[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : bad("bad_menu", "Text expected");
const dishes = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map((d) => text(d, 120))
        .filter(Boolean)
        .slice(0, 8)
    : bad("bad_menu", "A list of dishes");

const NEW_MENU: Omit<Menu, "id"> = {
  name: "School lunch",
  weeks: [],
  schedule: [],
  specials: [],
  for_ids: [],
};

function readMenu(body: Record<string, unknown>, base = NEW_MENU): Omit<Menu, "id"> {
  if (!base.weeks.length && body.weeks === undefined) bad("bad_menu", "A menu needs its weeks");
  const name = body.name === undefined ? base.name : text(body.name, 80) || "School lunch";
  const weeks =
    body.weeks === undefined
      ? base.weeks
      : Array.isArray(body.weeks) && body.weeks.length >= 1 && body.weeks.length <= 6
        ? body.weeks.map((w: Record<string, unknown>, i) => {
            if (!w || typeof w !== "object") bad("bad_menu", "Weeks are objects");
            const days = (w.days ?? {}) as Record<string, unknown>;
            const packed = Array.isArray(w.packed) ? w.packed : [];
            return {
              label: w.label === undefined ? `Week ${i + 1}` : text(w.label, 40),
              days: Object.fromEntries(
                WEEKDAYS.map((d) => [d, days[d] === undefined ? [] : dishes(days[d])]),
              ) as Week["days"],
              packed: WEEKDAYS.filter((d) => packed.includes(d)),
            };
          })
        : bad("bad_menu", "One to six weeks");
  const schedule =
    body.schedule === undefined
      ? base.schedule
      : Array.isArray(body.schedule) && body.schedule.length <= 60
        ? body.schedule.map((s: Record<string, unknown>) => {
            if (!s || typeof s.start !== "string" || !DATE.test(s.start))
              bad("bad_menu", "Each week needs a start date");
            const week = Number(s.week);
            if (!Number.isInteger(week) || week < 0 || week >= weeks.length)
              bad("bad_menu", "Each date needs one of the menu's weeks");
            return { start: s.start as string, week };
          })
        : bad("bad_menu", "Up to 60 weeks of dates");
  const specials =
    body.specials === undefined
      ? base.specials
      : Array.isArray(body.specials) && body.specials.length <= 60
        ? body.specials.map((s: Record<string, unknown>) => {
            if (!s || typeof s.date !== "string" || !DATE.test(s.date))
              bad("bad_menu", "A special day needs a date");
            return {
              date: s.date as string,
              dishes: dishes(s.dishes ?? []),
              packed: s.packed === true,
            };
          })
        : bad("bad_menu", "Up to 60 special days");
  const forIds =
    body.for_ids === undefined
      ? base.for_ids
      : Array.isArray(body.for_ids) && body.for_ids.every((x) => typeof x === "string")
        ? (body.for_ids as string[]).slice(0, 12)
        : bad("bad_menu", "A list of person ids");
  return { name, weeks, schedule, specials, for_ids: forIds };
}

/** Days the school is shut, from the imported term dates. */
async function closedDays(ctx: Ctx): Promise<(date: string) => boolean> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT starts_at, ends_at FROM event WHERE household_id = ? AND kind = 'school'
        AND json_extract(meta, '$.term') = 1 AND json_extract(meta, '$.closed') = 1`,
  )
    .bind(ctx.householdId)
    .all<{ starts_at: string; ends_at: string | null }>();
  const ranges = results.map((r) => [
    r.starts_at.slice(0, 10),
    r.ends_at ? r.ends_at.slice(0, 10) : addDays(r.starts_at.slice(0, 10), 1),
  ]);
  return (date) => ranges.some(([from, to]) => date >= from! && date < to!);
}

/** Replaces the menu's calendar entries from today on. Returns how many packed lunches. */
async function plan(ctx: Ctx, menu: Menu): Promise<{ lunches: number; packed: number }> {
  const db = ctx.env.DB;
  const today = localDate(new Date(), ctx.tz);
  const closed = await closedDays(ctx);
  const people = await db
    .prepare("SELECT id FROM person WHERE household_id = ?")
    .bind(ctx.householdId)
    .all<{ id: string }>();
  const known = new Set(people.results.map((p) => p.id));
  const who = menu.for_ids.filter((id) => known.has(id));
  const days = new Map<string, { dishes: string[]; packed: boolean; week: string }>();
  for (const s of menu.schedule) {
    const week = menu.weeks[s.week];
    if (!week) continue;
    WEEKDAYS.forEach((d, i) => {
      const date = addDays(s.start, i);
      days.set(date, { dishes: week.days[d], packed: week.packed.includes(d), week: week.label });
    });
  }
  for (const sp of menu.specials)
    days.set(sp.date, { dishes: sp.dishes, packed: sp.packed, week: "Special" });
  const made: string[] = [];
  const insert = (date: string, kind: string, title: string, notes: string | null) => {
    const id = newId();
    made.push(id);
    return db
      .prepare(
        `INSERT INTO event (id, household_id, source_id, owner_id, title, location, starts_at, ends_at, all_day,
                            kind, kind_ext, notes, captured_via, meta, dedupe_key, updated_at, remind, also_for)
         VALUES (?, ?, NULL, ?, ?, NULL, ?, ?, 1, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
      )
      .bind(
        id,
        ctx.householdId,
        who[0] ?? null,
        title,
        date,
        addDays(date, 1),
        kindColumn(kind),
        kindExt(kind),
        notes,
        JSON.stringify({ menu_id: menu.id }),
        dedupeKey(title, date),
        nowIso(),
        who.length > 1 ? JSON.stringify(who.slice(1)) : null,
      );
  };
  const writes = [
    db
      .prepare("DELETE FROM event WHERE household_id = ? AND json_extract(meta, '$.menu_id') = ?")
      .bind(ctx.householdId, menu.id),
  ];
  let lunches = 0;
  let packed = 0;
  for (const [date, day] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    if (date < today || closed(date)) continue;
    if (day.dishes.length) {
      writes.push(
        insert(
          date,
          "lunch",
          `School lunch: ${day.dishes[0]}`,
          [day.week, ...day.dishes].join("\n"),
        ),
      );
      lunches++;
    }
    if (day.packed) {
      writes.push(
        insert(
          date,
          "packed",
          "Packed lunch",
          day.dishes.length ? `Instead of: ${day.dishes.join(", ")}` : null,
        ),
      );
      packed++;
    }
  }
  // Each entry's History says it came from the school menu, saved on this device by this person.
  const by = await db
    .prepare(
      `SELECT d.name AS device_name, d.kind AS device_kind, d.platform, p.display_name AS person_name
         FROM device d LEFT JOIN person p ON p.id = d.person_id WHERE d.id = ?`,
    )
    .bind(ctx.deviceId)
    .first<Record<string, string | null>>();
  for (const id of made)
    writes.push(
      db
        .prepare(
          `INSERT INTO item_history (household_id, event_id, action, detail, device_id, device_name,
                                     device_kind, platform, person_name)
           VALUES (?, ?, 'added', 'menu', ?, ?, ?, ?, ?)`,
        )
        .bind(
          ctx.householdId,
          id,
          ctx.deviceId,
          by?.device_name ?? null,
          by?.device_kind ?? null,
          by?.platform ?? null,
          by?.person_name ?? null,
        ),
    );
  for (let i = 0; i < writes.length; i += 50) await db.batch(writes.slice(i, i + 50));
  return { lunches, packed };
}

function fromRow(r: Record<string, unknown>): Menu {
  return {
    id: r.id as string,
    name: r.name as string,
    weeks: JSON.parse(r.weeks as string),
    schedule: JSON.parse(r.schedule as string),
    specials: JSON.parse(r.specials as string),
    for_ids: JSON.parse(r.for_ids as string),
  };
}

async function load(ctx: Ctx, id: string): Promise<Menu> {
  const row = await ctx.env.DB.prepare(
    "SELECT * FROM school_menu WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first();
  if (!row) throw new HttpError(404, "not_found");
  return fromRow(row);
}

async function save(ctx: Ctx, menu: Menu, isNew: boolean) {
  const cols = [
    menu.name,
    JSON.stringify(menu.weeks),
    JSON.stringify(menu.schedule),
    JSON.stringify(menu.specials),
    JSON.stringify(menu.for_ids),
  ];
  if (isNew)
    await ctx.env.DB.prepare(
      `INSERT INTO school_menu (id, household_id, name, weeks, schedule, specials, for_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(menu.id, ctx.householdId, ...cols)
      .run();
  else
    await ctx.env.DB.prepare(
      `UPDATE school_menu SET name = ?, weeks = ?, schedule = ?, specials = ?, for_ids = ?,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND household_id = ?`,
    )
      .bind(...cols, menu.id, ctx.householdId)
      .run();
}

export async function listMenus(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT * FROM school_menu WHERE household_id = ? ORDER BY created_at",
  )
    .bind(ctx.householdId)
    .all();
  return json(results.map(fromRow));
}

export async function createMenu(request: Request, ctx: Ctx): Promise<Response> {
  const menu = { id: newId(), ...readMenu(await readJson(request, 256 * 1024)) };
  await save(ctx, menu, true);
  return json({ ...menu, planned: await plan(ctx, menu) }, 201);
}

export async function updateMenu(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const base = await load(ctx, id);
  const menu = { id, ...readMenu(await readJson(request, 256 * 1024), base) };
  await save(ctx, menu, false);
  return json({ ...menu, planned: await plan(ctx, menu) });
}

export async function deleteMenu(id: string, ctx: Ctx): Promise<Response> {
  await load(ctx, id);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      "DELETE FROM event WHERE household_id = ? AND json_extract(meta, '$.menu_id') = ?",
    ).bind(ctx.householdId, id),
    ctx.env.DB.prepare("DELETE FROM school_menu WHERE id = ? AND household_id = ?").bind(
      id,
      ctx.householdId,
    ),
  ]);
  return new Response(null, { status: 204 });
}
