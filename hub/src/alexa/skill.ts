// The Alexa skill's endpoint on the hub (M8, #24, #25, #84-#88). The skill console points
// at https://<hub>/alexa/<speaker token>; the token is a device of kind 'speaker', made
// from Family > Add Alexa, so the household link is a normal, revocable device.
import { parseCapture, type Draft } from "../capture";
import { completeChore, createChore } from "../chores";
import { readSettings, spentThisMonth } from "../money/model";
import type { Env } from "../env";
import {
  createEvent,
  eventsBetween,
  loadPeople,
  onDay,
  updateEvent,
  type EventView,
} from "../events";
import { addGift, addIdea } from "../gifts";
import { markRunningLow } from "../shopping";
import { missed } from "../voice";
import { authenticate, type Ctx } from "../household";
import { json } from "../http";
import { addDays, clock, localDate, zonedToUtc } from "../time";
import { AlexaVerifyError, verifyAlexa } from "./verify";

interface Slot {
  value?: string;
  /** Custom slot types: the matched value's id. */
  resolutions?: {
    resolutionsPerAuthority?: { values?: { value?: { id?: string } }[] }[];
  };
}
interface AlexaRequest {
  session?: { attributes?: Attrs; application?: { applicationId?: string } };
  context?: {
    System?: {
      application?: { applicationId?: string };
      user?: { userId?: string; permissions?: { consentToken?: string } };
    };
  };
  request: {
    type: string;
    timestamp?: string;
    intent?: { name: string; slots?: Record<string, Slot> };
  };
}
/** What the conversation is waiting for: a yes/no, or a prep item. */
type Attrs = {
  pending?:
    | { kind: "event"; body: Record<string, unknown>; said: string }
    | { kind: "prep"; eventId: string; date: string; title: string }
    | { kind: "observance"; date: string; name: string }
    | { kind: "remind"; eventId: string };
};

const say = (text: string, opts: { end?: boolean; attrs?: Attrs; reprompt?: string } = {}) =>
  json({
    version: "1.0",
    sessionAttributes: opts.attrs ?? {},
    response: {
      outputSpeech: { type: "PlainText", text },
      ...(opts.reprompt
        ? { reprompt: { outputSpeech: { type: "PlainText", text: opts.reprompt } } }
        : {}),
      shouldEndSession: opts.end ?? true,
    },
  });

/** POST /alexa/{token} */
export async function handleAlexa(request: Request, env: Env, token: string): Promise<Response> {
  const raw = await request.arrayBuffer();
  let body: AlexaRequest;
  try {
    body = JSON.parse(new TextDecoder().decode(raw)) as AlexaRequest;
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  try {
    await verifyAlexa(request.headers, raw, body.request?.timestamp);
  } catch (e) {
    if (e instanceof AlexaVerifyError) return json({ error: "unauthorized" }, 400);
    throw e;
  }
  const appId =
    body.context?.System?.application?.applicationId ?? body.session?.application?.applicationId;
  if (env.ALEXA_SKILL_ID && appId !== env.ALEXA_SKILL_ID)
    return json({ error: "wrong_skill" }, 400);
  const ctx = await authenticate(
    new Request("https://hub/", { headers: { authorization: `Bearer ${token}` } }),
    env,
  );
  if (!ctx || ctx.guest)
    return say("This skill isn't linked to a family board. Add Alexa again from the app.");
  await rememberUser(env, ctx.householdId, body);
  try {
    return await respond(body, ctx);
  } catch (e) {
    console.error("alexa error", e);
    return say("Sorry, something went wrong on the family board.");
  }
}

async function respond(body: AlexaRequest, ctx: Ctx): Promise<Response> {
  const { type, intent } = body.request;
  const attrs = body.session?.attributes ?? {};
  if (type === "LaunchRequest")
    return say(
      "Family board here. Ask what's on today, add an event, or add something to the shopping.",
      { end: false, reprompt: "What would you like?" },
    );
  if (type === "SessionEndedRequest") return json({ version: "1.0", response: {} });
  if (type !== "IntentRequest" || !intent) return say("Sorry, I didn't get that.");
  const slot = (name: string) => intent.slots?.[name]?.value?.trim() || "";

  switch (intent.name) {
    case "WhatsOnIntent":
      return say(await whatsOn(ctx, slot("day")));
    case "PrepareIntent":
      return say(await toPrepare(ctx));
    case "ReadListIntent":
      return say(await readShopping(ctx, slot("shop")));
    case "AddShoppingIntent":
      return say(await addItem(ctx, "shopping", slot("item")));
    case "AddThinkingIntent":
      return say(await addItem(ctx, "thinking", slot("item")));
    case "ParkIntent":
      return say(await addItem(ctx, "carpark", slot("item")));
    case "CompleteChoreIntent":
      return say(await tickOff(ctx, slot("chore")));
    case "AddEventIntent":
      return askEvent(ctx, slot("text"));
    case "PrepItemIntent":
      if (attrs.pending?.kind === "prep") return addPrep(ctx, attrs.pending, slot("item"));
      return say(await addItem(ctx, "chores", slot("item")));
    case "AddBirthdayIntent":
      return say(await addBirthday(ctx, slot("name"), slot("date")));
    case "AddGiftIntent":
      return say(await recordGift(ctx, slot("gift"), slot("giver"), slot("person")));
    case "RunningLowIntent":
    case "RunOutIntent": {
      const item = thing(slot("item"));
      if (!item) return say("Sorry, which one is running low?");
      const out = intent.name === "RunOutIntent";
      const r = await markRunningLow(ctx, item, out ? "out" : "low");
      return say(
        `Got it, ${r.name} ${out ? "has run out" : "is running low"}. ${
          r.added ? "I've put it on the shopping list." : "It's already on the shopping list."
        }`,
      );
    }
    case "SpentIntent":
      return say(await moneySpent(ctx));
    case "BalanceIntent":
      return say(await moneyBalances(ctx));
    case "MissedIntent":
      return say(await missed(ctx.env, ctx.householdId));
    case "GiftIdeaIntent":
      return say(await noteIdea(ctx, slot("idea"), slot("name")));
    case "RemindIntent":
      return remindFor(
        ctx,
        attrs,
        intent.slots?.lead?.resolutions?.resolutionsPerAuthority?.[0]?.values?.[0]?.value?.id ||
          slot("lead"),
      );
    case "MarkObservanceIntent":
      return askObservance(slot("date"), slot("name"));
    case "AMAZON.YesIntent":
      return yes(ctx, attrs);
    case "AMAZON.NoIntent":
      return no(ctx, attrs);
    case "AMAZON.HelpIntent":
      return say(
        "Try: what's on this weekend. Add an event, GP for Sam on Tuesday at 10. Add milk to the shopping. Read the M and S list.",
        { end: false, reprompt: "What would you like?" },
      );
    case "AMAZON.StopIntent":
    case "AMAZON.CancelIntent":
      return say("Okay.");
    default:
      return say("Sorry, I can't do that yet. Say help to hear what I can do.", { end: false });
  }
}

// ---- Words ----

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "today", "tomorrow", "on Friday", or "on Tuesday 15 December". */
export function dayWords(date: string, today: string): string {
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  const d = new Date(date + "T00:00:00Z");
  const wd = WEEKDAY[d.getUTCDay()]!;
  if (date > today && date <= addDays(today, 6)) return `on ${wd}`;
  return `on ${wd} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function eventWords(e: EventView, tz: string): string {
  const who = e.owner ? ` for ${e.owner.display_name}` : "";
  return e.all_day ? `${e.title}${who}` : `${e.title}${who} at ${clock(e.starts_at, tz)}`;
}

// ---- Read-outs (#85) ----

/** Monday of an ISO week. */
function isoWeekMonday(year: number, week: number): string {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000);
  return addDays(monday.toISOString().slice(0, 10), (week - 1) * 7);
}

/** AMAZON.DATE: a day, a weekend (2026-W50-WE) or a week (2026-W50). */
export function daysFor(value: string, today: string): string[] {
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return [value];
  const w = /^(\d{4})-W(\d\d)(-WE)?$/.exec(value);
  if (w) {
    const mon = isoWeekMonday(+w[1]!, +w[2]!);
    if (w[3]) return [addDays(mon, 5), addDays(mon, 6)];
    const week = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
    const left = week.filter((d) => d >= today);
    return left.length ? left : week; // a week that's over: all of it
  }
  return [today];
}

async function whatsOn(ctx: Ctx, when: string): Promise<string> {
  const today = localDate(new Date(), ctx.tz);
  const days = daysFor(when, today);
  const events = await eventsBetween(ctx, days[0]!, days.length);
  const parts = days.map((d) => {
    const on = events.filter((e) => onDay(e, d, ctx.tz));
    const head = dayWords(d, today);
    const cap = head.charAt(0).toUpperCase() + head.slice(1);
    return on.length
      ? `${cap}: ${listWords(on.slice(0, 5).map((e) => eventWords(e, ctx.tz)))}${on.length > 5 ? `, and ${on.length - 5} more` : ""}.`
      : `Nothing ${head}.`;
  });
  return parts.join(" ");
}

async function toPrepare(ctx: Ctx): Promise<string> {
  const today = localDate(new Date(), ctx.tz);
  const { results } = await ctx.env.DB.prepare(
    `SELECT c.title, e.title AS event_title FROM chore c JOIN event e ON e.id = c.event_id
      WHERE c.household_id = ? AND c.done_at IS NULL AND c.visibility = 'family'
        AND (c.due_on IS NULL OR c.due_on <= ?) ORDER BY c.due_on LIMIT 8`,
  )
    .bind(ctx.householdId, addDays(today, 7))
    .all<{ title: string; event_title: string }>();
  if (!results.length) return "Nothing to prepare this week.";
  return `To prepare: ${listWords(results.map((r) => `${r.title}, for ${r.event_title}`))}.`;
}

async function readShopping(ctx: Ctx, shopName: string): Promise<string> {
  let shop: { id: string; name: string } | null = null;
  if (shopName) {
    const { results } = await ctx.env.DB.prepare("SELECT id, name FROM shop WHERE household_id = ?")
      .bind(ctx.householdId)
      .all<{ id: string; name: string }>();
    const key = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .replace(/and/g, "");
    shop = results.find((s) => key(s.name) === key(shopName)) ?? null;
    if (!shop) return `I couldn't find a shop called ${shopName}.`;
  }
  const { results } = await ctx.env.DB.prepare(
    `SELECT title FROM chore WHERE household_id = ? AND list = 'shopping' AND done_at IS NULL
        AND visibility = 'family' ${shop ? "AND shop_id = ?" : ""} ORDER BY category, title LIMIT 40`,
  )
    .bind(...(shop ? [ctx.householdId, shop.id] : [ctx.householdId]))
    .all<{ title: string }>();
  const where = shop ? `the ${shop.name} list` : "the shopping list";
  if (!results.length) return `Nothing on ${where}.`;
  return `${results.length} on ${where}: ${listWords(results.map((r) => r.title))}.`;
}

// ---- Adding (#86) ----

const LIST_NAMES = {
  shopping: "the shopping",
  thinking: "the thinking leaf",
  carpark: "the car park",
  chores: "the chores",
};

async function post(
  handler: (r: Request, c: Ctx) => Promise<Response>,
  ctx: Ctx,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await handler(
    new Request("https://hub/", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
    ctx,
  );
  return { ok: res.ok, data: (await res.json()) as Record<string, unknown> };
}

async function addItem(ctx: Ctx, list: keyof typeof LIST_NAMES, item: string): Promise<string> {
  if (!item) return "Sorry, I didn't catch what to add.";
  const title = item.charAt(0).toUpperCase() + item.slice(1);
  await post(createChore, ctx, { title, list });
  return `Added ${item} to ${LIST_NAMES[list]}.`;
}

/** Best match by shared words: "the bins" ticks off "Bins out: blue and green". */
async function tickOff(ctx: Ctx, said: string): Promise<string> {
  if (!said) return "Which one?";
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, title FROM chore WHERE household_id = ? AND done_at IS NULL AND visibility = 'family'
        AND list IN ('chores', 'carpark', 'shopping') LIMIT 200`,
  )
    .bind(ctx.householdId)
    .all<{ id: string; title: string }>();
  const words = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .match(/[a-z0-9]+/g)
        ?.filter((w) => !["the", "a", "an", "my", "to"].includes(w)) ?? [],
    );
  const want = words(said);
  let best: { id: string; title: string } | null = null;
  let bestScore = 0;
  for (const r of results) {
    const have = words(r.title);
    let hits = 0;
    for (const w of want)
      if (have.has(w) || have.has(w.replace(/s$/, "")) || have.has(w + "s")) hits++;
    const score = hits / Math.max(want.size, 1);
    if (score > bestScore) [best, bestScore] = [r, score];
  }
  if (!best || bestScore < 0.5) return `I couldn't find ${said} on the lists.`;
  await completeChore(best.id, ctx);
  return `Ticked off ${best.title}.`;
}

// ---- Events by voice (#25, #87) ----

/** Turns a parsed draft into an event body, in household time. */
export function eventBody(d: Draft, tz: string, people: Map<string, { display_name: string }>) {
  const owner = [...people].find(([, p]) =>
    d.person_names.some((n) => n.toLowerCase() === p.display_name.toLowerCase()),
  );
  const at = (time: string) => {
    const [y, m, day] = d.date!.split("-").map(Number);
    const [h, mi] = time.split(":").map(Number);
    return zonedToUtc(y!, m!, day!, h!, mi!, 0, tz).toISOString();
  };
  const timed = !d.all_day && d.start_time;
  return {
    title: d.title,
    all_day: !timed,
    starts_at: timed ? at(d.start_time!) : d.date,
    ends_at: timed && d.end_time ? at(d.end_time) : null,
    kind: d.kind,
    location: d.location,
    owner_id: owner ? owner[0] : null,
    captured_via: "voice",
  };
}

async function askEvent(ctx: Ctx, text: string): Promise<Response> {
  if (!text) return say("What's the event? Say it with the day and time.", { end: false });
  const people = await loadPeople(ctx);
  const draft = parseCapture(text, { people: [...people.values()].map((p) => p.display_name) });
  if (!draft.date)
    return say("I didn't catch a day. Try again with the day, like GP for Sam on Tuesday at 10.", {
      end: false,
      reprompt: "What's the event, and when?",
    });
  const body = eventBody(draft, ctx.tz, people);
  const today = localDate(new Date(), ctx.tz);
  const when = `${dayWords(draft.date, today)}${body.all_day ? "" : ` at ${draft.start_time}`}`;
  const name = body.owner_id ? people.get(body.owner_id)!.display_name : null;
  const who = name && !draft.title.toLowerCase().includes(name.toLowerCase()) ? ` for ${name}` : "";
  const said = `${draft.title}${who}, ${when}`;
  return say(`${said}. Shall I add it?`, {
    end: false,
    attrs: { pending: { kind: "event", body, said } },
    reprompt: "Shall I add it? Yes or no.",
  });
}

async function addPrep(
  ctx: Ctx,
  p: { eventId: string; date: string; title: string },
  item: string,
): Promise<Response> {
  if (!item)
    return say("What do you need to prepare?", {
      end: false,
      attrs: { pending: { kind: "prep", ...p } },
    });
  await post(createChore, ctx, {
    title: item.charAt(0).toUpperCase() + item.slice(1),
    list: "chores",
    event_id: p.eventId,
    due_on: addDays(p.date, -1) >= localDate(new Date(), ctx.tz) ? addDays(p.date, -1) : p.date,
  });
  return say(`Added ${item} for ${p.title}. Anything else to prepare?`, {
    end: false,
    attrs: { pending: { kind: "prep", ...p } },
    reprompt: "Anything else to prepare? Say no if that's all.",
  });
}

// ---- Observances (#88) ----

function askObservance(date: string, name: string): Response {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !name)
    return say("Say the day and the name, like mark next Friday as Eid.", { end: false });
  const title = name.replace(/\b\w/g, (c) => c.toUpperCase());
  const d = new Date(date + "T00:00:00Z");
  const full = `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
  return say(`${title} on ${full}. Is it on this date every year?`, {
    end: false,
    attrs: { pending: { kind: "observance", date, name: title } },
    reprompt: "Is it on the same date every year? Yes or no.",
  });
}

/** The same day in another year; 29 February falls on the 28th when there isn't one. */
export function sameDayIn(year: number, date: string): string {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return `${year}${date.slice(4) === "-02-29" && !leap ? "-02-28" : date.slice(4)}`;
}

async function addObservance(ctx: Ctx, date: string, name: string, years: number): Promise<number> {
  let added = 0;
  for (let i = 0; i < years; i++) {
    const d = sameDayIn(Number(date.slice(0, 4)) + i, date);
    const r = await post(createEvent, ctx, {
      title: name,
      all_day: true,
      starts_at: d,
      kind: "observance",
      captured_via: "voice",
    });
    if (r.ok) added++;
  }
  return added;
}

// ---- Yes / no ----

async function yes(ctx: Ctx, attrs: Attrs): Promise<Response> {
  const p = attrs.pending;
  if (p?.kind === "event") {
    const r = await post(createEvent, ctx, p.body);
    if (!r.ok) return say("Sorry, I couldn't add that.");
    const date = String(p.body.starts_at).slice(0, 10);
    const localDay = p.body.all_day ? date : localDate(new Date(String(p.body.starts_at)), ctx.tz);
    return say(
      "Added. Anything to prepare for it? Say, for example, prepare a present. Or say no.",
      {
        end: false,
        attrs: {
          pending: {
            kind: "prep",
            eventId: String(r.data.id),
            date: localDay,
            title: String(p.body.title),
          },
        },
        reprompt: "Anything to prepare? Or say no.",
      },
    );
  }
  if (p?.kind === "observance") {
    const n = await addObservance(ctx, p.date, p.name, 5);
    return say(`Added ${p.name} for the next ${n} year${n === 1 ? "" : "s"}.`);
  }
  if (p?.kind === "prep")
    return say("What do you need to prepare? Say prepare, then the thing.", { end: false, attrs });
  return say("Okay.");
}

async function no(ctx: Ctx, attrs: Attrs): Promise<Response> {
  const p = attrs.pending;
  if (p?.kind === "event") return say("Okay, I didn't add it.");
  if (p?.kind === "observance") {
    await addObservance(ctx, p.date, p.name, 1);
    return say(`Added ${p.name}, just this once.`);
  }
  if (p?.kind === "prep")
    return say(
      "Okay. Want a reminder? Say remind me the evening before, or an hour before. Or say no.",
      {
        end: false,
        attrs: { pending: { kind: "remind", eventId: p.eventId } },
        reprompt: "Say remind me, then when. Or say no.",
      },
    );
  if (p?.kind === "remind") return say("Okay, all done.");
  return say("Okay.");
}

// ---- Birthdays, gifts and reminders (M10) ----

/** "a lego set" → "Lego set", for lists and "Say thank you for the Lego set". */
export function thing(said: string): string {
  const s = said.trim().replace(/^(a|an|the|some)\s+/i, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const LEAD_WORDS: Record<string, string> = {
  start: "when it starts",
  "15m": "15 minutes before",
  "1h": "an hour before",
  "1d": "the day before",
  eve: "the evening before",
  morning: "that morning",
};

export function leadCode(said: string): string | null {
  if (LEAD_WORDS[said]) return said;
  const s = said.toLowerCase();
  if (/evening|night/.test(s)) return "eve";
  if (/morning/.test(s)) return "morning";
  if (/day/.test(s)) return "1d";
  if (/fifteen|15|quarter/.test(s)) return "15m";
  if (/hour/.test(s)) return "1h";
  if (/start|time/.test(s)) return "start";
  return null;
}

async function patch(
  handler: (id: string, r: Request, c: Ctx) => Promise<Response>,
  id: string,
  ctx: Ctx,
  body: Record<string, unknown>,
): Promise<boolean> {
  const res = await handler(
    id,
    new Request("https://hub/", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
    ctx,
  );
  return res.ok;
}

async function remindFor(ctx: Ctx, attrs: Attrs, said: string): Promise<Response> {
  const p = attrs.pending;
  const eventId = p && "eventId" in p ? p.eventId : undefined;
  if (!eventId) return say("Add the event first, then ask me to remind you about it.");
  const code = leadCode(said);
  if (!code)
    return say("When? Say the evening before, that morning, the day before, or an hour before.", {
      end: false,
      attrs,
    });
  const ok = await patch(updateEvent, eventId, ctx, { remind: [code] });
  return say(ok ? `Okay, I'll remind you ${LEAD_WORDS[code]}.` : "Sorry, I couldn't set that.");
}

async function addBirthday(ctx: Ctx, name: string, date: string): Promise<string> {
  if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return "Say whose birthday and the date, like add Priya's birthday on the fourth of March.";
  // "the fourth of March 2018" is when they were born: start from the next one.
  const today = localDate(new Date(), ctx.tz);
  let born: number | null = null;
  let start = date;
  if (date.slice(0, 4) < today.slice(0, 4)) {
    born = Number(date.slice(0, 4));
    start = sameDayIn(Number(today.slice(0, 4)), date);
    if (start < today) start = sameDayIn(Number(today.slice(0, 4)) + 1, date);
  }
  const r = await post(createEvent, ctx, {
    title: `${name}'s birthday`,
    kind: "birthday",
    all_day: true,
    starts_at: start,
    owner_id: null,
    ...(born ? { meta: { born } } : {}),
  });
  if (!r.ok) return "Sorry, I couldn't add that.";
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(start + "T00:00:00Z"));
  const age = born ? ` They turn ${Number(start.slice(0, 4)) - born}.` : "";
  return `Added ${name}'s birthday on ${day}, every year.${age} I'll remind you the evening before and that morning.`;
}

async function recordGift(ctx: Ctx, gift: string, giver: string, person: string): Promise<string> {
  if (!gift || !giver)
    return "Say what it was and who it's from, like we got a Lego set from Priya.";
  const people = [...(await loadPeople(ctx)).values()];
  const to = person
    ? people.find((p) => p.display_name.toLowerCase() === person.toLowerCase())
    : undefined;
  const r = await post(addGift, ctx, {
    what: thing(gift),
    from_name: giver,
    to_person_id: to?.id ?? null,
  });
  if (!r.ok) return "Sorry, I couldn't record that.";
  return `Noted: ${gift} from ${giver}${to ? ` for ${to.display_name}` : ""}. It's on the gifts list, so you can give something back.`;
}

async function noteIdea(ctx: Ctx, idea: string, name: string): Promise<string> {
  if (!idea || !name)
    return "Say the idea and who it's for, like gift idea for Priya, a blue scarf.";
  const r = await post(addIdea, ctx, {
    for_name: name,
    idea: thing(idea),
  });
  if (!r.ok) return "Sorry, I couldn't note that.";
  return `Noted: ${idea} for ${name}. I'll show it on their birthday.`;
}

/** Notes who is talking and whether they let the skill send notifications (the yellow light). */
async function rememberUser(env: Env, householdId: string, body: AlexaRequest): Promise<void> {
  const user = body.context?.System?.user;
  if (!user?.userId) return;
  await env.DB.prepare(
    `INSERT INTO alexa_user (user_id, household_id, can_notify, seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET household_id = excluded.household_id,
       can_notify = excluded.can_notify, seen_at = excluded.seen_at`,
  )
    .bind(
      user.userId,
      householdId,
      user.permissions?.consentToken ? 1 : 0,
      new Date().toISOString(),
    )
    .run();
}

// ---- Money: only what an adult has turned on in Money's settings ----

function spokenAmount(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

async function moneySpent(ctx: Ctx): Promise<string> {
  const settings = await readSettings(ctx);
  if (!settings.alexa_money)
    return "Money questions are switched off. An adult can turn them on in Money's settings.";
  const s = await spentThisMonth(ctx);
  return `So far this month, the family has spent ${spokenAmount(s.minor, s.currency)} from shared accounts.`;
}

async function moneyBalances(ctx: Ctx): Promise<string> {
  const settings = await readSettings(ctx);
  if (!settings.alexa_money || !settings.alexa_balances)
    return "Balances aren't read out loud. An adult can turn that on in Money's settings.";
  const { results } = await ctx.env.DB.prepare(
    `SELECT name, opening_minor + moved_minor AS balance FROM money_account
      WHERE household_id = ? AND owner_id IS NULL AND archived = 0 AND currency = ?
      ORDER BY sort, name LIMIT 6`,
  )
    .bind(ctx.householdId, settings.base_currency)
    .all<{ name: string; balance: number }>();
  if (!results.length) return "There are no shared accounts in Money yet.";
  return (
    results
      .map((a) => `${a.name}: ${spokenAmount(a.balance, String(settings.base_currency))}`)
      .join(". ") + "."
  );
}
