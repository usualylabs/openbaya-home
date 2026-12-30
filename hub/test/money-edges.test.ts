import { afterEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers";
import { TODAY, twoAdults, type Money } from "./two-adults";

// Money at its edges: other currencies with no rate, things done twice, limits reached, and what
// one adult keeps from the other. Every name and amount is invented.

const month = (n: number, day = "10") => {
  const d = new Date(`${TODAY.slice(0, 7)}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return `${d.toISOString().slice(0, 7)}-${day}`;
};
const ok = async (r: ReturnType<Money>) => {
  const x = await r;
  if (x.status >= 300) throw new Error(JSON.stringify(x.body));
  return x.body;
};
const balance = async (m: Money, id: string) =>
  (await ok(m("GET", "overview"))).accounts.find((a: { id: string }) => a.id === id).balance_minor;
const spend = (m: Money, account_id: string, amount_minor: number, more: object = {}) =>
  ok(m("POST", "txns", { type: "expense", account_id, amount_minor, date: TODAY, ...more }));

describe("Settings", () => {
  it.each([
    ["pay_day", 1, 31],
    ["lock_minutes", 1, 60],
    ["receipt_cap_mb", 10, 200],
    ["no_spend_goal", 1, 31],
  ])("%s is kept from %i to %i, and refused one either side", async (key, low, high) => {
    const { alex } = await twoAdults();
    const set = (v: unknown) => alex("PATCH", "settings", { [key]: v });
    for (const v of [low, high]) {
      expect((await set(v)).status).toBe(200);
      expect((await ok(alex("GET", "overview"))).settings[key]).toBe(v);
    }
    for (const v of [low - 1, high + 1, low + 0.5, String(low)]) {
      const r = await set(v);
      expect([v, r.status, r.body.error]).toEqual([v, 400, `bad_${key}`]);
    }
    expect((await ok(alex("GET", "overview"))).settings[key]).toBe(high);
  });
  it("a bills pot whose account isn't there counts as none", async () => {
    const { alex } = await twoAdults();
    await ok(alex("PATCH", "settings", { pot_account_id: "gone" }));
    expect((await alex("GET", "pot")).status).toBe(200);
  });
});

describe("Exchange rates from the internet", () => {
  afterEach(() => void vi.unstubAllGlobals());
  it("only the currency codes leave the hub, and the rate is turned the right way round", async () => {
    const { alex } = await twoAdults();
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return Response.json({ date: TODAY, rates: { EUR: 1.25 } });
    });
    expect((await alex("POST", "rates/refresh", {})).body.error).toBe("rates_offline");
    expect(asked).toEqual([]); // off means nothing is sent at all
    await ok(alex("PATCH", "settings", { rates_online: true }));
    expect(await ok(alex("POST", "rates/refresh", {}))).toEqual({ saved: 1, date: TODAY });
    expect(new URL(asked[0]!).search).toBe("?from=GBP&to=EUR");
    const { rates } = await ok(alex("GET", "rates"));
    expect(rates).toEqual([
      expect.objectContaining({ currency: "EUR", quote: "GBP", rate: 0.8, source: "online" }),
    ]);
  });
  it("says so when the rates can't be had, and keeps the ones it has", async () => {
    const { alex } = await twoAdults();
    await ok(alex("PATCH", "settings", { rates_online: true }));
    const mine = { currency: "EUR", quote: "GBP", date: TODAY, rate: 0.9 };
    await ok(alex("PUT", "rates", { rates: [mine] }));
    vi.stubGlobal("fetch", async () => new Response("busy", { status: 503 }));
    const r = await alex("POST", "rates/refresh", {});
    expect([r.status, r.body.error]).toEqual([502, "rates_unavailable"]);
    expect((await ok(alex("GET", "rates"))).rates[0].rate).toBe(0.9);
  });
});

describe("An import's rows", () => {
  const open = async (m: Money) =>
    (await ok(m("POST", "imports", { file_name: "a.csv", source: "CSV", names: {} }))).id as string;
  it("a transfer to another currency needs its rate or the amount that arrived", async () => {
    const { alex, acc } = await twoAdults();
    const id = await open(alex);
    const row = {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: acc("Euros"),
      amount_minor: 8000,
      date: TODAY,
    };
    const add = (more = {}) => alex("POST", `imports/${id}/rows`, { rows: [{ ...row, ...more }] });
    const none = await add();
    expect([none.status, none.body.error]).toEqual([400, "bad_rows"]);
    expect(none.body.message).toMatch(/Row 1: .*GBP to EUR/);
    expect(await balance(alex, acc("Euros"))).toBe(10000);
    await ok(add({ received_minor: 9500 }));
    expect(await balance(alex, acc("Euros"))).toBe(19500);
    await ok(
      alex("PUT", "rates", {
        rates: [{ currency: "EUR", quote: "GBP", date: TODAY, rate: 0.8 }],
      }),
    );
    await ok(add());
    expect(await balance(alex, acc("Euros"))).toBe(29500);
    expect(await balance(alex, acc("Joint"))).toBe(100000 - 16000);
  });
  it("one bad row means none of them go in", async () => {
    const { alex, acc } = await twoAdults();
    const id = await open(alex);
    const row = { type: "expense", account_id: acc("Joint"), amount_minor: 100, date: TODAY };
    for (const wrong of [
      { type: "gift" },
      { account_id: "nope" },
      { amount_minor: 0 },
      { date: "2027-02-30" },
      { status: "maybe" },
      { received_minor: 5 },
      { splits: [{ amount_minor: 60 }, { amount_minor: 60 }] },
    ]) {
      const r = await alex("POST", `imports/${id}/rows`, { rows: [row, { ...row, ...wrong }] });
      expect([wrong, r.status, r.body.error]).toEqual([wrong, 400, "bad_rows"]);
      expect(r.body.message).toMatch(/^Row 2/);
    }
    expect((await ok(alex("GET", "txns"))).txns).toEqual([]);
  });
  it("a finished import takes no more, is undone once, and not by adding to it again", async () => {
    const { alex, acc } = await twoAdults();
    const id = await open(alex);
    const rows = [{ type: "expense", account_id: acc("Joint"), amount_minor: 100, date: TODAY }];
    await ok(alex("POST", `imports/${id}/rows`, { rows }));
    await ok(alex("POST", `imports/${id}/finish`, { counts: {} }));
    for (const [path, body] of [
      ["rows", { rows }],
      ["finish", { counts: {} }],
    ] as const) {
      const r = await alex("POST", `imports/${id}/${path}`, body);
      expect([r.status, r.body.error]).toEqual([409, "import_closed"]);
    }
    expect((await alex("DELETE", `imports/${id}`)).status).toBeLessThan(300);
    const twice = await alex("DELETE", `imports/${id}`);
    expect([twice.status, twice.body.error]).toEqual([409, "already_undone"]);
    expect(await balance(alex, acc("Joint"))).toBe(100000);
  });
});

describe("Entries", () => {
  it("reconciled ones can't be changed in bulk until they're un-reconciled", async () => {
    const { alex, acc, cat } = await twoAdults();
    const t = await spend(alex, acc("Joint"), 500, { status: "cleared" });
    const bulk = (set: object) => alex("POST", "txns/bulk", { ids: [t.id], set });
    await ok(bulk({ status: "reconciled" }));
    const r = await bulk({ category_id: cat("Groceries") });
    expect([r.status, r.body.error]).toEqual([400, "reconciled"]);
    await ok(bulk({ status: "cleared", category_id: cat("Groceries") }));
  });
  it("an account that's been used keeps its currency and can't be deleted, only closed", async () => {
    const { alex, acc } = await twoAdults();
    await spend(alex, acc("Euros"), 500);
    for (const r of [
      await alex("PATCH", `accounts/${acc("Euros")}`, { currency: "USD" }),
      await alex("DELETE", `accounts/${acc("Euros")}`),
    ])
      expect([r.status, r.body.error]).toEqual([400, "in_use"]);
    await ok(alex("PATCH", `accounts/${acc("Euros")}`, { archived: true }));
    expect((await ok(alex("GET", "txns"))).txns).toHaveLength(1);
  });
  it("a month's undo and redo leave every balance as it was", async () => {
    const { alex, acc } = await twoAdults();
    const t = await spend(alex, acc("Joint"), 700);
    const batch = t.batch_id as string;
    expect(await balance(alex, acc("Joint"))).toBe(99300);
    const undo = await ok(alex("POST", `history/${batch}/undo`, {}));
    expect(await balance(alex, acc("Joint"))).toBe(100000);
    const again = await alex("POST", `history/${batch}/undo`, {});
    expect([again.status, again.body.error]).toEqual([409, "already_undone"]);
    await ok(alex("POST", `history/${undo.batch_id}/undo`, {}));
    expect(await balance(alex, acc("Joint"))).toBe(99300);
  });
});

describe("A shop's usual basket", () => {
  it("“always” brings an item in, “never” keeps it out, and nothing goes back to counting", async () => {
    const { alex, acc } = await twoAdults();
    const shop = (await ok(alex("POST", "payees", { name: "Zed Market" }))).id;
    const buy = (...names: string[]) =>
      spend(alex, acc("Joint"), 100 * names.length, {
        payee_id: shop,
        items: names.map((name) => ({ name, price_minor: 100 })),
      });
    await buy("Milk", "Bread");
    await buy("Milk", "Candles");
    await buy("Milk");
    const usual = async () =>
      (await ok(alex("GET", `payees/${shop}/usual`))).items.map((i: { name: string }) =>
        i.name.toLowerCase(),
      );
    const set = (name: string, choice: unknown) =>
      ok(alex("PUT", `payees/${shop}/usual`, { name, choice }));
    const start = await usual();
    expect(start).toContain("milk");
    expect(start).not.toContain("candles");
    await set("Candles", "always");
    await set("Milk", "never");
    expect(await usual()).toContain("candles");
    expect(await usual()).not.toContain("milk");
    await set("Candles", null);
    await set("Milk", null);
    expect(await usual()).toEqual(start);
  });
});

describe("Reports by other things", () => {
  it("by account group, quarter and year, with the total counting each entry once", async () => {
    const { alex, acc } = await twoAdults();
    const group = async (name: string) =>
      (await ok(alex("POST", "groups", { name, members: [acc("Joint")] }))).id;
    // Joint is in the starting "Everyday" group too.
    const everyday = (await ok(alex("GET", "overview"))).groups.find(
      (g: { name: string }) => g.name === "Everyday",
    ).id;
    const [a, b] = [await group("House"), await group("Shared")];
    await spend(alex, acc("Joint"), 1000, { date: "2025-02-10" });
    await spend(alex, acc("Joint"), 200, { date: "2025-11-10" });
    const report = (by: string[]) =>
      ok(
        alex("POST", "report", {
          spec: { data: "spending", from: "2025-01-01", to: "2025-12-31", by },
        }),
      );
    const groups = await report(["group"]);
    expect(groups.rows.map((r: any) => [r.keys[0], Math.abs(r.sum)]).sort()).toEqual(
      [
        [a, 1200],
        [b, 1200],
        [everyday, 1200],
      ].sort(),
    );
    expect(Object.values(groups.totals).map((n) => Math.abs(n as number))).toEqual([1200]);
    const keys = async (by: string) =>
      (await report([by])).rows.map((r: any) => [r.keys[0], Math.abs(r.sum)]).sort();
    expect(await keys("quarter")).toEqual([
      ["2025-Q1", 1000],
      ["2025-Q4", 200],
    ]);
    expect(await keys("year")).toEqual([["2025", 1200]]);
    expect(await keys("week")).toEqual([
      ["2025-02-10", 1000],
      ["2025-11-10", 200],
    ]);
  });
});

describe("Loans and goals", () => {
  it("a rate rise part-way makes the loan cost more", async () => {
    const { alex } = await twoAdults();
    const cost = async (name: string, rate_changes?: object[]) => {
      const { id } = await ok(
        alex("POST", "accounts", { name, type: "loan", opening_minor: -1000000 }),
      );
      await ok(
        alex("PATCH", `accounts/${id}`, {
          meta: {
            principal_minor: 1000000,
            rate_pct: 3,
            months: 60,
            start_date: month(-12),
            rate_changes,
          },
        }),
      );
      return (await ok(alex("GET", `accounts/${id}/plan`))).interest_total_minor as number;
    };
    const flat = await cost("Flat");
    const risen = await cost("Risen", [{ from: month(-1), rate_pct: 6 }]);
    expect(flat).toBeGreaterThan(0);
    expect(risen).toBeGreaterThan(flat);
  });
  it("a goal can be paused, finished and started again, and a done one is kept", async () => {
    const { alex, acc } = await twoAdults();
    const goal = await ok(
      alex("POST", "goals", { name: "Kayak", target_minor: 5000, account_id: acc("Saver") }),
    );
    for (const state of ["paused", "done", "active"]) {
      await ok(alex("PATCH", `goals/${goal.id}`, { state }));
      const { goals } = await ok(alex("GET", "goals"));
      expect(goals.map((g: { state: string }) => g.state)).toEqual([state]);
    }
  });
});

describe("What one adult keeps to themselves", () => {
  it("never reaches the other: not in lists, figures, search, reports or the export", async () => {
    const { alex, sam, own, acc } = await twoAdults();
    await spend(alex, own, 4321, { note: "Surprise party" });
    await spend(alex, acc("Joint"), 100, { note: "Bread" });
    const secret = /Alex only|Surprise party|:-?4321[,}]|43\.21/;
    const spec = { data: "spending", from: month(-1, "01"), to: TODAY, by: ["account"] };
    for (const [method, path, body] of [
      ["GET", "overview"],
      ["GET", "txns?limit=200"],
      ["GET", "txns?q=surprise"],
      ["GET", "latest"],
      ["GET", "pulse"],
      ["GET", "insights"],
      ["GET", "history"],
      ["GET", "setup-data"],
      ["GET", "export"],
      ["GET", "plan/summary"],
      ["GET", `calendar?month=${TODAY.slice(0, 7)}`],
      ["POST", "report", { spec }],
      ["POST", "report", { spec: { ...spec, filters: { accounts: [own] } } }],
    ] as [string, string, unknown?][]) {
      const r = await sam(method, path, body);
      expect([path, r.status]).toEqual([path, 200]);
      expect([path, JSON.stringify(r.body)]).toEqual([path, expect.not.stringMatching(secret)]);
      if (r.body.spec) delete r.body.spec; // what Sam asked for, said back
      expect(JSON.stringify(r.body)).not.toContain(own);
    }
    expect((await sam("GET", `accounts/${own}/trend`)).status).toBe(404);
    expect(JSON.stringify((await alex("GET", "txns")).body)).toMatch(secret);
  });
  it("nor can the other put anything in it, by an entry, a transfer or an import", async () => {
    const { alex, sam, own, acc } = await twoAdults();
    const row = { type: "expense", account_id: own, amount_minor: 100, date: TODAY };
    const into = {
      ...row,
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: own,
    };
    const { id } = await ok(
      sam("POST", "imports", { file_name: "a.csv", source: "CSV", names: {} }),
    );
    for (const entry of [row, into]) {
      expect((await sam("POST", "txns", entry)).status).toBe(400);
      expect((await sam("POST", `imports/${id}/rows`, { rows: [entry] })).status).toBe(400);
    }
    expect(await balance(alex, own)).toBe(0);
    expect(await balance(alex, acc("Joint"))).toBe(100000);
  });
});

describe("After it's all been used", () => {
  it("every account's balance is its opening and its entries, added up afresh", async () => {
    const { alex, acc, own } = await twoAdults();
    const t = await spend(alex, acc("Joint"), 999);
    await spend(alex, own, 50);
    await ok(
      alex("POST", "txns", {
        type: "transfer",
        account_id: acc("Joint"),
        transfer_account_id: acc("Saver"),
        amount_minor: 2500,
        date: TODAY,
      }),
    );
    await ok(alex("PATCH", `txns/${t.id}`, { amount_minor: 1001 }));
    const before = (await ok(alex("GET", "overview"))).accounts;
    await ok(alex("POST", "rebuild", {}));
    expect((await ok(alex("GET", "overview"))).accounts).toEqual(before);
    expect(await balance(alex, acc("Joint"))).toBe(100000 - 1001 - 2500);
    const left = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_txn WHERE type = 'transfer' AND transfer_account_id IS NULL",
    ).first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});
