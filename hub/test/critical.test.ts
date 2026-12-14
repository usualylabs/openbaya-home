import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { runRules } from "../src/rules";
import { sendDueCritical } from "../src/critical";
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

const T0 = Date.parse("2026-12-15T15:00:10Z"); // 3 pm, just after the start

async function criticalEvent(home: Home, meta: Record<string, unknown> = { critical: true }) {
  return (
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: {
        title: "Pick up Maya, early",
        starts_at: "2026-12-15T15:00:00Z",
        ends_at: "2026-12-15T15:30:00Z",
        owner_id: home.me,
        meta,
      },
    })
  ).body as { id: string };
}

describe("critical alerts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("repeats an event's alert every gap until the family's limit", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    await call("PATCH", "/api/v0/household", { token: home.token, body: { alert_repeats: 3 } });
    await criticalEvent(home);
    const push = mockPushService();
    await runRules(env, T0); // starts it
    expect(await sendDueCritical(env, T0)).toBe(1);
    expect(await sendDueCritical(env, T0 + 10_000)).toBe(0); // not before the gap
    expect(await sendDueCritical(env, T0 + 30_000)).toBe(1);
    expect(await sendDueCritical(env, T0 + 60_000)).toBe(1);
    expect(await sendDueCritical(env, T0 + 90_000)).toBe(0); // 3 sent: stops
    await runRules(env, T0 + 120_000); // doesn't start again
    expect(await sendDueCritical(env, T0 + 150_000)).toBe(0);
    expect(push).toHaveBeenCalledTimes(3);
  });

  it("stops for everyone when Got it is tapped, and only with the right key", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    await criticalEvent(home);
    mockPushService();
    await runRules(env, T0);
    expect(await sendDueCritical(env, T0)).toBe(1);
    const row = await env.DB.prepare("SELECT id, ack_key FROM critical_alert").first<{
      id: string;
      ack_key: string;
    }>();
    const wrong = await call("POST", `/api/v0/alerts/ack?id=${row!.id}&key=nope`);
    expect(wrong.status).toBe(404);
    const listed = await call("GET", "/api/v0/alerts", { token: home.token });
    expect((listed.body as { alerts: unknown[] }).alerts).toHaveLength(1);
    const ok = await call("POST", `/api/v0/alerts/ack?id=${row!.id}&key=${row!.ack_key}`);
    expect(ok.status).toBe(200);
    expect(await sendDueCritical(env, T0 + 30_000)).toBe(0);
    const after = await call("GET", "/api/v0/alerts", { token: home.token });
    expect((after.body as { alerts: unknown[] }).alerts).toHaveLength(0);
  });

  it("a normal event still gets one reminder, not repeats", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    await criticalEvent(home, { critical: false });
    await runRules(env, T0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM critical_alert").first("n")).toBe(0);
  });

  it("stops a to-do's alerts once it's done", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const chore = (
      await call("POST", "/api/v0/chores", {
        token: home.token,
        body: { title: "Call the school back", assignee_id: home.me, critical: true },
      })
    ).body as { id: string; critical: boolean };
    expect(chore.critical).toBe(true);
    mockPushService();
    await runRules(env, T0);
    expect(await sendDueCritical(env, T0)).toBe(1);
    await call("POST", `/api/v0/chores/${chore.id}/complete`, { token: home.token });
    expect(await sendDueCritical(env, T0 + 30_000)).toBe(0);
  });

  it("skips a phone whose critical alerts are off, and lets a person be given a phone", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    const hh = (await call("GET", "/api/v0/household", { token: home.token })).body as {
      devices: { id: string; person_id: string; critical_alerts: boolean }[];
    };
    const phone = hh.devices.find((d) => d.person_id === home.me)!;
    expect(phone.critical_alerts).toBe(true);
    // Hand the phone to the kid and back again.
    const moved = await call("PATCH", `/api/v0/devices/${phone.id}`, {
      token: home.token,
      body: { person_id: home.kid },
    });
    expect((moved.body as { person_id: string }).person_id).toBe(home.kid);
    await call("PATCH", `/api/v0/devices/${phone.id}`, {
      token: home.token,
      body: { person_id: home.me, critical_alerts: false },
    });
    expect(
      (
        await call("PATCH", `/api/v0/devices/${phone.id}`, {
          token: home.token,
          body: { critical_alerts: "no" },
        })
      ).status,
    ).toBe(400);
    await criticalEvent(home);
    mockPushService();
    await runRules(env, T0);
    expect(await sendDueCritical(env, T0)).toBe(0); // its only phone doesn't ring for these
  });

  it("checks the family's settings", async () => {
    const home = await setUpHome();
    const set = (body: Record<string, unknown>) =>
      call("PATCH", "/api/v0/household", { token: home.token, body });
    expect((await set({ alert_repeats: 11 })).status).toBe(400);
    expect((await set({ alert_gap: 45 })).status).toBe(400);
    const ok = (await set({ alert_repeats: 5, alert_gap: 60 })).body as Record<string, unknown>;
    expect([ok.alert_repeats, ok.alert_gap]).toEqual([5, 60]);
  });
});

describe("event source and new kinds", () => {
  it("keeps what an event was read from", async () => {
    const home = await setUpHome();
    const e = (
      await call("POST", "/api/v0/events", {
        token: home.token,
        body: { title: "Swimming club", starts_at: "2026-12-16", all_day: true, kind: "club" },
      })
    ).body as { id: string; kind: string };
    expect(e.kind).toBe("club");
    const image = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    const put = await call("PUT", `/api/v0/events/${e.id}/source`, {
      token: home.token,
      body: { text: "Swimming club starts Wednesday", image },
    });
    expect(put.status).toBe(201);
    const got = (await call("GET", `/api/v0/events/${e.id}/source`, { token: home.token }))
      .body as { text: string; image: string };
    expect(got).toMatchObject({ text: "Swimming club starts Wednesday", image });
    const bad = await call("PUT", `/api/v0/events/${e.id}/source`, {
      token: home.token,
      body: { image: "data:text/html;base64,PGI+" },
    });
    expect(bad.status).toBe(400);
  });

  it("takes the vacation kind", async () => {
    const home = await setUpHome();
    const e = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Lake District", starts_at: "2027-04-02", all_day: true, kind: "vacation" },
    });
    expect(e.status).toBe(201);
  });
});

describe("Family → Testing", () => {
  afterEach(() => vi.restoreAllMocks());

  it("tests one phone, one person and a critical alert", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    const hh = (await call("GET", "/api/v0/household", { token: home.token })).body as {
      devices: { id: string; person_id: string }[];
    };
    const phone = hh.devices.find((d) => d.person_id === home.me)!;
    // Before notifications are on: a plain-English refusal.
    const off = await call("POST", `/api/v0/devices/${phone.id}/test`, { token: home.token, env });
    expect(off.status).toBe(409);
    const kidOff = await call("POST", `/api/v0/people/${home.kid}/test`, {
      token: home.token,
      env,
    });
    expect(kidOff.status).toBe(409);
    await subscribe(env, home);
    const push = mockPushService();
    const one = await call("POST", `/api/v0/devices/${phone.id}/test`, { token: home.token, env });
    expect((one.body as { sent: number }).sent).toBe(1);
    const me = await call("POST", `/api/v0/people/${home.me}/test`, { token: home.token, env });
    expect((me.body as { sent: number }).sent).toBe(1);
    const alert = await call("POST", "/api/v0/alerts/test", {
      token: home.token,
      env,
      body: { person_id: home.me },
    });
    expect(alert.body).toMatchObject({ started: 1, sent: 1 });
    expect((alert.body as { to: string[] }).to).toHaveLength(1);
    expect(push).toHaveBeenCalledTimes(3);
    // It repeats like a real one, until Got it.
    expect(await sendDueCritical(env, Date.now() + 31_000)).toBe(1);
  });
});

describe("edges of this week's features", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a share from the iPhone pings the person's phone, and says so", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    const url: string = (await call("POST", "/api/v0/share-link", { token: home.token, env })).body
      .url;
    const path = new URL(url).pathname;
    const { handle } = await import("../src/app");
    const share = async () => {
      const res = await handle(
        new Request(`https://hub.test${path}`, { method: "POST", body: "Swimming Sat 10am" }),
        env,
      );
      return { status: res.status, text: await res.text() };
    };
    // No phone with notifications yet: told to open the app.
    const quiet = await share();
    expect(quiet.status).toBe(201);
    expect(quiet.text).toContain("Home Screen");
    await subscribe(env, home);
    const push = mockPushService();
    const loud = await share();
    expect(loud.status).toBe(201);
    expect(loud.text).toContain("notification");
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("a test alert with no phone set up says nobody, without failing", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    const res = await call("POST", "/api/v0/alerts/test", { token: home.token, env, body: {} });
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(0);
  });

  it("Got it from one phone stops the alert for everyone", async () => {
    const home = await setUpHome();
    const env = await vapidEnv();
    await subscribe(env, home);
    mockPushService();
    await call("POST", "/api/v0/alerts/test", { token: home.token, env, body: {} });
    const open = (await call("GET", "/api/v0/alerts", { token: home.token, env })).body;
    const list = (open.alerts ?? open) as { id: string }[];
    expect(list.length).toBeGreaterThan(0);
    await call("POST", `/api/v0/alerts/${list[0]!.id}/ack`, { token: home.token, env });
    const after = (await call("GET", "/api/v0/alerts", { token: home.token, env })).body;
    expect((after.alerts ?? after).length).toBe(0);
    expect(await sendDueCritical(env, Date.now() + 10 * 60_000)).toBe(0);
  });

  it("a routine moved from two days back to any time replans cleanly", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    const r = await call("POST", "/api/v0/routines", {
      ...t,
      body: { template: "laundry", ready_by_days: ["tue", "fri"] },
    });
    expect(r.body.times_per_week).toBe(2);
    const back = await call("PATCH", `/api/v0/routines/${r.body.id}`, {
      ...t,
      body: { ready_by_days: [], times_per_week: 3 },
    });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ ready_by_days: [], ready_by_day: null, times_per_week: 3 });
    const chores = (await call("GET", "/api/v0/chores", t)).body as { routine_id?: string }[];
    expect(chores.filter((c) => c.routine_id === r.body.id).length).toBeLessThanOrEqual(3);
  });
});
