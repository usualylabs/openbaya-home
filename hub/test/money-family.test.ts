import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { splitAmounts, withState } from "../src/money/family";
import { call, setUpHome, testEnv } from "./helpers";

// Every name and amount here is invented.

describe("M16: split maths always adds up", () => {
  it("equally, with the spare pennies going first to the earliest", () => {
    expect(splitAmounts(9000, [{}, {}, {}], "equal")).toEqual([3000, 3000, 3000]);
    expect(splitAmounts(1000, [{}, {}, {}], "equal")).toEqual([334, 333, 333]);
    expect(splitAmounts(1001, [{}, {}, {}], "equal")).toEqual([334, 334, 333]);
    expect(splitAmounts(1, [{}, {}, {}], "equal")).toEqual([1, 0, 0]);
  });

  it("by shares, largest remainder first", () => {
    expect(splitAmounts(1000, [{ shares: 2 }, { shares: 1 }], "shares")).toEqual([667, 333]);
    expect(splitAmounts(1000, [{ shares: 1 }, { shares: 1 }, { shares: 1 }], "shares")).toEqual([
      334, 333, 333,
    ]);
    expect(splitAmounts(999, [{ shares: 0 }, { shares: 3 }], "shares")).toEqual([0, 999]);
    expect(() => splitAmounts(1000, [{ shares: 0 }, { shares: 0 }], "shares")).toThrow(
      "bad_shares",
    );
  });

  it("by amounts, which must already add up", () => {
    expect(splitAmounts(5000, [{ amount_minor: 2000 }, { amount_minor: 3000 }], "amount")).toEqual([
      2000, 3000,
    ]);
    expect(() =>
      splitAmounts(5000, [{ amount_minor: 2000 }, { amount_minor: 2999 }], "amount"),
    ).toThrow("amounts_dont_add_up");
  });

  it("adds up for a thousand awkward totals and shares", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647) % n) + 1;
    for (let k = 0; k < 1000; k++) {
      const total = rnd(100000);
      const parts = Array.from({ length: rnd(9) }, () => ({ shares: rnd(7) }));
      const eq = splitAmounts(total, parts, "equal");
      const sh = splitAmounts(total, parts, "shares");
      expect(eq.reduce((a, b) => a + b, 0)).toBe(total);
      expect(sh.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...eq) - Math.min(...eq)).toBeLessThanOrEqual(1);
    }
  });
});

describe("M16: nudges", () => {
  it("two weeks for lent and borrowed, 30 days for claims, counted from the last payment", () => {
    const base = { amount_minor: 1000, settled_minor: 0, status: "open", payments: null };
    expect(withState({ ...base, kind: "lent", date: "2025-03-01" }, "2025-03-14").nudge).toBe(
      false,
    );
    expect(withState({ ...base, kind: "lent", date: "2025-03-01" }, "2025-03-15").nudge).toBe(true);
    expect(
      withState(
        {
          ...base,
          kind: "lent",
          date: "2025-03-01",
          payments: JSON.stringify([{ date: "2025-03-10" }]),
        },
        "2025-03-20",
      ).nudge,
    ).toBe(false);
    expect(withState({ ...base, kind: "claim", date: "2025-03-01" }, "2025-03-30").nudge).toBe(
      false,
    );
    expect(withState({ ...base, kind: "claim", date: "2025-03-01" }, "2025-03-31").nudge).toBe(
      true,
    );
    expect(
      withState({ ...base, kind: "lent", date: "2025-01-01", status: "settled" }, "2025-06-01")
        .nudge,
    ).toBe(false);
  });
});

async function family() {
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
  const joint = ov.accounts[0].id as string;
  const food = (await m("POST", "categories", { kind: "expense", name: "Eating out" })).body
    .id as string;
  const balances = async () =>
    Object.fromEntries(
      (await m("GET", "overview")).body.accounts.map(
        (a: { name: string; balance_minor: number }) => [a.name, a.balance_minor],
      ),
    );
  const spent = async () =>
    (await m("POST", "report", { spec: { from: "2025-03-01", to: "2025-03-31", by: ["none"] } }))
      .body.totals.GBP ?? 0;
  return { m, joint, food, balances, spent };
}

describe("M16: split a bill", () => {
  it("your share stays spending; the rest is owed to you, one row each, and the bank is unchanged", async () => {
    const { m, joint, food, balances, spent } = await family();
    const meal = (
      await m("POST", "txns", {
        type: "expense",
        account_id: joint,
        amount_minor: 9000,
        date: "2025-03-08",
        category_id: food,
        note: "Pizza night",
      })
    ).body.id;
    const r = await m("POST", "split", { txn_id: meal, people: [{ who: "Jo" }, { who: "Robin" }] });
    expect(r.status).toBe(201);
    expect(r.body.mine).toBe(3000);
    expect(await balances()).toEqual({ "Joint current": 91000, "Owed to me": 6000 });
    expect(await spent()).toBe(3000);
    const list = (await m("GET", "ious")).body.ious;
    expect(
      list.map((x: { who: string; left_minor: number }) => [x.who, x.left_minor]).sort(),
    ).toEqual([
      ["Jo", 3000],
      ["Robin", 3000],
    ]);
    // Robin pays half, then the rest.
    const robin = list.find((x: { who: string }) => x.who === "Robin").id;
    const half = await m("POST", `ious/${robin}/settle`, {
      amount_minor: 1500,
      account_id: joint,
      date: "2025-03-10",
    });
    expect(half.body).toMatchObject({ status: "open", left_minor: 1500, settled_minor: 1500 });
    expect(
      (await m("POST", `ious/${robin}/settle`, { amount_minor: 2000, account_id: joint })).body
        .error,
    ).toBe("more_than_left");
    const rest = await m("POST", `ious/${robin}/settle`, { account_id: joint, date: "2025-03-12" });
    expect(rest.body).toMatchObject({ status: "settled", left_minor: 0, settled_on: "2025-03-12" });
    expect(await balances()).toEqual({ "Joint current": 94000, "Owed to me": 3000 });
    expect(await spent()).toBe(3000); // paying back isn't income or spending
  });

  it("by amounts that don't add up is refused, and nothing changes", async () => {
    const { m, joint, balances } = await family();
    const id = (
      await m("POST", "txns", {
        type: "expense",
        account_id: joint,
        amount_minor: 5000,
        date: "2025-03-08",
      })
    ).body.id;
    const r = await m("POST", "split", {
      txn_id: id,
      mode: "amount",
      me: { amount_minor: 1000 },
      people: [{ who: "Jo", amount_minor: 1000 }],
    });
    expect(r.body.error).toBe("amounts_dont_add_up");
    expect(await balances()).toEqual({ "Joint current": 95000 });
  });
});

describe("M16: owed and owing, and work claims", () => {
  it("lend, borrow, write off: the holding accounts show what's really out", async () => {
    const { m, joint, balances, spent } = await family();
    const lent = (
      await m("POST", "ious", {
        kind: "lent",
        who: "Jo",
        amount_minor: 2000,
        account_id: joint,
        date: "2025-03-02",
      })
    ).body;
    expect(lent).toMatchObject({ kind: "lent", left_minor: 2000, status: "open" });
    const owe = (
      await m("POST", "ious", {
        kind: "borrowed",
        who: "Robin",
        amount_minor: 5000,
        account_id: joint,
        date: "2025-03-03",
      })
    ).body;
    expect(await balances()).toEqual({
      "Joint current": 103000,
      "Owed to me": 2000,
      "I owe": -5000,
    });
    await m("POST", `ious/${owe.id}/settle`, { account_id: joint, date: "2025-03-20" });
    expect(await balances()).toEqual({ "Joint current": 98000, "Owed to me": 2000, "I owe": 0 });
    expect(await spent()).toBe(0);
    const off = await m("POST", `ious/${lent.id}/write-off`, {});
    expect(off.body.status).toBe("written_off");
    expect((await balances())["Owed to me"]).toBe(0);
    expect((await m("POST", `ious/${lent.id}/settle`, { account_id: joint })).body.error).toBe(
      "already_settled",
    );
  });

  it("a claim from an expense leaves spending; claimed, then paid back", async () => {
    const { m, joint, balances, spent } = await family();
    const train = (
      await m("POST", "txns", {
        type: "expense",
        account_id: joint,
        amount_minor: 4250,
        date: "2025-03-05",
        note: "Train to a client",
      })
    ).body.id;
    expect(await spent()).toBe(4250);
    const c = (await m("POST", "ious", { kind: "claim", who: "Brightside Ltd", txn_id: train }))
      .body;
    expect(c).toMatchObject({
      kind: "claim",
      amount_minor: 4250,
      note: "Train to a client",
      status: "open",
    });
    expect(await spent()).toBe(0);
    expect(await balances()).toEqual({ "Joint current": 95750, "Work claims": 4250 });
    expect((await m("POST", `ious/${c.id}/claimed`, { date: "2025-03-06" })).body).toMatchObject({
      status: "claimed",
      claimed_on: "2025-03-06",
    });
    await m("POST", `ious/${c.id}/settle`, { account_id: joint, date: "2025-03-28" });
    expect(await balances()).toEqual({ "Joint current": 100000, "Work claims": 0 });
    // Undo the last change: the claim is open again and the money back in "Work claims".
    const last = (await m("GET", "history")).body.history[0].batch_id;
    expect((await m("POST", `history/${last}/undo`, {})).status).toBe(200);
    expect((await balances())["Work claims"]).toBe(4250);
  });
});
