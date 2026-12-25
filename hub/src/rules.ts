// Rules v0 (issue #18): event reminders and a daily summary, sent as Web Push.
// The cron runs every minute; notification_log makes each reminder go out at most once.
import { dinnerFor, speech } from "./agenda";
import { runEventAlerts, runThankYous } from "./remind";
import { runPayments } from "./payments";
import { runCriticalChores } from "./critical";
import { mealsBetween } from "./meals";
import { openChores } from "./chores";
import type { Env } from "./env";
import { cleanLeads, comingUp, DEFAULT_LEADS, MAX_LEAD } from "./comingup";
import { eventsBetween, KINDS, loadPeople, onDay, type EventView, type Kind } from "./events";
import type { Ctx } from "./household";
import { bad, HttpError, json, newId, readJson } from "./http";
import { notifyPerson, type Notice } from "./notify";
import { addDays, clock, localDate, shortDay, zonedToUtc } from "./time";

export const RULES_CRON = "* * * * *";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
type Day = (typeof DAYS)[number];
const REMINDER_MINUTES = [5, 10, 15, 30, 60, 120] as const;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A cron tick can be late or skipped; anything due within this window still goes out. */
const CATCH_UP_MS = 5 * 60_000;

/** Lead times, each list up to 6 values: 0–90 days, 0–72 hours, 0–1440 minutes. */
export interface Nudge {
  days: number[];
  hours: number[];
  minutes: number[];
}
const NUDGE_LIMITS = { days: 90, hours: 72, minutes: 1440 } as const;

/** Every lead in minutes, largest first, without repeats. */
export function nudgeMinutes(n: Nudge): number[] {
  return [
    ...new Set([...n.days.map((d) => d * 1440), ...n.hours.map((h) => h * 60), ...n.minutes]),
  ].sort((a, b) => b - a);
}

function readNudge(value: unknown): Nudge {
  const msg = "Lists of whole numbers: days 0–90, hours 0–72, minutes 0–1440, up to 6 each";
  if (!value || typeof value !== "object" || Array.isArray(value)) bad("bad_nudges", msg);
  const out = { days: [], hours: [], minutes: [] } as Nudge;
  for (const unit of ["days", "hours", "minutes"] as const) {
    const list = (value as Record<string, unknown>)[unit] ?? [];
    if (
      !Array.isArray(list) ||
      list.length > 6 ||
      !list.every((n) => Number.isInteger(n) && n >= 0 && n <= NUDGE_LIMITS[unit])
    )
      bad("bad_nudges", msg);
    out[unit] = [...new Set(list as number[])].sort((a, b) => b - a);
  }
  return out;
}
const LOG_DAYS = 14;

export type Trigger =
  | { when: "event.before"; minutes: number }
  | { when: "daily"; time: string; days: Day[] }
  // M4: the evening before a bin collection (#64)
  | { when: "bins.evening"; time: string }
  // The evening before a packed-lunch day from a school menu.
  | { when: "packed.evening"; time: string }
  // M4: renewals this many days ahead (#63)
  | { when: "renewal"; time: string; days_before: number[] }
  // M4: prep and car park items due today, to whoever they are for (#62)
  | { when: "prep.due"; time: string }
  // M4: the last imported bin or festival date is this close (#67)
  | { when: "calendar.ending"; time: string; weeks: number }
  // M4: what's coming up next week, and how far ahead each kind shows (#60, #61)
  | {
      when: "lookahead";
      time: string;
      days: Day[];
      lead_days: Record<Kind, number>;
      /** Per kind: push a "coming up" nudge this long before, at each value. */
      nudges?: Partial<Record<Kind, Nudge>>;
    }
  // School pick-up on school days: weekdays inside the imported term dates that aren't closed.
  // time is the usual pick-up; early-finish days use that event's own time.
  | { when: "school.pickup"; time: string; minutes: number };

type TimedTrigger = Exclude<Trigger, { when: "event.before" }>;

/** "owner": the event's person (adults instead, when it has none or is a child's). */
export interface Action {
  to: "owner" | "household";
  via: ["push"];
}

export interface Rule {
  id: string;
  household_id: string;
  name: string;
  trigger: Trigger;
  action: Action;
  enabled: boolean;
}

const DEFAULTS: { name: string; trigger: Trigger; action: Action; enabled?: false }[] = [
  {
    name: "Event reminder",
    trigger: { when: "event.before", minutes: 30 },
    action: { to: "owner", via: ["push"] },
  },
  {
    name: "Morning summary",
    trigger: { when: "daily", time: "07:30", days: ["mon", "tue", "wed", "thu", "fri"] },
    action: { to: "household", via: ["push"] },
  },
  {
    name: "Bins out tonight",
    trigger: { when: "bins.evening", time: "19:00" },
    action: { to: "household", via: ["push"] },
  },
  {
    name: "Packed lunch tomorrow",
    trigger: { when: "packed.evening", time: "19:00" },
    action: { to: "household", via: ["push"] },
  },
  {
    name: "Renewals coming up",
    trigger: { when: "renewal", time: "08:00", days_before: [60, 30, 7] },
    action: { to: "household", via: ["push"] },
  },
  {
    name: "Due today",
    trigger: { when: "prep.due", time: "07:30" },
    action: { to: "owner", via: ["push"] },
  },
  {
    name: "Load next year's calendars",
    trigger: { when: "calendar.ending", time: "09:00", weeks: 6 },
    action: { to: "household", via: ["push"] },
  },
  {
    name: "School pick-up",
    trigger: { when: "school.pickup", time: "15:15", minutes: 30 },
    action: { to: "household", via: ["push"] },
    enabled: false,
  },
  {
    name: "Week ahead",
    trigger: { when: "lookahead", time: "18:00", days: ["fri"], lead_days: { ...DEFAULT_LEADS } },
    action: { to: "household", via: ["push"] },
  },
];

/** Gives a household any default rule it doesn't have yet, so new kinds reach old households. */
export async function ensureDefaultRules(env: Env, householdId: string): Promise<void> {
  const { results } = await env.DB.prepare("SELECT trigger_json FROM rule WHERE household_id = ?")
    .bind(householdId)
    .all<{ trigger_json: string }>();
  const have = new Set(results.map((r) => (JSON.parse(r.trigger_json) as Trigger).when));
  const missing = DEFAULTS.filter((r) => !have.has(r.trigger.when));
  if (!missing.length) return;
  await env.DB.batch(
    missing.map((r) =>
      env.DB.prepare(
        "INSERT INTO rule (id, household_id, name, trigger_json, action_json, enabled) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(
        newId(),
        householdId,
        r.name,
        JSON.stringify(r.trigger),
        JSON.stringify(r.action),
        r.enabled === false ? 0 : 1,
      ),
    ),
  );
}

interface RuleRow {
  id: string;
  household_id: string;
  name: string;
  trigger_json: string;
  action_json: string;
  enabled: number;
}

function toRule(row: RuleRow): Rule {
  return {
    id: row.id,
    household_id: row.household_id,
    name: row.name,
    trigger: JSON.parse(row.trigger_json) as Trigger,
    action: JSON.parse(row.action_json) as Action,
    enabled: row.enabled === 1,
  };
}

const view = ({ household_id: _h, ...rule }: Rule) => rule;

/** GET /api/v0/rules */
export async function listRules(ctx: Ctx): Promise<Response> {
  await ensureDefaultRules(ctx.env, ctx.householdId);
  const { results } = await ctx.env.DB.prepare(
    "SELECT * FROM rule WHERE household_id = ? ORDER BY rowid",
  )
    .bind(ctx.householdId)
    .all<RuleRow>();
  return json(results.map((r) => view(toRule(r))));
}

/** PATCH /api/v0/rules/{id}: turn on/off, change minutes before, or time and days. */
export async function updateRule(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const row = await ctx.env.DB.prepare("SELECT * FROM rule WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .first<RuleRow>();
  if (!row) throw new HttpError(404, "not_found");
  const rule = toRule(row);
  const body = await readJson(request);

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") bad("bad_enabled");
    rule.enabled = body.enabled;
  }
  if (rule.trigger.when === "event.before") {
    if (body.minutes !== undefined) {
      if (!(REMINDER_MINUTES as readonly unknown[]).includes(body.minutes))
        bad("bad_minutes", `One of ${REMINDER_MINUTES.join(", ")}`);
      rule.trigger.minutes = body.minutes as number;
    }
  } else {
    if (body.time !== undefined) {
      if (typeof body.time !== "string" || !TIME_RE.test(body.time)) bad("bad_time", "Use HH:MM");
      rule.trigger.time = body.time;
    }
    if (rule.trigger.when === "school.pickup" && body.minutes !== undefined) {
      if (![0, 15, 30, 60].includes(body.minutes as number))
        bad("bad_minutes", "One of 0, 15, 30, 60");
      rule.trigger.minutes = body.minutes as number;
    }
    if (rule.trigger.when === "lookahead" && body.lead_days !== undefined) {
      if (!body.lead_days || typeof body.lead_days !== "object" || Array.isArray(body.lead_days))
        bad("bad_lead_days", `Days ahead for each kind, 0 to ${MAX_LEAD}`);
      for (const [kind, n] of Object.entries(body.lead_days as Record<string, unknown>))
        if (
          !(KINDS as readonly string[]).includes(kind) ||
          !Number.isInteger(n) ||
          (n as number) < 0 ||
          (n as number) > MAX_LEAD
        )
          bad("bad_lead_days", `Days ahead for each kind, 0 to ${MAX_LEAD}`);
      rule.trigger.lead_days = cleanLeads({
        ...rule.trigger.lead_days,
        ...(body.lead_days as object),
      });
    }
    if (rule.trigger.when === "lookahead" && body.nudges !== undefined) {
      if (!body.nudges || typeof body.nudges !== "object" || Array.isArray(body.nudges))
        bad("bad_nudges");
      const nudges = { ...(rule.trigger.nudges ?? {}) };
      const leads = { ...rule.trigger.lead_days };
      for (const [kind, value] of Object.entries(body.nudges as Record<string, unknown>)) {
        if (!(KINDS as readonly string[]).includes(kind)) bad("bad_nudges", `Unknown kind ${kind}`);
        const n = readNudge(value);
        nudges[kind as Kind] = n;
        // It shows in Coming up from the largest lead.
        leads[kind as Kind] = Math.min(MAX_LEAD, Math.ceil((nudgeMinutes(n)[0] ?? 0) / 1440));
      }
      rule.trigger.nudges = nudges;
      rule.trigger.lead_days = cleanLeads(leads);
    }
    if (
      body.days !== undefined &&
      (rule.trigger.when === "daily" || rule.trigger.when === "lookahead")
    ) {
      const days = body.days;
      if (
        !Array.isArray(days) ||
        days.length === 0 ||
        !days.every((d) => (DAYS as readonly unknown[]).includes(d))
      )
        bad("bad_days", `Some of ${DAYS.join(", ")}`);
      rule.trigger.days = DAYS.filter((d) => (days as unknown[]).includes(d));
    }
  }
  await ctx.env.DB.prepare(
    "UPDATE rule SET trigger_json = ?, enabled = ? WHERE id = ? AND household_id = ?",
  )
    .bind(JSON.stringify(rule.trigger), rule.enabled ? 1 : 0, id, ctx.householdId)
    .run();
  return json(view(rule));
}

// ---------- Running the rules ----------

interface Household {
  id: string;
  timezone: string;
}

/** Claims one send. False if it already went out (or another run claimed it first). */
async function claim(env: Env, ruleId: string, key: string): Promise<boolean> {
  const result = await env.DB.prepare(
    `INSERT INTO notification_log (id, rule_id, target_key)
     SELECT ?, ?, ? WHERE NOT EXISTS
       (SELECT 1 FROM notification_log WHERE rule_id = ? AND target_key = ?)`,
  )
    .bind(newId(), ruleId, key, ruleId, key)
    .run();
  return result.meta.changes === 1;
}

async function adults(env: Env, householdId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM person WHERE household_id = ? AND role = 'adult'",
  )
    .bind(householdId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

async function everyone(env: Env, householdId: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT id FROM person WHERE household_id = ?")
    .bind(householdId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

async function send(
  env: Env,
  rule: Rule,
  key: string,
  people: string[],
  notice: Notice,
): Promise<number> {
  let sent = 0;
  for (const person of people) {
    if (!(await claim(env, rule.id, `${key}|${person}`))) continue;
    sent += (await notifyPerson(env, rule.household_id, person, notice)).sent;
  }
  return sent;
}

function reminderNotice(e: EventView, minutes: number, tz: string): Notice {
  const lead =
    minutes >= 60 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} min`;
  return {
    title: `${e.title} in ${lead}`,
    body: [clock(e.starts_at, tz), e.owner?.display_name, e.location].filter(Boolean).join(" · "),
    url: "/#today",
    tag: `event-${e.id}`,
  };
}

async function runEventReminders(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "event.before") return 0;
  const minutes = rule.trigger.minutes;
  const today = localDate(new Date(now), hh.timezone);
  // Covers events starting up to the reminder lead plus a day boundary.
  const events = await eventsBetween(ctx, today, 2 + Math.ceil(minutes / 1440));
  let sent = 0;
  for (const e of events) {
    if (e.all_day) continue;
    const due = Date.parse(e.starts_at) - minutes * 60_000;
    if (due > now || due <= now - CATCH_UP_MS) continue;
    const grown = await adults(env, hh.id);
    const mine = e.for_ids.filter((id) => grown.includes(id));
    const people = rule.action.to === "owner" && mine.length ? mine : grown;
    sent += await send(
      env,
      rule,
      `event:${e.id}:${e.starts_at}`,
      people,
      reminderNotice(e, minutes, hh.timezone),
    );
  }
  return sent;
}

/** Local wall-clock parts of an instant in tz. */
function localParts(now: number, tz: string): { date: string; day: Day; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: localDate(new Date(now), tz),
    day: get("weekday").toLowerCase().slice(0, 3) as Day,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

async function runDaily(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "daily") return 0;
  const local = localParts(now, hh.timezone);
  if (!rule.trigger.days.includes(local.day)) return 0;
  const [h, m] = rule.trigger.time.split(":").map(Number) as [number, number];
  const late = local.minutes - (h * 60 + m);
  if (late < 0 || late * 60_000 >= CATCH_UP_MS) return 0;

  const events = (await eventsBetween(ctx, local.date, 1)).filter(
    (e) => onDay(e, local.date, hh.timezone) && e.kind !== "lunch",
  );
  const chores = (await openChores(ctx, local.date)).filter(
    (c) => !c.due_on || c.due_on <= local.date,
  );
  const dinner = await dinnerFor(ctx, await mealsBetween(ctx, local.date, 1));
  const notice: Notice = {
    title: `Good morning · ${shortDay(local.date)}`,
    body: speech("morning", events, chores, hh.timezone, dinner),
    url: "/#today",
    tag: "morning",
  };
  return send(env, rule, `daily:${local.date}`, await everyone(env, hh.id), notice);
}

/** True in the few minutes after a timed rule's local time (cron ticks can be late). */
function isTime(trigger: TimedTrigger, local: { minutes: number }): boolean {
  const [h, m] = trigger.time.split(":").map(Number) as [number, number];
  const late = local.minutes - (h * 60 + m);
  return late >= 0 && late * 60_000 < CATCH_UP_MS;
}

const daysUntil = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const eventDate = (e: EventView, tz: string) =>
  e.all_day ? e.starts_at.slice(0, 10) : localDate(new Date(e.starts_at), tz);

/** #64: "Bins out tonight: Food (brown), Paper & card (green)" the evening before. */
async function runBinsEvening(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "bins.evening") return 0;
  const local = localParts(now, hh.timezone);
  if (!isTime(rule.trigger, local)) return 0;
  const tomorrow = addDays(local.date, 1);
  const bins = (await eventsBetween(ctx, tomorrow, 1)).filter(
    (e) => e.kind === "bin" && eventDate(e, hh.timezone) === tomorrow,
  );
  if (!bins.length) return 0;
  const what = bins.map((e) => e.title.replace(/^bins?:\s*/i, "")).join("; ");
  const notice: Notice = {
    title: "Bins out tonight",
    body: [what, bins.find((e) => e.notes)?.notes].filter(Boolean).join(". "),
    url: "/#week",
    tag: `bins-${tomorrow}`,
  };
  return send(env, rule, `bins:${tomorrow}`, await everyone(env, hh.id), notice);
}

/** "Packed lunch tomorrow for Maya", the evening before, to the adults (and the Echo). */
async function runPackedEvening(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "packed.evening") return 0;
  const local = localParts(now, hh.timezone);
  if (!isTime(rule.trigger, local)) return 0;
  const tomorrow = addDays(local.date, 1);
  const packed = (await eventsBetween(ctx, tomorrow, 1)).filter(
    (e) => e.kind === "packed" && eventDate(e, hh.timezone) === tomorrow,
  );
  if (!packed.length) return 0;
  const people = await loadPeople(ctx);
  const names = [...new Set(packed.flatMap((e) => e.for_ids))]
    .map((id) => people.get(id)?.display_name)
    .filter((n): n is string => Boolean(n));
  const notice: Notice = {
    title: names.length ? `Packed lunch tomorrow for ${listNames(names)}` : "Packed lunch tomorrow",
    body: packed.find((e) => e.notes)?.notes ?? "Pack it tonight.",
    url: "/#week",
    tag: `packed-${tomorrow}`,
  };
  return send(env, rule, `packed:${tomorrow}`, await adults(env, hh.id), notice);
}

const listNames = (n: string[]) =>
  n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;

/** #63: "Car insurance renewal in 30 days" with who it's with and last year's price. */
async function runRenewals(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "renewal") return 0;
  const local = localParts(now, hh.timezone);
  if (!isTime(rule.trigger, local)) return 0;
  const leads = rule.trigger.days_before;
  const renewals = (await eventsBetween(ctx, local.date, Math.max(...leads) + 1)).filter(
    (e) => e.kind === "renewal",
  );
  let sent = 0;
  for (const e of renewals) {
    const date = eventDate(e, hh.timezone);
    const left = daysUntil(local.date, date);
    if (!leads.includes(left)) continue;
    const notice: Notice = {
      title: `${e.title} in ${left} days`,
      body: [shortDay(date), e.notes].filter(Boolean).join(" · "),
      url: "/#week",
      tag: `renewal-${e.id}`,
    };
    sent += await send(
      env,
      rule,
      `renewal:${e.id}:${date}:${left}`,
      await adults(env, hh.id),
      notice,
    );
  }
  return sent;
}

/** #62: prep and car park items due today, each to whoever it is for. Private ones only to their owner. */
async function runPrepDue(env: Env, rule: Rule, hh: Household, now: number) {
  if (rule.trigger.when !== "prep.due") return 0;
  const local = localParts(now, hh.timezone);
  if (!isTime(rule.trigger, local)) return 0;
  const { results } = await env.DB.prepare(
    `SELECT title, visibility, created_by, assignee_id FROM chore
      WHERE household_id = ? AND done_at IS NULL AND due_on = ? AND recurrence IS NULL
        AND list != 'shopping'`,
  )
    .bind(hh.id, local.date)
    .all<{
      title: string;
      visibility: string;
      created_by: string | null;
      assignee_id: string | null;
    }>();
  const byPerson = new Map<string, { title: string; mine: boolean }[]>();
  const grown = await adults(env, hh.id);
  for (const c of results) {
    const people =
      c.visibility === "private"
        ? c.created_by
          ? [c.created_by]
          : []
        : c.assignee_id
          ? [c.assignee_id]
          : c.created_by
            ? [c.created_by]
            : grown;
    for (const p of people)
      byPerson.set(p, [
        ...(byPerson.get(p) ?? []),
        { title: c.title, mine: c.visibility === "private" },
      ]);
  }
  let sent = 0;
  const words = (titles: string[]) => ({
    title: titles.length === 1 ? "Due today" : `${titles.length} things due today`,
    body: titles.join(", "),
  });
  for (const [person, items] of byPerson) {
    // Private to-dos reach their own person's phone; the Echos only hear the family's.
    const shared = items.filter((i) => !i.mine).map((i) => i.title);
    sent += await send(env, rule, `prep:${local.date}`, [person], {
      ...words(items.map((i) => i.title)),
      voice: shared.length ? words(shared) : null,
      url: "/#chores",
      tag: `prep-${local.date}`,
    });
  }
  return sent;
}

const CALENDAR_NAMES: Record<string, string> = {
  bin: "bin calendar",
  observance: "festival calendar",
};

/** #67: the last imported bin or festival date is close, so it's time to load next year's. */
async function runCalendarEnding(env: Env, rule: Rule, hh: Household, now: number) {
  if (rule.trigger.when !== "calendar.ending") return 0;
  const local = localParts(now, hh.timezone);
  if (!isTime(rule.trigger, local)) return 0;
  const { results } = await env.DB.prepare(
    `SELECT kind, MAX(substr(starts_at, 1, 10)) AS last FROM event
      WHERE household_id = ? AND source_id IS NULL AND kind IN ('bin', 'observance')
      GROUP BY kind`,
  )
    .bind(hh.id)
    .all<{ kind: string; last: string }>();
  let sent = 0;
  for (const { kind, last } of results) {
    const left = daysUntil(local.date, last);
    if (left < 0 || left > rule.trigger.weeks * 7) continue;
    const name = CALENDAR_NAMES[kind]!;
    // Keyed by the last date, so it goes once per calendar, not every morning.
    sent += await send(env, rule, `ending:${kind}:${last}`, await adults(env, hh.id), {
      title: `Time to load next year's ${name}`,
      body: `The last date you have is ${shortDay(last)}. Capture the new one to keep it going.`,
      url: "/?capture",
      tag: `ending-${kind}`,
    });
  }
  return sent;
}

/** "In 2 days", "in 3 hours", "in 30 min". */
function inWords(minutes: number): string {
  if (minutes === 0) return "now";
  if (minutes % 1440 === 0) return minutes === 1440 ? "tomorrow" : `in ${minutes / 1440} days`;
  if (minutes % 60 === 0) return `in ${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `in ${minutes} min`;
}

/**
 * Coming-up nudges: for each kind with lead times set, a push to the people each event is for
 * (the adults when they're children or it's for nobody) at every lead. All-day events count
 * from 9 am. They belong to the Coming up rule, so turning that rule off stops them too.
 */
export async function runComingUpNudges(
  env: Env,
  rule: Rule,
  hh: Household,
  ctx: Ctx,
  now: number,
) {
  if (rule.trigger.when !== "lookahead" || !rule.trigger.nudges) return 0;
  const nudges = rule.trigger.nudges;
  const kinds = Object.keys(nudges).filter((k) => nudgeMinutes(nudges[k as Kind]!).length);
  if (!kinds.length) return 0;
  const longest = Math.max(...kinds.map((k) => nudgeMinutes(nudges[k as Kind]!)[0]!));
  const today = localDate(new Date(now), hh.timezone);
  const events = (await eventsBetween(ctx, today, Math.ceil(longest / 1440) + 2)).filter((e) =>
    kinds.includes(e.kind),
  );
  if (!events.length) return 0;
  const grownUps = await adults(env, hh.id);
  const { results: kids } = await env.DB.prepare(
    "SELECT id FROM person WHERE household_id = ? AND role = 'child'",
  )
    .bind(hh.id)
    .all<{ id: string }>();
  const children = new Set(kids.map((k) => k.id));
  let sent = 0;
  for (const e of events) {
    const start = e.all_day
      ? zonedToUtc(
          +e.starts_at.slice(0, 4),
          +e.starts_at.slice(5, 7),
          +e.starts_at.slice(8, 10),
          9,
          0,
          0,
          hh.timezone,
        ).getTime()
      : Date.parse(e.starts_at);
    for (const m of nudgeMinutes(nudges[e.kind]!)) {
      const due = start - m * 60_000;
      if (due > now || due <= now - CATCH_UP_MS) continue;
      const own = e.for_ids.filter((id) => !children.has(id));
      const to = e.kind === "birthday" || !own.length ? grownUps : own;
      sent += await send(env, rule, `nudge:${e.id}:${e.starts_at}:${m}`, to, {
        title: `${e.title} ${inWords(m)}`,
        body: [
          e.all_day
            ? shortDay(e.starts_at.slice(0, 10))
            : `${shortDay(localDate(e.starts_at, hh.timezone))} ${clock(e.starts_at, hh.timezone)}`,
          e.location,
        ]
          .filter(Boolean)
          .join(" · "),
        url: "/#today",
        tag: `nudge:${e.id}`,
      });
    }
  }
  return sent;
}

/** #60: Friday evening, what's coming up over the next week, with prep still to do. */
async function runLookahead(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "lookahead") return 0;
  const local = localParts(now, hh.timezone);
  if (!rule.trigger.days.includes(local.day) || !isTime(rule.trigger, local)) return 0;
  // Through the end of next weekend.
  const items = (await comingUp(ctx, local.date, cleanLeads(rule.trigger.lead_days))).filter(
    (i) => i.days <= 9,
  );
  if (!items.length) return 0;
  const line = (i: (typeof items)[number]) => {
    const left = i.prep.total - i.prep.done;
    return `${shortDay(i.date)} ${i.event.title}${left ? ` (${left} to do)` : ""}`;
  };
  return send(env, rule, `lookahead:${local.date}`, await everyone(env, hh.id), {
    title: items.length === 1 ? "Coming up next week" : `${items.length} things coming up`,
    body: items.slice(0, 5).map(line).join(" · ") + (items.length > 5 ? " …" : ""),
    url: "/#today",
    tag: "lookahead",
  });
}

/**
 * School pick-up, on school days only: a weekday between the first and last imported term
 * dates, with no closure that day. An early finish that day moves the pick-up to its time.
 */
async function runSchoolPickup(env: Env, rule: Rule, hh: Household, ctx: Ctx, now: number) {
  if (rule.trigger.when !== "school.pickup") return 0;
  const local = localParts(now, hh.timezone);
  if (local.day === "sat" || local.day === "sun") return 0;
  const span = await env.DB.prepare(
    `SELECT MIN(json_extract(meta, '$.term_from')) AS first, MAX(json_extract(meta, '$.term_to')) AS last
       FROM event WHERE household_id = ? AND kind = 'school' AND json_extract(meta, '$.term') = 1`,
  )
    .bind(hh.id)
    .first<{ first: string | null; last: string | null }>();
  if (!span?.first || local.date < span.first || local.date > span.last!) return 0;
  const today = (await eventsBetween(ctx, local.date, 1)).filter(
    (e) => e.kind === "school" && e.meta?.term,
  );
  if (today.some((e) => e.meta?.closed && onDay(e, local.date, hh.timezone))) return 0;
  // Early finishes are all-day notes with their time (meta.early_time), so no event reminder doubles up.
  const early = today.find((e) => e.meta?.early && onDay(e, local.date, hh.timezone));
  const time =
    early && typeof early.meta?.early_time === "string" ? early.meta.early_time : rule.trigger.time;
  const [h, m] = time.split(":").map(Number) as [number, number];
  const late = local.minutes - (h * 60 + m - rule.trigger.minutes);
  if (late < 0 || late * 60_000 >= CATCH_UP_MS) return 0;
  const at = new Date(`2000-01-01T${time}:00Z`).toLocaleTimeString("en-GB", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  });
  return send(env, rule, `pickup:${local.date}`, await adults(env, hh.id), {
    title: early ? `Early finish: pick-up at ${at}` : `School pick-up at ${at}`,
    body: rule.trigger.minutes ? `In ${rule.trigger.minutes} minutes.` : "Now.",
    url: "/#today",
    tag: `pickup-${local.date}`,
  });
}

/** Runs every enabled rule for every household. Returns the number of notifications sent. */
export async function runRules(env: Env, now = Date.now()): Promise<number> {
  const { results: households } = await env.DB.prepare(
    "SELECT id, timezone FROM household",
  ).all<Household>();
  let sent = 0;
  for (const hh of households) {
    await ensureDefaultRules(env, hh.id);
    const { results } = await env.DB.prepare(
      "SELECT * FROM rule WHERE household_id = ? AND enabled = 1",
    )
      .bind(hh.id)
      .all<RuleRow>();
    // Rules read the calendar as the household, not as any one device.
    const ctx: Ctx = { env, householdId: hh.id, deviceId: "", personId: null, tz: hh.timezone };
    // Each on its own, so one that fails never holds back the others.
    for (const job of [runEventAlerts, runPayments, runThankYous, runCriticalChores] as const)
      try {
        const n = await job(env, ctx, now);
        if (job !== runCriticalChores) sent += n;
      } catch (err) {
        console.error(`${job.name} failed`, hh.id, err);
      }
    for (const rule of results.map(toRule)) {
      try {
        sent += await runEventReminders(env, rule, hh, ctx, now);
        sent += await runDaily(env, rule, hh, ctx, now);
        sent += await runBinsEvening(env, rule, hh, ctx, now);
        sent += await runPackedEvening(env, rule, hh, ctx, now);
        sent += await runRenewals(env, rule, hh, ctx, now);
        sent += await runPrepDue(env, rule, hh, now);
        sent += await runCalendarEnding(env, rule, hh, now);
        sent += await runLookahead(env, rule, hh, ctx, now);
        sent += await runComingUpNudges(env, rule, hh, ctx, now);
        sent += await runSchoolPickup(env, rule, hh, ctx, now);
      } catch (err) {
        console.error("rule failed", rule.id, err);
      }
    }
  }
  const cutoff = new Date(now - LOG_DAYS * 86_400_000).toISOString();
  // "Load next year's calendar" is kept for its whole six-week window, so it goes only once.
  await env.DB.prepare(
    "DELETE FROM notification_log WHERE sent_at < ? AND target_key NOT LIKE 'ending:%'",
  )
    .bind(cutoff)
    .run();
  return sent;
}
