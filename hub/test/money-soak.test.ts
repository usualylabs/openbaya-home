import { describe, expect, it } from "vitest";
import { testEnv } from "./helpers";
import { TODAY, twoAdults } from "./two-adults";

// Ten years of invented money (about 50,000 entries): every screen's request is counted against
// Cloudflare's free limits. A request may make 50 database queries; a day may read 5 million rows.
const QUERIES = 50;

/** Counts the queries a request makes and the rows they read. */
function counted(db: D1Database) {
  const n = { queries: 0, rows: 0 };
  const seen = <T extends { meta?: { rows_read?: number } }>(r: T): T => {
    n.rows += r.meta?.rows_read ?? 0;
    return r;
  };
  const real = new WeakMap<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...v: unknown[]) => wrap(s.bind(...v)),
      all: async () => (n.queries++, seen(await s.all())),
      run: async () => (n.queries++, seen(await s.run())),
      first: async (col?: string) => {
        n.queries++;
        const row = seen(await s.all<Record<string, unknown>>()).results[0];
        return row ? (col ? row[col] : row) : null;
      },
    } as unknown as D1PreparedStatement;
    real.set(w, s);
    return w;
  };
  const wrapped = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: async (list: D1PreparedStatement[]) => {
      n.queries += list.length;
      return (await db.batch(list.map((s) => real.get(s)!))).map(seen);
    },
  } as unknown as D1Database;
  return { n, wrapped };
}

describe("ten years of entries", () => {
  it("stay inside the free limits on every screen", { timeout: 120_000 }, async () => {
    const { alex, home, acc, cat } = await twoAdults();
    const db = testEnv.DB;
    const hh = home.household.id;
    const payees = Array.from({ length: 300 }, (_, i) => `soak-p${i}`);
    await db
      .prepare(
        `INSERT INTO money_payee (id, household_id, name, updated_at)
         SELECT value, ?, 'Shop ' || key, '2026-01-01T00:00:00Z' FROM json_each(?)`,
      )
      .bind(hh, JSON.stringify(payees))
      .run();
    const cats = ["Food", "Housing", "Transport", "Utilities"].map(cat);
    const start = Date.now() - 3650 * 864e5;
    for (let b = 0; b < 10; b++) {
      const rows = Array.from({ length: 5000 }, (_, k) => {
        const i = b * 5000 + k;
        return [
          `soak-t${i}`,
          i % 40 === 0 ? "income" : "expense",
          i % 5 ? acc("Joint") : acc("Saver"),
          i % 40 === 0 ? 250000 : 100 + ((i * 7919) % 9000),
          new Date(start + Math.floor(i / 13.7) * 864e5).toISOString().slice(0, 10),
          payees[(i * 31) % payees.length],
          cats[i % cats.length],
        ];
      });
      await db
        .prepare(
          `INSERT INTO money_txn (id, household_id, type, account_id, amount_minor, date, payee_id, category_id, created_at, updated_at)
           SELECT value->>0, ?1, value->>1, value->>2, value->>3, value->>4, value->>5, value->>6, ?2, ?2
             FROM json_each(?3)`,
        )
        .bind(hh, new Date().toISOString(), JSON.stringify(rows))
        .run();
    }
    expect((await alex("POST", "rebuild")).status).toBe(200);

    // A family that uses everything: a year of budgets that carry over, cards, round-ups, goals,
    // private transfers' worth of repeats, all of them behind.
    const lines = cats.map((target_id) => ({
      target_type: "category",
      target_id,
      planned_minor: 40000,
      carry: "both",
    }));
    for (let i = 0; i < 13; i++) {
      const d = new Date(`${TODAY.slice(0, 7)}-15T12:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - i);
      await alex("PUT", "budget", { date: d.toISOString().slice(0, 10), lines });
    }
    for (let i = 0; i < 4; i++)
      await alex("POST", "accounts", {
        name: `Card ${i}`,
        type: "credit_card",
        opening_minor: -50000,
        meta: { statement_day: 1, due_day: 20, min_pct: 3, limit_minor: 200000, rate_pct: 20 },
      });
    await alex("PATCH", `accounts/${acc("Joint")}`, { round_ups: true });
    await alex("POST", "goals", { name: "Trip", target_minor: 100000, account_id: acc("Saver") });
    const old = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
    for (let i = 0; i < 10; i++)
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        date: old,
        amount_minor: 1000 + i,
        category_id: cats[0],
        payee_id: payees[i],
        repeat: "week",
      });
    await db.prepare("UPDATE money_recurring SET mode = 'post'").run();

    const year = TODAY.slice(0, 4);
    const month = TODAY.slice(0, 7);
    const spec = (from: string, by: string[], extra = {}) => ({
      spec: { data: "spending", from, to: TODAY, by, ...extra },
    });
    const imp = (await alex("POST", "imports", { file_name: "big.csv", source: "CSV" })).body.id;
    const screens: [string, string, string, unknown?][] = [
      ["Overview", "GET", "overview"],
      ["Looking for changes", "GET", "latest"],
      ["Pulse", "GET", "pulse"],
      ["Entries", "GET", "txns"],
      ["Entries, a search", "GET", "txns?q=shop%2012"],
      ["Entries, nothing found", "GET", "txns?q=zzz"],
      ["Entries, one category", "GET", `txns?category_id=${cat("Food")}`],
      ["Payee suggestions", "GET", "suggest?q=sh"],
      ["Calendar month", "GET", `calendar?month=${month}`],
      ["Account trend", "GET", `accounts/${acc("Joint")}/trend`],
      ["Budget", "GET", `budget?date=${TODAY}`],
      ["Money's home: the plan", "GET", `plan/summary?today=${TODAY}`],
      ["Budget, suggested from six months", "GET", "budget/prefill?method=avg6"],
      ["Budget, the next period", "POST", "budget/close", {}],
      ["Repeats posting themselves", "POST", "recurring/run", { today: TODAY }],
      ["Repeats posting themselves, again", "POST", "recurring/run", { today: TODAY }],
      ["Round-ups", "GET", "roundups"],
      ["Moving round-ups", "POST", "roundups/sweep", { to_account_id: acc("Saver") }],
      ["Reconcile", "GET", `reconcile/${acc("Joint")}`],
      ["Year grid", "GET", `budget/grid?year=${year}`],
      ["Find repeats", "GET", "recurring/detect"],
      ["Forecast", "GET", "forecast?days=90"],
      ["Goals", "GET", "goals"],
      ["Insights", "GET", "insights"],
      ["Owed", "GET", "ious"],
      ["Returns", "GET", "returns"],
      ["History", "GET", "history"],
      [
        "Report, this year",
        "POST",
        "report",
        spec(`${year}-01-01`, ["category"], { compare: "last_year" }),
      ],
      ["Report, ten years by month", "POST", "report", spec("2016-01-01", ["month", "category"])],
      ["Report, ten years by payee", "POST", "report", spec("2016-01-01", ["payee"])],
      [
        "Add an entry",
        "POST",
        "txns",
        {
          type: "expense",
          account_id: acc("Joint"),
          date: TODAY,
          amount_minor: 450,
          category_id: cats[0],
        },
      ],
      [
        "Import: checking 3,000",
        "POST",
        "imports/check",
        {
          rows: Array.from({ length: 3000 }, (_, i) => ({
            account_id: acc("Joint"),
            date: `2026-${String((i % 12) + 1).padStart(2, "0")}-10`,
            amount_minor: -(20000 + i),
            fingerprint: `soak-print-${i}`,
          })),
        },
      ],
      [
        "Import: adding 300",
        "POST",
        `imports/${imp}/rows`,
        {
          rows: Array.from({ length: 300 }, (_, i) => ({
            type: "expense",
            account_id: acc("Joint"),
            amount_minor: 20000 + i,
            date: TODAY,
            payee_id: payees[i],
            category_id: cats[0],
            description: "CARD PAYMENT TO AN INVENTED SHOP",
            fingerprint: `soak-print-${i}`,
          })),
        },
      ],
      ["Import: finishing", "POST", `imports/${imp}/finish`, {}],
      ["Import: undoing", "DELETE", `imports/${imp}`],
      ["Merge a category", "POST", `categories/${cats[3]}/merge`, { into: cats[2] }],
    ];
    const report: string[] = [];
    const over: string[] = [];
    try {
      for (const [name, method, path, body] of screens) {
        const { n, wrapped } = counted(db);
        testEnv.DB = wrapped;
        const t = Date.now();
        const r = await alex(method, path, body);
        report.push(`${name} | ${r.status} | ${n.queries} | ${n.rows} | ${Date.now() - t} ms`);
        if (r.status >= 400) over.push(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
        if (n.queries > QUERIES) over.push(`${name}: ${n.queries} queries`);
        // 5 million rows a day is 100 of the heaviest screens.
        if (n.rows > 250_000) over.push(`${name}: ${n.rows} rows`);
      }
    } finally {
      testEnv.DB = db;
    }
    console.log(report.join("\n"));
    expect(over).toEqual([]);
  });
});
