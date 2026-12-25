import { describe, expect, it } from "vitest";
import {
  calcMinor,
  cleanReceiptPixels,
  isReceiptRecord,
  receiptRecord,
  receiptSkew,
  parseSpokenEntry,
  type SpeechContext,
} from "../src/capture/money";
import { parseReceipt } from "../src/capture/receipt";

// Every name here is invented.
const ctx: SpeechContext = {
  today: "2026-12-20", // a Sunday
  payees: [
    { id: "p-bakery", name: "Corner Bakery", aliases: ["Bakery"] },
    { id: "p-market", name: "Greenleaf Market" },
    { id: "p-work", name: "Northwind Works" },
  ],
  categories: [
    { id: "c-groc", name: "Groceries" },
    { id: "c-eat", name: "Eating out" },
    { id: "c-salary", name: "Salary" },
  ],
  accounts: [
    { id: "a-joint", name: "Joint current", aliases: ["joint"] },
    { id: "a-card", name: "Family credit card", aliases: ["card"] },
  ],
  tags: [
    { id: "t-hol", name: "Holiday" },
    { id: "t-gift", name: "Gift" },
  ],
};

describe("keypad calculator", () => {
  it("adds, takes away, multiplies and divides, × and ÷ first", () => {
    expect(calcMinor("12.50")).toBe(1250);
    expect(calcMinor("12.50+3")).toBe(1550);
    expect(calcMinor("3×4.20")).toBe(1260);
    expect(calcMinor("10+2×3")).toBe(1600);
    expect(calcMinor("90÷4")).toBe(2250);
    expect(calcMinor("20−7.5")).toBe(1250);
    expect(calcMinor("£1,250.00")).toBe(125000);
  });
  it("isn't a sum yet when it ends on an operator or divides by zero", () => {
    expect(calcMinor("12+")).toBeNull();
    expect(calcMinor("")).toBeNull();
    expect(calcMinor("5÷0")).toBeNull();
    expect(calcMinor("abc")).toBeNull();
  });
});

describe("speak an entry", () => {
  it("reads the amount, payee, category and date", () => {
    const e = parseSpokenEntry("Twelve pounds fifty at the bakery for groceries yesterday", ctx);
    expect(e).toMatchObject({
      type: "expense",
      amount_minor: 1250,
      payee_id: "p-bakery",
      category_id: "c-groc",
      date: "2026-12-19",
    });
  });
  it("understands digits, pence and 'twelve fifty'", () => {
    expect(parseSpokenEntry("£8.40 Greenleaf Market", ctx).amount_minor).toBe(840);
    expect(parseSpokenEntry("twelve fifty bakery", ctx).amount_minor).toBe(1250);
    expect(parseSpokenEntry("80p bakery", ctx).amount_minor).toBe(80);
    expect(parseSpokenEntry("a hundred and five pounds market", ctx).amount_minor).toBe(10500);
    expect(parseSpokenEntry("two thousand pounds salary", ctx).amount_minor).toBe(200000);
  });
  it("picks the account and tags, and offers other amounts heard", () => {
    const e = parseSpokenEntry("3 coffees for 9 pounds on the card for the holiday", ctx);
    expect(e.amount_minor).toBe(900);
    expect(e.other_amounts).toEqual([300]);
    expect(e.account_id).toBe("a-card");
    expect(e.tag_ids).toEqual(["t-hol"]);
  });
  it("knows income and dates said as days ago or a weekday", () => {
    const e = parseSpokenEntry(
      "received two thousand pounds salary from Northwind Works 2 days ago",
      ctx,
    );
    expect(e).toMatchObject({
      type: "income",
      payee_id: "p-work",
      category_id: "c-salary",
      date: "2026-12-18",
    });
    expect(parseSpokenEntry("5 pounds bakery on friday", ctx).date).toBe("2026-12-18");
    expect(parseSpokenEntry("5 pounds bakery on sunday", ctx).date).toBe("2026-12-13");
  });
  it("uses a taught word: 'bay curry' means Bakery", () => {
    const e = parseSpokenEntry("four pounds bay curry", {
      ...ctx,
      words: [{ heard: "bay curry", means: "Bakery" }],
    });
    expect(e.payee_id).toBe("p-bakery");
    expect(e.amount_minor).toBe(400);
  });
  it("leaves out what it didn't hear", () => {
    const e = parseSpokenEntry("something at a place", ctx);
    expect(e).toMatchObject({
      amount_minor: null,
      payee_id: null,
      category_id: null,
      date: "2026-12-20",
    });
  });
});

describe("scan a receipt", () => {
  const lines = [
    "GREENLEAF MARKET",
    "12 Orchard Row, Oakfield",
    "VAT No 123 4567 89",
    "Bananas 1.20",
    "Wholemeal loaf 1.45",
    "Oat milk 2 x 1.10 2.20",
    "Washing up liquid 2.10 B",
    "SUBTOTAL 6.95",
    "Savings -0.50",
    "TOTAL 6.45",
    "CARD 6.45",
    "Date 18/12/2026 14:02",
    "Unwanted items may be returned within 28 days with this receipt",
  ].map((text) => ({ text }));

  it("reads the shop, total, date, items and return days", () => {
    const r = parseReceipt(lines, { shops: [{ id: "p-market", name: "Greenleaf Market" }] });
    expect(r.shop).toBe("Greenleaf Market");
    expect(r.total_minor).toBe(645);
    expect(r.total_line).toBe(9);
    expect(r.date).toBe("2026-12-18");
    expect(r.return_days).toBe(28);
    expect(r.items.map((i) => [i.name, i.price_minor])).toEqual([
      ["Bananas", 120],
      ["Wholemeal loaf", 145],
      ["Oat milk 2 x 1.10", 220],
      ["Washing up liquid", 210],
    ]);
  });

  it("uses a shop's remembered total wording", () => {
    const odd = [
      { text: "HILLTOP PIZZA" },
      { text: "Margherita 9.00" },
      { text: "TOTAL BEFORE TIP 9.00" },
      { text: "Tip 1.00" },
      { text: "PAY THIS 10.00" },
    ];
    expect(parseReceipt(odd).total_minor).toBe(900);
    expect(parseReceipt(odd, { hint: "pay this" }).total_minor).toBe(1000);
  });

  it("reads written dates", () => {
    expect(parseReceipt([{ text: "SHOP" }, { text: "3 Jan 2027" }]).date).toBe("2027-01-03");
    expect(parseReceipt([{ text: "SHOP" }, { text: "2027-01-03" }]).date).toBe("2027-01-03");
  });
});

// A made-up receipt photo: grey paper with a shadow down one side, and rows of dark "text".
function fakePhoto(w: number, h: number, tiltDeg = 0) {
  const px = new Uint8ClampedArray(w * h * 4);
  const tan = Math.tan((tiltDeg * Math.PI) / 180);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const paper = 200 - Math.round((x / w) * 60); // shadow: 200 to 140
      const row = y - x * tan; // tilted text rows
      const ink = row > 10 && row % 20 < 5 && x % 9 < 6 && x > 10 && x < w - 10;
      const v = ink ? paper - 110 : paper;
      const i = (y * w + x) * 4;
      px[i] = v + 10;
      px[i + 1] = v;
      px[i + 2] = v - 10;
      px[i + 3] = 255;
    }
  return px;
}

describe("cleaning a receipt photo", () => {
  it("turns a shadowy colour photo into black ink on white", () => {
    const px = fakePhoto(200, 120);
    const ink = cleanReceiptPixels(px, 200, 120);
    expect(ink).toBeGreaterThan(0.05);
    expect(ink).toBeLessThan(0.4);
    const values = new Set<number>();
    for (let i = 0; i < px.length; i += 4) {
      expect(px[i]).toBe(px[i + 1]);
      values.add(px[i]!);
    }
    expect([...values].sort()).toEqual([0, 255]);
    // Ink row (y=21, x=20) is black; paper in the shadow (y=5, x=190) stays white.
    expect(px[(21 * 200 + 20) * 4]).toBe(0);
    expect(px[(5 * 200 + 190) * 4]).toBe(255);
  });

  it("finds how far the receipt is tilted", () => {
    for (const tilt of [0, 3, -4]) {
      const px = fakePhoto(240, 240, tilt);
      cleanReceiptPixels(px, 240, 240);
      expect(Math.abs(receiptSkew(px, 240, 240) - tilt)).toBeLessThanOrEqual(0.5);
    }
    expect(receiptSkew(new Uint8ClampedArray(40 * 40 * 4).fill(255), 40, 40)).toBe(0);
  });
});

describe("a receipt record in place of the photo", () => {
  it("keeps the shop, date, items, total and lines, in well under a KB", () => {
    const lines = [
      "GREENLEAF MARKET",
      "Bananas 1.20",
      "Wholemeal   loaf 1.45",
      "TOTAL 2.65",
      "",
    ].map((text) => ({ text, x0: 0, y0: 0, x1: 9, y1: 9 }));
    const read = parseReceipt(lines);
    const rec = receiptRecord(read, lines);
    expect(rec).toEqual({
      v: 1,
      shop: "GREENLEAF MARKET",
      date: null,
      total_minor: 265,
      items: [
        { name: "Bananas", price_minor: 120 },
        { name: "Wholemeal loaf", price_minor: 145 },
      ],
      lines: ["GREENLEAF MARKET", "Bananas 1.20", "Wholemeal loaf 1.45", "TOTAL 2.65"],
    });
    expect(JSON.stringify(rec).length).toBeLessThan(400);
    expect(isReceiptRecord(rec)).toBe(true);
    expect(isReceiptRecord({ ...rec, date: "18/12" })).toBe(false);
    expect(isReceiptRecord({ ...rec, extra: 1, items: "x" })).toBe(false);
    expect(isReceiptRecord(null)).toBe(false);
  });
});

describe("reading receipts the way real readers see them", () => {
  // Every shop and line here is invented; the shapes come from how OCR splits real receipts.
  it("takes the amount the total and payment lines agree on, wherever it sits", () => {
    const r = parseReceipt(
      [
        "WILLOW CORNER STORES",
        "Teabags £2.50",
        "Bread £1.50",
        "TOTAL: £4.00",
        "CARD £4.00",
        "20.00% 3.33 0.67",
        "TAX TOTAL: 0.67",
        "TOTAL: GBP.4.06", // smudged copy further down
        "Amount £4.00",
      ].map((text) => ({ text })),
    );
    expect(r.total_minor).toBe(400);
    expect(r.total_line).toBe(3);
  });

  it("reads a total printed before its label", () => {
    const r = parseReceipt(
      ["PEBBLE BAY DELI", "0.85 Apple", "0.85 TOTAL", "CARD 0.85"].map((text) => ({ text })),
    );
    expect(r.total_minor).toBe(85);
    expect(r.items.map((i) => [i.name, i.price_minor])).toEqual([["Apple", 85]]);
  });

  it("reads 'Fee paid' and amounts with a comma", () => {
    const r = parseReceipt(
      ["Hilltop Car Park", "Fee paid: £2.80", "Amount: 2,80 GBP"].map((text) => ({ text })),
    );
    expect(r.total_minor).toBe(280);
  });

  it("reads dates run into the time, and the date printed most often", () => {
    const at = (lines: string[]) => parseReceipt(lines.map((text) => ({ text }))).date;
    expect(at(["MAPLE GROCERS", "Invoice Date :06-Apr-202610:12:45", "TOTAL 3.00"])).toBe(
      "2026-04-06",
    );
    expect(at(["FERN KIOSK", "02/04/202612:05", "TOTAL 1.00"])).toBe("2026-04-02");
    expect(at(["MAPLE GROCERS", "13-Jan-2026 8:47pm", "TOTAL 3.00"])).toBe("2026-01-13");
    expect(
      at([
        "MAPLE GROCERS",
        "Invoice Date 07-May-2025 10:15", // year misread once
        "Print Date 07-May-2026 10:15",
        "TRANSACTION DATE 07/05/2026",
        "TOTAL 3.00",
      ]),
    ).toBe("2026-05-07");
  });

  it("knows a family's shop when its logo reads a letter or two off, or only lower down", () => {
    const shops = [
      { id: "p-willow", name: "Willow Corner" },
      { id: "p-fox", name: "Fox" }, // too short to guess at
    ];
    const shopOf = (lines: string[]) =>
      parseReceipt(
        lines.map((text) => ({ text })),
        { shops },
      ).shop;
    expect(shopOf(["WILLOW C0RNFR", "Milk 1.00", "TOTAL 1.00"])).toBe("Willow Corner");
    expect(
      shopOf(["5UPERSTORE", "Milk 1.00", "TOTAL 1.00", "Thanks for shopping at Willow Corner"]),
    ).toBe("Willow Corner");
    expect(shopOf(["F0X MARKET", "Milk 1.00", "TOTAL 1.00"])).toBe("F0X MARKET");
  });
});
