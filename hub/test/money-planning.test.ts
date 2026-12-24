import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import * as P from "../src/money/plan";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// Every name, shop and amount here is invented.

const TODAY = new Date().toISOString().slice(0, 10);
const thisMonth = P.periodOf(TODAY);
const lastMonth = P.periodOf(P.addDays(thisMonth.start, -1));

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

/** A second adult ("Sam") on their own phone, with Money unlocked. */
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

async function money() {
  const home = await setUpHome();
  const m = client(home.token, await unlock(home.token));
  const ov = (
    await m("POST", "setup", {
      base_currency: "GBP",
      accounts: [
        { name: "Joint current", type: "current", opening_minor: 100000 },
        { name: "Rainy day", type: "savings", opening_minor: 50000 },
        { name: "Card", type: "credit_card", opening_minor: -60000 },
        { name: "Car loan", type: "loan", opening_minor: -1000000 },
      ],
    })
  ).body;
  const acc = (n: string) => ov.accounts.find((a: { name: string }) => a.name === n).id as string;
  const cat = (n: string) =>
    ov.categories.find((c: { name: string; parent_id: string | null }) => c.name === n)
      .id as string;
  const top = (n: string) =>
    ov.categories.find(
      (c: { name: string; parent_id: string | null }) => c.name === n && !c.parent_id,
    ).id as string;
  const spend = (
    amount: number,
    date: string,
    category: string,
    extra: Record<string, unknown> = {},
  ) =>
    m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: amount,
      date,
      category_id: category,
      ...extra,
    });
  return { m, acc, cat, top, spend, home };
}

describe("M14: budgets", () => {
  it("lines show spent (sub-categories count to their parent), left, alerts and left to assign", async () => {
    const { m, cat, top, spend } = await money();
    const food = top("Food");
    await spend(30000, thisMonth.start, cat("Groceries"));
    await spend(3500, thisMonth.start, cat("Eating out"));
    await spend(9999, lastMonth.start, cat("Groceries"));
    const put = await m("PUT", "budget", {
      date: TODAY,
      lines: [
        { target_type: "category", target_id: food, planned_minor: 40000, carry: "left" },
        { target_type: "income", planned_minor: 250000 },
      ],
    });
    expect(put.status).toBe(200);
    const b = (await m("GET", `budget?date=${TODAY}&today=${TODAY}`)).body;
    const line = b.lines.find((l: { target_id: string }) => l.target_id === food);
    expect(line).toMatchObject({ spent: 33500, left: 6500, used_pct: 84, alert: 80 });
    expect(b.left_to_assign_minor).toBe(210000);
    expect(b.unplanned_minor).toBe(0);
    expect(b.period).toEqual(thisMonth);
    // Undo of a budget change works like any other.
    expect((await m("POST", `history/${put.body.batch_id}/undo`)).status).toBe(200);
    expect((await m("GET", `budget?date=${TODAY}`)).body.lines).toHaveLength(0);
  });

  it("carries what's left into the next period, and refuses another family's category", async () => {
    const { m, cat, top, spend } = await money();
    await spend(30000, lastMonth.start, cat("Groceries"));
    await m("PUT", "budget", {
      date: lastMonth.start,
      lines: [
        { target_type: "category", target_id: top("Food"), planned_minor: 40000, carry: "left" },
      ],
    });
    await m("PUT", "budget", {
      date: TODAY,
      lines: [
        { target_type: "category", target_id: top("Food"), planned_minor: 40000, carry: "left" },
      ],
    });
    const line = (await m("GET", `budget?date=${TODAY}`)).body.lines[0];
    expect(line).toMatchObject({ carried: 10000, available: 50000 });
    expect(
      (
        await m("PUT", "budget", {
          lines: [{ target_type: "category", target_id: "not-ours", planned_minor: 1 }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await m("PUT", "budget", {
          lines: [{ target_type: "category", target_id: top("Food"), planned_minor: -1 }],
        })
      ).status,
    ).toBe(400);
  });

  it("plan ahead: every pre-fill method", async () => {
    const { m, acc, cat, top, spend } = await money();
    const food = top("Food");
    await spend(30000, lastMonth.start, cat("Groceries"));
    await m("POST", "txns", {
      type: "income",
      account_id: acc("Joint current"),
      amount_minor: 250000,
      date: lastMonth.start,
    });
    const at = (method: string) =>
      m("GET", `budget/prefill?date=${TODAY}&method=${method}`).then((r) => r.body);
    const last = await at("last_period");
    expect(last.lines.find((l: { target_id: string }) => l.target_id === food).planned_minor).toBe(
      30000,
    );
    expect(last.income_minor).toBe(250000);
    expect(
      (await at("avg3")).lines.find((l: { target_id: string }) => l.target_id === food)
        .planned_minor,
    ).toBe(10000);
    expect(
      (await at("avg6")).lines.find((l: { target_id: string }) => l.target_id === food)
        .planned_minor,
    ).toBe(5000);
    expect((await at("last_year")).lines).toEqual([]);
    expect((await at("last_plan")).lines).toEqual([]);
    await m("PUT", "budget", {
      date: lastMonth.start,
      lines: [{ target_type: "category", target_id: food, planned_minor: 45000 }],
    });
    expect((await at("last_plan")).lines).toEqual([
      { target_type: "category", target_id: food, planned_minor: 45000 },
    ]);
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1599,
      date: P.addDays(lastMonth.start, 1),
      category_id: cat("Subscriptions"),
      repeat: "month",
    });
    const rec = await at("recurring");
    expect(
      rec.lines.find((l: { target_id: string }) => l.target_id === top("Leisure"))?.planned_minor,
    ).toBe(1599);
    expect((await m("GET", "budget/prefill?method=guess")).status).toBe(400);
  });

  it("period close makes the next period: keep, actual or a percentage", async () => {
    const { m, cat, top, spend } = await money();
    await spend(45000, thisMonth.start, cat("Groceries"));
    await m("PUT", "budget", {
      date: TODAY,
      lines: [
        { target_type: "category", target_id: top("Food"), planned_minor: 40000 },
        { target_type: "category", target_id: top("Transport"), planned_minor: 10000 },
        { target_type: "category", target_id: top("Leisure"), planned_minor: 20000 },
      ],
    });
    const c = await m("POST", "budget/close", {
      date: TODAY,
      choices: [
        { target_type: "category", target_id: top("Food"), choice: "actual" },
        { target_type: "category", target_id: top("Transport"), choice: "percent", pct: 10 },
      ],
    });
    expect(c.status).toBe(201);
    const next = P.nextPeriod(thisMonth, "month");
    expect(c.body.period).toEqual(next);
    const got = (await m("GET", `budget?date=${next.start}`)).body.lines.map(
      (l: { target_id: string; planned_minor: number }) => [l.target_id, l.planned_minor],
    );
    expect(Object.fromEntries(got)).toEqual({
      [top("Food")]: 45000,
      [top("Transport")]: 11000,
      [top("Leisure")]: 20000,
    });
  });

  it("annual grid: paste a block from a spreadsheet, then read planned and actual", async () => {
    const { m, cat, top, spend } = await money();
    const year = Number(TODAY.slice(0, 4));
    const cells = [top("Food"), top("Transport")].flatMap((id, r) =>
      Array.from({ length: 12 }, (_, i) => ({
        category_id: id,
        month: i + 1,
        planned_minor: (r + 1) * 10000 + i,
      })),
    );
    expect((await m("PUT", "budget/grid", { year, cells })).body.saved).toBe(24);
    // Pasting again over the same cells changes them, no doubles.
    await m("PUT", "budget/grid", {
      year,
      cells: [{ category_id: top("Food"), month: 1, planned_minor: 1 }],
    });
    await spend(1234, `${year}-03-10`, cat("Groceries"));
    const g = (await m("GET", `budget/grid?year=${year}`)).body;
    expect(g.planned[top("Food")]).toEqual([1, ...Array.from({ length: 11 }, (_, i) => 10001 + i)]);
    expect(g.planned[top("Transport")][11]).toBe(20011);
    expect(g.actual[top("Food")][2]).toBe(1234);
    expect(
      (
        await m("PUT", "budget/grid", {
          year,
          cells: [{ category_id: "x", month: 13, planned_minor: 1 }],
        })
      ).status,
    ).toBe(400);
  });
});

describe("M14: repeats", () => {
  it("any schedule; set to post, a due one posts by itself, once", async () => {
    const { m, acc } = await money();
    const t = await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1000,
      date: P.addMonths(TODAY, -2),
      note: "Gym",
      repeat: "fortnight",
    });
    expect(t.status).toBe(201);
    const r = (await m("GET", "recurring")).body.recurring[0];
    expect(r).toMatchObject({ every: "fortnight", kind: "bill", mode: "remind" });
    await m("PATCH", `recurring/${r.id}/plan`, { mode: "post", name: "Gym" });
    // Behind by several dates: a few are added each time it's asked, until it says that's all.
    const runs = [await m("POST", "recurring/run", { today: TODAY })];
    while (runs.at(-1)!.body.more) runs.push(await m("POST", "recurring/run", { today: TODAY }));
    expect(runs.reduce((n, x) => n + x.body.posted, 0)).toBeGreaterThanOrEqual(3);
    expect((await m("POST", "recurring/run", { today: TODAY })).body.posted).toBe(0);
    const after = (await m("GET", "recurring")).body.recurring[0];
    expect(after.next_date > TODAY).toBe(true);
    // Undo takes back what each one posted and the date.
    for (const run of runs.reverse())
      expect((await m("POST", `history/${run.body.batch_id}/undo`)).status).toBe(200);
    expect((await m("GET", "recurring")).body.recurring[0].next_date).toBe(r.next_date);
    expect((await m("PATCH", `recurring/${r.id}`, { every: "last_working_day" })).status).toBe(200);
    expect((await m("PATCH", `recurring/${r.id}`, { every: "daily" })).status).toBe(400);
  });

  it("spots regular payments; Schedule, Ignore and Not recurring", async () => {
    const { m, acc } = await money();
    const j = acc("Joint current");
    const shop = (await m("POST", "payees", { name: "Streamly" })).body.id;
    const gym = (await m("POST", "payees", { name: "Fit Club" })).body.id;
    for (let i = 6; i >= 1; i--) {
      await m("POST", "txns", {
        type: "expense",
        account_id: j,
        amount_minor: 1099,
        date: P.addMonths(TODAY, -i, 3),
        payee_id: shop,
      });
      await m("POST", "txns", {
        type: "expense",
        account_id: j,
        amount_minor: 3000,
        date: P.addMonths(TODAY, -i, 12),
        payee_id: gym,
      });
    }
    const found = (await m("GET", "recurring/detect")).body.detected;
    expect(found.map((d: { key: string }) => d.key).sort()).toEqual([shop, gym].sort());
    const s = found.find((d: { key: string }) => d.key === shop);
    expect(s).toMatchObject({ every: "month", amount_minor: 1099 });
    expect(
      (
        await m("POST", "recurring/detect", {
          key: shop,
          account_id: j,
          decision: "schedule",
          every: "month",
          amount_minor: 1099,
          next_date: s.next_date,
          kind: "subscription",
          name: "Streamly",
        })
      ).status,
    ).toBe(201);
    await m("POST", "recurring/detect", { key: gym, account_id: j, decision: "not_recurring" });
    expect((await m("GET", "recurring/detect")).body.detected).toEqual([]);
  });

  it("subscriptions: monthly and yearly cost, a price change and a trial ending", async () => {
    const { m, acc } = await money();
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1099,
      date: TODAY,
      note: "Streamly",
      repeat: "month",
    });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 6000,
      date: TODAY,
      note: "Cloudbox",
      repeat: "year",
    });
    const [a, b] = (await m("GET", "recurring")).body.recurring;
    for (const r of [a, b]) await m("PATCH", `recurring/${r.id}/plan`, { kind: "subscription" });
    const monthly = [a, b].find((r) => r.every === "month");
    await m("PATCH", `recurring/${monthly.id}/plan`, {
      amount_minor: 1299,
      trial_end: P.addDays(TODAY, 3),
    });
    const s = (await m("GET", `subscriptions?today=${TODAY}`)).body;
    expect(s.monthly_minor).toBe(1299 + 500);
    expect(s.yearly_minor).toBe((1299 + 500) * 12);
    const sub = s.subscriptions.find((x: { id: string }) => x.id === monthly.id);
    expect(sub.price_change).toMatchObject({ from: 1099, to: 1299 });
    expect(sub.trial_ends_soon).toBe(true);
  });
});

describe("M14: forecast, goals, round-ups, pot, no-spend", () => {
  it("forecast warns before an account runs low", async () => {
    const { m, acc } = await money();
    await m("PATCH", "settings", {}).catch(() => null);
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 120000,
      date: P.addMonths(TODAY, -1),
      note: "Rent",
      repeat: "month",
    });
    const f = (await m("GET", `forecast?days=60&today=${TODAY}`)).body;
    const cur = f.accounts.find((a: { id: string }) => a.id === acc("Joint current"));
    expect(cur.points).toHaveLength(61);
    expect(f.warnings.map((w: { account_id: string }) => w.account_id)).toContain(
      acc("Joint current"),
    );
    expect(f.coming[0]).toMatchObject({ label: "Rent", amount_minor: 120000 });
  });

  it("a goal with a monthly transfer: progress, pause and remove", async () => {
    const { m, acc } = await money();
    const g = await m("POST", "goals", {
      name: "Holiday",
      target_minor: 120000,
      by_date: P.addMonths(TODAY, 12),
      account_id: acc("Rainy day"),
      start_minor: 20000,
      monthly: { from_account_id: acc("Joint current") },
    });
    expect(g.status).toBe(201);
    let goal = (await m("GET", "goals")).body.goals[0];
    expect(goal).toMatchObject({ saved_minor: 20000, pct: 17, done: false });
    expect(goal.monthly_minor).toBeGreaterThan(0);
    const rep = (await m("GET", "recurring")).body.recurring.find(
      (r: { goal_id: string }) => r.goal_id === g.body.id,
    );
    expect(rep).toMatchObject({ kind: "goal", mode: "post", every: "month" });
    // Its transfer counts towards the goal once posted.
    await m("PATCH", `recurring/${rep.id}`, { next_date: TODAY });
    await m("POST", "recurring/run", { today: TODAY });
    goal = (await m("GET", "goals")).body.goals[0];
    expect(goal.saved_minor).toBe(20000 + rep.template.amount_minor);
    await m("PATCH", `goals/${g.body.id}`, { state: "paused" });
    expect(
      (await m("GET", "recurring")).body.recurring.find((r: { id: string }) => r.id === rep.id)
        .active,
    ).toBe(0);
    await m("DELETE", `goals/${g.body.id}`);
    expect((await m("GET", "goals")).body.goals).toEqual([]);
  });

  it("round-ups: what's waiting, moved to savings (towards a goal)", async () => {
    const { m, acc } = await money();
    await m("PATCH", `accounts/${acc("Joint current")}`, { round_ups: true });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 197,
      date: TODAY,
    });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 1050,
      date: TODAY,
    });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Card"),
      amount_minor: 199,
      date: TODAY,
    });
    const r = (await m("GET", `roundups?today=${TODAY}`)).body;
    expect(r.accounts).toHaveLength(1);
    expect(r.accounts[0].pending_minor).toBe(3 + 50);
    expect(r.month_minor).toBe(53);
    const goal = (
      await m("POST", "goals", { name: "Rainy", target_minor: 10000, account_id: acc("Rainy day") })
    ).body.id;
    const s = await m("POST", "roundups/sweep", { to_account_id: acc("Rainy day"), goal_id: goal });
    expect(s.body.moved_minor).toBe(53);
    expect((await m("GET", `roundups?today=${TODAY}`)).body.accounts[0].pending_minor).toBe(0);
    expect((await m("GET", "goals")).body.goals[0]).toMatchObject({
      saved_minor: 53,
      roundups_minor: 53,
    });
  });

  it("bills pot: monthly amount from yearly and quarterly bills", async () => {
    const { m, acc } = await money();
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 48000,
      date: P.addMonths(TODAY, -11),
      note: "Car insurance",
      repeat: "year",
    });
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 12000,
      date: P.addMonths(TODAY, -2),
      note: "Water",
      repeat: "quarter",
    });
    const p = (await m("GET", `pot?today=${TODAY}`)).body;
    expect(p.monthly_minor).toBe(4000 + 4000);
    expect(p.bills).toHaveLength(2);
    expect(p.short.map((s: { label: string }) => s.label)).toContain("Car insurance");
  });

  it("no-spend days: bills and fixed costs don't count", async () => {
    const { m, acc, cat } = await money();
    const month = TODAY.slice(0, 7);
    const d1 = `${month}-01`;
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 500,
      date: d1,
      category_id: cat("Groceries"),
    });
    const rent = cat("Rent or mortgage");
    expect((await m("PATCH", `categories/${rent}`, { fixed: true })).status).toBe(200);
    await m("POST", "txns", {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 90000,
      date: `${month}-02`,
      category_id: rent,
    });
    const before = (await m("GET", `nospend?month=${month}&today=${TODAY}`)).body;
    expect(before.days).not.toContain(d1);
    expect(before.count).toBe(Number(TODAY.slice(8, 10)) - 1);
  });
});

describe("M14: cards, loans and the debt plan", () => {
  it("card terms give the cycle; loan terms the schedule and an overpayment what-if", async () => {
    const { m, acc } = await money();
    expect((await m("GET", `accounts/${acc("Card")}/plan`)).body.set_up).toBe(false);
    expect(
      (
        await m("PATCH", `accounts/${acc("Card")}`, {
          meta: { limit_minor: 300000, statement_day: 40, due_day: 22 },
        })
      ).status,
    ).toBe(400);
    await m("PATCH", `accounts/${acc("Card")}`, {
      meta: { limit_minor: 300000, statement_day: 28, due_day: 22, rate_pct: 22 },
    });
    const c = (await m("GET", `accounts/${acc("Card")}/plan?today=${TODAY}`)).body;
    expect(c).toMatchObject({ type: "card", set_up: true, used_pct: 20 });
    expect(c.due_date > c.statement_date).toBe(true);
    await m("PATCH", `accounts/${acc("Car loan")}`, {
      meta: { principal_minor: 1000000, rate_pct: 5, months: 12, start_date: "2027-01-31" },
    });
    const l = (await m("GET", `accounts/${acc("Car loan")}/plan?today=2026-12-20&overpay=50000`))
      .body;
    expect(l.schedule).toHaveLength(12);
    expect(l.next).toMatchObject({ date: "2027-01-31", payment: 85607 });
    expect(l.overpay.interest_saved_minor).toBeGreaterThan(0);
    expect(l.overpay.end_date < l.end_date).toBe(true);
  });

  it("debt plan for each order, and 'make it my plan' adds a budget line", async () => {
    const { m, acc } = await money();
    await m("PATCH", `accounts/${acc("Card")}`, {
      meta: { rate_pct: 22, statement_day: 1, due_day: 20 },
    });
    await m("PATCH", `accounts/${acc("Car loan")}`, { meta: { rate_pct: 7, min_minor: 20000 } });
    const ids = [acc("Card"), acc("Car loan")];
    for (const order of ["avalanche", "snowball", "custom"]) {
      const p = (
        await m("POST", "debt-plan", {
          account_ids: ids,
          monthly_minor: 60000,
          order,
          custom: [acc("Car loan"), acc("Card")],
        })
      ).body;
      expect(p.ok).toBe(true);
      expect(p.debt_free).toBeTruthy();
    }
    expect(
      (await m("POST", "debt-plan", { account_ids: ids, monthly_minor: 100, order: "avalanche" }))
        .body,
    ).toMatchObject({ ok: false, reason: "below_minimums" });
    expect(
      (await m("POST", "debt-plan", { account_ids: [acc("Rainy day")], monthly_minor: 100 }))
        .status,
    ).toBe(400);
    await m("POST", "debt-plan", {
      account_ids: ids,
      monthly_minor: 60000,
      order: "avalanche",
      make_plan: true,
    });
    const lines = (await m("GET", "budget")).body.lines;
    expect(lines).toHaveLength(1);
    expect(lines[0].planned_minor).toBe(60000);
  });

  it("Money's home summary answers in one go", async () => {
    const { m } = await money();
    const s = await m("GET", `plan/summary?today=${TODAY}`);
    expect(s.status).toBe(200);
    expect(Object.keys(s.body).sort()).toEqual([
      "budget",
      "cards",
      "forecast",
      "goals",
      "nospend",
      "pot",
      "roundups",
      "subscriptions",
    ]);
  });
});

describe("M14: another adult's private account stays private", () => {
  it("planning never shows or uses it", async () => {
    const { m, acc, top, home } = await money();
    const mine = (
      await m("POST", "accounts", {
        name: "My ISA",
        type: "savings",
        private: true,
        opening_minor: 1000,
      })
    ).body.id;
    await m("POST", "txns", {
      type: "expense",
      account_id: mine,
      amount_minor: 7777,
      date: TODAY,
      note: "Secret",
      repeat: "month",
    });
    await m("POST", "goals", { name: "Mine", target_minor: 5000, account_id: mine });
    const sam = await otherAdult(home);
    await sam("PUT", "budget", {
      date: TODAY,
      lines: [{ target_type: "total", planned_minor: 100000 }],
    });
    expect((await sam("GET", `budget?date=${TODAY}`)).body.spent_minor).toBe(0);
    expect(
      (await sam("GET", "forecast")).body.accounts.map((a: { id: string }) => a.id),
    ).not.toContain(mine);
    expect((await sam("GET", "forecast")).body.coming).toEqual([]);
    expect((await sam("GET", "subscriptions")).body.monthly_minor).toBe(0);
    expect((await sam("GET", `accounts/${mine}/plan`)).status).toBe(404);
    expect(
      (await sam("POST", "goals", { name: "x", target_minor: 1, account_id: mine })).status,
    ).toBe(400);
    expect((await sam("POST", "roundups/sweep", { to_account_id: mine })).status).toBe(400);
    expect(JSON.stringify((await sam("GET", "goals")).body)).not.toContain(mine);
    const hidden = (await m("GET", "goals")).body.goals[0].id;
    expect((await sam("PATCH", `goals/${hidden}`, { name: "x" })).status).toBe(404);
    expect((await sam("DELETE", `goals/${hidden}`)).status).toBe(404);
    expect(
      (await sam("POST", "roundups/sweep", { to_account_id: acc("Rainy day"), goal_id: hidden }))
        .status,
    ).toBe(400);
    expect(top("Food")).toBeTruthy();
    expect(acc("Joint current")).toBeTruthy();
  });
});
