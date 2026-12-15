import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { comingUp, DEFAULT_LEADS } from "../src/comingup";
import type { Ctx } from "../src/household";
import { runRules } from "../src/rules";
import { toBase64Url } from "../src/push";
import { call, setUpHome, testEnv, type Home } from "./helpers";

async function vapidEnv(): Promise<Env> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return {
    ...testEnv,
    VAPID_PUBLIC_KEY: toBase64Url(new Uint8Array(raw)),
    VAPID_PRIVATE_KEY: jwk.d!,
    VAPID_SUBJECT: "https://hub.test",
  };
}

/** Gives the home's own phone (Alex's) a push subscription. */
async function subscribe(env: Env, home: Home) {
  const ecdh = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", ecdh.publicKey)) as ArrayBuffer);
  const device = await env.DB.prepare("SELECT id FROM device WHERE person_id = ?")
    .bind(home.me)
    .first<{ id: string }>();
  await env.DB.prepare(
    "INSERT INTO push_subscription (id, device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(
      crypto.randomUUID(),
      device!.id,
      "https://fcm.googleapis.com/fcm/send/test",
      toBase64Url(raw),
      toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    )
    .run();
}

/** Counts pushes and remembers how many there were. */
function mockPushService() {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(null, { status: 201 }));
}

async function rules(token: string) {
  return (await call("GET", "/api/v0/rules", { token })).body as {
    id: string;
    name: string;
    enabled: boolean;
    trigger: Record<string, unknown>;
  }[];
}

const minute = 60_000;

describe("rules API", () => {
  it("gives a new household the default rules", async () => {
    const home = await setUpHome();
    const list = await rules(home.token);
    expect(list.map((r) => [r.name, r.enabled, r.trigger])).toEqual([
      ["Event reminder", true, { when: "event.before", minutes: 30 }],
      [
        "Morning summary",
        true,
        { when: "daily", time: "07:30", days: ["mon", "tue", "wed", "thu", "fri"] },
      ],
      ["Bins out tonight", true, { when: "bins.evening", time: "19:00" }],
      ["Packed lunch tomorrow", true, { when: "packed.evening", time: "19:00" }],
      ["Renewals coming up", true, { when: "renewal", time: "08:00", days_before: [60, 30, 7] }],
      ["Due today", true, { when: "prep.due", time: "07:30" }],
      ["Load next year's calendars", true, { when: "calendar.ending", time: "09:00", weeks: 6 }],
      ["School pick-up", false, { when: "school.pickup", time: "15:15", minutes: 30 }],
      [
        "Week ahead",
        true,
        {
          when: "lookahead",
          time: "18:00",
          days: ["fri"],
          lead_days: {
            birthday: 7,
            school: 3,
            appointment: 1,
            renewal: 60,
            club: 1,
            vacation: 14,
            social: 3,
            observance: 7,
            bin: 0,
            lunch: 0,
            packed: 1,
            other: 0,
          },
        },
      ],
    ]);
    // Listing again doesn't add more.
    expect(await rules(home.token)).toHaveLength(9);
  });

  it("adds new kinds of rule to a household that already has some", async () => {
    const home = await setUpHome();
    await rules(home.token);
    await testEnv.DB.prepare("DELETE FROM rule WHERE name = 'Bins out tonight'").run();
    expect((await rules(home.token)).map((r) => r.name)).toContain("Bins out tonight");
  });

  it("updates and validates rules", async () => {
    const home = await setUpHome();
    const [reminder, morning] = await rules(home.token);
    const patch = (id: string, body: unknown) =>
      call("PATCH", `/api/v0/rules/${id}`, { token: home.token, body });

    expect((await patch(reminder!.id, { minutes: 15, enabled: false })).body).toMatchObject({
      enabled: false,
      trigger: { minutes: 15 },
    });
    expect((await patch(reminder!.id, { minutes: 7 })).body.error).toBe("bad_minutes");
    expect(
      (await patch(morning!.id, { time: "06:45", days: ["sun", "sat", "mon"] })).body.trigger,
    ).toEqual({ when: "daily", time: "06:45", days: ["sun", "mon", "sat"] });
    expect((await patch(morning!.id, { time: "25:00" })).body.error).toBe("bad_time");
    expect((await patch(morning!.id, { days: [] })).body.error).toBe("bad_days");
    expect((await patch(morning!.id, { enabled: "yes" })).body.error).toBe("bad_enabled");

    const other = await call("PATCH", "/api/v0/rules/nope", { token: home.token, body: {} });
    expect(other.status).toBe(404);
  });
});

describe("running rules", () => {
  afterEach(() => vi.restoreAllMocks());

  async function eventAt(home: Home, startsAt: Date, owner: string) {
    const res = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Swimming", starts_at: startsAt.toISOString(), owner_id: owner },
    });
    expect(res.status).toBe(201);
  }

  it("Coming up nudges: several days, hours and minutes, each once", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const ahead = (await rules(home.token)).find((r) => r.trigger.when === "lookahead")!;
    const bad = await call("PATCH", `/api/v0/rules/${ahead.id}`, {
      token: home.token,
      body: { nudges: { social: { days: [91] } } },
    });
    expect(bad.status).toBe(400);
    const ok = await call("PATCH", `/api/v0/rules/${ahead.id}`, {
      token: home.token,
      body: { nudges: { social: { days: [1, 2, 2], hours: [3], minutes: [45] } } },
    });
    const trig = (ok.body as { trigger: { nudges: object; lead_days: { social: number } } })
      .trigger;
    expect(trig.nudges).toEqual({ social: { days: [2, 1], hours: [3], minutes: [45] } });
    expect(trig.lead_days.social).toBe(2); // shows from the earliest
    const start = new Date("2026-12-10T17:30:00Z"); // Thursday
    const res = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Party", kind: "social", starts_at: start.toISOString(), owner_id: home.me },
    });
    expect(res.status).toBe(201);
    const push = mockPushService();
    for (const lead of [2 * 1440, 1440, 180, 45]) {
      const due = start.getTime() - lead * minute;
      expect(await runRules(env, due - minute)).toBe(0);
      expect(await runRules(env, due + 20_000)).toBe(1);
      expect(await runRules(env, due + 2 * minute)).toBe(0); // only once
    }
    expect(push).toHaveBeenCalledTimes(4);
  });

  it("reminds the owner 30 minutes before, once", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const start = new Date("2026-12-08T17:30:00Z"); // Tuesday, after the morning summary
    await eventAt(home, start, home.me);
    const push = mockPushService();

    expect(await runRules(env, start.getTime() - 31 * minute)).toBe(0); // too early
    expect(await runRules(env, start.getTime() - 30 * minute + 20_000)).toBe(1);
    expect(await runRules(env, start.getTime() - 29 * minute)).toBe(0); // already sent
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("sends a child's reminder to the adults, and skips missed ones", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const start = new Date("2026-12-08T16:00:00Z");
    await eventAt(home, start, home.kid);
    mockPushService();

    // More than 5 minutes late: too late to be useful.
    expect(await runRules(env, start.getTime() - 20 * minute)).toBe(0);
    await eventAt(home, new Date("2026-12-08T18:00:00Z"), home.kid);
    expect(await runRules(env, Date.parse("2026-12-08T17:32:00Z"))).toBe(1);
  });

  it("sends the morning summary on weekdays at 07:30 local time", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const push = mockPushService();

    expect(await runRules(env, Date.parse("2026-12-07T07:29:00Z"))).toBe(0); // Monday, early
    expect(await runRules(env, Date.parse("2026-12-07T07:30:30Z"))).toBe(1);
    expect(await runRules(env, Date.parse("2026-12-07T07:31:00Z"))).toBe(0); // once a day
    expect(await runRules(env, Date.parse("2026-12-12T07:30:00Z"))).toBe(0); // Saturday
    // Summer time: 07:30 in London is 06:30 UTC.
    expect(await runRules(env, Date.parse("2026-06-08T06:30:00Z"))).toBe(1);
    expect(push).toHaveBeenCalledTimes(2);
  });

  it("does nothing when a rule is off or the hub has no push keys", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    mockPushService();
    const noKeys = { ...env, VAPID_PUBLIC_KEY: undefined } as Env;
    expect(await runRules(noKeys, Date.parse("2026-12-07T07:30:00Z"))).toBe(0);

    const [, morning] = await rules(home.token);
    await call("PATCH", `/api/v0/rules/${morning!.id}`, {
      token: home.token,
      body: { enabled: false },
    });
    expect(await runRules(env, Date.parse("2026-12-07T07:30:00Z"))).toBe(0);
  });
});

describe("plan-ahead reminders (M4)", () => {
  afterEach(() => vi.restoreAllMocks());

  async function setUp() {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const push = mockPushService();
    const post = async (path: string, body: unknown) => {
      const res = await call("POST", `/api/v0/${path}`, { token: home.token, body });
      expect(res.status).toBe(201);
      return res.body;
    };
    return { home, env, push, post };
  }

  it("says which bins go out, the evening before", async () => {
    const { env, post } = await setUp();
    await post("events", {
      title: "Bins: Food (brown), Paper & card (green)",
      starts_at: "2026-12-09",
      all_day: true,
      kind: "bin",
      notes: "Out by 6am",
    });
    expect(await runRules(env, Date.parse("2026-12-08T18:59:00Z"))).toBe(0);
    expect(await runRules(env, Date.parse("2026-12-08T19:00:30Z"))).toBe(1);
    expect(await runRules(env, Date.parse("2026-12-08T19:02:00Z"))).toBe(0); // once
    expect(await runRules(env, Date.parse("2026-12-09T19:00:30Z"))).toBe(0); // nothing on the 10th
  });

  it("says whose packed lunch to make, the evening before, and not for the menu itself", async () => {
    const { env, post } = await setUp();
    await post("events", {
      title: "Packed lunch",
      starts_at: "2026-12-09",
      all_day: true,
      kind: "packed",
      notes: "Instead of: Fish pie",
    });
    await post("events", {
      title: "School lunch: Pasta",
      starts_at: "2026-12-10",
      all_day: true,
      kind: "lunch",
    });
    expect(await runRules(env, Date.parse("2026-12-08T18:59:00Z"))).toBe(0);
    expect(await runRules(env, Date.parse("2026-12-08T19:00:30Z"))).toBe(1);
    expect(await runRules(env, Date.parse("2026-12-08T19:02:00Z"))).toBe(0); // once
    expect(await runRules(env, Date.parse("2026-12-09T19:00:30Z"))).toBe(0); // only a menu on the 10th
  });

  it("reminds about a renewal 60, 30 and 7 days ahead", async () => {
    const { env, post } = await setUp();
    await post("events", {
      title: "Car insurance renewal",
      starts_at: "2027-02-06",
      all_day: true,
      kind: "renewal",
      notes: "With Acme Insure. Last paid £412.50",
    });
    const at8 = (date: string) => Date.parse(`${date}T08:00:30Z`);
    expect(await runRules(env, at8("2026-12-08"))).toBe(1); // 60 days
    expect(await runRules(env, at8("2026-12-09"))).toBe(0);
    expect(await runRules(env, at8("2027-01-07"))).toBe(1); // 30 days
    expect(await runRules(env, at8("2027-01-30"))).toBe(1); // 7 days
  });

  it("sends items due today to the person they're for", async () => {
    const { home, env, post } = await setUp();
    await post("chores", { title: "Buy a present", list: "carpark", due_on: "2026-12-12" });
    await post("chores", {
      title: "Pack swim kit",
      list: "carpark",
      due_on: "2026-12-12",
      assignee_id: home.kid,
    });
    // Saturday, so the weekday summary is quiet: only my item reaches my phone.
    expect(await runRules(env, Date.parse("2026-12-12T07:30:30Z"))).toBe(1);
    expect(await runRules(env, Date.parse("2026-12-12T07:31:00Z"))).toBe(0);
  });

  it("asks once for next year's calendar when the last date is near", async () => {
    const { env, post } = await setUp();
    await post("events", {
      title: "Bins: Food",
      starts_at: "2027-01-10",
      all_day: true,
      kind: "bin",
    });
    expect(await runRules(env, Date.parse("2026-11-20T09:00:30Z"))).toBe(0); // 7 weeks out
    expect(await runRules(env, Date.parse("2026-12-08T09:00:30Z"))).toBe(1);
    expect(await runRules(env, Date.parse("2026-12-09T09:00:30Z"))).toBe(0); // once
  });
});

describe("coming up and the week ahead (M4)", () => {
  afterEach(() => vi.restoreAllMocks());

  async function setUp() {
    const home = await setUpHome();
    const post = async (path: string, body: unknown) => {
      const res = await call("POST", `/api/v0/${path}`, { token: home.token, body });
      expect(res.status).toBe(201);
      return res.body as { id: string };
    };
    const ctx: Ctx = {
      env: testEnv as unknown as Env,
      householdId: home.household.id,
      deviceId: "",
      personId: home.me,
      tz: "Europe/London",
    };
    return { home, post, ctx };
  }

  it("shows each kind from its lead time, and anything with prep to do this week", async () => {
    const { post, ctx } = await setUp();
    const day = (date: string, title: string, kind: string) =>
      post("events", { title, starts_at: date, all_day: true, kind });
    await day("2026-12-12", "Priya's party", "birthday"); // 4 days: in (7)
    await day("2026-12-20", "Sam's birthday", "birthday"); // 12 days: not yet
    await day("2026-12-10", "Nativity", "school"); // 2 days: in (3)
    await day("2026-12-14", "Sports day", "school"); // 6 days: not yet
    await day("2027-02-01", "Car insurance renewal", "renewal"); // 55 days: in (60)
    await day("2026-12-09", "Bins: Food", "bin"); // bins never
    const lunch = await day("2026-12-13", "Lunch with Gran", "other"); // has prep: in
    await post("chores", {
      title: "Bake a cake",
      list: "carpark",
      due_on: "2026-12-12",
      event_id: lunch.id,
    });
    await day("2026-12-08", "Today's thing", "birthday"); // today is on Today already

    const items = await comingUp(ctx, "2026-12-08", DEFAULT_LEADS);
    expect(items.map((i) => [i.date, i.event.title, i.days, i.prep])).toEqual([
      ["2026-12-10", "Nativity", 2, { done: 0, total: 0 }],
      ["2026-12-12", "Priya's party", 4, { done: 0, total: 0 }],
      ["2026-12-13", "Lunch with Gran", 5, { done: 0, total: 1 }],
      ["2027-02-01", "Car insurance renewal", 55, { done: 0, total: 0 }],
    ]);
    // A longer lead for school brings Sports day in.
    const longer = await comingUp(ctx, "2026-12-08", { ...DEFAULT_LEADS, school: 7 });
    expect(longer.map((i) => i.event.title)).toContain("Sports day");
  });

  it("edits lead times and checks them", async () => {
    const { home } = await setUp();
    const ahead = (await rules(home.token)).find((r) => r.name === "Week ahead")!;
    const patch = (body: unknown) =>
      call("PATCH", `/api/v0/rules/${ahead.id}`, { token: home.token, body });
    expect((await patch({ lead_days: { school: 7 } })).body.trigger.lead_days).toMatchObject({
      school: 7,
      birthday: 7,
    });
    expect((await patch({ lead_days: { school: 200 } })).body.error).toBe("bad_lead_days");
    expect((await patch({ lead_days: { party: 2 } })).body.error).toBe("bad_lead_days");
    expect((await patch({ days: ["sat"], time: "09:00" })).body.trigger).toMatchObject({
      days: ["sat"],
      time: "09:00",
    });
    const res = await call("GET", "/api/v0/coming-up", { token: home.token });
    expect(res.body.leads.school).toBe(7);
  });

  it("sends the week ahead on Friday evening when something is coming", async () => {
    const { home, post } = await setUp();
    const env = await vapidEnv();
    await subscribe(env, home);
    const push = mockPushService();
    const friday6pm = Date.parse("2026-12-11T18:00:30Z");
    expect(await runRules(env, friday6pm)).toBe(0); // nothing coming up
    await post("events", {
      title: "Priya's party",
      starts_at: "2026-12-13",
      all_day: true,
      kind: "birthday",
    });
    expect(await runRules(env, friday6pm + minute)).toBe(1);
    expect(await runRules(env, Date.parse("2026-12-12T18:00:30Z"))).toBe(0); // Saturday
    expect(push).toHaveBeenCalledTimes(1);
  });
});

describe("school pick-up", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reminds on school days only, and at the early finish on * days", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const term = { term: true, term_from: "2026-09-01", term_to: "2027-08-31" };
    const add = (body: Record<string, unknown>) =>
      call("POST", "/api/v0/events", { token: home.token, body: { kind: "school", ...body } });
    await add({
      title: "Christmas holidays",
      starts_at: "2026-12-21",
      ends_at: "2027-01-02",
      all_day: true,
      meta: { ...term, closed: true },
    });
    await add({
      title: "Early finish",
      starts_at: "2026-12-18",
      all_day: true,
      meta: { ...term, early: true, early_time: "13:30" },
    });
    const pickup = (await rules(home.token)).find((r) => r.name === "School pick-up")!;
    await call("PATCH", `/api/v0/rules/${pickup.id}`, {
      token: home.token,
      body: { enabled: true },
    });
    const push = mockPushService();
    const at = (iso: string) => runRules(env, Date.parse(iso));

    expect(await at("2026-12-15T14:45:10Z")).toBe(1); // Tuesday, 30 min before 3:15
    expect(await at("2026-12-18T14:45:10Z")).toBe(0); // early finish day: not at 3:15
    expect(await at("2026-12-18T13:00:10Z")).toBe(1); // but before 1:30
    expect(await at("2026-12-22T14:45:10Z")).toBe(0); // Christmas holidays
    expect(await at("2026-12-19T14:45:10Z")).toBe(0); // Saturday
    expect(await at("2027-09-07T13:45:10Z")).toBe(0); // after the term dates run out
    expect(push).toHaveBeenCalledTimes(2);
  });
});
