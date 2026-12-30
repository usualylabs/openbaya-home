import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/app";
import type { Env } from "../src/env";
import { isDailyLimit } from "../src/http";
import { call, setUpHome, testEnv } from "./helpers";

// Cloudflare's free plan stops a database from saving once the day's rows are used up, for
// example after bringing in years of money entries. Reading still works, so the app must open.

const FULL =
  "D1_ERROR: Your account has reached its daily D1 Free tier row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";
const WRITES = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;

/** The same database, refusing every save (or, with `reads`, everything). */
function fullEnv(reads = false): Env {
  const db = testEnv.DB;
  const refuse = async () => {
    throw new Error(FULL);
  };
  const refused = { bind: () => refused, run: refuse, all: refuse, first: refuse, raw: refuse };
  return {
    ...testEnv,
    DB: {
      prepare: (sql: string) => (reads || WRITES.test(sql) ? refused : db.prepare(sql)),
      batch: (list: unknown[]) =>
        list.includes(refused) ? refuse() : db.batch(list as D1PreparedStatement[]),
    } as unknown as D1Database,
  };
}

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

const forgetLastSeen = () => testEnv.DB.prepare("UPDATE device SET last_seen_at = NULL").run();

describe("when the day's free allowance is used up", () => {
  for (const path of [
    "household",
    "agenda?from=2026-12-30&to=2026-12-31",
    "brief/morning",
    "coming-up",
    "payments",
    "alerts",
    "chores",
    "shops",
    "stock",
    "meal-plans",
    "routines",
    "library",
    "library/daily",
    "money/lock",
  ])
    it(`still opens ${path}`, async () => {
      const home = await setUpHome();
      await forgetLastSeen();
      const usual = await call("GET", `/api/v0/${path}`, { token: home.token });
      await forgetLastSeen();
      const full = await call("GET", `/api/v0/${path}`, { token: home.token, env: fullEnv() });
      expect(usual.status).toBe(200);
      expect(full.status).toBe(200);
    });

  it("says why a save didn't happen, and when it will work again", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Water the plants" },
      env: fullEnv(),
    });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("daily_limit");
    expect(res.body.message).toMatch(/midnight UTC/);
  });

  it("says the same when nothing can be read either", async () => {
    const home = await setUpHome();
    const res = await call("GET", "/api/v0/household", { token: home.token, env: fullEnv(true) });
    expect([res.status, res.body.error]).toEqual([503, "daily_limit"]);
  });

  it("keeps an unlocked Money open", async () => {
    const home = await setUpHome();
    const send = (method: string, path: string, session: string, body: unknown, env: Env) =>
      handle(
        new Request(`https://hub.test/api/v0/${path}`, {
          method,
          headers: { authorization: `Bearer ${home.token}`, "x-money-session": session },
          body: body ? JSON.stringify(body) : undefined,
        }),
        env,
      );
    const pin = await send("PUT", "money/lock/pin", "", { pin: "275193" }, testEnv);
    const { session } = (await pin.json()) as { session: string };
    // Last touched a minute ago, so the next look would note the time.
    const past = new Date(Date.now() - 60_000).toISOString();
    await testEnv.DB.prepare("UPDATE money_session SET last_used_at = ?").bind(past).run();
    await forgetLastSeen();
    const res = await send("GET", "money/starters", session, null, fullEnv());
    expect(res.status).toBe(200);
  });

  it("an expired guest TV is still turned away", async () => {
    const home = await setUpHome();
    await testEnv.DB.prepare("UPDATE device SET expires_at = '2020-01-01T00:00:00Z'").run();
    const res = await call("GET", "/api/v0/household", { token: home.token, env: fullEnv() });
    expect(res.status).toBe(401);
  });

  it("doesn't mistake other errors for it", () => {
    expect(isDailyLimit(new Error(FULL))).toBe(true);
    expect(isDailyLimit(new Error("D1_ERROR: exceeded the daily free limits"))).toBe(true);
    expect(isDailyLimit(new Error("D1_ERROR: no such table: chore"))).toBe(false);
    expect(isDailyLimit(new Error("Daily reading not found"))).toBe(false);
  });
});
