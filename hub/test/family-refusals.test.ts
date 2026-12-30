import { beforeAll, describe, expect, it } from "vitest";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// What the family side says no to, and that it says why: one line for each rule. Every refusal is
// a code the app turns into words, so a rule that goes missing, or turns into a crash, shows here.

let home: Home;
let ids: Record<string, string>;
const made = async (path: string, body: unknown) => {
  const r = await call("POST", `/api/v0/${path}`, { token: home.token, body });
  if (r.status !== 201) throw new Error(`${path}: ${JSON.stringify(r.body)}`);
  return r.body.id as string;
};
beforeAll(async () => {
  home = await setUpHome();
  const cards = (await call("GET", "/api/v0/library", { token: home.token })).body.cards;
  const rules = (await call("GET", "/api/v0/rules", { token: home.token })).body;
  const rule = (when: string) =>
    (rules.rules ?? rules).find((x: { trigger: { when: string } }) => x.trigger.when === when).id;
  const card = cards.find((c: { name: string }) => c.name === "Maths").id;
  ids = {
    card,
    plans: cards.find((c: { system: string }) => c.system === "plans").id,
    html: await made("library/items", {
      card_id: card,
      title: "Page",
      mime: "text/html",
      pages: 0,
    }),
    picture: await made("library/items", { card_id: card, title: "Pic", mime: "image/png" }),
    event: await made("events", { title: "Fair", all_day: true, starts_at: "2027-02-02" }),
    dryer: await made("resources", { key: "dryer", name: "Dryer" }),
    me: home.me,
    ahead: rule("lookahead"),
    before: rule("event.before"),
  };
});

type Line = [code: string, method: string, path: string, body?: unknown];
const refuses = (lines: Line[]) =>
  it.each(lines)("%s: %s %s %j", async (code, method, path, body) => {
    const at = path.replace(/\{(\w+)\}/g, (_, k) => ids[k]!);
    const text = JSON.stringify(body)?.replace(/\{(\w+)\}/g, (_, k) => ids[k]!);
    const r = await call(method, `/api/v0/${at}`, {
      token: home.token,
      body: text === undefined ? undefined : JSON.parse(text),
    });
    expect([r.status, r.body?.error]).toEqual([
      { not_found: 404, card_kept: 400, not_showing: 409, resource_exists: 409 }[code] ?? 400,
      code,
    ]);
  });
const step = { name: "Wash", minutes: 60 };
const routine = (more: object) => ({ name: "Towels", steps: [step], ...more });

describe("Meals, shopping, stock and gifts", () => {
  refuses([
    ["missing_meals", "POST", "meal-plans", { meals: [] }],
    ["bad_meals", "POST", "meal-plans", { meals: [null] }],
    ["bad_meals", "POST", "meal-plans", { meals: Array(201).fill({}) }],
    ["bad_date", "POST", "meal-plans", { meals: [{ date: "soon", slot: "lunch", dish: "Rice" }] }],
    ["bad_slot", "POST", "meal-plans", { meals: [{ date: "2027-01-04", slot: "tea", dish: "x" }] }],
    ["missing_dish", "POST", "meal-plans", { meals: [{ date: "2027-01-04", slot: "lunch" }] }],
    ["not_found", "DELETE", "meal-plans/nope"],
    ["bad_from", "GET", "shopping/from-meals?from=monday"],
    ["bad_days", "GET", "shopping/from-meals?days=0"],
    ["bad_days", "GET", "shopping/from-meals?days=29"],
    ["missing_items", "POST", "shopping/items", { items: [] }],
    ["bad_items", "POST", "shopping/items", { items: Array(101).fill({ title: "x" }) }],
    ["bad_items", "POST", "shopping/items", { items: ["milk"] }],
    ["bad_category", "POST", "shopping/items", { items: [{ title: "x", category: "toys" }] }],
    ["missing_name", "POST", "shops", {}],
    ["bad_usual_day", "POST", "shops", { name: "Corner", usual_day: "someday" }],
    ["not_found", "PATCH", "shops/nope", { name: "x" }],
    ["not_found", "DELETE", "shops/nope"],
    ["not_found", "PATCH", "stock/nope", { status: "low" }],
    ["not_found", "DELETE", "stock/nope"],
    ["bad_received_on", "POST", "gifts", { from_name: "Zed", what: "Kite", received_on: "x" }],
    ["bad_given_back_on", "POST", "gifts", { from_name: "Zed", what: "Kite", given_back_on: "x" }],
    ["bad_thanked_on", "POST", "gifts", { from_name: "Zed", what: "Kite", thanked_on: "x" }],
    ["missing_what", "POST", "gifts", { from_name: "Zed" }],
    ["not_found", "PATCH", "gifts/nope", { what: "x" }],
    ["not_found", "DELETE", "gifts/nope"],
  ]);
});

describe("Routines and the things they need", () => {
  refuses([
    ["bad_steps", "POST", "routines", { name: "x", steps: [] }],
    ["bad_steps", "POST", "routines", { name: "x", steps: Array(9).fill(step) }],
    ["bad_steps", "POST", "routines", { name: "x", steps: [null] }],
    ["bad_steps", "POST", "routines", { name: "x", steps: [{ name: "w", minutes: 0 }] }],
    ["bad_steps", "POST", "routines", { name: "x", steps: [{ ...step, resource: "BAD KEY" }] }],
    ["bad_steps", "POST", "routines", { name: "x", steps: [{ ...step, resource: "dryer" }] }],
    ["bad_times_per_week", "POST", "routines", routine({ times_per_week: 8 })],
    ["bad_ready_by_days", "POST", "routines", routine({ ready_by_days: "mon" })],
    ["bad_ready_by_time", "POST", "routines", routine({ ready_by_time: "6pm" })],
    ["bad_key", "POST", "resources", { key: "Tumble Dryer", name: "x" }],
    ["resource_exists", "POST", "resources", { key: "dryer", name: "Another" }],
    ["bad_available", "PATCH", "resources/{dryer}", { available: "yes" }],
    ["not_found", "PATCH", "resources/nope", { available: true }],
    ["not_found", "DELETE", "resources/nope"],
  ]);
});

describe("Library", () => {
  const item = (more: object) => ({ card_id: "{card}", title: "T", mime: "image/png", ...more });
  refuses([
    ["bad_name", "POST", "library/cards", { name: "" }],
    ["bad_audience", "POST", "library/cards", { name: "x", audience: "pets" }],
    ["bad_person", "POST", "library/cards", { name: "x", audience: "person" }],
    ["bad_person", "POST", "library/cards", { name: "x", audience: "person", person_id: "nope" }],
    ["card_kept", "DELETE", "library/cards/{plans}"],
    ["not_found", "PATCH", "library/cards/nope", { name: "x" }],
    ["not_found", "DELETE", "library/cards/nope"],
    ["not_found", "POST", "library/items", item({ card_id: "nope" })],
    ["bad_type", "POST", "library/items", item({ mime: "application/zip" })],
    ["bad_title", "POST", "library/items", item({ title: "" })],
    ["bad_days", "POST", "library/items", item({ days: "mon" })],
    ["bad_days", "POST", "library/items", item({ days: ["mon", "mon"] })],
    ["bad_for_ids", "POST", "library/items", item({ for_ids: "all" })],
    ["bad_for_ids", "POST", "library/items", item({ for_ids: ["nope"] })],
    ["bad_thumb", "POST", "library/items", item({ thumb: "https://pictures.test/x.png" })],
    ["bad_youtube", "POST", "library/items", { card_id: "{card}", youtube: "not a link" }],
    ["not_a_playlist", "PATCH", "library/items/{picture}", { youtube_list: ["x", "y"] }],
    ["not_found", "PATCH", "library/items/nope", { title: "x" }],
    ["not_found", "DELETE", "library/items/nope"],
    ["bad_part", "PUT", "library/items/{picture}/parts/1/0", {}],
    ["bad_part", "PUT", "library/items/{picture}/parts/0/9", {}],
    ["not_html", "PUT", "library/items/{picture}/state", { state: "{}" }],
    ["bad_state", "PUT", "library/items/{html}/state", { state: "not json" }],
    ["bad_state", "PUT", "library/items/{html}/state", { state: "[]" }],
    ["bad_state", "PUT", "library/items/{html}/state", {}],
    ["not_daily", "POST", "library/items/{picture}/done", { done: true }],
    ["bad_tv", "PUT", "library/cast", { item_id: "{picture}", tv: "nope" }],
    ["bad_minutes", "PUT", "library/cast", { item_id: "{picture}", minutes: 241 }],
    ["not_found", "PUT", "library/cast", { item_id: "nope" }],
    ["not_showing", "PATCH", "library/cast", { page: 1 }],
  ]);
});

describe("Events, lists and calendars", () => {
  const event = (more: object) => ({ title: "T", starts_at: "2027-03-01T10:00:00Z", ...more });
  refuses([
    ["missing_title", "POST", "events", { starts_at: "2027-03-01T10:00:00Z" }],
    ["missing_starts_at", "POST", "events", { title: "x" }],
    ["bad_starts_at", "POST", "events", event({ starts_at: "2027-03-01T10:00" })],
    ["bad_starts_at", "POST", "events", event({ all_day: true })],
    ["bad_ends_at", "POST", "events", event({ ends_at: "2027-03-01T09:00:00Z" })],
    ["bad_all_day", "POST", "events", event({ all_day: "yes" })],
    ["bad_meta", "POST", "events", event({ meta: [1] })],
    ["bad_meta", "POST", "events", event({ meta: { a: "x".repeat(2100) } })],
    ["bad_also_for", "POST", "events", event({ also_for: "everyone" })],
    ["bad_person_id", "POST", "events", event({ owner_id: "nope" })],
    ["not_found", "PATCH", "events/nope", { title: "x" }],
    ["not_found", "DELETE", "events/nope"],
    ["not_found", "GET", "events/nope/history"],
    ["bad_from", "GET", "agenda?from=someday"],
    ["bad_status", "GET", "chores?status=lost"],
    ["bad_recurrence", "POST", "chores", { title: "x", recurrence: "FREQ=HOURLY" }],
    ["bad_recurrence", "POST", "chores", { title: "x", recurrence: "every now and then" }],
    ["bad_due_on", "POST", "chores", { title: "x", due_on: "soon" }],
    ["bad_event_id", "POST", "chores", { title: "x", event_id: "nope" }],
    ["bad_person_id", "POST", "chores", { title: "x", assignee_id: "nope" }],
    ["not_found", "PATCH", "chores/nope", { title: "x" }],
    ["not_found", "GET", "chores/nope/history"],
    ["bad_kind", "POST", "sources", { kind: "fax", name: "x" }],
    ["missing_url", "POST", "sources", { kind: "ics", name: "x" }],
    ["bad_url", "POST", "sources", { kind: "ics", name: "x", url: "ftp://feeds.test/a" }],
    ["not_found", "DELETE", "sources/nope"],
    ["not_found", "POST", "sources/nope/sync", {}],
  ]);
});

describe("Household, devices and pairing", () => {
  refuses([
    ["bad_quiet_hours", "PATCH", "household", { quiet_from: "21:00", quiet_to: "21:00" }],
    ["bad_quiet_days", "PATCH", "household", { quiet_days: { mode: "each", days: [] } }],
    ["bad_voice_daily_limit", "PATCH", "household", { voice_daily_limit: 51 }],
    ["bad_alert_repeats", "PATCH", "household", { alert_repeats: 0 }],
    ["bad_clock", "PATCH", "household", { clock: "sundial" }],
    ["bad_tv_theme", "PATCH", "household", { tv_theme: "nope" }],
    ["bad_alert_gap", "PATCH", "household", { alert_gap: 7 }],
    ["bad_colour", "PATCH", "people/{me}", { colour: "orange" }],
    ["last_adult", "PATCH", "people/{me}", { role: "child" }],
    ["not_found", "PATCH", "people/nope", { display_name: "x" }],
    ["not_found", "DELETE", "devices/nope"],
    ["not_found", "POST", "devices/nope/primary", {}],
    ["bad_code", "POST", "pair/tv/confirm", { code: "12" }],
    ["bad_code", "POST", "pair/tv/confirm", { code: "000000" }],
    ["bad_confirm", "POST", "household/clear", { confirm: "Wrong home" }],
    ["bad_confirm", "DELETE", "household", { confirm: "Wrong home" }],
  ]);

  it("a thirteenth person is one too many", async () => {
    const add = (n: number) =>
      call("POST", "/api/v0/people", { token: home.token, body: { display_name: `P${n}` } });
    for (let n = 3; n <= 12; n++) expect((await add(n)).status).toBe(201);
    expect((await add(13)).body.error).toBe("too_many_people");
  });

  it("nothing can be set up or taken over when the hub has no setup key", async () => {
    const env = { ...testEnv, SETUP_KEY: undefined };
    const r = await call("POST", "/api/v0/setup", { env, body: { setup_key: "" } });
    expect([r.status, r.body.error]).toEqual([403, "setup_disabled"]);
  });

  it("a body that isn't JSON is refused, not a crash", async () => {
    const { handle } = await import("../src/app");
    const res = await handle(
      new Request("https://hub.test/api/v0/shops", {
        method: "POST",
        headers: { authorization: `Bearer ${home.token}`, "content-type": "application/json" },
        body: "{oops",
      }),
      testEnv,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_json" });
  });
});

describe("Reminders, rules, payments and critical alerts", () => {
  refuses([
    [
      "bad_remind",
      "POST",
      "events",
      { title: "x", starts_at: "2027-03-01T10:00:00Z", remind: ["2y"] },
    ],
    ["not_found", "PATCH", "rules/nope", { enabled: true }],
    ["bad_do", "POST", "payments", { item: "id:x", do: "ignore" }],
    ["bad_item", "POST", "payments", { item: "x", do: "paid" }],
    [
      "bad_times",
      "PUT",
      "payments/mark",
      { title: "Bill", starts_at: "2027-01-01", on: true, times: 0 },
    ],
    [
      "bad_starts_at",
      "PUT",
      "payments/mark",
      { title: "Bill", item: "id:x", starts_at: "x", on: true },
    ],
    [
      "bad_on",
      "PUT",
      "payments/mark",
      { title: "Bill", item: "id:x", starts_at: "2027-01-01", on: "yes" },
    ],
    ["not_found", "POST", "payments", { item: "id:x", do: "paid" }],
    ["empty_source", "PUT", "events/{event}/source", {}],
    ["bad_image", "PUT", "events/{event}/source", { image: "https://pictures.test/x.png" }],
    ["not_found", "PUT", "events/nope/source", { text: "x" }],
    ["bad_enabled", "PATCH", "rules/{ahead}", { enabled: "yes" }],
    ["bad_time", "PATCH", "rules/{ahead}", { time: "7am" }],
    ["bad_days", "PATCH", "rules/{ahead}", { days: [] }],
    ["bad_lead_days", "PATCH", "rules/{ahead}", { lead_days: { birthday: 1000 } }],
    ["bad_nudges", "PATCH", "rules/{ahead}", { nudges: [] }],
    ["bad_nudges", "PATCH", "rules/{ahead}", { nudges: { nonsense: null } }],
    ["bad_minutes", "PATCH", "rules/{before}", { minutes: 7 }],
    ["bad_pay_times", "PATCH", "household", { pay_times: 0 }],
    ["bad_pay_hours", "PATCH", "household", { pay_from: "20:00", pay_to: "09:00" }],
  ]);
});

describe("Notifications", () => {
  it("bad_endpoint: notifications only go to a phone maker's own service", async () => {
    const r = await call("POST", "/api/v0/push/subscriptions", {
      token: home.token,
      body: { endpoint: "https://evil.example/push" },
      // The hub's own keys, so the answer is the same on a computer that has none.
      env: {
        ...testEnv,
        VAPID_PUBLIC_KEY: "x",
        VAPID_PRIVATE_KEY: "x",
        VAPID_SUBJECT: "https://hub.test",
      },
    });
    expect([r.status, r.body.error]).toEqual([400, "bad_endpoint"]);
  });
});
