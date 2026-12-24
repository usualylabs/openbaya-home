import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { call, setUpHome, testEnv } from "./helpers";
import { TODAY, twoAdults, type Money } from "./two-adults";

// The second round after the review: dates, merging, large requests. Every name is invented.

const undo = (m: Money, batch: string) => m("POST", `history/${batch}/undo`);
const spend = (account_id: string, more: object = {}) => ({
  type: "expense",
  account_id,
  amount_minor: 1000,
  date: TODAY,
  ...more,
});

/** Counts the database queries a request makes: Cloudflare's free plan allows 50. */
async function queries(run: (env: Env) => Promise<unknown>): Promise<number> {
  let n = 0;
  const real = new WeakMap<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...v: unknown[]) => wrap(s.bind(...v)),
      all: () => (n++, s.all()),
      run: () => (n++, s.run()),
      first: (c?: string) => (n++, c ? s.first(c) : s.first()),
    } as unknown as D1PreparedStatement;
    real.set(w, s);
    return w;
  };
  const DB = {
    prepare: (sql: string) => wrap(testEnv.DB.prepare(sql)),
    batch: (list: D1PreparedStatement[]) => {
      n += list.length;
      return testEnv.DB.batch(list.map((s) => real.get(s)!));
    },
  } as unknown as D1Database;
  await run({ ...testEnv, DB });
  return n;
}

describe("today", () => {
  it("is the family's day, not London's", async () => {
    const { alex, home, acc } = await twoAdults();
    // Whatever the time now, it's another date in one of these two places.
    const tz = new Date().getUTCHours() >= 10 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
    await testEnv.DB.prepare("UPDATE household SET timezone = ? WHERE id = ?")
      .bind(tz, home.household.id)
      .run();
    const local = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    expect(local).not.toBe(TODAY);
    const a = await alex("POST", "accounts", { name: "Tin", type: "cash" });
    const made = (await alex("GET", "overview")).body.accounts.find(
      (x: { id: string }) => x.id === a.body.id,
    );
    expect(made.opening_date).toBe(local);
    const i = await alex("POST", "ious", {
      kind: "lent",
      who: "Robin",
      amount_minor: 500,
      account_id: acc("Joint"),
    });
    expect(i.status, JSON.stringify(i.body)).toBe(201);
    expect((await alex("GET", "txns")).body.txns[0].date).toBe(local);
  });
});

describe("goals", () => {
  it("don't show another adult's private saving in the total", async () => {
    const { alex, sam, own } = await twoAdults();
    const g = (await alex("POST", "goals", { name: "Trip", target_minor: 100000 })).body.id;
    const own2 = (
      await alex("POST", "accounts", { name: "Alex pot", type: "savings", private: true })
    ).body.id;
    await alex("POST", "txns", {
      ...spend(own),
      type: "transfer",
      transfer_account_id: own2,
      amount_minor: 4321,
    });
    await testEnv.DB.prepare("UPDATE money_txn SET goal_id = ?").bind(g).run();
    const saved = async (m: Money) => (await m("GET", "goals")).body.goals[0].saved_minor;
    expect(await saved(alex)).toBe(4321);
    expect(await saved(sam)).toBe(0);
  });
});

describe("merging", () => {
  it("moves the ignored repeats of a payee, and Undo puts them back", async () => {
    const { alex, acc } = await twoAdults();
    const joint = acc("Joint");
    const p = async (name: string) => (await alex("POST", "payees", { name })).body.id as string;
    const [a, b] = [await p("Gas Co"), await p("Gas Company")];
    const skip = (key: string, account_id: string) =>
      alex("POST", "recurring/detect", { key, account_id, decision: "ignore" });
    await skip(a, joint);
    await skip(a, acc("Saver"));
    await skip(b, acc("Saver"));
    const keys = async () =>
      (
        await testEnv.DB.prepare(
          "SELECT key, account_id FROM money_detect_skip ORDER BY key, account_id",
        ).all<{ key: string; account_id: string }>()
      ).results.map((r) => `${r.key}|${r.account_id}`);
    const before = await keys();
    const m = await alex("POST", `payees/${a}/merge`, { into: b });
    expect(await keys()).toContain(`${b}|${joint}`);
    const u = await undo(alex, m.body.batch_id);
    expect(u.status).toBe(200);
    expect(await keys()).toEqual(before);
    expect((await undo(alex, u.body.batch_id)).status).toBe(200);
    expect(await keys()).toContain(`${b}|${joint}`);
  });

  it("moves a category on receipt items too, and Undo knows which were which", async () => {
    const { alex, acc, cat } = await twoAdults();
    const [food, home] = [cat("Food"), cat("Housing")];
    const item = (name: string, category_id: string) => ({ name, price_minor: 500, category_id });
    const add = async (items: object[]) =>
      (await alex("POST", "txns", spend(acc("Joint"), { items }))).body.id as string;
    const one = await add([item("Bread", food)]);
    const both = await add([item("Milk", food), item("Lamp", home)]);
    const cats = async (id: string) => {
      const t = (await alex("GET", "txns")).body.txns.find((x: { id: string }) => x.id === id);
      const items = typeof t.items === "string" ? JSON.parse(t.items) : t.items;
      return items.map((i: { category_id: string }) => i.category_id);
    };
    const m = await alex("POST", `categories/${food}/merge`, { into: home });
    expect(m.status).toBe(200);
    expect([await cats(one), await cats(both)]).toEqual([[home], [home, home]]);
    const u = await undo(alex, m.body.batch_id);
    expect(u.status).toBe(200);
    expect([await cats(one), await cats(both)]).toEqual([[food], [food, home]]);
    expect((await undo(alex, u.body.batch_id)).status).toBe(200);
    expect([await cats(one), await cats(both)]).toEqual([[home], [home, home]]);
  });
});

describe("large requests", () => {
  it("are measured in bytes, not letters", async () => {
    const { token } = await setUpHome();
    const post = (dish: string) =>
      call("POST", "/api/v0/meal-plans", {
        token,
        body: { meals: [{ date: TODAY, slot: "dinner", dish: "Rice" }], pad: dish },
      });
    expect((await post("a".repeat(60_000))).status).toBe(201);
    expect((await post("அ".repeat(60_000))).body.error).toBe("body_too_large"); // 180 KB
  });

  it("a big statement goes in: checked 3,000 at a time, added 300 at a time", async () => {
    const { alex, acc, cat } = await twoAdults();
    const p = (await alex("POST", "payees", { name: "Corner shop" })).body.id;
    const print = (i: number) => `${"0123456789abcdef".repeat(2)}-${i}`;
    const check = await alex("POST", "imports/check", {
      rows: Array.from({ length: 3000 }, (_, i) => ({
        account_id: acc("Joint"),
        date: TODAY,
        amount_minor: -100 - i,
        fingerprint: print(i),
      })),
    });
    expect(check.status, JSON.stringify(check.body).slice(0, 200)).toBe(200);
    const imp = await alex("POST", "imports", {
      file_name: "year.csv",
      source: "CSV",
      names: {
        payees: Array.from({ length: 2000 }, (_, i) => ({ name: `Invented shop no ${i}` })),
      },
    });
    expect(imp.status, JSON.stringify(imp.body).slice(0, 200)).toBe(201);
    const rows = Array.from({ length: 300 }, (_, i) => ({
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 100,
      date: TODAY,
      payee_id: p,
      category_id: cat("Food"),
      tag_ids: [],
      note: "Zusätzliche Notiz",
      description: "CARD PAYMENT TO CORNER SHOP, RATE 1.00/GBP ON 24 DEC",
      status: "cleared",
      fingerprint: print(i),
    }));
    const r = await alex("POST", `imports/${imp.body.id}/rows`, { rows });
    expect(r.status, JSON.stringify(r.body).slice(0, 200)).toBe(200);
  });

  it("a month of meals saves inside the free limit", async () => {
    const { token } = await setUpHome();
    const meals = Array.from({ length: 62 }, (_, i) => ({
      date: `2027-01-${String((i % 31) + 1).padStart(2, "0")}`,
      slot: i < 31 ? "lunch" : "dinner",
      dish: ["Chicken curry with rice", "Pasta with tomato sauce", "Dosa with chutney"][i % 3],
    }));
    let made: { status: number } | undefined;
    const save = () =>
      queries(async (env) => {
        made = await call("POST", "/api/v0/meal-plans", { token, body: { meals }, env });
      });
    expect(await save()).toBeLessThan(50);
    expect(made!.status).toBe(201);
    expect(await save()).toBeLessThan(50); // again: replaces, doesn't double
    const n = await testEnv.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM meal) AS meals, (SELECT COUNT(*) FROM meal_plan) AS plans,
              (SELECT COUNT(*) FROM meal_ingredient WHERE meal_id NOT IN (SELECT id FROM meal)) AS loose,
              (SELECT COUNT(*) FROM meal_ingredient) AS ingredients`,
    ).first<Record<string, number>>();
    expect(n).toMatchObject({ meals: 62, plans: 1, loose: 0 });
    expect(n!.ingredients).toBeGreaterThan(62);
  });
});
