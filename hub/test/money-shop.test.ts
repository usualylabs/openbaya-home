import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { returnState, usualFrom } from "../src/money/shop";
import { call, setUpHome, testEnv } from "./helpers";

// Every shop, item and amount here is invented.

const milk = { name: "Semi skimmed milk 2L", price_minor: 165 };
const eggs = { name: "Free range eggs 12 pack", price_minor: 330 };
const bread = { name: "Seeded loaf", price_minor: 140 };
const cake = { name: "Birthday cake", price_minor: 1200 };

describe("M16: usual items at a shop", () => {
  it("nothing until two receipts; then items on two or more, at the latest price", () => {
    expect(usualFrom([[milk, eggs]], new Map())).toEqual([]);
    const out = usualFrom(
      [
        [{ ...milk, price_minor: 175 }, eggs, cake], // newest first
        [milk, eggs, bread],
        [milk],
      ],
      new Map(),
    );
    expect(out.map((x) => [x.name, x.price_minor, x.times])).toEqual([
      ["Semi skimmed milk 2L", 175, 3],
      ["Free range eggs 12 pack", 330, 2],
    ]);
  });

  it("'always' offers an item seen once; 'never' hides one seen often; the same item twice on a receipt counts once", () => {
    const out = usualFrom(
      [
        [milk, milk, cake],
        [milk, eggs],
      ],
      new Map([
        ["birthday cake", "always"],
        ["semi skimmed milk 2l", "never"],
      ]),
    );
    expect(out.map((x) => [x.name, x.choice, x.times])).toEqual([["Birthday cake", "always", 1]]);
  });
});

describe("M16: returns and warranties", () => {
  it("days left, and a reminder from three days before the return date", () => {
    const r = (return_by: string | null, extra = {}) =>
      returnState(
        { return_by, warranty_until: "2026-06-01", return_state: null, ...extra },
        "2025-03-10",
      );
    expect(r("2025-03-14")).toMatchObject({ return_days: 4, soon: false, warranty_days: 448 });
    expect(r("2025-03-13")).toMatchObject({ return_days: 3, soon: true });
    expect(r("2025-03-10")).toMatchObject({ return_days: 0, soon: true });
    expect(r("2025-03-13", { return_state: "kept" })).toMatchObject({
      return_days: null,
      soon: false,
    });
  });

  it("on the hub: listed until decided; Returned adds the refund as income, Keep just closes it", async () => {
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
    const ov = (
      await m("POST", "setup", {
        base_currency: "GBP",
        accounts: [{ name: "Joint current", type: "current", opening_minor: 100000 }],
      })
    ).body;
    const joint = ov.accounts[0].id;
    const d = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const buy = async (
      note: string,
      return_by: string | null,
      warranty_until: string | null = null,
    ) =>
      (
        await m("POST", "txns", {
          type: "expense",
          account_id: joint,
          amount_minor: 4999,
          date: d(-5),
          note,
          return_by,
          warranty_until,
        })
      ).body.id;
    const boots = await buy("Walking boots", d(2), d(365)); // returned: its warranty no longer matters
    const kettle = await buy("Kettle", d(20), d(700));
    await buy("Old jumper", d(-3)); // return date passed: not listed
    const list = (await m("GET", "returns")).body.items;
    expect(list.map((x: { note: string; soon: boolean }) => [x.note, x.soon])).toEqual([
      ["Walking boots", true],
      ["Kettle", false],
    ]);
    expect(
      (await m("POST", `txns/${boots}/return`, { state: "returned", refund_minor: 4999 })).status,
    ).toBe(200);
    expect((await m("POST", `txns/${kettle}/return`, { state: "kept" })).status).toBe(200);
    // The kettle stays listed for its warranty only.
    const after = (await m("GET", "returns")).body.items;
    expect(
      after.map((x: { note: string; return_days: number | null }) => [x.note, x.return_days]),
    ).toEqual([["Kettle", null]]);
    const bal = (await m("GET", "overview")).body.accounts[0].balance_minor;
    expect(bal).toBe(100000 - 3 * 4999 + 4999);
  });
});

describe("M16: person budgets", () => {
  it("a line for one adult counts only what they spent", async () => {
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
    const today = new Date().toISOString().slice(0, 10);
    await m("POST", "txns", {
      type: "expense",
      account_id: joint,
      amount_minor: 2500,
      date: today,
    }); // mine
    await m("POST", "txns", {
      type: "expense",
      account_id: joint,
      amount_minor: 4000,
      date: today,
      person_id: null,
    });
    expect(
      (
        await m("PUT", "budget", {
          date: today,
          lines: [{ target_type: "person", target_id: home.me, planned_minor: 10000 }],
        })
      ).status,
    ).toBe(200);
    const line = (await m("GET", `budget?date=${today}&today=${today}`)).body.lines[0];
    expect(line).toMatchObject({
      target_type: "person",
      target_id: home.me,
      spent: 2500,
      left: 7500,
    });
  });
});
