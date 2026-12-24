import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { insights, itemKey, sizeOf, unitPrice, type InsightInput } from "../src/money/insights";
import { call, setUpHome, testEnv } from "./helpers";

// Every name, shop and amount here is invented.

const fmt = (m: number) => `£${(m / 100).toFixed(2)}`;
const base = (over: Partial<InsightInput>): InsightInput => ({
  today: "2025-03-15",
  now: new Map(),
  before: [new Map(), new Map(), new Map()],
  toDate: 0,
  lastToDate: 0,
  biggest: null,
  noSpend: { now: 0, last: 0 },
  newPayees: [],
  names: new Map([
    ["eat", "Eating out"],
    ["food", "Food"],
    ["fun", "Leisure"],
  ]),
  fmt,
  ...over,
});

describe("M15: insights by fixed rules", () => {
  it("a category well above its usual, scaled to the month so far", () => {
    // Usual 300.00 a month; on 15 March (15 of 31 days) that's about 145.16; 210.00 spent.
    const out = insights(
      base({
        now: new Map([["eat", 21000]]),
        before: [new Map([["eat", 30000]]), new Map([["eat", 30000]]), new Map([["eat", 30000]])],
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "up", category_id: "eat", key: "up:eat" });
    expect(out[0]!.text).toBe(
      "Eating out is 45% higher than usual so far this month (£210.00 against about £145.16).",
    );
  });

  it("a once-a-month payment isn't 'higher than usual' just because it's early", () => {
    const rent = [
      new Map([["home", 120000]]),
      new Map([["home", 120000]]),
      new Map([["home", 120000]]),
    ];
    const now = new Map([["home", 120000]]);
    expect(insights(base({ now, before: rent }))[0]?.kind).toBe("up");
    expect(insights(base({ now, before: rent, lumpy: new Set(["home"]) }))).toEqual([]);
  });

  it("stays quiet: small gaps, too little history, and 'lower' before the 10th", () => {
    const usual = [
      new Map([["food", 40000]]),
      new Map([["food", 40000]]),
      new Map([["food", 40000]]),
    ];
    // 25% up but only 12.90 more: quiet.
    expect(
      insights(base({ today: "2025-03-01", now: new Map([["food", 1720]]), before: usual })),
    ).toEqual([]);
    // One month of history only: quiet.
    expect(
      insights(
        base({
          now: new Map([["fun", 90000]]),
          before: [new Map([["fun", 100]]), new Map(), new Map()],
        }),
      ),
    ).toEqual([]);
    // Lower on the 5th: too early to praise.
    expect(insights(base({ today: "2025-03-05", now: new Map(), before: usual }))).toEqual([]);
    const low = insights(
      base({ today: "2025-03-20", now: new Map([["food", 5000]]), before: usual }),
    );
    expect(low[0]).toMatchObject({ kind: "down" });
    expect(low[0]!.text).toMatch(/^Food is \d+% lower than usual so far this month\. Nice\.$/);
  });

  it("pace against last month, the biggest spend, new payees and no-spend days; sorted, at most six", () => {
    const out = insights(
      base({
        toDate: 90000,
        lastToDate: 60000,
        biggest: { amount: 45000, label: "Brightside Furniture" },
        newPayees: [
          { label: "Pebble Pottery", amount: 6000 },
          { label: "Tiny", amount: 100 },
        ],
        noSpend: { now: 6, last: 4 },
      }),
    );
    expect(out.map((x) => x.kind)).toEqual(["pace", "big", "new", "nospend"]);
    expect(out[0]!.text).toBe(
      "Spending is 50% ahead of this point last month (£900.00 against £600.00).",
    );
    expect(out[1]!.text).toBe("The biggest spend this month: £450.00 at Brightside Furniture.");
    expect(out[2]!.text).toBe("New this month: Pebble Pottery (£60.00).");
    expect(out[3]!.text).toBe(
      "6 no-spend days so far this month, more than all of last month (4).",
    );
    const many = insights(
      base({
        now: new Map(Array.from({ length: 9 }, (_, i) => [`c${i}`, 90000])),
        before: [0, 1, 2].map(() => new Map(Array.from({ length: 9 }, (_, i) => [`c${i}`, 30000]))),
      }),
    );
    expect(many).toHaveLength(6);
  });
});

describe("M15: unit prices", () => {
  it("reads sizes in many spellings", () => {
    expect(sizeOf("Semi skimmed milk 2L")).toEqual({ qty: 2, unit: "l" });
    expect(sizeOf("Sparkle cola 6x330ML")).toEqual({ qty: 1.98, unit: "l" });
    expect(sizeOf("Oats 1.5kg")).toEqual({ qty: 1.5, unit: "kg" });
    expect(sizeOf("Cheddar 400 g")).toEqual({ qty: 0.4, unit: "kg" });
    expect(sizeOf("Yogurt 4 x 125g")).toEqual({ qty: 0.5, unit: "kg" });
    expect(sizeOf("Orange juice 75cl")).toEqual({ qty: 0.75, unit: "l" });
    expect(sizeOf("Free range eggs 12 pack")).toEqual({ qty: 12, unit: "each" });
    expect(sizeOf("Olive oil 0,5 l")).toEqual({ qty: 0.5, unit: "l" });
    expect(sizeOf("Bananas")).toBeNull();
    expect(sizeOf("Lightbulb 60W")).toBeNull();
  });

  it("price per litre, kilogram or item", () => {
    expect(unitPrice("Semi skimmed milk 2L", 165)).toEqual({ per: "l", minor: 83 });
    expect(unitPrice("Cheddar 400g", 300)).toEqual({ per: "kg", minor: 750 });
    expect(unitPrice("Free range eggs 12 pack", 330)).toEqual({ per: "each", minor: 28 });
    expect(unitPrice("Bananas", 100)).toBeNull();
    expect(unitPrice("Milk 2L", 0)).toBeNull();
  });

  it("item names made comparable", () => {
    expect(itemKey("  Semi-Skimmed  MILK 2L! ")).toBe("semi skimmed milk 2l");
    expect(itemKey("Semi skimmed milk 2L")).toBe(itemKey("SEMI SKIMMED MILK 2L"));
  });
});

describe("M15: on the hub", () => {
  it("item prices: lowest, highest, average, latest and the cheapest shop lately", async () => {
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
    const j = ov.accounts[0].id;
    const shop = async (name: string) => (await m("POST", "payees", { name })).body.id;
    const green = await shop("Greenleaf Market");
    const corner = await shop("Corner Shop");
    const d = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const buy = (date: string, payee: string, milk: number) =>
      m("POST", "txns", {
        type: "expense",
        account_id: j,
        amount_minor: milk + 100,
        date,
        payee_id: payee,
        items: [
          { name: "Semi skimmed milk 2L", price_minor: milk },
          { name: "Bananas", price_minor: 100 },
        ],
      });
    await buy(d(200), green, 120); // too long ago for "cheapest lately"
    await buy(d(40), corner, 190);
    await buy(d(10), green, 165);
    await buy(d(2), corner, 180);
    const r = (await m("GET", "items?q=milk")).body;
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      name: "Semi skimmed milk 2L",
      count: 4,
      lowest: 120,
      highest: 190,
      average: 164, // (120 + 190 + 165 + 180) / 4 = 163.75
      latest: { price: 180, shop: "Corner Shop" },
      unit: { per: "l", minor: 90 },
      cheapest_shop: { shop: "Greenleaf Market", price: 165 },
    });
    expect(
      (await m("GET", "items")).body.items.map((x: { name: string }) => x.name).sort(),
    ).toEqual(["Bananas", "Semi skimmed milk 2L"]);
    const ins = await m("GET", "insights");
    expect(ins.status).toBe(200);
    expect(Array.isArray(ins.body.insights)).toBe(true);
  });
});

describe("M15: Excel output", () => {
  it("what's written reads back the same, numbers as numbers", async () => {
    const { writeXlsx, readXlsx, colName } = await import("../src/capture/import");
    expect([colName(0), colName(25), colName(26), colName(701)]).toEqual(["A", "Z", "AA", "ZZ"]);
    const bytes = writeXlsx([
      {
        name: "Spending: by/category?",
        rows: [
          ["Category", "Total", "Note"],
          ["Food & drink", 265.5, 'Says "hi" <ok>'],
          ["Transport", 25, null],
        ],
      },
    ]);
    const rows = await readXlsx(bytes);
    expect(rows[0]).toEqual(["Category", "Total", "Note"]);
    expect(rows[1]).toEqual(["Food & drink", "265.5", 'Says "hi" <ok>']);
    expect(rows[2]!.slice(0, 2)).toEqual(["Transport", "25"]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('<sheet name="Spending  by category"');
    expect(text).toContain("<v>265.5</v>");
  });
});
