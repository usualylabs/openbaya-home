// Routines (M6, issues #76-#80): "uniforms clean by Sunday 18:00", planned backwards
// from the ready-by time, on the quieter days of the week, as ordinary chores.
import type { Env } from "./env";
import { eventsBetween, onDay } from "./events";
import { assertPerson, type Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, oneOf, optString, readJson, reqString } from "./http";
import { notifyPerson } from "./notify";
import { addDays, clock, localDate, shortDay } from "./time";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
type Day = (typeof DAYS)[number];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEY_RE = /^[a-z][a-z0-9_]{0,19}$/;

/** Runs start in the morning; a day is too late to start once the morning has gone. */
export const START_MINUTE = 9 * 60;
const LAST_START_MINUTE = 13 * 60;

export interface Step {
  name: string;
  minutes: number;
  /** A resource (e.g. 'dryer') that, when available, makes the step take minutes_with. */
  resource?: string;
  minutes_with?: number;
}

export interface RoutineInput {
  name: string;
  times_per_week: number;
  ready_by_day: Day | null;
  /** Several ready-by days: one run is planned before each. Empty = any time in the week. */
  ready_by_days: Day[];
  ready_by_time: string;
  owner_id: string | null;
  steps: Step[];
}

// ---- Templates (#80) ----

const WASH: Step = { name: "Wash", minutes: 120 };
const DRY: Step = { name: "Dry", minutes: 24 * 60, resource: "dryer", minutes_with: 180 };

export const TEMPLATES: Record<string, RoutineInput> = {
  laundry: {
    name: "Family wash",
    times_per_week: 3,
    ready_by_day: null,
    ready_by_days: [],
    ready_by_time: "18:00",
    owner_id: null,
    steps: [WASH, DRY, { name: "Fold and put away", minutes: 30 }],
  },
  uniforms: {
    name: "School uniforms",
    times_per_week: 1,
    ready_by_day: "sun",
    ready_by_days: ["sun"],
    ready_by_time: "18:00",
    owner_id: null,
    steps: [WASH, DRY, { name: "Iron", minutes: 30 }],
  },
  bedding: {
    name: "Change the beds",
    times_per_week: 1,
    ready_by_day: "sat",
    ready_by_days: ["sat"],
    ready_by_time: "20:00",
    owner_id: null,
    steps: [{ name: "Strip and wash", minutes: 150 }, DRY, { name: "Make the beds", minutes: 30 }],
  },
};

/** Suggested equipment, so a family can switch the dryer off without typing anything. */
export const SUGGESTED_RESOURCES = [
  { key: "dryer", name: "Tumble dryer" },
  { key: "washer2", name: "Second washing machine" },
];

// ---- The planner (#78), pure ----

/** How long one run takes with the equipment available today. */
export function runMinutes(steps: Step[], available: Set<string>): number {
  return steps.reduce(
    (sum, s) =>
      sum +
      (s.resource && s.minutes_with != null && available.has(s.resource)
        ? s.minutes_with
        : s.minutes),
    0,
  );
}

const weekday = (date: string): Day => DAYS[new Date(date + "T00:00:00Z").getUTCDay()]!;
const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * The next ready-by time still ahead of now: the routine's day and time, or the end of
 * Sunday when it has no day.
 */
export function nextDeadline(
  readyByDay: Day | null,
  readyByTime: string,
  today: string,
  nowMinute: number,
): { date: string; minute: number } {
  const day = readyByDay ?? "sun";
  const minute = readyByDay ? minuteOf(readyByTime) : 24 * 60 - 1;
  for (let i = 0; i < 8; i++) {
    const date = addDays(today, i);
    if (weekday(date) === day && (i > 0 || nowMinute < minute)) return { date, minute };
  }
  throw new Error("unreachable");
}

export interface PlanInput {
  deadline: { date: string; minute: number };
  today: string;
  nowMinute: number;
  /** Length of one run, in minutes. */
  minutes: number;
  /** Earliest day a run may go (after the previous ready-by day). */
  first?: string;
  /** Runs still to plan this week. */
  count: number;
  /** Calendar events per day (busier days are avoided). */
  busy: Record<string, number>;
  /** Days already taken by runs that are done or under way. */
  taken: string[];
}

/**
 * Start days for the week's remaining runs: every run finishes by the deadline, busy
 * days are avoided and runs are spread out. A simple greedy pick, no optimiser.
 */
export function planRuns(p: PlanInput): string[] {
  const first =
    p.first && p.first > addDays(p.deadline.date, -6) ? p.first : addDays(p.deadline.date, -6);
  // Latest start: a run starting that morning still finishes by the deadline.
  const latest = addDays(
    p.deadline.date,
    Math.floor((p.deadline.minute - START_MINUTE - p.minutes) / (24 * 60)),
  );
  const candidates: string[] = [];
  for (let d = first; d <= latest; d = addDays(d, 1)) {
    if (d < p.today || (d === p.today && p.nowMinute > LAST_START_MINUTE)) continue;
    if (p.taken.includes(d)) continue;
    candidates.push(d);
  }
  const chosen: string[] = [];
  const near = [...p.taken];
  while (chosen.length < p.count && candidates.length) {
    let best = 0;
    let bestScore = Infinity;
    candidates.forEach((d, i) => {
      const crowd = near.reduce((s, c) => s + Math.max(0, 3 - Math.abs(daysBetween(c, d))), 0);
      // Busy days cost most; crowding next; earlier days win ties (more slack).
      const score = (p.busy[d] ?? 0) * 10 + crowd * 4 + i * 0.01;
      if (score < bestScore) [best, bestScore] = [i, score];
    });
    const [day] = candidates.splice(best, 1);
    chosen.push(day!);
    near.push(day!);
  }
  return chosen.sort();
}

// ---- Storage ----

interface RoutineRow {
  id: string;
  household_id: string;
  name: string;
  times_per_week: number;
  ready_by_day: Day | null;
  ready_by_days: string | null;
  ready_by_time: string;
  owner_id: string | null;
  steps_json: string;
  template: string | null;
}

function readSteps(value: unknown): Step[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) bad("bad_steps", "1 to 8 steps");
  return value.map((raw) => {
    if (!raw || typeof raw !== "object") bad("bad_steps");
    const r = raw as Record<string, unknown>;
    const minutes = r.minutes;
    if (!Number.isInteger(minutes) || (minutes as number) < 1 || (minutes as number) > 4320)
      bad("bad_steps", "minutes: 1 to 4320");
    const step: Step = { name: reqString(r, "name", 40), minutes: minutes as number };
    if (r.resource != null) {
      if (typeof r.resource !== "string" || !KEY_RE.test(r.resource)) bad("bad_steps", "resource");
      const w = r.minutes_with;
      if (!Number.isInteger(w) || (w as number) < 1 || (w as number) > 4320)
        bad("bad_steps", "minutes_with: 1 to 4320");
      step.resource = r.resource;
      step.minutes_with = w as number;
    }
    return step;
  });
}

async function readRoutine(
  ctx: Ctx,
  body: Record<string, unknown>,
  base?: RoutineInput,
): Promise<RoutineInput> {
  const has = (k: string) => body[k] !== undefined || !base;
  const out: RoutineInput = { ...(base ?? TEMPLATES.laundry!) };
  if (has("name")) out.name = reqString(body, "name", 60);
  if (has("times_per_week")) {
    const n = body.times_per_week ?? 1;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 7)
      bad("bad_times_per_week", "1 to 7");
    out.times_per_week = n as number;
  }
  if (body.ready_by_days !== undefined) {
    const list = body.ready_by_days;
    if (!Array.isArray(list) || !list.every((d) => (DAYS as readonly unknown[]).includes(d)))
      bad("bad_ready_by_days", `Some of ${DAYS.join(", ")}`);
    out.ready_by_days = DAYS.filter((d) => (list as unknown[]).includes(d));
    out.ready_by_day = out.ready_by_days[0] ?? null;
  } else if (body.ready_by_day !== undefined || !base) {
    out.ready_by_day =
      body.ready_by_day == null ? null : oneOf(body.ready_by_day, DAYS, "ready_by_day");
    out.ready_by_days = out.ready_by_day ? [out.ready_by_day] : [];
  }
  // Several days: one run before each.
  if (out.ready_by_days.length > 1) out.times_per_week = out.ready_by_days.length;
  if (body.ready_by_time !== undefined || !base) {
    const t = body.ready_by_time ?? "18:00";
    if (typeof t !== "string" || !TIME_RE.test(t)) bad("bad_ready_by_time", "Use HH:MM");
    out.ready_by_time = t;
  }
  if (body.owner_id !== undefined || !base) {
    out.owner_id = optString(body, "owner_id", 64) ?? null;
    await assertPerson(ctx.env, ctx.householdId, out.owner_id ?? undefined);
  }
  if (has("steps")) out.steps = readSteps(body.steps);
  return out;
}

async function getRoutine(ctx: Ctx, id: string): Promise<RoutineRow> {
  const row = await ctx.env.DB.prepare("SELECT * FROM routine WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .first<RoutineRow>();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

const toInput = (r: RoutineRow): RoutineInput => ({
  name: r.name,
  times_per_week: r.times_per_week,
  ready_by_day: r.ready_by_day,
  ready_by_days: r.ready_by_days
    ? (r.ready_by_days.split(",") as Day[])
    : r.ready_by_day
      ? [r.ready_by_day]
      : [],
  ready_by_time: r.ready_by_time,
  owner_id: r.owner_id,
  steps: JSON.parse(r.steps_json) as Step[],
});

async function availableResources(env: Env, householdId: string): Promise<Set<string>> {
  const { results } = await env.DB.prepare(
    "SELECT key FROM resource WHERE household_id = ? AND available = 1",
  )
    .bind(householdId)
    .all<{ key: string }>();
  return new Set(results.map((r) => r.key));
}

async function routineView(ctx: Ctx, row: RoutineRow, available: Set<string>) {
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, due_on, done_at FROM chore WHERE routine_id = ? AND household_id = ?
       AND (done_at IS NULL OR due_on >= ?) ORDER BY due_on LIMIT 14`,
  )
    .bind(row.id, ctx.householdId, addDays(localDate(new Date(), ctx.tz), -7))
    .all<{ id: string; due_on: string; done_at: string | null }>();
  const input = toInput(row);
  return {
    id: row.id,
    ...input,
    template: row.template,
    run_minutes: runMinutes(input.steps, available),
    runs: results.map((r) => ({ chore_id: r.id, start_on: r.due_on, done: r.done_at != null })),
  };
}

// ---- Planning runs into chores (#79) ----

/**
 * Plans this week's runs of one routine as chores. Runs that are done, or due today or
 * earlier, stay put; later ones move when the week changes. With notify, the owner
 * hears about runs that moved.
 */
export async function planRoutine(
  env: Env,
  householdId: string,
  tz: string,
  row: RoutineRow,
  opts: { now?: Date; notify?: boolean } = {},
): Promise<{ created: number; moved: { from: string; to: string }[] }> {
  const now = opts.now ?? new Date();
  const today = localDate(now, tz);
  const nowMinute = minuteOf(clock(now.toISOString(), tz));
  const input = toInput(row);
  const minutes = runMinutes(input.steps, await availableResources(env, householdId));
  const db = env.DB;
  const ctx: Ctx = { env, householdId, tz, deviceId: "", personId: null };

  // One window per ready-by day: each gets one run, between the previous ready-by day and it.
  // A single day (or any time) keeps the week before it and the chosen number of runs.
  const several = input.ready_by_days.length > 1;
  const deadlines = (several ? input.ready_by_days : [input.ready_by_day])
    .map((d) => nextDeadline(d, input.ready_by_time, today, nowMinute))
    .sort((x, y) => x.date.localeCompare(y.date));
  const stmts: D1PreparedStatement[] = [];
  const moved: { from: string; to: string }[] = [];
  const chosen: string[] = [];
  let created = 0;
  for (const [i, deadline] of deadlines.entries()) {
    const prev = i ? deadlines[i - 1]!.date : addDays(deadlines.at(-1)!.date, -7);
    const { results: existing } = await db
      .prepare(
        "SELECT id, due_on, done_at FROM chore WHERE routine_id = ? AND plan_key = ? ORDER BY due_on",
      )
      .bind(row.id, deadline.date)
      .all<{ id: string; due_on: string; done_at: string | null }>();
    const fixed = existing.filter((c) => c.done_at || c.due_on <= today);
    const open = existing.filter((c) => !fixed.includes(c));
    const first = addDays(deadline.date, -6);
    const events = await eventsBetween(ctx, first, 7);
    const busy: Record<string, number> = {};
    for (let d = first; d <= deadline.date; d = addDays(d, 1))
      busy[d] = events.filter((e) => onDay(e, d, tz)).length;
    const days = planRuns({
      deadline,
      today,
      nowMinute,
      minutes,
      first: several ? addDays(prev, 1) : undefined,
      count: Math.max(0, (several ? 1 : input.times_per_week) - fixed.length),
      busy,
      taken: [...fixed.map((c) => c.due_on), ...chosen],
    });
    chosen.push(...days, ...fixed.map((c) => c.due_on));
    days.forEach((day, j) => {
      const chore = open[j];
      if (!chore) {
        created++;
        stmts.push(
          db
            .prepare(
              `INSERT INTO chore (id, household_id, list, visibility, assignee_id, title, due_on, routine_id, plan_key)
               VALUES (?, ?, 'chores', 'family', ?, ?, ?, ?, ?)`,
            )
            .bind(newId(), householdId, input.owner_id, input.name, day, row.id, deadline.date),
        );
      } else if (chore.due_on !== day) {
        moved.push({ from: chore.due_on, to: day });
        stmts.push(
          db
            .prepare("UPDATE chore SET due_on = ?, assignee_id = ?, title = ? WHERE id = ?")
            .bind(day, input.owner_id, input.name, chore.id),
        );
      }
    });
    for (const chore of open.slice(days.length))
      stmts.push(db.prepare("DELETE FROM chore WHERE id = ?").bind(chore.id));
  }
  if (stmts.length) await db.batch(stmts);

  if (opts.notify && moved.length && input.owner_id) {
    const what = moved.map((m) => `${shortDay(m.from)} → ${shortDay(m.to)}`).join(", ");
    await notifyPerson(env, householdId, input.owner_id, {
      title: `${input.name} moved`,
      body: `Your calendar changed, so it now starts ${what}.`,
      url: "/#chores",
      tag: `routine-${row.id}`,
    });
  }
  return { created, moved };
}

/** Replans every routine of a household (after a calendar or equipment change). */
export async function replanHousehold(
  env: Env,
  householdId: string,
  tz: string,
  opts: { now?: Date; notify?: boolean } = {},
): Promise<void> {
  const { results } = await env.DB.prepare("SELECT * FROM routine WHERE household_id = ?")
    .bind(householdId)
    .all<RoutineRow>();
  for (const row of results) await planRoutine(env, householdId, tz, row, opts);
}

/** Cron: keeps every household's plans current as weeks roll over and calendars sync. */
export async function replanAll(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT h.id, h.timezone FROM household h JOIN routine r ON r.household_id = h.id`,
  ).all<{ id: string; timezone: string }>();
  for (const h of results)
    try {
      await replanHousehold(env, h.id, h.timezone, { notify: true });
    } catch (err) {
      console.error("replanning failed", h.id, err);
    }
}

// ---- API ----

/** GET /api/v0/routines */
export async function listRoutines(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT * FROM routine WHERE household_id = ? ORDER BY created_at",
  )
    .bind(ctx.householdId)
    .all<RoutineRow>();
  const available = await availableResources(ctx.env, ctx.householdId);
  return json(await Promise.all(results.map((r) => routineView(ctx, r, available))));
}

/** GET /api/v0/routine-templates */
export function listTemplates(): Response {
  return json(Object.entries(TEMPLATES).map(([id, t]) => ({ id, ...t })));
}

/** POST /api/v0/routines {template?} plus any routine fields, which override the template. */
export async function createRoutine(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const template =
    body.template == null ? null : oneOf(body.template, Object.keys(TEMPLATES), "template");
  const input = template
    ? await readRoutine(ctx, body, TEMPLATES[template])
    : await readRoutine(ctx, body);
  const id = newId();
  await ctx.env.DB.prepare(
    `INSERT INTO routine (id, household_id, name, times_per_week, ready_by_day, ready_by_days, ready_by_time, owner_id, steps_json, template, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      ctx.householdId,
      input.name,
      input.times_per_week,
      input.ready_by_day,
      input.ready_by_days.join(",") || null,
      input.ready_by_time,
      input.owner_id,
      JSON.stringify(input.steps),
      template,
      nowIso(),
    )
    .run();
  const row = await getRoutine(ctx, id);
  await planRoutine(ctx.env, ctx.householdId, ctx.tz, row);
  return json(await routineView(ctx, row, await availableResources(ctx.env, ctx.householdId)), 201);
}

/** PATCH /api/v0/routines/{id}: replans this week's runs that haven't started. */
export async function updateRoutine(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await getRoutine(ctx, id);
  const input = await readRoutine(ctx, await readJson(request), toInput(row));
  await ctx.env.DB.prepare(
    `UPDATE routine SET name = ?, times_per_week = ?, ready_by_day = ?, ready_by_days = ?, ready_by_time = ?,
       owner_id = ?, steps_json = ? WHERE id = ?`,
  )
    .bind(
      input.name,
      input.times_per_week,
      input.ready_by_day,
      input.ready_by_days.join(",") || null,
      input.ready_by_time,
      input.owner_id,
      JSON.stringify(input.steps),
      id,
    )
    .run();
  // Runs planned against an old ready-by day go; the new week is planned afresh.
  await ctx.env.DB.prepare(
    "DELETE FROM chore WHERE routine_id = ? AND done_at IS NULL AND due_on > ?",
  )
    .bind(id, localDate(new Date(), ctx.tz))
    .run();
  const fresh = await getRoutine(ctx, id);
  await planRoutine(ctx.env, ctx.householdId, ctx.tz, fresh);
  return json(await routineView(ctx, fresh, await availableResources(ctx.env, ctx.householdId)));
}

/** DELETE /api/v0/routines/{id}: its runs still to do go too; done ones stay in history. */
export async function deleteRoutine(id: string, ctx: Ctx): Promise<Response> {
  await getRoutine(ctx, id);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM chore WHERE routine_id = ? AND done_at IS NULL").bind(id),
    ctx.env.DB.prepare("DELETE FROM routine WHERE id = ?").bind(id),
  ]);
  return new Response(null, { status: 204 });
}

// ---- Resources (#77) ----

/** GET /api/v0/resources: the household's equipment, plus suggestions not yet added. */
export async function listResources(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, key, name, available FROM resource WHERE household_id = ? ORDER BY name",
  )
    .bind(ctx.householdId)
    .all<{ id: string; key: string; name: string; available: number }>();
  const have = new Set(results.map((r) => r.key));
  return json({
    resources: results.map((r) => ({ ...r, available: r.available === 1 })),
    suggestions: SUGGESTED_RESOURCES.filter((s) => !have.has(s.key)),
  });
}

/** POST /api/v0/resources {key, name, available?} */
export async function createResource(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const key = reqString(body, "key", 20);
  if (!KEY_RE.test(key)) bad("bad_key", "Lower-case letters, digits and _");
  const name = reqString(body, "name", 60);
  const available = body.available === undefined ? true : body.available === true;
  const id = newId();
  try {
    await ctx.env.DB.prepare(
      "INSERT INTO resource (id, household_id, key, name, available) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(id, ctx.householdId, key, name, available ? 1 : 0)
      .run();
  } catch {
    throw new HttpError(409, "resource_exists");
  }
  await replanHousehold(ctx.env, ctx.householdId, ctx.tz);
  return json({ id, key, name, available }, 201);
}

/** PATCH /api/v0/resources/{id} {name?, available?}: switching one off replans the week. */
export async function updateResource(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare(
    "SELECT id, key, name, available FROM resource WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{ id: string; key: string; name: string; available: number }>();
  if (!row) throw new HttpError(404, "not_found");
  const body = await readJson(request);
  const name = body.name === undefined ? row.name : reqString(body, "name", 60);
  if (body.available !== undefined && typeof body.available !== "boolean") bad("bad_available");
  const available = body.available === undefined ? row.available === 1 : body.available;
  await ctx.env.DB.prepare("UPDATE resource SET name = ?, available = ? WHERE id = ?")
    .bind(name, available ? 1 : 0, id)
    .run();
  await replanHousehold(ctx.env, ctx.householdId, ctx.tz);
  return json({ id, key: row.key, name, available });
}

/** DELETE /api/v0/resources/{id} */
export async function deleteResource(id: string, ctx: Ctx): Promise<Response> {
  const res = await ctx.env.DB.prepare("DELETE FROM resource WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  await replanHousehold(ctx.env, ctx.householdId, ctx.tz);
  return new Response(null, { status: 204 });
}
