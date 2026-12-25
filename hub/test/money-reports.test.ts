import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { combine, comparePeriod, monthEnds, readSpec, shiftKey } from "../src/money/reports";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// Every name, shop and amount here is invented. Worked by hand in the comments.

function client(token: string, session: string) {
  return async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      "x-money-session": session,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await handle(
      new Request(`https://hub.test/api/v0/money/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}
const unlock = async (token: string) =>
  (await call("PUT", "/api/v0/money/lock/pin", { token, body: { pin: "275193" } })).body
    .session as string;

async function otherAdult(home: Home) {
  const sam = (
    await call("POST", "/api/v0/people", {
      token: home.token,
      body: { display_name: "Sam", role: "adult" },
    })
  ).body.id;
  const code = (await call("POST", "/api/v0/pair/code", { token: home.token })).body.code;
  const token = (
    await call("POST", "/api/v0/pair", {
      body: { code, device: { kind: "phone", platform: "android", name: "phone", person_id: sam } },
    })
  ).body.token as string;
  return client(token, await unlock(token));
}

/**
 * Jan to Mar 2025 in the Rivers' invented money:
 *   Joint current (GBP, opens £1,000)   Card (GBP)   Holiday euros (EUR, rate 0.85 → GBP)
 *   Jan: groceries 40.00 + 60.00 (Greenleaf), bus 5.00, salary +2,000.00
 *   Feb: groceries 50.00 (Greenleaf, #Holiday), takeaway 20.00 on the card,
 *        a split of 30.00 = groceries 10.00 + bus 20.00, salary +2,000.00
 *   Mar: €100.00 eating out (#Holiday) from the euros = £85.00, a £300 transfer to savings
 */
async function rivers() {
  const home = await setUpHome();
  const m = client(home.token, await unlock(home.token));
  const ov = (
    await m("POST", "setup", {
      base_currency: "GBP",
      accounts: [
        { name: "Joint current", type: "current", opening_minor: 100000 },
        { name: "Card", type: "credit_card", opening_minor: 0 },
        { name: "Rainy day", type: "savings", opening_minor: 0 },
      ],
    })
  ).body;
  const acc = (n: string) => ov.accounts.find((a: { name: string }) => a.name === n).id as string;
  const cat = (n: string) => ov.categories.find((c: { name: string }) => c.name === n).id as string;
  const top = (n: string) =>
    ov.categories.find(
      (c: { name: string; parent_id: string | null }) => c.name === n && !c.parent_id,
    ).id as string;
  const euros = (
    await m("POST", "accounts", { name: "Holiday euros", type: "wallet", currency: "EUR" })
  ).body.id as string;
  await m("PUT", "rates", {
    rates: [{ currency: "EUR", quote: "GBP", date: "2025-01-01", rate: 0.85 }],
  });
  const holiday = (await m("POST", "tags", { name: "Holiday" })).body.id as string;
  const shop = (await m("POST", "payees", { name: "Greenleaf" })).body.id as string;
  const j = acc("Joint current");
  const add = (b: Record<string, unknown>) =>
    m("POST", "txns", { type: "expense", account_id: j, ...b }).then((r) => {
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      return r.body.id as string;
    });
  await add({
    amount_minor: 4000,
    date: "2025-01-05",
    category_id: cat("Groceries"),
    payee_id: shop,
  });
  await add({
    amount_minor: 6000,
    date: "2025-01-20",
    category_id: cat("Groceries"),
    payee_id: shop,
  });
  await add({ amount_minor: 500, date: "2025-01-21", category_id: cat("Public transport") });
  await add({
    type: "income",
    amount_minor: 200000,
    date: "2025-01-28",
    category_id: cat("Salary"),
  });
  await add({
    amount_minor: 5000,
    date: "2025-02-03",
    category_id: cat("Groceries"),
    payee_id: shop,
    tags: [holiday],
  });
  await add({
    amount_minor: 2000,
    date: "2025-02-10",
    category_id: cat("Takeaway"),
    account_id: acc("Card"),
  });
  const split = await add({
    amount_minor: 3000,
    date: "2025-02-14",
    splits: [
      { category_id: cat("Groceries"), amount_minor: 1000 },
      { category_id: cat("Public transport"), amount_minor: 2000 },
    ],
  });
  await add({
    type: "income",
    amount_minor: 200000,
    date: "2025-02-28",
    category_id: cat("Salary"),
  });
  await add({
    amount_minor: 10000,
    date: "2025-03-08",
    category_id: cat("Eating out"),
    account_id: euros,
    tags: [holiday],
  });
  await add({
    type: "transfer",
    amount_minor: 30000,
    date: "2025-03-15",
    transfer_account_id: acc("Rainy day"),
  });
  const run = (spec: Record<string, unknown>) =>
    m("POST", "report", { spec: { from: "2025-01-01", to: "2025-03-31", ...spec } }).then((r) => {
      if (r.status !== 200) throw new Error(JSON.stringify(r.body));
      return r.body;
    });
  return { m, home, acc, cat, top, euros, holiday, shop, split, run };
}

const val = (rows: { keys: string[]; value: number }[], k1: string, k2 = "") =>
  rows.find((r) => r.keys[0] === k1 && r.keys[1] === k2)?.value;

describe("M15: report maths", () => {
  it("settings: defaults, and refuses nonsense", () => {
    const s = readSpec({}, "2025-02-10");
    expect(s).toMatchObject({
      data: "spending",
      from: "2025-02-01",
      to: "2025-02-28",
      by: ["category"],
      measure: "sum",
    });
    expect(() => readSpec({ by: ["colour"] }, "2026-12-24")).toThrow();
    expect(() => readSpec({ by: ["month", "category", "payee"] }, "2026-12-24")).toThrow();
    expect(() => readSpec({ from: "2025-03-01", to: "2025-02-01" }, "2026-12-24")).toThrow();
    expect(() => readSpec({ filters: { accounts: "x" } }, "2026-12-24")).toThrow();
  });

  it("compare periods: whole months, any days, last year", () => {
    expect(comparePeriod("2025-03-01", "2025-03-31", "previous")).toEqual({
      from: "2025-02-01",
      to: "2025-02-28",
    });
    expect(comparePeriod("2025-01-01", "2025-03-31", "previous")).toEqual({
      from: "2024-10-01",
      to: "2024-12-31",
    });
    expect(comparePeriod("2025-03-10", "2025-03-16", "previous")).toEqual({
      from: "2025-03-03",
      to: "2025-03-09",
    });
    expect(comparePeriod("2024-02-01", "2024-02-29", "last_year")).toEqual({
      from: "2023-02-01",
      to: "2023-02-28",
    });
  });

  it("compared time keys move onto this period's calendar", () => {
    expect(shiftKey("month", "2024-12", "2024-12-01", "2025-02-01")).toBe("2025-02");
    expect(shiftKey("month", "2024-03", "2024-01-01", "2025-01-01")).toBe("2025-03");
    expect(shiftKey("quarter", "2024-Q4", "2024-10-01", "2025-01-01")).toBe("2025-Q1");
    expect(shiftKey("year", "2024", "2024-01-01", "2025-01-01")).toBe("2025");
    expect(shiftKey("day", "2025-03-03", "2025-03-03", "2025-03-10")).toBe("2025-03-10");
    expect(shiftKey("category", "abc", "2024-01-01", "2025-01-01")).toBe("abc");
  });

  it("month ends", () => {
    expect(monthEnds("2025-01-15", "2025-03-10")).toEqual([
      "2025-01-31",
      "2025-02-28",
      "2025-03-10",
    ]);
  });

  it("combine: converts, measures, % and running totals; no rate is listed apart", () => {
    const raw = [
      { k1: "food", k2: "", cur: "GBP", total: 6000, n: 2, lo: 1000, hi: 5000 },
      { k1: "food", k2: "", cur: "EUR", total: 2000, n: 1, lo: 2000, hi: 2000 },
      { k1: "bus", k2: "", cur: "GBP", total: 2000, n: 4, lo: 500, hi: 500 },
      { k1: "bus", k2: "", cur: "USD", total: 999, n: 1, lo: 999, hi: 999 },
    ];
    const rates = [{ currency: "EUR", quote: "GBP", date: "2025-01-01", rate: 0.5 }];
    const sum = combine(
      raw,
      { by: ["category"], measure: "sum", each_currency: false },
      "GBP",
      rates,
      "2025-02-01",
    );
    // food = 60.00 + €20.00 × 0.5 = 70.00; bus 20.00; total 90.00
    expect(sum.rows.map((r) => [r.keys[0], r.value, r.pct, r.running])).toEqual([
      ["food", 7000, 77.8, 7000],
      ["bus", 2000, 22.2, 9000],
    ]);
    expect(sum.unconverted).toEqual(["USD"]);
    const avg = combine(
      raw,
      { by: ["category"], measure: "avg", each_currency: false },
      "GBP",
      rates,
      "2025-02-01",
    );
    expect(avg.rows.find((r) => r.keys[0] === "food")!.value).toBe(2333); // 70.00 / 3
    const max = combine(
      raw,
      { by: ["category"], measure: "max", each_currency: false },
      "GBP",
      rates,
      "2025-02-01",
    );
    expect(max.rows.find((r) => r.keys[0] === "food")!.value).toBe(5000);
    const each = combine(
      raw,
      { by: ["category"], measure: "count", each_currency: true },
      "GBP",
      rates,
      "2025-02-01",
    );
    expect(each.rows).toHaveLength(4);
    expect(each.unconverted).toEqual([]);
    // Time groups stay in date order.
    const t = combine(
      [
        { k1: "2025-02", k2: "", cur: "GBP", total: 1, n: 1, lo: 1, hi: 1 },
        { k1: "2025-01", k2: "", cur: "GBP", total: 9, n: 1, lo: 9, hi: 9 },
      ],
      { by: ["month"], measure: "sum", each_currency: false },
      "GBP",
      [],
      "2025-02-28",
    );
    expect(t.rows.map((r) => r.keys[0])).toEqual(["2025-01", "2025-02"]);
  });
});

describe("M15: reports on the hub", () => {
  it("spending by category: splits under their own category, euros converted", async () => {
    const { run, top } = await rivers();
    const r = await run({ by: ["category"] });
    // Food: 40 + 60 + 50 + 20 (takeaway) + 10 (split) + 85 (€100 eating out) = 265.00
    expect(val(r.rows, top("Food"))).toBe(26500);
    // Transport: 5 + 20 (split) = 25.00
    expect(val(r.rows, top("Transport"))).toBe(2500);
    expect(r.totals.GBP).toBe(29000);
    expect(r.rows[0].keys[0]).toBe(top("Food"));
    expect(r.unconverted).toEqual([]);
  });

  it("two levels, count and average; in each currency", async () => {
    const { run, top, cat } = await rivers();
    const r = await run({ by: ["month", "category"] });
    expect(val(r.rows, "2025-01", top("Food"))).toBe(10000);
    expect(val(r.rows, "2025-02", top("Food"))).toBe(8000); // 50 + 20 + 10
    expect(val(r.rows, "2025-03", top("Food"))).toBe(8500);
    expect(r.rows.map((x: { keys: string[] }) => x.keys[0])).toEqual(
      [...r.rows.map((x: { keys: string[] }) => x.keys[0])].sort(),
    );
    const c = await run({ by: ["subcategory"], measure: "count" });
    expect(val(c.rows, cat("Groceries"))).toBe(4); // 40, 60, 50, 10 of the split
    const a = await run({ by: ["subcategory"], measure: "avg" });
    expect(val(a.rows, cat("Groceries"))).toBe(4000); // 160 / 4
    const e = await run({ by: ["currency"], each_currency: true });
    expect(val(e.rows, "EUR")).toBe(10000);
    expect(val(e.rows, "GBP")).toBe(20500);
  });

  it("income against spending by month, and the other groupings", async () => {
    const { run, acc, euros, holiday, shop } = await rivers();
    const both = await run({ data: "both", by: ["month", "type"] });
    expect(val(both.rows, "2025-01", "income")).toBe(200000);
    expect(val(both.rows, "2025-01", "expense")).toBe(-10500);
    const net = await run({ data: "both", by: ["month"] });
    expect(val(net.rows, "2025-02")).toBe(200000 - 10000);
    const byAcc = await run({ by: ["account"] });
    expect(val(byAcc.rows, acc("Card"))).toBe(2000);
    expect(val(byAcc.rows, euros)).toBe(8500);
    const byTag = await run({ by: ["tag"] });
    expect(val(byTag.rows, holiday)).toBe(5000 + 8500);
    expect(val(byTag.rows, "")).toBe(29000 - 13500);
    const byPayee = await run({ by: ["payee"] });
    expect(val(byPayee.rows, shop)).toBe(15000);
    const byWeek = await run({ by: ["week"] });
    expect(val(byWeek.rows, "2025-02-10")).toBe(5000); // takeaway Mon 10th + split Fri 14th
    const byDow = await run({ by: ["dow"], measure: "count" });
    expect(val(byDow.rows, "1")).toBe(3); // Mondays: 20 Jan, 3 Feb, 10 Feb
    const byQ = await run({ by: ["quarter"] });
    expect(val(byQ.rows, "2025-Q1")).toBe(29000);
  });

  it("filters: accounts, categories with their sub-categories, tags any/all/none, payee, amounts, text", async () => {
    const { run, acc, top, holiday, shop, cat } = await rivers();
    const one = (filters: Record<string, unknown>) =>
      run({ by: ["none"], filters }).then((r) => r.totals.GBP ?? 0);
    expect(await one({ accounts: [acc("Card")] })).toBe(2000);
    expect(await one({ categories: [top("Transport")] })).toBe(2500);
    expect(await one({ categories: [cat("Groceries")] })).toBe(16000);
    expect(await one({ tags: [holiday] })).toBe(13500);
    expect(await one({ tags: [holiday], tag_mode: "none" })).toBe(15500);
    expect(await one({ tags: [holiday], tag_mode: "all" })).toBe(13500);
    expect(await one({ payees: [shop] })).toBe(15000);
    expect(await one({ min: 5000 })).toBe(6000 + 5000 + 8500); // 60, 50, €100 (100.00 in its own money)
    expect(await one({ max: 1000 })).toBe(500 + 1000); // bus 5 and the split's 10
    expect(await one({ q: "green" })).toBe(15000);
  });

  it("compare with the period before and last year; budget against actual", async () => {
    const { run, m, top } = await rivers();
    const r = await run({
      from: "2025-02-01",
      to: "2025-02-28",
      by: ["category"],
      compare: "previous",
    });
    expect(r.compare).toMatchObject({
      from: "2025-01-01",
      to: "2025-01-31",
      totals: { GBP: 10500 },
    });
    const food = r.rows.find((x: { keys: string[] }) => x.keys[0] === top("Food"));
    expect(food).toMatchObject({ value: 8000, compare: 10000 });
    const t = await run({
      from: "2025-02-01",
      to: "2025-03-31",
      by: ["month"],
      compare: "previous",
    });
    // Feb–Mar against Dec–Jan: Feb lines up with Dec (nothing), Mar with Jan.
    expect(t.rows.map((x: { compare: number }) => x.compare)).toEqual([0, 10500]);
    expect((await run({ compare: "last_year" })).compare.totals).toEqual({});
    await m("PUT", "budget", {
      date: "2025-02-01",
      lines: [{ target_type: "category", target_id: top("Food"), planned_minor: 9000 }],
    });
    const b = await run({ from: "2025-02-01", to: "2025-02-28", by: ["category"] });
    expect(b.rows.find((x: { keys: string[] }) => x.keys[0] === top("Food")).budget).toBe(9000);
    // Paid on the 25th: the plan runs from the 25th, so only those dates show it.
    await m("PATCH", "settings", { pay_day: 25 });
    await m("PUT", "budget", {
      date: "2025-02-10",
      lines: [{ target_type: "category", target_id: top("Food"), planned_minor: 7000 }],
    });
    const planned = async (from: string, to: string) =>
      (await run({ from, to, by: ["category"] })).rows.find(
        (x: { keys: string[] }) => x.keys[0] === top("Food"),
      )?.budget;
    expect(await planned("2025-01-25", "2025-02-24")).toBe(7000);
    expect(await planned("2025-02-01", "2025-02-28")).toBeUndefined();
    await m("PATCH", "settings", { pay_day: null });
    // Over three months with only February planned, no budget is shown (it would mislead).
    const q = await run({ by: ["category"] });
    expect(q.rows.every((x: { budget?: number }) => x.budget === undefined)).toBe(true);
  });

  it("balances over time and net worth", async () => {
    const { run, acc, euros } = await rivers();
    const r = await run({ data: "balances", by: ["account"] });
    const at = (ym: string, id: string) => val(r.rows, ym, id);
    // Joint: 1000 − 105 + 2000 = 2895.00 at Jan's end; − 80 + 2000 = 4815.00 Feb; − 300 = 4515.00 Mar
    expect(at("2025-01", acc("Joint current"))).toBe(289500);
    expect(at("2025-02", acc("Joint current"))).toBe(481500);
    expect(at("2025-03", acc("Joint current"))).toBe(451500);
    expect(at("2025-03", acc("Rainy day"))).toBe(30000);
    expect(at("2025-03", euros)).toBe(-8500);
    const nw = await run({ data: "balances", by: ["none"] });
    // All in totals: 4515 − 20 (card) + 300 − 85 = 4710.00
    expect(val(nw.rows, "2025-03")).toBe(471000);
    expect(nw.totals.GBP).toBe(471000);
  });

  it("tap through: the entries behind a row", async () => {
    const { m, top, split, holiday } = await rivers();
    const spec = { from: "2025-01-01", to: "2025-03-31", by: ["month", "category"] };
    const e = (await m("POST", "report/entries", { spec, keys: ["2025-02", top("Transport")] }))
      .body;
    expect(e.txns.map((t: { id: string }) => t.id)).toEqual([split]);
    expect(e.txns[0].splits).toHaveLength(2);
    const t = (
      await m("POST", "report/entries", { spec: { ...spec, by: ["tag"] }, keys: [holiday] })
    ).body;
    expect(t.txns.map((x: { date: string }) => x.date)).toEqual(["2025-03-08", "2025-02-03"]);
    expect(
      (await m("POST", "report/entries", { spec: { ...spec, data: "balances" }, keys: [] })).status,
    ).toBe(400);
  });

  it("saved reports: save, pin, rename, remove, undo", async () => {
    const { m } = await rivers();
    const spec = { data: "spending", by: ["payee"], compare: "previous" };
    const c = await m("POST", "reports", { name: "Top shops", spec, pinned: true });
    expect(c.status).toBe(201);
    let list = (await m("GET", "reports")).body.reports;
    expect(list[0]).toMatchObject({ name: "Top shops", pinned: 1 });
    expect(list[0].spec.by).toEqual(["payee"]);
    await m("PATCH", `reports/${c.body.id}`, { name: "Shops", pinned: false });
    expect((await m("GET", "reports")).body.reports[0]).toMatchObject({ name: "Shops", pinned: 0 });
    const d = await m("DELETE", `reports/${c.body.id}`);
    expect((await m("GET", "reports")).body.reports).toEqual([]);
    await m("POST", `history/${d.body.batch_id}/undo`);
    list = (await m("GET", "reports")).body.reports;
    expect(list[0].name).toBe("Shops");
    expect((await m("POST", "reports", { name: "", spec })).status).toBe(400);
    expect((await m("POST", "reports", { name: "x", spec: { by: ["nope"] } })).status).toBe(400);
  });

  it("another adult's private account never counts", async () => {
    const { m, home, run } = await rivers();
    const mine = (
      await m("POST", "accounts", {
        name: "My ISA",
        type: "savings",
        private: true,
        opening_minor: 0,
      })
    ).body.id;
    await m("POST", "txns", {
      type: "expense",
      account_id: mine,
      amount_minor: 77700,
      date: "2025-02-02",
    });
    expect((await run({ by: ["none"] })).totals.GBP).toBe(29000 + 77700);
    const sam = await otherAdult(home);
    const theirs = (
      await sam("POST", "report", { spec: { from: "2025-01-01", to: "2025-03-31", by: ["none"] } })
    ).body;
    expect(theirs.totals.GBP).toBe(29000);
    const bal = (
      await sam("POST", "report", {
        spec: { from: "2025-01-01", to: "2025-03-31", data: "balances", by: ["account"] },
      })
    ).body;
    expect(JSON.stringify(bal.rows)).not.toContain(mine);
    const e = (
      await sam("POST", "report/entries", {
        spec: { from: "2025-02-01", to: "2025-02-28", by: ["none"] },
        keys: [],
      })
    ).body;
    expect(e.txns.map((t: { account_id: string }) => t.account_id)).not.toContain(mine);
  });
});
