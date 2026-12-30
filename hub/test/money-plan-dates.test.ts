import { beforeAll, describe, expect, it } from "vitest";
import * as P from "../src/money/plan";
import { fire, openPage, toolbox, until } from "./page";
import { twoAdults, type Money } from "./two-adults";

// A plan with dates the family chose, instead of pay day to pay day. Every amount is invented.
// The pay day here is the 25th and the period in hand 25 Nov to 24 Dec 2025, unless it says so.

type Any = any;
const own = (start: string, end: string, was: string, id = "a") => ({ id, start, end, was });
const cal = (list: P.OwnPeriod[] = [], payDay: number | null = 25) => ({ payDay, own: list });

describe("Periods with dates of their own", () => {
  const c = cal([own("2025-12-10", "2026-01-09", "2025-11-25")]);
  it("the ones beside it give way", () => {
    const at = (d: string) => P.periodOf(d, "month", c);
    expect(at("2025-12-20")).toEqual({ start: "2025-12-10", end: "2026-01-09" });
    expect(at("2025-12-01")).toEqual({ start: "2025-11-25", end: "2025-12-09" });
    expect(at("2026-01-10")).toEqual({ start: "2026-01-10", end: "2026-01-24" });
    expect(at("2026-01-25")).toEqual({ start: "2026-01-25", end: "2026-02-24" });
  });
  it("every day is in exactly one period, whatever is chosen", () => {
    const lists = [
      c.own,
      [own("2025-11-01", "2026-02-28", "2025-11-25")],
      [own("2025-12-24", "2025-12-26", "2025-12-25")],
      [own("2025-12-01", "2025-12-05", "x"), own("2025-12-10", "2025-12-12", "y", "b")],
    ];
    for (const payDay of [null, 25, 31])
      for (const list of lists) {
        let p = P.periodOf("2025-09-15", "month", cal(list, payDay));
        for (let i = 0; i < 9; i++) {
          for (let d = p.start; d <= p.end; d = P.addDays(d, 1))
            expect(P.periodOf(d, "month", cal(list, payDay))).toEqual(p);
          const n = P.nextPeriod(p, "month", cal(list, payDay));
          expect(n.start).toBe(P.addDays(p.end, 1));
          p = n;
        }
      }
  });
  it("quarters and years don't change", () => {
    expect(P.periodOf("2025-12-20", "year", c)).toEqual(P.periodOf("2025-12-20", "year"));
  });
  it("plans move with their periods, and back", () => {
    const starts = ["2025-10-25", "2025-11-25", "2025-12-25", "2026-01-25"];
    const go = P.movedStarts(starts, cal(), c);
    expect(Object.fromEntries(go)).toEqual({
      "2025-11-25": "2025-12-10",
      "2025-12-25": "2026-01-10",
    });
    const back = P.movedStarts(
      starts.map((s) => go.get(s) ?? s),
      c,
      cal(),
    );
    expect(Object.fromEntries(back)).toEqual({
      "2025-12-10": "2025-11-25",
      "2026-01-10": "2025-12-25",
    });
  });
  it("a plan whose period is swallowed isn't mixed in, and comes back", () => {
    const wide = cal([own("2025-12-25", "2026-01-24", "2025-11-25")]);
    const go = P.movedStarts(["2025-11-25", "2025-12-25"], cal(), wide);
    expect(go.get("2025-11-25")).toBe("2025-12-25");
    const parked = go.get("2025-12-25")!;
    expect(P.periodOf(parked, "month", wide).start).not.toBe(parked);
    const back = P.movedStarts(["2025-12-25", parked], wide, cal());
    expect(back.get("2025-12-25")).toBe("2025-11-25");
    expect(back.get(parked)).toBe("2025-12-25");
  });
});

let alex: Money, sam: Money, acc: (n: string) => string, cat: (n: string) => string;
beforeAll(async () => {
  ({ alex, sam, acc, cat } = await twoAdults());
  await alex("PATCH", "settings", { pay_day: 25 });
  for (const [date, amount] of [
    ["2025-10-12", 9000],
    ["2025-11-28", 1000],
    ["2025-12-10", 2000],
    ["2025-12-20", 3000],
    ["2026-01-05", 4000],
    ["2026-01-12", 5000],
  ] as const)
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: amount,
      date,
      category_id: cat("Food"),
    });
  for (const [date, amount] of [
    ["2025-12-01", 50000],
    ["2025-12-28", 60000],
  ] as const)
    await alex("PUT", "budget", {
      date,
      lines: [{ target_type: "category", target_id: cat("Food"), planned_minor: amount }],
    });
});
const budget = async (date: string, m = alex) => (await m("GET", `budget?date=${date}`)).body;
const plan = async (date: string) => {
  const b = await budget(date);
  return [b.period.start, b.period.end, b.spent_minor, b.lines[0]?.planned_minor ?? null];
};
const dates = (date: string, start: string, end: string) =>
  alex("PUT", "budget/dates", { date, start, end });

describe("Choosing a plan's dates", () => {
  it("counts everything between them, past days too, and takes the plan along", async () => {
    expect(await plan("2025-12-20")).toEqual(["2025-11-25", "2025-12-24", 6000, 50000]);
    const r = await dates("2025-12-20", "2025-12-10", "2026-01-09");
    expect(r.body.period).toEqual({ start: "2025-12-10", end: "2026-01-09" });
    expect(await plan("2025-12-20")).toEqual(["2025-12-10", "2026-01-09", 9000, 50000]);
    expect((await budget("2025-12-20", sam)).own_dates).toBe(true);
    expect(await plan("2026-01-12")).toEqual(["2026-01-10", "2026-01-24", 5000, 60000]);
    expect(await plan("2025-12-01")).toEqual(["2025-11-25", "2025-12-09", 1000, null]);
    // Changed again, then back to the pay day.
    await dates("2025-12-20", "2025-11-10", "2025-12-20");
    expect(await plan("2025-12-20")).toEqual(["2025-11-10", "2025-12-20", 6000, 50000]);
    const back = await alex("PUT", "budget/dates", { date: "2025-12-20", reset: true });
    expect(back.body.period).toEqual({ start: "2025-11-25", end: "2025-12-24" });
    expect(await plan("2025-12-20")).toEqual(["2025-11-25", "2025-12-24", 6000, 50000]);
    expect(await plan("2025-12-28")).toEqual(["2025-12-25", "2026-01-24", 9000, 60000]);
  });
  it("Undo puts the dates and the plans back", async () => {
    const r = await dates("2025-12-20", "2025-12-10", "2026-01-09");
    expect((await alex("POST", `history/${r.body.batch_id}/undo`)).status).toBe(200);
    expect(await plan("2025-12-20")).toEqual(["2025-11-25", "2025-12-24", 6000, 50000]);
    expect(await plan("2025-12-28")).toEqual(["2025-12-25", "2026-01-24", 9000, 60000]);
  });
  it("another pay day keeps the dates chosen, and moves the other plans", async () => {
    await dates("2025-12-20", "2025-12-10", "2026-01-09");
    await alex("PATCH", "settings", { pay_day: 20 });
    expect(await plan("2025-12-20")).toEqual(["2025-12-10", "2026-01-09", 9000, 50000]);
    expect((await budget("2026-01-25")).period).toEqual({
      start: "2026-01-20",
      end: "2026-02-19",
    });
  });
  it("says no to dates that can't be", async () => {
    const error = async (start: string, end: string) =>
      (await dates("2025-12-20", start, end)).body.error;
    expect(await error("2025-12-20", "2025-12-10")).toBe("bad_dates");
    expect(await error("2025-01-01", "2026-12-31")).toBe("bad_dates");
    expect((await dates("2025-12-20", "nonsense", "2025-12-31")).status).toBe(400);
    await dates("2026-02-01", "2026-01-28", "2026-02-10");
    expect(await error("2025-12-10", "2026-01-30")).toBe("dates_overlap");
    expect((await dates("2025-12-20", "2025-11-25", "2025-12-24")).body.batch_id).toBeNull();
  });
  it("the next plan starts the day after, and a report over the period has its budget", async () => {
    await dates("2025-12-20", "2025-12-10", "2026-01-09");
    const next = await alex("POST", "budget/close", { date: "2025-12-20", choices: [] });
    expect(next.body.period).toEqual({ start: "2026-01-10", end: "2026-01-24" });
    const report = async (from: string, to: string) =>
      (await alex("POST", "report", { spec: { from, to, by: ["category"] } })).body.rows.find(
        (x: Any) => x.keys[0] === cat("Food"),
      )?.budget;
    expect(await report("2025-12-10", "2026-01-09")).toBe(50000);
    expect(await report("2025-11-25", "2025-12-24")).toBeUndefined();
  });
  it("the year grid counts every day once, and a cell sets what the budget shows", async () => {
    // Two periods start in January: the 10th (cut short) and the 25th.
    await dates("2025-12-20", "2025-12-10", "2026-01-09");
    const grid = async (y: number) => (await alex("GET", `budget/grid?year=${y}&mode=both`)).body;
    const [a, b] = [await grid(2025), await grid(2026)];
    const sum = (g: Any) => g.actual[cat("Food")].reduce((x: number, y: number) => x + y, 0);
    expect(sum(a) + sum(b)).toBe(24000);
    expect(b.months[0]).toBe("2026-01-25");
    expect(b.planned[cat("Food")][0]).toBe(60000);
    const set = async (planned_minor: number) => {
      const r = await alex("PUT", "budget/grid", {
        year: 2026,
        cells: [{ category_id: cat("Food"), month: 1, planned_minor }],
      });
      expect(r.status).toBe(200);
      expect((await grid(2026)).planned[cat("Food")][0]).toBe(planned_minor);
    };
    await set(75000);
    expect((await plan("2026-01-12"))[3]).toBe(60000);
    await set(20000);
    // One long period: a month where none starts can't be planned on its own.
    await dates("2026-03-26", "2026-03-20", "2026-05-31");
    expect((await grid(2026)).months[3]).toBeNull();
    const none = await alex("PUT", "budget/grid", {
      year: 2026,
      cells: [{ category_id: cat("Food"), month: 4, planned_minor: 1 }],
    });
    expect(none.body.error).toBe("no_period");
  });
  it("fills a plan from any past dates; several periods' worth is averaged", async () => {
    const fill = async (from: string, to: string) =>
      (await alex("GET", `budget/prefill?date=2026-01-26&method=dates&from=${from}&to=${to}`)).body;
    const one = await fill("2025-12-10", "2026-01-09");
    expect([one.over, one.lines[0].planned_minor]).toEqual([1, 9000]);
    const three = await fill("2025-10-10", "2026-01-09");
    expect([three.over, three.lines[0].planned_minor]).toEqual([3, 6333]);
    expect((await fill("2026-01-09", "2025-12-10")).error).toBe("bad_dates");
  });
});

describe("Choosing dates on the Plan screen", () => {
  it("Change dates, Fill from dates, and Reports' own period", async () => {
    const { document: doc } = openPage();
    const store = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    (globalThis as Any).sessionStorage = store;
    const { K, said } = await toolbox(alex);
    const sheet = doc.querySelector(".sheet-body") as Any;
    const keep: Any = { budget: "2025-12-20" };
    Object.assign(K, { keep: () => keep, hideAmounts: (x: Any) => x });
    (K.ui as Any).openSheet = (...n: Any[]) =>
      sheet.replaceChildren(...n.flat(Infinity).filter(Boolean));
    const { planView } = await import("../public/money-plan.js" as string);
    const main = doc.querySelector("main") as Any;
    const press = (root: Any, text: string) =>
      fire(
        [...root.querySelectorAll("button")].find((b: Any) => b.textContent === text),
        "click",
      );
    const box = (name: string) => sheet.querySelector(`[aria-label="${name}"]`);
    await planView(K, main);
    expect(main.textContent).toContain("25 Nov – 24 Dec 2025");

    press(main, "Change dates");
    expect(sheet.textContent).not.toContain("Back to pay-day dates");
    box("Last day").value = "2025-11-01";
    press(sheet, "Use these dates");
    expect(said).toContain("The last day is before the first");
    box("First day").value = "2025-12-10";
    box("Last day").value = "2026-01-09";
    press(sheet, "Use these dates");
    await until("the new dates", () => keep.budget === "2025-12-10");
    await planView(K, main);
    expect(main.textContent).toContain("10 Dec 2025 – 9 Jan 2026");
    expect(main.textContent).toContain("Dates you chose");

    press(main, "Change the plan");
    expect(box("Fill from this day").value).toBe("2025-11-09");
    box("Fill from").value = "dates";
    fire(box("Fill from"), "change");
    box("Fill from this day").value = "2025-10-10";
    box("Fill to this day").value = "2026-01-09";
    press(sheet, "Fill");

    await until("the average", () => sheet.textContent.includes("average of one"));
    expect(box("Food").value).toBe("63.33");

    press(main, "Change dates");
    press(sheet, "Back to pay-day dates");
    await until("the pay day", () => keep.budget === "2025-11-25");

    (globalThis as Any).matchMedia ??= () => ({ matches: false, addEventListener() {} });
    const { budgetPeriod } = await import("../public/money-reports.js" as string);
    const s = { pay_day: 25, plan_dates: [own("2025-12-10", "2026-01-09", "2025-11-25")] };
    for (const d of ["2025-12-01", "2025-12-20", "2026-01-12", "2026-01-30"]) {
      const p = P.periodOf(d, "month", cal(s.plan_dates));
      expect(budgetPeriod(d, s)).toEqual([p.start, p.end]);
      expect(budgetPeriod(d, { ...s, pay_day: null })).toEqual(
        Object.values(P.periodOf(d, "month", cal(s.plan_dates, null))),
      );
    }
    expect(budgetPeriod("2025-12-01", { pay_day: null, plan_dates: [] })).toBeNull();
  });
});
