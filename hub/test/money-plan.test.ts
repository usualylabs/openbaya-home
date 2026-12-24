import { describe, expect, it } from "vitest";
import * as P from "../src/money/plan";

// Every amount and name here is invented.

describe("M14: periods", () => {
  it("months start on pay day, short months on their last day", () => {
    expect(P.periodOf("2026-12-20")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(P.periodOf("2026-12-20", "month", 25)).toEqual({
      start: "2026-11-25",
      end: "2026-12-24",
    });
    expect(P.periodOf("2026-12-25", "month", 25)).toEqual({
      start: "2026-12-25",
      end: "2027-01-24",
    });
    expect(P.periodOf("2027-02-28", "month", 31)).toEqual({
      start: "2027-02-28",
      end: "2027-03-30",
    });
    expect(P.periodOf("2027-01-31", "month", 31)).toEqual({
      start: "2027-01-31",
      end: "2027-02-27",
    });
    expect(P.periodOf("2026-08-14", "quarter")).toEqual({ start: "2026-07-01", end: "2026-09-30" });
    expect(P.periodOf("2028-02-29", "year")).toEqual({ start: "2028-01-01", end: "2028-12-31" });
    expect(P.nextPeriod({ start: "2026-11-25", end: "2026-12-24" }, "month", 25)).toEqual({
      start: "2026-12-25",
      end: "2027-01-24",
    });
  });
});

describe("M14: splits always add up", () => {
  it("even and weighted, for awkward totals", () => {
    for (const [total, n] of [
      [100000, 3],
      [1, 12],
      [99999, 7],
      [-1000, 3],
      [0, 4],
      [12345, 12],
    ] as const) {
      const parts = P.splitEvenly(total, n);
      expect(parts).toHaveLength(n);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
    }
    expect(P.splitEvenly(100000, 3)).toEqual([33334, 33333, 33333]);
    const w = P.splitByWeights(120000, [3, 1, 0, 2]);
    expect(w).toEqual([60000, 20000, 0, 40000]);
    expect(P.splitByWeights(1000, [1, 1, 1]).reduce((a, b) => a + b)).toBe(1000);
    // A yearly plan by last year's pattern; no pattern → evenly.
    const year = P.spreadPlan(240000, 12, [10, 10, 10, 10, 10, 10, 30, 30, 10, 10, 10, 40]);
    expect(year.reduce((a, b) => a + b)).toBe(240000);
    expect(year[6]).toBe(37895); // 30 of 190
    expect(P.spreadPlan(240000, 12, Array(12).fill(0))).toEqual(Array(12).fill(20000));
  });
});

describe("M14: budget lines", () => {
  const period = { start: "2026-12-01", end: "2026-12-31" };
  it("spent, left, safe per day and alerts", () => {
    const s = P.lineStatus(40000, 32500, { today: "2026-12-20", period });
    expect(s).toMatchObject({
      available: 40000,
      left: 7500,
      used_pct: 81,
      alert: 80,
      safe_per_day: 625,
    });
    expect(P.lineStatus(40000, 41000, { today: "2026-12-20", period })).toMatchObject({
      left: -1000,
      alert: 100,
      safe_per_day: 0,
    });
    expect(P.lineStatus(40000, 1000).alert).toBeNull();
    expect(P.lineStatus(0, 500).used_pct).toBe(100);
    expect(P.lineStatus(40000, 30000, { alerts: [50, 90] }).alert).toBe(50);
  });
  it("carry over: none, what's left, or both ways", () => {
    const under = P.lineStatus(40000, 30000);
    const over = P.lineStatus(40000, 45000);
    expect(P.carryOut("none", under)).toBe(0);
    expect(P.carryOut("left", under)).toBe(10000);
    expect(P.carryOut("left", over)).toBe(0);
    expect(P.carryOut("both", over)).toBe(-5000);
    expect(P.lineStatus(40000, 0, { carried: -5000 }).available).toBe(35000);
  });
});

describe("M14: plan ahead and close", () => {
  it("every pre-fill method", () => {
    const src = {
      history: [30000, 36000, 24000, 30000, 30000, 30000],
      lastYear: 28000,
      recurring: 1599,
      lastPlan: 32000,
    };
    expect(P.prefill("recurring", src)).toBe(1599);
    expect(P.prefill("last_period", src)).toBe(30000);
    expect(P.prefill("avg3", src)).toBe(30000);
    expect(P.prefill("avg6", src)).toBe(30000);
    expect(P.prefill("avg3", { history: [100, 200] })).toBe(150);
    expect(P.prefill("last_year", src)).toBe(28000);
    expect(P.prefill("last_plan", src)).toBe(32000);
    expect(P.prefill("avg6", {})).toBe(0);
    expect(P.leftToAssign(300000, [120000, 80000, 100000])).toBe(0);
    expect(P.leftToAssign(300000, [120000])).toBe(180000);
  });
  it("period close: keep, actual or a percentage", () => {
    expect(P.closeLine("keep", 40000, 45000)).toBe(40000);
    expect(P.closeLine("actual", 40000, 45000)).toBe(45000);
    expect(P.closeLine("percent", 40000, 45000, 10)).toBe(44000);
    expect(P.closeLine("percent", 40000, 0, -25)).toBe(30000);
  });
});

describe("M14: schedules across month ends and leap years", () => {
  it("monthly keeps its day; the 31st never drifts", () => {
    let d = "2027-01-31";
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) seen.push((d = P.nextOn(d, "month", 31)));
    expect(seen).toEqual(["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    expect(P.nextOn("2028-01-30", "month", 30)).toBe("2028-02-29");
    expect(P.nextOn("2028-02-29", "year", 29)).toBe("2029-02-28");
    expect(P.nextOn("2029-02-28", "year", 29)).toBe("2030-02-28");
    expect(P.nextOn("2031-02-28", "year", 29)).toBe("2032-02-29");
    expect(P.nextOn("2026-11-30", "quarter", 30)).toBe("2027-02-28");
    expect(P.nextOn("2026-12-28", "week")).toBe("2027-01-04");
    expect(P.nextOn("2026-12-28", "fortnight")).toBe("2027-01-11");
  });
  it("last working day skips weekends", () => {
    expect(P.lastWorkingDay("2027-01-10")).toBe("2027-01-29"); // 31st is a Sunday
    expect(P.nextOn("2027-01-29", "last_working_day")).toBe("2027-02-26");
    expect(P.lastWorkingDay("2026-12-01")).toBe("2026-12-31");
  });
  it("occurrences and monthly cost", () => {
    expect(P.occurrences("2027-01-31", "month", "2027-04-30", 31)).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
    ]);
    expect(P.monthlyCost(1000, "week")).toBe(4333);
    expect(P.monthlyCost(12000, "year")).toBe(1000);
    expect(P.monthlyCost(30000, "quarter")).toBe(10000);
  });
});

describe("M14: spotting regular payments", () => {
  const months = (n: number, start: string, amount: number, key: string, day = 3) =>
    Array.from({ length: n }, (_, i) => ({
      date: P.addMonths(start, i, day),
      amount_minor: -amount,
      key,
      account_id: "a1",
      label: key,
    }));
  it("finds monthly and yearly payments, ignores one-offs and irregular ones", () => {
    const rows = [
      ...months(8, "2026-05-03", 1099, "Streamly"),
      ...months(3, "2024-06-10", 4999, "Cloudbox", 10).map((r, i) => ({
        ...r,
        date: P.addMonths("2024-06-10", 12 * i),
      })),
      { date: "2026-07-01", amount_minor: -9999, key: "One-off shop", account_id: "a1" },
      { date: "2026-08-01", amount_minor: -9999, key: "One-off shop", account_id: "a1" },
      ...["2026-06-01", "2026-06-09", "2026-08-20", "2026-11-02"].map((date) => ({
        date,
        amount_minor: -1500,
        key: "Corner Bakery",
        account_id: "a1",
      })),
    ];
    const found = P.detectRecurring(rows);
    expect(found.map((f) => [f.key, f.every])).toEqual([
      ["Cloudbox", "year"],
      ["Streamly", "month"],
    ]);
    expect(found[1]).toMatchObject({ amount_minor: 1099, next_date: "2027-01-03", count: 8 });
  });
  it("amounts within 10% count; a price rise is noticed", () => {
    const wobble = months(6, "2026-06-15", 4000, "Energy Co", 15).map((r, i) => ({
      ...r,
      amount_minor: -[4000, 4200, 3800, 4100, 3900, 4000][i]!,
    }));
    expect(P.detectRecurring(wobble)[0]!.every).toBe("month");
    const rise = months(6, "2026-06-03", 1099, "Streamly").map((r, i) =>
      i === 5 ? { ...r, amount_minor: -1299 } : r,
    );
    expect(P.detectRecurring(rise)[0]!.price_change).toEqual({
      from: 1099,
      to: 1299,
      date: "2026-11-03",
    });
    expect(
      P.detectRecurring(
        months(5, "2026-01-03", 1000, "Wild", 3).map((r, i) => ({
          ...r,
          amount_minor: -[1000, 3000, 500, 8000, 200][i]!,
        })),
      ),
    ).toEqual([]);
  });
});

describe("M14: forecast", () => {
  it("adds repeats day by day and finds the first low day", () => {
    const f = P.forecast(
      { cur: 50000, sav: 0 },
      [
        { account_id: "cur", date: "2027-01-01", amount_minor: -120000, label: "Rent" },
        { account_id: "cur", date: "2026-12-25", amount_minor: 200000, label: "Pay" },
        { account_id: "cur", date: "2026-12-22", amount_minor: -60000, label: "Card" },
        {
          account_id: "cur",
          date: "2026-12-23",
          amount_minor: -10000,
          label: "Save",
          to_account_id: "sav",
        },
        { account_id: "cur", date: "2027-06-01", amount_minor: -1, label: "Too far" },
      ],
      "2026-12-20",
      30,
    );
    expect(f.cur!.low_on).toBe("2026-12-22");
    expect(f.cur!.lowest).toEqual({ date: "2026-12-23", balance: -20000 });
    expect(f.cur!.points.at(-1)!.balance).toBe(50000 - 60000 - 10000 + 200000 - 120000);
    expect(f.sav!.points.at(-1)!.balance).toBe(10000);
    expect(f.cur!.points).toHaveLength(31);
    expect(P.forecast({ cur: 50000 }, [], "2026-12-20", 30, { cur: 60000 }).cur!.low_on).toBe(
      "2026-12-20",
    ); // already low today
  });
});

describe("M14: savings goals and round-ups", () => {
  it("what to put by each month, and when it's reached", () => {
    expect(P.goalMonthly(300000, 60000, "2026-12-20", "2027-12-20")).toEqual({
      months: 13,
      monthly: 18462,
      done: false,
    });
    expect(P.goalMonthly(300000, 60000, "2026-12-20", "2027-12-01")).toEqual({
      months: 12,
      monthly: 20000,
      done: false,
    });
    expect(P.goalMonthly(100000, 120000, "2026-12-20", "2027-06-01").done).toBe(true);
    expect(P.goalMonthly(100000, 0, "2026-12-20", null).monthly).toBeNull();
    expect(P.goalMonthly(100000, 0, "2026-12-20", "2026-12-21")).toMatchObject({
      months: 1,
      monthly: 100000,
    });
    expect(P.goalReachedOn(100000, 40000, 20000, "2026-12-20")).toBe("2027-03-20");
    expect(P.goalReachedOn(100000, 40000, 0, "2026-12-20")).toBeNull();
  });
  it("round-ups across currencies", () => {
    expect(P.roundUp(197, "GBP")).toBe(3);
    expect(P.roundUp(-197, "EUR")).toBe(3);
    expect(P.roundUp(500, "USD")).toBe(0);
    expect(P.roundUp(1, "GBP")).toBe(99);
    expect(P.roundUp(197, "JPY")).toBe(3);
    expect(P.roundUp(1234, "JPY")).toBe(6);
    expect(P.roundUp(1230, "jpy")).toBe(0);
  });
});

describe("M14: bills pot", () => {
  it("monthly amount, and a warning a month before a bill it won't cover", () => {
    const bills = [
      { label: "Car insurance", amount_minor: 48000, every: "year", next_date: "2027-01-10" },
      { label: "TV licence", amount_minor: 17450, every: "year", next_date: "2027-09-01" },
      { label: "Water", amount_minor: 12000, every: "quarter", next_date: "2027-03-01" },
    ];
    const pot = P.billsPot(bills, 30000, "2026-12-20");
    expect(pot.monthly).toBe(4000 + 1454 + 4000);
    expect(pot.short).toEqual([{ label: "Car insurance", date: "2027-01-10", need: 18000 }]);
    expect(P.billsPot(bills, 60000, "2026-12-20").short).toEqual([]);
  });
});

describe("M14: no-spend days", () => {
  it("counts days without everyday spending, and the current streak", () => {
    const r = P.noSpendDays(new Set(["2026-12-02", "2026-12-05"]), "2026-12-01", "2026-12-08");
    expect(r.days).toEqual([
      "2026-12-01",
      "2026-12-03",
      "2026-12-04",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
    ]);
    expect(r.streak).toBe(3);
  });
});

describe("M14: credit card cycles across month ends", () => {
  const terms = {
    limit_minor: 300000,
    statement_day: 28,
    due_day: 22,
    min_pct: 3,
    min_floor_minor: 2500,
  };
  it("statement, unbilled, due date and minimum", () => {
    // Statement on 28 Nov: owed £600. Since: spent £50 on 1 Dec, paid nothing.
    const c = P.cardCycle(
      terms,
      -65000,
      [
        { date: "2026-11-20", amount_minor: -60000 },
        { date: "2026-12-01", amount_minor: -5000 },
      ],
      "2026-12-17",
    );
    expect(c).toMatchObject({
      statement_date: "2026-11-28",
      statement_minor: 60000,
      unbilled_minor: 5000,
      due_date: "2026-12-22",
      days_to_due: 5,
      minimum_minor: 2500,
      cleared: false,
      used_pct: 22,
      remind: true,
    });
    const paid = P.cardCycle(
      terms,
      -5000,
      [
        { date: "2026-12-01", amount_minor: -5000 },
        { date: "2026-12-18", amount_minor: 60000 },
      ],
      "2026-12-21",
    );
    expect(paid).toMatchObject({
      statement_minor: 60000,
      cleared: true,
      paid_in_full: true,
      remind: false,
    });
  });
  it("a statement day past a short month's end, and a due day before the statement day", () => {
    const c = P.cardCycle({ statement_day: 31, due_day: 25 }, -100000, [], "2027-02-28");
    expect(c.statement_date).toBe("2027-02-28");
    expect(c.due_date).toBe("2027-03-25");
    expect(c.minimum_minor).toBe(3000);
    expect(
      P.cardCycle({ statement_day: 31, due_day: 25 }, -100000, [], "2027-02-27").statement_date,
    ).toBe("2027-01-31");
  });
});

describe("M14: loans against worked examples", () => {
  it("£10,000 at 5% over 12 months", () => {
    expect(P.payment(1000000, 5, 12)).toBe(85607);
    const s = P.loanSchedule({
      principal_minor: 1000000,
      rate_pct: 5,
      months: 12,
      start_date: "2027-01-31",
    });
    expect(s).toHaveLength(12);
    expect(s[0]).toMatchObject({
      interest: 4167,
      principal: 81440,
      owed: 918560,
      date: "2027-01-31",
    });
    expect(s[1]!.date).toBe("2027-02-28");
    expect(s[2]!.date).toBe("2027-03-31");
    expect(s.at(-1)!.owed).toBe(0);
    expect(s.reduce((a, i) => a + i.principal, 0)).toBe(1000000);
    const total = s.reduce((a, i) => a + i.interest, 0);
    expect(total).toBeGreaterThan(27200);
    expect(total).toBeLessThan(27350);
  });
  it("no interest, a rate change, an overpayment, and today's position", () => {
    expect(P.payment(120000, 0, 12)).toBe(10000);
    const base = { principal_minor: 1000000, rate_pct: 5, months: 12, start_date: "2027-01-15" };
    const up = P.loanSchedule({ ...base, rate_changes: [{ from: "2027-07-01", rate_pct: 8 }] });
    expect(up[6]!.rate_pct).toBe(8);
    expect(up[6]!.payment).toBeGreaterThan(up[5]!.payment);
    expect(up.at(-1)!.owed).toBe(0);
    const over = P.loanSchedule({ ...base, overpay_minor: 50000 });
    expect(over.length).toBeLessThan(12);
    expect(over.reduce((a, i) => a + i.interest, 0)).toBeLessThan(
      up.reduce((a, i) => a + i.interest, 0),
    );
    const now = P.loanStatus(base, "2027-03-20");
    expect(now.payments_left).toBe(9);
    expect(now.next!.date).toBe("2027-04-15");
    expect(now.end_date).toBe("2027-12-15");
    expect(now.interest_paid_minor).toBe(
      P.loanSchedule(base)
        .slice(0, 3)
        .reduce((a, i) => a + i.interest, 0),
    );
  });
});

describe("M14: debt plan for each order", () => {
  const debts = [
    { id: "card", name: "Card", owed_minor: 300000, rate_pct: 22, min_minor: 9000 },
    { id: "store", name: "Store card", owed_minor: 50000, rate_pct: 29, min_minor: 2500 },
    { id: "loan", name: "Loan", owed_minor: 400000, rate_pct: 7, min_minor: 12000 },
  ];
  it("avalanche pays least interest; snowball clears the smallest first; custom follows your order", () => {
    const a = P.debtPlan(debts, 60000, "avalanche", "2026-12-20");
    const s = P.debtPlan(debts, 60000, "snowball", "2026-12-20");
    const c = P.debtPlan(debts, 60000, "custom", "2026-12-20", ["loan", "card", "store"]);
    if (!a.ok || !s.ok || !c.ok) throw new Error("plan");
    expect(a.interest_minor).toBeLessThanOrEqual(s.interest_minor);
    expect(a.interest_minor).toBeLessThan(c.interest_minor);
    expect(s.cleared.store! <= s.cleared.card!).toBe(true);
    expect(c.cleared.loan! < c.cleared.card!).toBe(true);
    for (const p of [a, s, c]) expect(p.debt_free).toBe([...Object.values(p.cleared)].sort().pop());
    expect(a.interest_saved_minor).toBeGreaterThan(0);
  });
  it("refuses an amount below the minimums", () => {
    expect(P.debtPlan(debts, 20000, "avalanche", "2026-12-20")).toEqual({
      ok: false,
      reason: "below_minimums",
      min_total_minor: 23500,
    });
  });
});
