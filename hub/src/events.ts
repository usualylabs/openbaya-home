// Native events, merge/dedupe and the agenda (issues #11, #15 native part).
import { assertPerson, type Ctx } from "./household";
import { addMonths } from "./money/plan";
import { bad, HttpError, json, newId, nowIso, oneOf, optString, readJson, reqString } from "./http";
import {
  createSeries,
  datesBetween,
  readRepeat,
  startDate,
  templateOf,
  timesOn,
  type SeriesEventInput,
} from "./series";
import { readRemind } from "./remind";
import { kindColumn, kindExt } from "./kinds";
import { addDays, isDate, isInstant, localDate, startOfDay, toUtcIso } from "./time";

export type SourceKind = "native" | "google" | "caldav" | "ics";
export const KINDS = [
  "birthday",
  "appointment",
  "school",
  "social",
  "bin",
  "observance",
  "renewal",
  "club",
  "vacation",
  "lunch",
  "packed",
  "other",
] as const;
export type Kind = (typeof KINDS)[number];
export const CAPTURED_VIA = ["paste", "photo", "pdf", "share", "voice"] as const;
export type CapturedVia = (typeof CAPTURED_VIA)[number];

const EVENT_COLUMNS = `e.id, e.source_id, COALESCE(s.kind, 'native') AS source_kind, s.person_id AS source_person_id,
            COALESCE(s.is_write_target, 0) AS is_write_target, e.owner_id, e.title, e.location,
            e.starts_at, e.ends_at, e.all_day, COALESCE(e.kind_ext, e.kind) AS kind, e.notes, e.captured_via, e.meta, e.series_id, e.remind, e.also_for`;

export interface EventRow {
  id: string;
  source_id: string | null;
  source_kind: SourceKind;
  source_person_id: string | null;
  is_write_target: number;
  owner_id: string | null;
  title: string;
  location: string | null;
  starts_at: string;
  ends_at: string | null;
  all_day: number;
  kind: Kind;
  notes: string | null;
  captured_via: CapturedVia | null;
  meta: string | null;
  series_id?: string | null;
  remind?: string | null;
  also_for?: string | null;
}

export interface Person {
  id: string;
  display_name: string;
  colour: string;
  role: string;
}

export interface EventView {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  location: string | null;
  kind: Kind;
  notes: string | null;
  captured_via: CapturedVia | null;
  meta: Record<string, unknown> | null;
  owner_id: string | null;
  owner: Person | null;
  /** Everyone it's for: the owner first, then the others. */
  for_ids: string[];
  source: SourceKind;
  editable: boolean;
  also_in?: SourceKind[];
  /** Set when this is one of a repeating event's dates. */
  series_id?: string | null;
  /** This event's own reminders, e.g. ["eve", "morning"]. */
  remind?: string[] | null;
  /** Birthdays with a birth year (meta.born): the age they turn that day. */
  turns?: number | null;
  /** Marked as a payment (added by withPayments): paid or not, and its own reminders a day. */
  payment?: {
    item: string;
    times: number | null;
    /** A linked calendar's event: every later one of this name is marked too. */
    all: boolean;
    paid_at: string | null;
    paid_by: string | null;
  };
}

/** The age a birthday's person turns on that date, from meta.born (a year). */
export function turnsOn(e: Pick<EventView, "kind" | "meta" | "starts_at">): number | null {
  const born = Number(e.meta?.born);
  if (e.kind !== "birthday" || !Number.isInteger(born)) return null;
  const age = Number(e.starts_at.slice(0, 4)) - born;
  return age >= 0 && age <= 130 ? age : null;
}

/** Same title (case, spacing and punctuation ignored) at the same start = same event. */
export function dedupeKey(title: string, startsAt: string): string {
  const norm = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const start = startsAt.length === 10 ? startsAt : startsAt.slice(0, 16); // minute precision
  return `${norm}|${start}`;
}

const RANK: Record<SourceKind, number> = { native: 0, google: 1, caldav: 2, ics: 3 };

function rank(row: EventRow): number {
  return row.is_write_target ? -1 : RANK[row.source_kind];
}

/**
 * Collapses duplicates. The copy from the best source wins (write target, then native,
 * Google, iCloud, ICS); an owner from any copy fills a gap.
 */
export function mergeEvents(rows: EventRow[], people: Map<string, Person>): EventView[] {
  const groups = new Map<string, EventRow[]>();
  for (const row of rows) {
    const key = dedupeKey(row.title, row.starts_at);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const out: EventView[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => rank(a) - rank(b));
    const best = group[0]!;
    const ownerId =
      best.owner_id ??
      best.source_person_id ??
      group.map((r) => r.owner_id ?? r.source_person_id).find((id) => id != null) ??
      null;
    const view: EventView = {
      id: best.id,
      title: best.title,
      starts_at: best.starts_at,
      ends_at: best.ends_at,
      all_day: best.all_day === 1,
      location: best.location ?? group.find((r) => r.location)?.location ?? null,
      kind: best.kind,
      notes: best.notes,
      captured_via: best.captured_via,
      meta: best.meta ? (JSON.parse(best.meta) as Record<string, unknown>) : null,
      owner_id: ownerId,
      owner: ownerId ? (people.get(ownerId) ?? null) : null,
      for_ids: [
        ...new Set([
          ...(ownerId ? [ownerId] : []),
          ...((best.also_for ? JSON.parse(best.also_for) : []) as string[]).filter((id) =>
            people.has(id),
          ),
        ]),
      ],
      source: best.source_kind,
      editable: best.source_kind === "native",
      series_id: best.series_id ?? null,
      remind: best.remind ? (JSON.parse(best.remind) as string[]) : null,
    };
    view.turns = turnsOn(view);
    const others = [...new Set(group.slice(1).map((r) => r.source_kind))].filter(
      (k) => k !== best.source_kind,
    );
    if (others.length) view.also_in = others;
    out.push(view);
  }
  return out.sort(compareEvents);
}

function compareEvents(a: EventView, b: EventView): number {
  if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
  return a.starts_at < b.starts_at
    ? -1
    : a.starts_at > b.starts_at
      ? 1
      : a.title.localeCompare(b.title);
}

/** Does an event show on a local day? Timed events show on every day they overlap. */
export function onDay(
  event: Pick<EventView, "starts_at" | "ends_at" | "all_day">,
  day: string,
  tz: string,
): boolean {
  if (event.all_day) {
    const start = event.starts_at.slice(0, 10);
    const end = event.ends_at ? event.ends_at.slice(0, 10) : addDays(start, 1); // DTEND is exclusive
    return start <= day && day < (end > start ? end : addDays(start, 1));
  }
  const dayStart = startOfDay(day, tz).getTime();
  const dayEnd = startOfDay(addDays(day, 1), tz).getTime();
  const start = Date.parse(event.starts_at);
  const end = event.ends_at ? Date.parse(event.ends_at) : start;
  if (start >= dayStart && start < dayEnd) return true;
  return start < dayStart && end > dayStart;
}

/**
 * The events on each of `days` days from `from`, in the same order: what onDay says for every
 * day, working out each event's times and each day's start once. A month is 42 days, and asking
 * onDay about every event on every day ran past what Cloudflare's free plan allows a request.
 */
export function byDay<E extends Pick<EventView, "starts_at" | "ends_at" | "all_day">>(
  events: E[],
  from: string,
  days: number,
  tz: string,
): E[][] {
  const dates = Array.from({ length: days + 1 }, (_, i) => addDays(from, i));
  const starts = dates.map((d) => startOfDay(d, tz).getTime());
  const out: E[][] = Array.from({ length: days }, () => []);
  for (const e of events) {
    if (e.all_day) {
      const start = e.starts_at.slice(0, 10);
      const end = e.ends_at ? e.ends_at.slice(0, 10) : start;
      for (let i = 0; i < days; i++)
        if (dates[i] === start || (start < dates[i]! && dates[i]! < end)) out[i]!.push(e);
      continue;
    }
    const start = Date.parse(e.starts_at);
    const end = e.ends_at ? Date.parse(e.ends_at) : start;
    for (let i = 0; i < days; i++)
      if (start < starts[i + 1]! && (start >= starts[i]! || end > starts[i]!)) out[i]!.push(e);
  }
  return out;
}

export async function loadPeople(ctx: Ctx): Promise<Map<string, Person>> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, display_name, colour, role FROM person WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .all<Person>();
  return new Map(results.map((p) => [p.id, p]));
}

/** Merged events overlapping local days [from, from + days). */
export async function eventsBetween(ctx: Ctx, from: string, days: number): Promise<EventView[]> {
  const to = addDays(from, days);
  // String bounds a day wider than needed on each side, so both date-only and instant values match.
  const lower = addDays(from, -1);
  const upper = addDays(to, 1) + "T23:59:59Z";
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${EVENT_COLUMNS}
       FROM event e LEFT JOIN calendar_source s ON s.id = e.source_id
      WHERE e.household_id = ? AND e.starts_at <= ? AND COALESCE(e.ends_at, e.starts_at) >= ?
      LIMIT 2000`,
  )
    .bind(ctx.householdId, upper, lower)
    .all<EventRow>();
  const merged = mergeEvents(results, await loadPeople(ctx));
  const fromStart = startOfDay(from, ctx.tz).getTime();
  const toStart = startOfDay(to, ctx.tz).getTime();
  return merged.filter((e) => {
    if (e.all_day) {
      const start = e.starts_at.slice(0, 10);
      const end = e.ends_at ? e.ends_at.slice(0, 10) : addDays(start, 1);
      return start < to && end > from;
    }
    const start = Date.parse(e.starts_at);
    const end = e.ends_at ? Date.parse(e.ends_at) : start;
    return start < toStart && (end > fromStart || start >= fromStart);
  });
}

// ---- Native event CRUD ----

interface EventInput {
  title: string;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  location: string | null;
  owner_id: string | null;
  kind: Kind;
  notes: string | null;
  captured_via: CapturedVia | null;
  meta: string | null;
  remind: string | null;
  also_for: string | null;
}

/** Kind-specific details: a small flat object of strings, numbers, booleans or string lists. */
function readMeta(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) bad("bad_meta", "Use a JSON object");
  const ok = Object.entries(value as Record<string, unknown>).every(
    ([k, v]) =>
      k.length <= 40 &&
      (["string", "number", "boolean"].includes(typeof v) ||
        (Array.isArray(v) && v.every((x) => typeof x === "string"))),
  );
  const text = JSON.stringify(value);
  if (!ok || text.length > 2000) bad("bad_meta", "Keep it small and flat");
  return text;
}

async function parseEventInput(
  ctx: Ctx,
  body: Record<string, unknown>,
  base?: EventInput,
): Promise<EventInput> {
  const allDay = body.all_day === undefined ? (base?.all_day ?? false) : body.all_day;
  if (typeof allDay !== "boolean") bad("bad_all_day");
  const title = body.title === undefined && base ? base.title : reqString(body, "title", 200);
  const check = (key: "starts_at" | "ends_at", value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (allDay) {
      if (!isDate(value)) bad("bad_" + key, "Use YYYY-MM-DD for all-day events");
      return value;
    }
    if (!isInstant(value)) bad("bad_" + key, "Use an ISO 8601 date-time with a timezone");
    return toUtcIso(value);
  };
  const startsAt = check(
    "starts_at",
    body.starts_at === undefined ? base?.starts_at : body.starts_at,
  );
  if (!startsAt) bad("missing_starts_at");
  const endsAt = check("ends_at", body.ends_at === undefined ? base?.ends_at : body.ends_at);
  if (endsAt && (allDay ? endsAt <= startsAt : Date.parse(endsAt) < Date.parse(startsAt))) {
    bad("bad_ends_at", "Must be after starts_at");
  }
  const ownerId =
    body.owner_id === undefined
      ? (base?.owner_id ?? ctx.personId)
      : (optString(body, "owner_id", 64) ?? null);
  await assertPerson(ctx.env, ctx.householdId, ownerId ?? undefined);
  let alsoFor = base?.also_for ?? null;
  if (body.also_for !== undefined) {
    const list = body.also_for ?? [];
    if (!Array.isArray(list) || list.length > 20 || !list.every((x) => typeof x === "string"))
      bad("bad_also_for", "A list of person ids");
    const ids = [...new Set(list as string[])].filter((id) => id !== ownerId);
    for (const id of ids) await assertPerson(ctx.env, ctx.householdId, id);
    alsoFor = ids.length ? JSON.stringify(ids) : null;
  }
  const location =
    body.location === undefined
      ? (base?.location ?? null)
      : (optString(body, "location", 200) ?? null);
  const kind = body.kind === undefined ? (base?.kind ?? "other") : oneOf(body.kind, KINDS, "kind");
  const notes =
    body.notes === undefined
      ? (base?.notes ?? null)
      : body.notes === null
        ? null
        : (optString(body, "notes", 2000) ?? null);
  const capturedVia =
    body.captured_via === undefined
      ? (base?.captured_via ?? null)
      : body.captured_via === null
        ? null
        : oneOf(body.captured_via, CAPTURED_VIA, "captured_via");
  const meta = body.meta === undefined ? (base?.meta ?? null) : readMeta(body.meta);
  // Birthdays remind the evening before and that morning unless told otherwise.
  const remind =
    body.remind === undefined
      ? (base?.remind ?? (kind === "birthday" ? JSON.stringify(["eve", "morning"]) : null))
      : readRemind(body.remind);
  return {
    title,
    starts_at: startsAt,
    ends_at: endsAt,
    all_day: allDay,
    location,
    owner_id: ownerId,
    kind,
    notes,
    captured_via: capturedVia,
    meta,
    remind,
    also_for: alsoFor,
  };
}

async function eventView(ctx: Ctx, id: string): Promise<EventView> {
  const row = await ctx.env.DB.prepare(
    `SELECT ${EVENT_COLUMNS}
       FROM event e LEFT JOIN calendar_source s ON s.id = e.source_id
      WHERE e.id = ? AND e.household_id = ?`,
  )
    .bind(id, ctx.householdId)
    .first<EventRow>();
  if (!row) throw new HttpError(404, "not_found");
  return mergeEvents([row], await loadPeople(ctx))[0]!;
}

export async function createEvent(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  // A birthday comes round every year.
  if (body.kind === "birthday" && body.repeat === undefined) body.repeat = "yearly";
  const repeat = readRepeat(body);
  const input = await parseEventInput(ctx, body);
  const id = newId();
  await ctx.env.DB.prepare(
    `INSERT INTO event (id, household_id, source_id, owner_id, title, location, starts_at, ends_at, all_day,
                        kind, kind_ext, notes, captured_via, meta, dedupe_key, updated_at, remind, also_for)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      ctx.householdId,
      input.owner_id,
      input.title,
      input.location,
      input.starts_at,
      input.ends_at,
      input.all_day ? 1 : 0,
      kindColumn(input.kind),
      kindExt(input.kind),
      input.notes,
      input.captured_via,
      input.meta,
      dedupeKey(input.title, input.starts_at),
      nowIso(),
      input.remind,
      input.also_for,
    )
    .run();
  if (repeat) await createSeries(ctx.env, ctx.householdId, id, input, repeat, ctx.tz);
  return json(await eventView(ctx, id), 201);
}

async function nativeOr403(
  ctx: Ctx,
  id: string,
): Promise<EventInput & { series_id: string | null }> {
  const row = await ctx.env.DB.prepare(
    `SELECT source_id, series_id, remind, title, starts_at, ends_at, all_day, location, owner_id, COALESCE(kind_ext, kind) AS kind, notes, captured_via, meta, also_for
       FROM event WHERE id = ? AND household_id = ?`,
  )
    .bind(id, ctx.householdId)
    .first<
      { source_id: string | null; series_id: string | null } & Omit<EventInput, "all_day"> & {
          all_day: number;
        }
    >();
  if (!row) throw new HttpError(404, "not_found");
  if (row.source_id)
    throw new HttpError(403, "read_only", "Synced events are changed in their own calendar");
  return { ...row, all_day: row.all_day === 1 };
}

export async function updateEvent(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const base = await nativeOr403(ctx, id);
  const body = await readJson(request);
  // Switching between all-day and timed needs both new times.
  if (body.all_day !== undefined && body.all_day !== base.all_day && body.starts_at === undefined)
    bad("missing_starts_at");
  const input = await parseEventInput(
    ctx,
    body,
    body.all_day !== undefined && body.all_day !== base.all_day ? { ...base, ends_at: null } : base,
  );
  await ctx.env.DB.prepare(
    `UPDATE event SET owner_id = ?, title = ?, location = ?, starts_at = ?, ends_at = ?, all_day = ?,
            kind = ?, kind_ext = ?, notes = ?, captured_via = ?, meta = ?, dedupe_key = ?, updated_at = ?, remind = ?, also_for = ?
      WHERE id = ? AND household_id = ?`,
  )
    .bind(
      input.owner_id,
      input.title,
      input.location,
      input.starts_at,
      input.ends_at,
      input.all_day ? 1 : 0,
      kindColumn(input.kind),
      kindExt(input.kind),
      input.notes,
      input.captured_via,
      input.meta,
      dedupeKey(input.title, input.starts_at),
      nowIso(),
      input.remind,
      input.also_for,
      id,
      ctx.householdId,
    )
    .run();
  // "This and later ones": the same change to the rest of the series, each on its own date.
  if (body.scope === "following" && base.series_id)
    await updateFollowing(ctx, base.series_id, id, base, input);
  return json(await eventView(ctx, id));
}

async function updateFollowing(
  ctx: Ctx,
  seriesId: string,
  editedId: string,
  before: EventInput,
  after: EventInput,
): Promise<void> {
  const db = ctx.env.DB;
  const t = templateOf(after as SeriesEventInput, ctx.tz);
  const { results } = await db
    .prepare(
      "SELECT id, starts_at, all_day FROM event WHERE series_id = ? AND household_id = ? AND starts_at > ? AND id != ?",
    )
    .bind(seriesId, ctx.householdId, before.starts_at, editedId)
    .all<{ id: string; starts_at: string; all_day: number }>();
  const series = await db
    .prepare("SELECT rrule, template, generated_to FROM event_series WHERE id = ?")
    .bind(seriesId)
    .first<{ rrule: string; template: string; generated_to: string }>();
  // Moved to another day (Saturday to Thursday): every later date moves by the same days,
  // and so does the series' anchor, so dates added later fall on the new day too.
  const from = startDate(before, ctx.tz);
  const to = startDate(after, ctx.tz);
  const shift = Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
  const oldAnchor = series ? (JSON.parse(series.template) as { anchor: string }).anchor : null;
  // Months aren't all as long: a monthly one moved to the 31st is on the 31st, or the last day, of
  // each month. Only a date someone had moved by itself still moves by days.
  const upTo = series?.generated_to.slice(0, 10) ?? "";
  const planned =
    series?.rrule === "FREQ=MONTHLY" && oldAnchor && shift
      ? datesBetween(series.rrule, oldAnchor, "", upTo)
      : [];
  const monthly = planned.includes(from);
  const month = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const move = (d: string) =>
    monthly && planned.includes(d)
      ? addMonths(to, month(d) - month(from), Number(to.slice(8, 10)))
      : addDays(d, shift);
  const anchor = monthly ? to : oldAnchor && shift ? addDays(oldAnchor, shift) : oldAnchor;
  await db.batch([
    ...results.map((r) => {
      const day = move(startDate({ all_day: r.all_day === 1, starts_at: r.starts_at }, ctx.tz));
      const times = timesOn(t, day, ctx.tz);
      return db
        .prepare(
          `UPDATE event SET owner_id = ?, title = ?, location = ?, kind = ?, kind_ext = ?, notes = ?, all_day = ?,
                  starts_at = ?, ends_at = ?, dedupe_key = ?, updated_at = ?, remind = ?, meta = ?, also_for = ? WHERE id = ?`,
        )
        .bind(
          t.owner_id,
          t.title,
          t.location,
          kindColumn(t.kind),
          kindExt(t.kind),
          t.notes,
          t.all_day ? 1 : 0,
          times.starts_at,
          times.ends_at,
          dedupeKey(t.title, times.starts_at),
          nowIso(),
          after.remind,
          after.meta,
          after.also_for,
          r.id,
        );
    }),
    db
      .prepare("UPDATE event_series SET template = ?, generated_to = ? WHERE id = ?")
      .bind(
        JSON.stringify({ ...t, anchor }),
        series && shift ? move(monthly ? planned.at(-1)! : upTo) : (series?.generated_to ?? null),
        seriesId,
      ),
  ]);
}

/**
 * DELETE /api/v0/events/{id}. For a repeating event:
 *  ?scope=following            this date and every later one (the series ends)
 *  ?scope=until&until=DATE     this date up to DATE, e.g. the school holidays
 * Without a scope only this one date goes.
 */
export async function deleteEvent(id: string, ctx: Ctx, request?: Request): Promise<Response> {
  const row = await nativeOr403(ctx, id);
  const q = request ? new URL(request.url).searchParams : new URLSearchParams();
  const scope = q.get("scope") ?? "one";
  const db = ctx.env.DB;
  if (scope === "one" || !row.series_id) {
    await db
      .prepare("DELETE FROM event WHERE id = ? AND household_id = ?")
      .bind(id, ctx.householdId)
      .run();
  } else if (scope === "following") {
    const end = addDays(startDate(row, ctx.tz), -1);
    await db.batch([
      db
        .prepare("DELETE FROM event WHERE series_id = ? AND household_id = ? AND starts_at >= ?")
        .bind(row.series_id, ctx.householdId, row.starts_at),
      db
        .prepare("UPDATE event_series SET until = ?, generated_to = ? WHERE id = ?")
        .bind(end, end, row.series_id),
    ]);
  } else if (scope === "until") {
    const until = q.get("until");
    if (!isDate(until)) bad("bad_until", "Use YYYY-MM-DD");
    const bound = row.all_day
      ? addDays(until, 1)
      : startOfDay(addDays(until, 1), ctx.tz).toISOString();
    await db
      .prepare(
        "DELETE FROM event WHERE series_id = ? AND household_id = ? AND starts_at >= ? AND starts_at < ?",
      )
      .bind(row.series_id, ctx.householdId, row.starts_at, bound)
      .run();
  } else bad("bad_scope", "one, following or until");
  return new Response(null, { status: 204 });
}

export function today(ctx: Ctx): string {
  return localDate(new Date(), ctx.tz);
}
