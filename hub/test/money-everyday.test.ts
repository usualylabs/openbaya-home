import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { convert, scoreCombo, type Combo } from "../src/money/everyday";
import { nextDate } from "../src/money/model";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// Every name here is invented.

async function req(
  method: string,
  path: string,
  token: string,
  session: string,
  body?: unknown,
  raw?: { type: string; data: Uint8Array },
) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "x-money-session": session,
  };
  let payload: BodyInit | undefined;
  if (raw) {
    headers["content-type"] = raw.type;
    payload = raw.data as unknown as BodyInit;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await handle(
    new Request(`https://hub.test/api/v0/money/${path}`, { method, headers, body: payload }),
    testEnv,
  );
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // binary
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

async function money(home: Home) {
  const session = (
    await call("PUT", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } })
  ).body.session as string;
  const m = (method: string, path: string, body?: unknown) =>
    req(method, path, home.token, session, body);
  const setup = await m("POST", "setup", {
    base_currency: "GBP",
    accounts: [
      { name: "Joint current", type: "current", opening_minor: 100000 },
      { name: "Rainy day", type: "savings", opening_minor: 50000 },
      { name: "Card", type: "credit_card", opening_minor: -20000 },
      { name: "Cash jar", type: "cash", opening_minor: 0 },
      { name: "Car loan", type: "loan", opening_minor: -500000 },
      { name: "Euros", type: "wallet", opening_minor: 10000, currency: "EUR" },
    ],
  });
  const ov = setup.body;
  const acc = (n: string) => ov.accounts.find((a: { name: string }) => a.name === n).id as string;
  const cat = (n: string) => ov.categories.find((c: { name: string }) => c.name === n).id as string;
  const tag = (n: string) => ov.tags.find((c: { name: string }) => c.name === n).id as string;
  const bal = async (n: string) =>
    (await m("GET", "overview")).body.accounts.find((a: { name: string }) => a.name === n)
      .balance_minor as number;
  return { m, session, acc, cat, tag, bal };
}

describe("M12: entries", () => {
  it("keeps a quick expense to finish later, then finishes it", async () => {
    const home = await setUpHome();
    const { m, acc, cat, bal } = await money(home);
    const quick = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      to_finish: true,
      note: "Shop by the station",
    });
    expect(quick.status).toBe(201);
    expect(quick.body.amount_minor).toBe(0);
    expect((await m("GET", "overview")).body.to_finish).toBe(1);
    expect((await m("GET", "txns?to_finish=1")).body.txns).toHaveLength(1);
    // Finishing it (on any device) adds the amount and the category.
    await m("PATCH", `txns/${quick.body.id}`, {
      amount_minor: 2345,
      category_id: cat("Groceries"),
      to_finish: false,
    });
    expect(await bal("Joint current")).toBe(100000 - 2345);
    expect((await m("GET", "txns?to_finish=1")).body.txns).toHaveLength(0);
    // A finished entry needs an amount.
    const bad = await m("PATCH", `txns/${quick.body.id}`, { amount_minor: 0 });
    expect(bad.status).toBe(400);
  });

  it("round-trips every field of the full form", async () => {
    const home = await setUpHome();
    const { m, acc, cat, tag } = await money(home);
    const body = {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 4999,
      original_minor: 5800,
      original_currency: "EUR",
      date: "2026-12-10",
      note: "New kettle",
      description: "ELECTRO WORLD 2041",
      status: "pending",
      return_by: "2027-01-07",
      warranty_until: "2028-12-10",
      shared_with: 2,
      items: [
        { name: "Kettle", price_minor: 3999, category_id: cat("Shopping") },
        { name: "Descaler", price_minor: 1000, category_id: null },
      ],
      tags: [tag("Gift"), tag("One-off")],
      splits: [
        { category_id: cat("Shopping"), amount_minor: 3999 },
        { category_id: cat("Household"), amount_minor: 1000 },
      ],
    };
    const t = await m("POST", "txns", body);
    expect(t.status).toBe(201);
    const got = (await m("GET", `txns?q=kettle`)).body.txns[0];
    expect(got).toMatchObject({
      original_minor: 5800,
      original_currency: "EUR",
      return_by: "2027-01-07",
      warranty_until: "2028-12-10",
      shared_with: 2,
      description: "ELECTRO WORLD 2041",
      status: "pending",
    });
    expect(JSON.parse(got.items)).toHaveLength(2);
    expect(got.tags.sort()).toEqual([tag("Gift"), tag("One-off")].sort());
    expect(got.splits).toHaveLength(2);
    // Clearing them works too.
    await m("PATCH", `txns/${t.body.id}`, {
      return_by: null,
      warranty_until: null,
      items: null,
      shared_with: null,
    });
    const cleared = (await m("GET", `txns?q=kettle`)).body.txns[0];
    expect(cleared).toMatchObject({
      return_by: null,
      warranty_until: null,
      items: null,
      shared_with: null,
    });
  });

  it("notes a possible duplicate within 2 days without blocking", async () => {
    const home = await setUpHome();
    const { m, acc } = await money(home);
    const a = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1500,
      date: "2026-12-10",
    });
    expect(a.body.possible_duplicate).toBeUndefined();
    const b = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1500,
      date: "2026-12-12",
    });
    expect(b.status).toBe(201);
    expect(b.body.possible_duplicate.id).toBe(a.body.id);
    const c = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1500,
      date: "2026-12-15",
    });
    expect(c.body.possible_duplicate).toBeUndefined();
  });

  it("finds entries by payee, note, amount, category or tag, and filters them", async () => {
    const home = await setUpHome();
    const { m, acc, cat, tag } = await money(home);
    const p = (await m("POST", "payees", { name: "Corner Bakery", aliases: ["CRNR BAKERY"] })).body
      .id;
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 450,
      payee_id: p,
      category_id: cat("Eating out"),
    });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 9900,
      note: "school trip",
      tags: [tag("Education")],
    });
    const n = async (q: string) => (await m("GET", `txns?${q}`)).body.txns.length;
    expect(await n("q=bakery")).toBe(1);
    expect(await n("q=crnr")).toBe(1);
    expect(await n("q=4.50")).toBe(1);
    expect(await n("q=eating")).toBe(1);
    expect(await n("q=education")).toBe(1);
    expect(await n("q=trip")).toBe(1);
    expect(await n(`tag_id=${tag("Education")}`)).toBe(1);
    expect(await n(`category_id=${cat("Eating out")}`)).toBe(1);
    expect(await n(`account_id=${acc("Card")}`)).toBe(1);
    expect(await n("q=100%25")).toBe(0);
  });
});

describe("M12: repeats", () => {
  it("works out the next date, keeping month ends", () => {
    expect(nextDate("2026-01-31", "month")).toBe("2026-02-28");
    expect(nextDate("2026-12-15", "month")).toBe("2027-01-15");
    expect(nextDate("2026-12-28", "week")).toBe("2027-01-04");
    expect(nextDate("2024-02-29", "year")).toBe("2025-02-28");
  });

  it("repeat every month makes a repeat, shown as due, added in one tap", async () => {
    const home = await setUpHome();
    const { m, acc, bal } = await money(home);
    const t = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1099,
      date: "2026-10-05",
      note: "Streaming",
      repeat: "month",
    });
    expect(t.status).toBe(201);
    const list = (await m("GET", "recurring")).body.recurring;
    expect(list).toHaveLength(1);
    expect(list[0].next_date).toBe("2026-11-05");
    expect((await m("GET", "overview")).body.due).toHaveLength(1);
    const added = await m("POST", `recurring/${list[0].id}/add`, {});
    expect(added.body.next_date).toBe("2026-12-05");
    expect(await bal("Joint current")).toBe(100000 - 2 * 1099);
    // Undo takes back both the entry and the date.
    await m("POST", `history/${added.body.batch_id}/undo`);
    expect((await m("GET", "recurring")).body.recurring[0].next_date).toBe("2026-11-05");
    // The calendar shows the bill on its day.
    const cal = (await m("GET", "calendar?month=2026-11")).body;
    expect(cal.bills.map((b: { date: string }) => b.date)).toEqual(["2026-11-05"]);
  });
});

describe("M12: transfers and shortcuts", () => {
  it("pays a card, a loan instalment (principal and interest), withdraws cash, and keeps a fee apart", async () => {
    const home = await setUpHome();
    const { m, acc, cat, bal } = await money(home);
    const fees = cat("Bank fees");
    // Pay the credit card.
    await m("POST", "txns/batch", {
      txns: [
        {
          type: "transfer",
          account_id: acc("Joint current"),
          transfer_account_id: acc("Card"),
          amount_minor: 20000,
        },
      ],
    });
    expect(await bal("Card")).toBe(0);
    // A loan instalment of 300: 250 off the loan, 50 interest.
    const loan = await m("POST", "txns/batch", {
      txns: [
        {
          type: "transfer",
          account_id: acc("Joint current"),
          transfer_account_id: acc("Car loan"),
          amount_minor: 25000,
        },
        {
          type: "expense",
          account_id: acc("Joint current"),
          amount_minor: 5000,
          category_id: cat("Interest"),
        },
      ],
    });
    expect(loan.body.ids).toHaveLength(2);
    expect(await bal("Car loan")).toBe(-475000);
    // Withdraw cash with a 2.00 fee.
    await m("POST", "txns/batch", {
      txns: [
        {
          type: "transfer",
          account_id: acc("Joint current"),
          transfer_account_id: acc("Cash jar"),
          amount_minor: 10000,
        },
        { type: "expense", account_id: acc("Joint current"), amount_minor: 200, category_id: fees },
      ],
    });
    expect(await bal("Cash jar")).toBe(10000);
    expect(await bal("Joint current")).toBe(100000 - 20000 - 30000 - 10200);
    // Moving pounds into euros: the received amount differs.
    await m("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint current"),
      transfer_account_id: acc("Euros"),
      amount_minor: 8600,
      received_minor: 10000,
    });
    expect(await bal("Euros")).toBe(20000);
    // One undo takes back the whole instalment.
    await m("POST", `history/${loan.body.batch_id}/undo`);
    expect(await bal("Car loan")).toBe(-500000);
    expect(await bal("Joint current")).toBe(100000 - 20000 - 10200 - 8600);
    expect((await m("POST", "txns/batch", { txns: [] })).status).toBe(400);
  });
});

describe("M12: bulk edit and merges", () => {
  it("sets category and tags on many at once, and one undo puts them all back", async () => {
    const home = await setUpHome();
    const { m, acc, cat, tag, bal } = await money(home);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(
        (
          await m("POST", "txns", {
            type: "expense",
            account_id: acc("Joint current"),
            amount_minor: 100 + i,
            category_id: cat("Groceries"),
            tags: [tag("Gift")],
          })
        ).body.id,
      );
    const r = await m("POST", "txns/bulk", {
      ids,
      set: { category_id: cat("Eating out"), account_id: acc("Card") },
      add_tags: [tag("Holiday")],
      remove_tags: [tag("Gift")],
    });
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(5);
    let list = (await m("GET", "txns")).body.txns;
    expect(
      list.every((t: any) => t.category_id === cat("Eating out") && t.account_id === acc("Card")),
    ).toBe(true);
    expect(list.every((t: any) => t.tags.length === 1 && t.tags[0] === tag("Holiday"))).toBe(true);
    expect(await bal("Card")).toBe(-20000 - 510);
    expect(await bal("Joint current")).toBe(100000);
    const hist = (await m("GET", "history?limit=1")).body.history[0];
    expect(hist).toMatchObject({ entity: "bulk", summary: "Changed 5 entries", can_undo: true });
    await m("POST", `history/${r.body.batch_id}/undo`);
    list = (await m("GET", "txns")).body.txns;
    expect(
      list.every(
        (t: any) => t.category_id === cat("Groceries") && t.account_id === acc("Joint current"),
      ),
    ).toBe(true);
    expect(list.every((t: any) => t.tags.length === 1 && t.tags[0] === tag("Gift"))).toBe(true);
    expect(await bal("Joint current")).toBe(100000 - 510);
  });

  it("deletes many at once and undo brings them back, unless one changed since", async () => {
    const home = await setUpHome();
    const { m, acc, cat, bal } = await money(home);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(
        (
          await m("POST", "txns", {
            type: "expense",
            account_id: acc("Joint current"),
            amount_minor: 1000,
            splits: [
              { category_id: cat("Groceries"), amount_minor: 600 },
              { category_id: cat("Pets"), amount_minor: 400 },
            ],
          })
        ).body.id,
      );
    const del = await m("POST", "txns/bulk", { ids, delete: true });
    expect((await m("GET", "txns")).body.txns).toHaveLength(0);
    expect(await bal("Joint current")).toBe(100000);
    await m("POST", `history/${del.body.batch_id}/undo`);
    const back = (await m("GET", "txns")).body.txns;
    expect(back).toHaveLength(3);
    expect(back[0].splits).toHaveLength(2);
    expect(await bal("Joint current")).toBe(97000);

    const r = await m("POST", "txns/bulk", { ids, set: { status: "pending" } });
    await m("PATCH", `txns/${ids[0]}`, { note: "changed later" });
    const stale = await m("POST", `history/${r.body.batch_id}/undo`);
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("changed_since");
    expect((await m("POST", "txns/bulk", { ids: ["nope"], delete: true })).status).toBe(400);
  });

  it("merges a category into another, moving entries, parts and sub-categories, with undo", async () => {
    const home = await setUpHome();
    const { m, acc, cat } = await money(home);
    const eating = cat("Eating out");
    const takeaway = cat("Takeaway");
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 2000,
      category_id: takeaway,
    });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 1000,
      splits: [
        { category_id: takeaway, amount_minor: 700 },
        { category_id: eating, amount_minor: 300 },
      ],
    });
    const rule = (await m("POST", "rules", { contains: "PIZZA", category_id: takeaway })).body;
    const r = await m("POST", `categories/${takeaway}/merge`, { into: eating });
    expect(r.body.moved).toBe(2);
    let ov = (await m("GET", "overview")).body;
    expect(ov.categories.some((c: any) => c.id === takeaway)).toBe(false);
    expect((await m("GET", `txns?category_id=${eating}`)).body.txns).toHaveLength(2);
    expect((await m("GET", "rules")).body.rules[0].category_id).toBe(eating);
    // Merging a top-level category moves its sub-categories under the target.
    const food = cat("Food");
    const house = cat("Household");
    await m("POST", `categories/${food}/merge`, { into: house });
    ov = (await m("GET", "overview")).body;
    expect(ov.categories.find((c: any) => c.name === "Groceries").parent_id).toBe(house);
    // Undo both, newest first.
    const hist = (await m("GET", "history?entity=bulk")).body.history;
    for (const h of hist) expect((await m("POST", `history/${h.batch_id}/undo`)).status).toBe(200);
    ov = (await m("GET", "overview")).body;
    expect(ov.categories.find((c: any) => c.id === takeaway)).toBeTruthy();
    expect(ov.categories.find((c: any) => c.name === "Groceries").parent_id).toBe(food);
    expect((await m("GET", `txns?category_id=${takeaway}`)).body.txns).toHaveLength(2);
    expect(
      (await m("GET", "rules")).body.rules.find((x: any) => x.id === rule.id).category_id,
    ).toBe(takeaway);
    expect((await m("POST", `categories/${eating}/merge`, { into: cat("Salary") })).status).toBe(
      400,
    );
  });

  it("merges payees: entries move and the old name becomes another name", async () => {
    const home = await setUpHome();
    const { m, acc } = await money(home);
    const a = (await m("POST", "payees", { name: "BAKERY 2041" })).body.id;
    const b = (await m("POST", "payees", { name: "Bakery" })).body.id;
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 300,
      payee_id: a,
    });
    const r = await m("POST", `payees/${a}/merge`, { into: b });
    expect(r.body.moved).toBe(1);
    const ov = (await m("GET", "overview")).body;
    expect(ov.payees.map((p: any) => p.name)).toEqual(["Bakery"]);
    expect(ov.payees[0].aliases).toEqual(["BAKERY 2041"]);
    expect((await m("GET", `txns?payee_id=${b}`)).body.txns).toHaveLength(1);
    await m("POST", `history/${r.body.batch_id}/undo`);
    expect((await m("GET", `txns?payee_id=${a}`)).body.txns).toHaveLength(1);
    expect((await m("GET", "overview")).body.payees).toHaveLength(2);
  });
});

describe("M12: suggestions", () => {
  const base: Combo = {
    payee_id: "p",
    category_id: "c",
    account_id: "a",
    type: "expense",
    n: 10,
    last_date: "2026-12-19",
    same_weekday: 0,
    near_day_of_month: 0,
    near_hour: 0,
    near_amount: 0,
    last_amount: 500,
    last_tags: "[]",
    due_soon: 0,
  };
  it("ranks by frequency, recency, time and amount, and bills due soon", () => {
    const t = "2026-12-20";
    expect(scoreCombo({ ...base, n: 20 }, t)).toBeGreaterThan(scoreCombo(base, t));
    expect(scoreCombo(base, t)).toBeGreaterThan(
      scoreCombo({ ...base, last_date: "2026-06-01" }, t),
    );
    expect(scoreCombo({ ...base, same_weekday: 10, near_hour: 10 }, t)).toBeGreaterThan(
      scoreCombo(base, t),
    );
    expect(scoreCombo({ ...base, near_amount: 10 }, t)).toBeGreaterThan(scoreCombo(base, t));
    expect(scoreCombo({ ...base, n: 1, due_soon: 1 }, t)).toBeGreaterThan(
      scoreCombo({ ...base, n: 3 }, t),
    );
  });

  it("suggests the usual payee with its last amount, quickly with 20,000 entries", async () => {
    const home = await setUpHome();
    const { m, acc, cat } = await money(home);
    const bakery = (await m("POST", "payees", { name: "Corner Bakery" })).body.id;
    const market = (await m("POST", "payees", { name: "Greenleaf Market" })).body.id;
    const rows = [];
    for (let i = 0; i < 20000; i++) {
      const d = new Date(Date.UTC(2026, 0, 1) + (i % 350) * 86400000).toISOString().slice(0, 10);
      const isBakery = i % 4 === 0;
      rows.push({
        id: `bulk-${i}`,
        account_id: acc(isBakery ? "Card" : "Joint current"),
        amount: isBakery ? 450 : 3000 + (i % 50) * 10,
        date: d,
        payee: isBakery ? bakery : market,
        category: cat(isBakery ? "Eating out" : "Groceries"),
      });
    }
    for (let i = 0; i < rows.length; i += 2000)
      await testEnv.DB.prepare(
        `INSERT INTO money_txn (id, household_id, type, account_id, amount_minor, date, payee_id, category_id, status, source, created_at, updated_at)
         SELECT json_extract(value,'$.id'), ?, 'expense', json_extract(value,'$.account_id'), json_extract(value,'$.amount'),
                json_extract(value,'$.date'), json_extract(value,'$.payee'), json_extract(value,'$.category'), 'cleared', 'manual',
                json_extract(value,'$.date') || 'T12:00:00Z', json_extract(value,'$.date') || 'T12:00:00Z'
           FROM json_each(?)`,
      )
        .bind(home.household.id, JSON.stringify(rows.slice(i, i + 2000)))
        .run();
    await m("POST", "rebuild");
    const started = Date.now();
    const s = await m("GET", "suggest?today=2026-12-17&hour=12");
    const took = Date.now() - started;
    expect(s.status).toBe(200);
    expect(s.body.suggestions[0]).toMatchObject({
      payee_id: market,
      category_id: cat("Groceries"),
    });
    expect(took).toBeLessThan(400); // the test runner's own overhead included (about 250 ms on a busy laptop); the query itself is faster
    const typed = (await m("GET", "suggest?q=bake&today=2026-12-17")).body.suggestions;
    expect(typed[0]).toMatchObject({ payee_id: bakery, last_amount: 450, account_id: acc("Card") });
    const recent = (await m("GET", `payees/${bakery}/recent`)).body.txns;
    expect(recent.length).toBeGreaterThan(0);
  });
});

describe("M12: rules, rates, reconciling, receipts and words", () => {
  it("a payee rule names the payee and category from the bank's wording", async () => {
    const home = await setUpHome();
    const { m, acc, cat } = await money(home);
    const p = (await m("POST", "payees", { name: "Hilltop Pizza" })).body.id;
    await m("POST", "rules", { contains: "hilltop", payee_id: p, category_id: cat("Takeaway") });
    const t = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 2400,
      description: "CARD PAYMENT HILLTOP PIZZA LTD",
    });
    expect(t.body).toMatchObject({ payee_id: p, category_id: cat("Takeaway") });
    expect((await m("POST", "rules", { contains: "x" })).status).toBe(400);
  });

  it("converts with the latest rate and lists what has no rate", async () => {
    const rates = [
      { currency: "EUR", quote: "GBP", date: "2026-01-01", rate: 0.8 },
      { currency: "EUR", quote: "GBP", date: "2026-06-01", rate: 0.85 },
      { currency: "GBP", quote: "USD", date: "2026-06-01", rate: 1.25 },
    ];
    expect(convert(10000, "EUR", "GBP", rates, "2026-03-01")).toBe(8000);
    expect(convert(10000, "EUR", "GBP", rates, "2026-12-01")).toBe(8500);
    expect(convert(12500, "USD", "GBP", rates, "2026-12-01")).toBe(10000);
    expect(convert(100, "INR", "GBP", rates, "2026-12-01")).toBeNull();
    expect(convert(100, "EUR", "GBP", rates, "2025-12-01")).toBeNull();

    const home = await setUpHome();
    const { m } = await money(home);
    let nw = (await m("GET", "overview")).body.net_worth;
    expect(nw.unconverted).toHaveLength(1);
    await m("PUT", "rates", {
      rates: [{ currency: "EUR", quote: "GBP", date: "2026-01-01", rate: 0.9 }],
    });
    nw = (await m("GET", "overview")).body.net_worth;
    expect(nw.unconverted).toHaveLength(0);
    expect(nw.minor).toBe(100000 + 50000 - 20000 - 500000 + 9000);
    // Switching the main currency recomputes, and what can't be converted is listed.
    await m("PATCH", "settings", { base_currency: "EUR" });
    nw = (await m("GET", "overview")).body.net_worth;
    expect(nw.currency).toBe("EUR");
    expect(nw.minor).toBe(
      Math.round(100000 / 0.9) +
        Math.round(50000 / 0.9) +
        Math.round(-20000 / 0.9) +
        Math.round(-500000 / 0.9) +
        10000,
    );
    // Online rates are off until turned on.
    expect((await m("POST", "rates/refresh")).body.error).toBe("rates_offline");
    expect(
      (
        await m("PUT", "rates", {
          rates: [{ currency: "EUR", quote: "EUR", date: "2026-01-01", rate: 1 }],
        })
      ).status,
    ).toBe(400);
  });

  it("reconciles with a statement and protects reconciled entries", async () => {
    const home = await setUpHome();
    const { m, acc } = await money(home);
    const j = acc("Joint current");
    const a = (
      await m("POST", "txns", {
        type: "expense",
        account_id: j,
        amount_minor: 1000,
        date: "2026-12-01",
      })
    ).body.id;
    const b = (
      await m("POST", "txns", {
        type: "income",
        account_id: j,
        amount_minor: 5000,
        date: "2026-12-02",
      })
    ).body.id;
    await m("POST", "txns", {
      type: "expense",
      account_id: j,
      amount_minor: 700,
      date: "2026-12-03",
    });
    const start = (await m("GET", `reconcile/${j}?to=2026-12-31`)).body;
    expect(start.start_minor).toBe(100000);
    expect(start.txns).toHaveLength(3);
    const off = await m("POST", `reconcile/${j}`, {
      statement_date: "2026-12-02",
      closing_minor: 104000,
      ids: [a],
    });
    expect(off.status).toBe(409);
    expect(off.body.error).toBe("not_balanced");
    const ok = await m("POST", `reconcile/${j}`, {
      statement_date: "2026-12-02",
      closing_minor: 104000,
      ids: [a, b],
    });
    expect(ok.status).toBe(200);
    const edit = await m("PATCH", `txns/${a}`, { amount_minor: 999 });
    expect(edit.body.error).toBe("reconciled");
    const next = (await m("GET", `reconcile/${j}?to=2026-12-31`)).body;
    expect(next.start_minor).toBe(104000);
    expect(next.txns).toHaveLength(1);
    expect(next.last).toMatchObject({ statement_date: "2026-12-02", closing_minor: 104000 });
  });

  it("keeps a receipt photo with its entry, inside the cap", async () => {
    const home = await setUpHome();
    const { m, acc, session } = await money(home);
    const t = (
      await m("POST", "txns", { type: "expense", account_id: acc("Card"), amount_minor: 645 })
    ).body.id;
    const img = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const up = await req("POST", `txns/${t}/receipts`, home.token, session, undefined, {
      type: "image/jpeg",
      data: img,
    });
    expect(up.status).toBe(201);
    const list = (await m("GET", `txns/${t}/receipts`)).body.receipts;
    expect(list).toHaveLength(1);
    const got = await handle(
      new Request(`https://hub.test/api/v0/money/receipts/${up.body.id}`, {
        headers: { authorization: `Bearer ${home.token}`, "x-money-session": session },
      }),
      testEnv,
    );
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(img);
    const wrong = await req("POST", `txns/${t}/receipts`, home.token, session, undefined, {
      type: "text/html",
      data: img,
    });
    expect(wrong.status).toBe(400);
    await testEnv.DB.prepare("UPDATE money_settings SET receipt_cap_mb = 0").run();
    const full = await req("POST", `txns/${t}/receipts`, home.token, session, undefined, {
      type: "image/jpeg",
      data: img,
    });
    expect(full.body.error).toBe("receipts_full");
    expect((await m("DELETE", `receipts/${up.body.id}`)).status).toBe(204);
  });

  it("keeps a receipt record (what was read) in place of the photo", async () => {
    const home = await setUpHome();
    const { m, acc, session } = await money(home);
    const t = (
      await m("POST", "txns", { type: "expense", account_id: acc("Card"), amount_minor: 645 })
    ).body.id;
    const rec = {
      v: 1,
      shop: "Greenleaf Market",
      date: "2026-12-18",
      total_minor: 645,
      items: [{ name: "Bananas", price_minor: 120 }],
      lines: ["GREENLEAF MARKET", "Bananas 1.20", "TOTAL 6.45"],
    };
    const data = new TextEncoder().encode(JSON.stringify(rec));
    const up = await req("POST", `txns/${t}/receipts`, home.token, session, undefined, {
      type: "application/json",
      data,
    });
    expect(up.status).toBe(201);
    expect(up.body.size).toBeLessThan(1024);
    const list = (await m("GET", `txns/${t}/receipts`)).body.receipts;
    expect(list[0].mime).toBe("application/json");
    expect((await m("GET", `receipts/${up.body.id}`)).body).toEqual(rec);
    for (const bad of [
      { ...rec, v: 2 },
      { ...rec, items: [{ name: "<b>x</b>", price_minor: "1" }] },
      { ...rec, lines: ["x".repeat(500)] },
      "not json",
    ]) {
      const r = await req("POST", `txns/${t}/receipts`, home.token, session, undefined, {
        type: "application/json",
        data: new TextEncoder().encode(typeof bad === "string" ? bad : JSON.stringify(bad)),
      });
      expect(r.body.error).toBe("bad_record");
    }
  });

  it("remembers taught words and a shop's total wording", async () => {
    const home = await setUpHome();
    const { m } = await money(home);
    await m("PUT", "words", { heard: "Bay Curry", means: "Bakery" });
    expect((await m("GET", "words")).body.words).toEqual([{ heard: "bay curry", means: "Bakery" }]);
    await m("DELETE", "words?heard=bay%20curry");
    expect((await m("GET", "words")).body.words).toEqual([]);
    const p = (await m("POST", "payees", { name: "Hilltop Pizza" })).body.id;
    expect((await m("PUT", `payees/${p}/receipt-hint`, { hint: "PAY THIS" })).status).toBe(200);
  });

  it("an account's trend has twelve month-ends and loan progress", async () => {
    const home = await setUpHome();
    const { m, acc } = await money(home);
    await m("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint current"),
      transfer_account_id: acc("Car loan"),
      amount_minor: 25000,
    });
    const tr = (await m("GET", `accounts/${acc("Car loan")}/trend`)).body;
    expect(tr.months).toHaveLength(12);
    expect(tr.months.at(-1).balance_minor).toBe(-475000);
    expect(tr.loan).toEqual({ borrowed_minor: 500000, left_minor: 475000 });
  });
});
