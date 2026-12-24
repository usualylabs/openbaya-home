import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { pace } from "../src/money/home";
import { call, setUpHome, testEnv } from "./helpers";

describe("M16: Money's home pulse", () => {
  it("pace against the same point last period", () => {
    expect(pace(12000, 10000)).toBe(20);
    expect(pace(8000, 10000)).toBe(-20);
    expect(pace(5000, 0)).toBeNull();
  });

  it("spent this period, left of the plan, and last period up to the same day", async () => {
    const home = await setUpHome();
    const session = (
      await call("PUT", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } })
    ).body.session;
    const m = async (method: string, path: string, body?: unknown) => {
      const res = await handle(
        new Request(`https://hub.test/api/v0/money/${path}`, {
          method,
          headers: {
            authorization: `Bearer ${home.token}`,
            "x-money-session": session,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        testEnv,
      );
      return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const joint = (
      await m("POST", "setup", {
        base_currency: "GBP",
        accounts: [{ name: "Joint current", type: "current", opening_minor: 100000 }],
      })
    ).body.accounts[0].id;
    const spend = (date: string, amount_minor: number) =>
      m("POST", "txns", { type: "expense", account_id: joint, amount_minor, date });
    await spend("2026-03-05", 4000); // last month, before the same day
    await spend("2026-03-20", 9000); // last month, after it: not counted
    await spend("2026-04-02", 3000);
    await spend("2026-04-09", 2000);
    let p = (await m("GET", "pulse?today=2026-04-10")).body;
    expect(p).toMatchObject({
      spent_minor: 5000,
      last_minor: 4000,
      last_to: "2026-03-10",
      pace_pct: 25,
      plan: null,
    });
    await m("PUT", "budget", {
      date: "2026-04-10",
      lines: [{ target_type: "total", planned_minor: 20000 }],
    });
    p = (await m("GET", "pulse?today=2026-04-10")).body;
    expect(p.plan).toMatchObject({ planned_minor: 20000, left_minor: 15000, used_pct: 25 });
  });
});
