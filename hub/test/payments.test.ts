import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { dedupeKey } from "../src/events";
import { slotsFor } from "../src/payments";
import { toBase64Url } from "../src/push";
import { runRules } from "../src/rules";
import { call, setUpHome, testEnv, type Home } from "./helpers";

let env: Env;
let home: Home;
let pushes: number;
const at = (iso: string) => {
  vi.setSystemTime(new Date(iso));
  return Date.parse(iso);
};
/** One cron run at this moment: how many notifications went out. */
async function tick(iso: string): Promise<number> {
  const before = pushes;
  await runRules(env, at(iso));
  return pushes - before;
}

async function subscribe(deviceId: string, to = "a") {
  const ecdh = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", ecdh.publicKey)) as ArrayBuffer);
  await env.DB.prepare(
    "INSERT INTO push_subscription (id, device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(
      crypto.randomUUID(),
      deviceId,
      `https://fcm.googleapis.com/fcm/send/${to}`,
      toBase64Url(raw),
      toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    )
    .run();
}
const deviceOf = async (person: string) =>
  (await env.DB.prepare("SELECT id FROM device WHERE person_id = ?")
    .bind(person)
    .first<string>("id"))!;

/** A second adult with a phone of their own. */
async function addAdult(): Promise<{ id: string; token: string }> {
  const p = await call("POST", "/api/v0/people", {
    token: home.token,
    body: { display_name: "Sam" },
  });
  return { id: p.body.id, token: await phoneFor(p.body.id) };
}
async function phoneFor(person: string): Promise<string> {
  const code = await call("POST", "/api/v0/pair/code", {
    token: home.token,
    body: { person_id: person },
  });
  const r = await call("POST", "/api/v0/pair", {
    body: {
      code: code.body.code,
      device: { kind: "phone", platform: "ios", name: "Phone", person_id: person },
    },
  });
  return r.body.token;
}

const bill = async (body: Record<string, unknown> = {}) =>
  (
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: {
        title: "Council tax",
        starts_at: "2026-12-15",
        all_day: true,
        meta: { payment: true },
        ...body,
      },
    })
  ).body as { id: string; series_id: string | null };
const act = (body: unknown, token = home.token) =>
  call("POST", "/api/v0/payments", { token, body });
const list = async (token = home.token) =>
  (await call("GET", "/api/v0/payments", { token })).body.payments as Record<string, unknown>[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-14T12:00:00Z");
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  env = {
    ...testEnv,
    VAPID_PUBLIC_KEY: toBase64Url(new Uint8Array(raw)),
    VAPID_PRIVATE_KEY: jwk.d!,
    VAPID_SUBJECT: "https://hub.test",
  };
  home = await setUpHome();
  await subscribe(await deviceOf(home.me));
  // Only payments are counted here: the usual reminders are turned off.
  await runRules(env, Date.now());
  await env.DB.prepare("UPDATE rule SET enabled = 0").run();
  pushes = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    pushes++;
    return new Response(null, { status: 201 });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("payment reminders", () => {
  it("spreads the day's reminders from the first time to the last", () => {
    expect(slotsFor(1, "09:00", "20:00")).toEqual(["09:00"]);
    expect(slotsFor(3, "09:00", "20:00")).toEqual(["09:00", "14:30", "20:00"]);
    expect(slotsFor(6, "08:00", "21:00")).toHaveLength(6);
    expect(slotsFor(6, "08:00", "21:00").at(-1)).toBe("21:00");
  });

  it("reminds three times a day from the day it's due, day after day, until it's paid", async () => {
    const e = await bill();
    expect(await tick("2026-12-14T14:30:10Z")).toBe(0); // the day before
    expect(await tick("2026-12-15T08:59:10Z")).toBe(0);
    expect(await tick("2026-12-15T09:00:10Z")).toBe(1);
    expect(await tick("2026-12-15T09:01:10Z")).toBe(0); // once for each time
    expect(await tick("2026-12-15T14:30:10Z")).toBe(1);
    expect(await tick("2026-12-15T20:00:10Z")).toBe(1);
    expect(await tick("2026-12-15T21:00:10Z")).toBe(0);
    expect(await tick("2026-12-18T09:00:10Z")).toBe(1); // still not paid
    expect((await list())[0]).toMatchObject({ title: "Council tax", overdue: true });
    expect((await act({ item: `id:${e.id}`, do: "paid" })).body).toEqual({ paid: true });
    expect(await tick("2026-12-18T14:30:10Z")).toBe(0);
    expect(await list()).toEqual([]);
    const day = await call("GET", "/api/v0/agenda?from=2026-12-15&days=1", { token: home.token });
    expect(day.body.days[0].events[0].payment).toMatchObject({ paid_by: "Alex", times: null });
    // Tapped by mistake: it's due again.
    await act({ item: `id:${e.id}`, do: "unpaid" });
    expect(await tick("2026-12-18T20:00:10Z")).toBe(1);
  });

  it("leaves other events alone, and stops when the tick is taken off or the event goes", async () => {
    await bill({ title: "Swimming", meta: null });
    const e = await bill();
    expect(await tick("2026-12-15T09:00:10Z")).toBe(1);
    await call("PATCH", `/api/v0/events/${e.id}`, { token: home.token, body: { meta: null } });
    expect(await tick("2026-12-15T14:30:10Z")).toBe(0);
    await call("PATCH", `/api/v0/events/${e.id}`, {
      token: home.token,
      body: { meta: { payment: true } },
    });
    expect(await tick("2026-12-15T20:00:10Z")).toBe(1); // an existing event, ticked later
    await call("DELETE", `/api/v0/events/${e.id}`, { token: home.token });
    expect(await tick("2026-12-16T09:00:10Z")).toBe(0);
    expect((await act({ item: `id:${e.id}`, do: "paid" })).status).toBe(404);
  });

  it("uses the family's settings, and one event's own number", async () => {
    const set = (body: unknown) => call("PATCH", "/api/v0/household", { token: home.token, body });
    for (const wrong of [
      { pay_times: 0 },
      { pay_times: 7 },
      { pay_from: "21:00" },
      { pay_to: "late" },
      { pay_before: 5 },
      { pay_snooze: 7 },
    ])
      expect((await set(wrong)).status).toBe(400);
    const ok = await set({ pay_times: 1, pay_from: "10:00", pay_to: "18:00", pay_before: 1 });
    expect(ok.body).toMatchObject({ pay_times: 1, pay_from: "10:00", pay_before: 1 });
    await bill();
    await bill({ title: "Rent", meta: { payment: true, pay_times: 2 } });
    expect(await tick("2026-12-14T10:00:10Z")).toBe(2); // a day before
    expect(await tick("2026-12-14T18:00:10Z")).toBe(1); // Rent only
  });

  it("marks each date of a repeating payment on its own", async () => {
    const e = await bill({ repeat: "weekly", repeat_until: "2026-12-29" });
    expect(await tick("2026-12-15T09:00:10Z")).toBe(1);
    await act({ item: `id:${e.id}`, do: "paid" });
    expect(await tick("2026-12-16T09:00:10Z")).toBe(0);
    expect(await tick("2026-12-22T09:00:10Z")).toBe(1);
  });

  it("is due again when it's moved to another date", async () => {
    const e = await bill();
    await act({ item: `id:${e.id}`, do: "paid" });
    await call("PATCH", `/api/v0/events/${e.id}`, {
      token: home.token,
      body: { all_day: true, starts_at: "2026-12-20" },
    });
    expect(await tick("2026-12-20T09:00:10Z")).toBe(1);
    await act({ item: `id:${e.id}`, do: "paid" });
    expect(await tick("2026-12-20T14:30:10Z")).toBe(0);
  });

  it("says nothing more once it's paid early, not even its own reminder", async () => {
    const e = await bill({ remind: ["eve"], starts_at: "2026-12-16" });
    const f = await bill({ remind: ["eve"], starts_at: "2026-12-16", title: "Rent" });
    await act({ item: `id:${e.id}`, do: "paid" });
    expect(await tick("2026-12-15T19:00:10Z")).toBe(1);
    await act({ item: `id:${f.id}`, do: "paid" });
    expect(await tick("2026-12-16T09:00:10Z")).toBe(0);
  });
});

describe("snooze, Got it and the notification's buttons", () => {
  it("snoozes for a while, even past the last reminder of the day", async () => {
    const e = await bill();
    expect(await tick("2026-12-15T20:00:10Z")).toBe(1);
    const r = await act({ item: `id:${e.id}`, do: "snooze", minutes: 60 });
    expect(r.body.snoozed_until).toBe("2026-12-15T21:00:10.000Z");
    expect((await list())[0]!.snoozed_until).toBe("2026-12-15T21:00:10.000Z");
    expect(await tick("2026-12-15T20:30:10Z")).toBe(0);
    expect(await tick("2026-12-15T21:00:20Z")).toBe(1);
    expect(await tick("2026-12-15T21:01:20Z")).toBe(0);
    // Until tomorrow: quiet all day, then the first reminder, once.
    at("2026-12-16T08:00:00Z");
    await act({ item: `id:${e.id}`, do: "snooze", minutes: "tomorrow" });
    expect(await tick("2026-12-16T09:00:10Z")).toBe(0);
    expect(await tick("2026-12-16T20:00:10Z")).toBe(0);
    expect(await tick("2026-12-17T09:00:10Z")).toBe(1);
    expect(await tick("2026-12-17T09:01:10Z")).toBe(0);
    expect((await act({ item: `id:${e.id}`, do: "snooze", minutes: 7 })).status).toBe(400);
    expect((await act({ item: `id:${e.id}`, do: "forget" })).status).toBe(400);
  });

  it("goes to each adult; one's snooze or Got it is theirs, and Paid is everyone's", async () => {
    const sam = await addAdult();
    await subscribe(await deviceOf(sam.id), "b");
    const e = await bill({ owner_id: null });
    expect(await tick("2026-12-15T09:00:10Z")).toBe(2);
    expect((await act({ item: `id:${e.id}`, do: "stop" }, sam.token)).body.stopped).toBe(true);
    expect((await list(sam.token))[0]!.stopped).toBe(true);
    expect((await list())[0]!.stopped).toBe(false);
    expect(await tick("2026-12-15T14:30:10Z")).toBe(1);
    await act({ item: `id:${e.id}`, do: "paid" }, sam.token);
    expect(await tick("2026-12-15T20:00:10Z")).toBe(0);
  });

  it("falls back to the other adults when nobody it's for has a phone to ring", async () => {
    const p = await call("POST", "/api/v0/people", {
      token: home.token,
      body: { display_name: "Sam" },
    });
    await bill({ owner_id: p.body.id });
    await bill({ owner_id: home.kid, title: "School trip" });
    expect(await tick("2026-12-15T09:00:10Z")).toBe(2);
  });

  it("works from the notification with its key, and with no other", async () => {
    const e = await bill();
    await tick("2026-12-15T09:00:10Z");
    const a = (await env.DB.prepare("SELECT id, act_key FROM payment_alert").first<{
      id: string;
      act_key: string;
    }>())!;
    const press = (what: string, key = a.act_key) =>
      call("POST", `/api/v0/payments/act?id=${a.id}&key=${key}&do=${what}`);
    expect((await press("paid", "guess")).status).toBe(404);
    expect((await press("stop")).status).toBe(400);
    expect((await press("snooze")).body.snoozed_until).toBe("2026-12-15T10:00:10.000Z");
    expect((await press("paid")).body).toEqual({ paid: true });
    // Pressed again on another phone's notification: already paid, and nothing breaks.
    expect((await press("paid")).status).toBe(200);
    expect((await press("snooze")).body).toEqual({ paid: true });
    expect(await tick("2026-12-15T14:30:10Z")).toBe(0);
    const day = await call("GET", "/api/v0/agenda?from=2026-12-15&days=1", { token: home.token });
    expect(day.body.days[0].events[0].payment.paid_by).toBe("Alex");
    expect(day.body.days[0].events[0].id).toBe(e.id);
  });

  it("is only for the adults", async () => {
    const kid = await phoneFor(home.kid);
    const e = await bill();
    expect(await tick("2026-12-15T09:00:10Z")).toBe(1);
    expect(await list(kid)).toEqual([]);
    expect((await act({ item: `id:${e.id}`, do: "paid" }, kid)).status).toBe(403);
    const mark = { title: "Rent", starts_at: "2026-12-15", on: true };
    expect((await call("PUT", "/api/v0/payments/mark", { token: kid, body: mark })).status).toBe(
      403,
    );
    expect((await call("GET", "/api/v0/payments")).status).toBe(401);
  });
});

describe("events from a linked calendar", () => {
  /** What a sync does: everything out, and back in with new ids. */
  async function sync(events: [string, string][]) {
    await env.DB.prepare(
      `INSERT INTO calendar_source (id, household_id, kind, name, config_enc) VALUES ('s1', ?, 'ics', 'Bills', 'x')
       ON CONFLICT DO NOTHING`,
    )
      .bind(home.household.id)
      .run();
    await env.DB.prepare("DELETE FROM event WHERE source_id = 's1'").run();
    for (const [title, day] of events)
      await env.DB.prepare(
        `INSERT INTO event (id, household_id, source_id, title, starts_at, all_day, dedupe_key, updated_at)
         VALUES (?, ?, 's1', ?, ?, 1, ?, 'x')`,
      )
        .bind(crypto.randomUUID(), home.household.id, title, day, dedupeKey(title, day))
        .run();
  }
  const mark = (body: unknown) => call("PUT", "/api/v0/payments/mark", { token: home.token, body });
  const RENT: [string, string][] = [
    ["Rent!", "2026-12-15"],
    ["Rent!", "2027-01-15"],
    ["Rental car", "2026-12-15"],
  ];

  it("keeps its tick and Paid through every sync", async () => {
    await sync(RENT);
    expect((await mark({ title: "Rent!", starts_at: "2026-12-15", on: true })).status).toBe(200);
    expect(await tick("2026-12-15T09:00:10Z")).toBe(1);
    await sync(RENT);
    expect(await tick("2026-12-15T14:30:10Z")).toBe(1);
    const item = (await list())[0]!.item as string;
    await act({ item, do: "paid" });
    await sync(RENT);
    expect(await tick("2026-12-15T20:00:10Z")).toBe(0);
    expect(await tick("2027-01-15T09:00:10Z")).toBe(0); // only the one date was ticked
  });

  it("covers every later one of the name when asked, until unticked", async () => {
    await sync(RENT);
    await mark({ title: "Rent!", starts_at: "2026-12-15", on: true, all: true, times: 1 });
    expect(await tick("2026-12-15T09:00:10Z")).toBe(1);
    expect(await tick("2026-12-15T14:30:10Z")).toBe(0);
    await act({ item: (await list())[0]!.item, do: "paid" });
    expect(await tick("2027-01-15T09:00:10Z")).toBe(1);
    const day = await call("GET", "/api/v0/agenda?from=2027-01-15&days=1", { token: home.token });
    expect(day.body.days[0].events[0].payment).toMatchObject({ all: true, times: 1 });
    await mark({ title: "Rent!", starts_at: "2027-01-15", on: false });
    expect(await tick("2027-01-16T09:00:10Z")).toBe(0);
    expect(await list()).toEqual([]);
  });

  it("is still chased once it's too old for the calendar, but not when it was deleted there", async () => {
    await sync(RENT);
    await mark({ title: "Rent!", starts_at: "2026-12-15", on: true });
    await mark({ title: "Rental car", starts_at: "2026-12-15", on: true });
    expect(await tick("2026-12-15T09:00:10Z")).toBe(2);
    await sync(RENT.slice(0, 2)); // the car was cancelled
    expect(await tick("2026-12-16T09:00:10Z")).toBe(1);
    await sync([]); // two weeks on, December's has dropped off the calendar
    expect(await tick("2026-12-30T09:00:10Z")).toBe(1);
    await act({ item: (await list())[0]!.item, do: "paid" });
    expect(await tick("2026-12-30T14:30:10Z")).toBe(0);
  });
});
