import { describe, expect, it } from "vitest";
import { comparePeriod } from "../src/money/reports";
import * as P from "../src/money/plan";
import { twoAdults } from "./two-adults";

// Report and import figures that were wrong once. Every name here is invented.

describe("reports", () => {
  it("count an entry with two tags once in the total, and in both tags' rows", async () => {
    const { alex, acc, cat } = await twoAdults();
    const tag = async (name: string) => (await alex("POST", "tags", { name })).body.id as string;
    const tags = [await tag("holiday"), await tag("lakes")];
    const base = { type: "expense", account_id: acc("Joint"), date: "2026-03-10" };
    await alex("POST", "txns", { ...base, amount_minor: 5000, tags, category_id: cat("Food") });
    await alex("POST", "txns", { ...base, amount_minor: 1000 });
    const r = await alex("POST", "report", {
      spec: { data: "spending", from: "2026-03-01", to: "2026-03-31", by: ["tag"] },
    });
    expect(r.status).toBe(200);
    const by = Object.fromEntries(
      r.body.rows.map((x: { keys: string[]; sum: number }) => [x.keys[0], x.sum]),
    );
    expect(by).toEqual({ [tags[0]!]: 5000, [tags[1]!]: 5000, "": 1000 });
    expect(r.body.totals).toEqual({ GBP: 6000 });
    expect(r.body.rows.find((x: { keys: string[] }) => x.keys[0] === "").pct).toBe(16.7);
  });

  it("run with every filter filled with a long list", async () => {
    const { alex, acc, cat } = await twoAdults();
    const id = (await alex("POST", "tags", { name: "one" })).body.id as string;
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      date: "2026-03-10",
      amount_minor: 700,
      category_id: cat("Food"),
      tags: [id],
    });
    const many = (real: string) => [real, ...Array.from({ length: 150 }, (_, i) => `none-${i}`)];
    const spec = {
      data: "spending",
      from: "2026-03-01",
      to: "2026-03-31",
      by: ["category"],
      filters: { accounts: many(acc("Joint")), categories: many(cat("Food")), tags: many(id) },
    };
    const r = await alex("POST", "report", { spec });
    expect(r.status).toBe(200);
    expect(r.body.totals).toEqual({ GBP: 700 });
    const e = await alex("POST", "report/entries", { spec, keys: [cat("Food")] });
    expect(e.body.txns).toHaveLength(1);
  });

  it("compare a February with the whole of a leap year's", () => {
    expect(comparePeriod("2025-02-01", "2025-02-28", "last_year")).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(comparePeriod("2026-03-05", "2026-03-20", "last_year")).toEqual({
      from: "2025-03-05",
      to: "2025-03-20",
    });
  });
});

describe("plans", () => {
  it("a goal that would take longer than a lifetime has no date", () => {
    expect(P.goalReachedOn(1e12, 0, 1, "2026-01-01")).toBeNull();
    expect(P.goalReachedOn(12000, 0, 1000, "2026-01-15")).toBe("2027-01-15");
  });

  it("a debt missing from your own order is paid after the ones placed", () => {
    const d = (id: string) => ({ id, name: id, owed_minor: 10000, rate_pct: 0, min_minor: 100 });
    const r = P.debtPlan([d("new"), d("b"), d("a")], 5300, "custom", "2026-01-01", ["a", "b"]);
    if (!r.ok) throw new Error("below the minimums");
    expect(r.cleared.a! < r.cleared.b!).toBe(true);
    expect(r.cleared.b! < r.cleared.new!).toBe(true);
  });

  it("a repeat can be paused, started again and stopped", async () => {
    const { alex, acc } = await twoAdults();
    const t = await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 999,
      date: "2026-03-10",
    });
    await alex("POST", `txns/${t.body.id}/repeat`, { every: "month" });
    const list = async () => (await alex("GET", "recurring")).body.recurring;
    const id = (await list())[0].id as string;
    await alex("PATCH", `recurring/${id}`, { active: false });
    expect((await list())[0].active).toBe(0);
    await alex("PATCH", `recurring/${id}`, { active: true });
    expect((await list())[0].active).toBe(1);
    await alex("DELETE", `recurring/${id}`);
    expect(await list()).toHaveLength(0);
  });
});

describe("imports", () => {
  const rows = (m: Awaited<ReturnType<typeof twoAdults>>["alex"], list: unknown[]) =>
    m("POST", "imports/check", { rows: list }).then(
      (r) => r.body.results as { status: string; reason?: string }[],
    );

  it("a transfer from one account's file isn't added again from the other's", async () => {
    const { alex, acc } = await twoAdults();
    const [j, s] = [acc("Joint"), acc("Saver")];
    const imp = (await alex("POST", "imports", { file_name: "joint.qif" })).body.id as string;
    const done = await alex("POST", `imports/${imp}/rows`, {
      rows: [
        {
          type: "transfer",
          account_id: j,
          transfer_account_id: s,
          amount_minor: 25000,
          date: "2026-03-10",
          fingerprint: "joint-1",
        },
      ],
    });
    expect(done.status).toBe(200);
    await alex("POST", `imports/${imp}/finish`, {});
    // The saver's statement shows the same money coming in, a day later.
    const line = { account_id: s, date: "2026-03-11", amount_minor: 25000, fingerprint: "saver-1" };
    expect((await rows(alex, [line]))[0]).toMatchObject({ status: "skip", reason: "entered" });
    // The joint file again: the line it came from is known, and a second equal one is new.
    const out = { account_id: j, date: "2026-03-10", amount_minor: -25000 };
    const again = await rows(alex, [
      { ...out, fingerprint: "joint-1" },
      { ...out, fingerprint: "joint-2" },
    ]);
    expect(again.map((r) => r.status)).toEqual(["skip", "new"]);
  });

  it("into a private account can't be seen, added to or undone by the other adult", async () => {
    const { alex, sam, own } = await twoAdults();
    const imp = (await alex("POST", "imports", { file_name: "alex-only.csv" })).body.id as string;
    const row = { type: "expense", account_id: own, amount_minor: 100, date: "2026-03-10" };
    await alex("POST", `imports/${imp}/rows`, { rows: [{ ...row, fingerprint: "x" }] });
    expect((await sam("GET", "imports")).body.imports).toHaveLength(0);
    expect((await sam("DELETE", `imports/${imp}`)).status).toBe(404);
    expect((await sam("POST", `imports/${imp}/finish`, {})).status).toBe(404);
    expect((await alex("GET", "imports")).body.imports).toHaveLength(1);
    expect((await alex("DELETE", `imports/${imp}`)).status).toBe(200);
  });
});

describe("entries and balances", () => {
  it("finds a category through its sub-categories and split entries", async () => {
    const { alex, acc, cat } = await twoAdults();
    const sub = (
      await alex("POST", "categories", { name: "Bakery", kind: "expense", parent_id: cat("Food") })
    ).body.id as string;
    const base = { type: "expense", account_id: acc("Joint"), date: "2026-03-10" };
    await alex("POST", "txns", { ...base, amount_minor: 100, category_id: sub });
    await alex("POST", "txns", {
      ...base,
      amount_minor: 300,
      splits: [
        { category_id: cat("Food"), amount_minor: 200 },
        { category_id: cat("Transport"), amount_minor: 100 },
      ],
    });
    await alex("POST", "txns", { ...base, amount_minor: 900, category_id: cat("Transport") });
    const amounts = async (q: string) =>
      (await alex("GET", `txns?${q}`)).body.txns
        .map((t: { amount_minor: number }) => t.amount_minor)
        .sort((a: number, b: number) => a - b);
    expect(await amounts(`category_id=${cat("Food")}`)).toEqual([100, 300]);
    expect(await amounts("q=transport")).toEqual([300, 900]);
  });

  it("works each month's balance back from today's, transfers and later entries included", async () => {
    const { alex, acc } = await twoAdults();
    const month = (n: number) => {
      const d = new Date();
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1))
        .toISOString()
        .slice(0, 10);
    };
    const joint = acc("Joint");
    const add = (type: string, date: string, amount_minor: number, more = {}) =>
      alex("POST", "txns", { type, date, amount_minor, account_id: joint, ...more });
    await add("expense", month(-14), 1000);
    await add("income", month(-2), 5000);
    await add("transfer", month(-1), 2000, { transfer_account_id: acc("Saver") });
    await add("expense", month(1), 700);
    const at = async (id: string) =>
      (await alex("GET", `accounts/${id}/trend`)).body.months.map(
        (m: { balance_minor: number }) => m.balance_minor,
      );
    const joints = await at(joint);
    expect(joints).toHaveLength(12);
    expect(joints.slice(0, 9).every((b: number) => b === 99000)).toBe(true);
    expect(joints.slice(9)).toEqual([104000, 102000, 102000]);
    expect((await at(acc("Saver"))).slice(9)).toEqual([0, 2000, 2000]);
  });
});
