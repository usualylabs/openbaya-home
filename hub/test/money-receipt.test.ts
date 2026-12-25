import { describe, expect, it } from "vitest";
import { darkenReceiptPixels } from "../src/capture/money";
import {
  dateWording,
  hintParts,
  parseReceipt,
  photoTaken,
  receiptLines,
  sameReceipt,
  type ReceiptWord,
} from "../src/capture/receipt";
import { twoAdults } from "./two-adults";

// Every shop, line and amount is invented; the shapes come from how readers see real receipts.
const T = (...lines: string[]) => lines.map((text) => ({ text }));
const today = "2026-06-20";

/** A word printed at (x, y) on paper tilted by `slope`. */
const word = (text: string, x: number, y: number, slope = 0, high = 20): ReceiptWord => {
  const wide = text.length * 12;
  const at = (dx: number, dy: number): [number, number] => [x + dx, y + slope * (x + dx) + dy];
  return { text, corners: [...at(0, 0), ...at(wide, 0), ...at(wide, high), ...at(0, high)] };
};

describe("words into lines", () => {
  it("follows the print's slope, so a far price joins its own label", () => {
    for (const slope of [0, 0.08, -0.12, 0.2]) {
      const words = [
        word("GREENLEAF MARKET", 60, 40, slope),
        word("Oat milk 1L", 20, 100, slope),
        word("£1.85", 420, 100, slope),
        word("Sourdough loaf", 20, 128, slope),
        word("£3.20", 420, 128, slope),
        word("TOTAL", 20, 156, slope),
        word("£5.05", 420, 156, slope),
      ];
      const lines = receiptLines([...words].reverse()).map((l) => l.text);
      expect(lines, `slope ${slope}`).toEqual([
        "GREENLEAF MARKET",
        "Oat milk 1L £1.85",
        "Sourdough loaf £3.20",
        "TOTAL £5.05",
      ]);
    }
  });

  it("gives nothing for a photo with no words", () => {
    expect(receiptLines([])).toEqual([]);
    expect(parseReceipt([], { today })).toMatchObject({ total_minor: null, total_sure: false });
  });
});

describe("the total", () => {
  const total = (...lines: string[]) => parseReceipt(T(...lines), { today }).total_minor;

  it("reads labels with misread letters", () => {
    expect(total("7OTAL GBP64.15")).toBe(6415);
    expect(total("101Al 2.18")).toBe(218);
    expect(total("Net Tutai 47.20")).toBe(4720);
    expect(total("T o t a l 18.35")).toBe(1835);
    expect(total("£ 52.16 IOTAL")).toBe(5216);
  });

  it("isn't fooled by savings, points, tax, change or a gift card", () => {
    expect(
      total(
        "Net Total 28.45",
        "Your Total Savings Today 3.15",
        "PREVIOUS POINTS BALANCE £41.70",
        "TAX TOTAL: 1.84",
        "CHANGE £O.00",
      ),
    ).toBe(2845);
  });

  it("takes the £ off a number it was read into", () => {
    expect(total("84.75 2 BALANCE DUE", "Debit Mastercard £4.75")).toBe(475);
    // But a real 27.64 beside a 7.64 stays.
    expect(total("TOTAL £27.64", "CARD £27.64", "AMOUNT £7.64")).toBe(2764);
  });

  it("reads amounts whose point didn't print, and says when it's only guessing", () => {
    expect(total("Total £6 35", "Card £635")).toBe(635);
    const guess = parseReceipt(T("CORNER CAFE", "app-server £9.15", "Paid"), { today });
    expect(guess).toMatchObject({ total_minor: 915, total_sure: false });
  });

  it("knows a refund", () => {
    const r = parseReceipt(
      T("NORTHWIND CLOTHES", "Red shorts 1 -£9.00", "Grey top 1 -£8.00", "TOTAL REFUND £17.00", "CHANGE £0.00"),
      { today },
    ); // prettier-ignore
    expect(r).toMatchObject({ refund: true, total_minor: 1700, items_match: true });
  });
});

describe("the date", () => {
  const date = (...lines: string[]) => parseReceipt(T("SHOP", ...lines), { today }).date;

  it("reads dates run into the time, or with a smudged year", () => {
    expect(date("S0001 11:42:3508FEB2026")).toBe("2026-02-08");
    expect(date("#0002 15.21.47 04JUN202e")).toBe("2026-06-04");
    expect(date("11 03-26 10:22 COPY")).toBe("2026-03-11");
    expect(date("17:05 MAY 26", "Arrival: 09/05/2026 at 13:45")).toBe("2026-05-09");
  });

  it("puts a year ahead of today right, and prefers the later of two readings", () => {
    expect(date("Mon 11 May 2028 10:20")).toBe("2026-05-11");
    expect(date("07-May-2025 10:15", "07/05/2026")).toBe("2026-05-07");
  });

  it("doesn't take the last day for a refund as the day of the shop", () => {
    expect(date("the last date for a refund/exchange is", "14/01/2026")).toBeNull();
    expect(date("Offer valid until 01/06/2026")).toBeNull();
  });
});

describe("the items", () => {
  it("says when they add up, money off included", () => {
    const r = parseReceipt(
      T("SHOP", "Lentil soup £2.50", "Lentil soup £2.50", "2 for £4 -£1.00", "TOTAL £4.00"),
      { today },
    );
    expect(r.items.map((i) => i.price_minor)).toEqual([250, 250, -100]);
    expect(r.items_match).toBe(true);
    expect(parseReceipt(T("SHOP", "Soup £2.50", "Tea £1.00", "TOTAL £4.00")).items_match).toBe(
      false,
    );
  });

  it("names what's sold by weight or each from the line above, with a stuck quantity", () => {
    const r = parseReceipt(
      T("SHOP", "TOMATO", "@3.20/KG 1.250 4.00", "CORIANDER", "80.75/EA 10.75", "Net Total 4.75"),
      { today },
    );
    expect(r.items).toMatchObject([
      { name: "TOMATO", price_minor: 400 },
      { name: "CORIANDER", price_minor: 75 },
    ]);
    expect(r.items_match).toBe(true);
  });

  it("puts right one misread price only when that makes them add up", () => {
    const r = parseReceipt(T("SHOP", "Rice £3.00", "Beans 83.15", "TOTAL £6.15"), { today });
    expect(r.items.map((i) => i.price_minor)).toEqual([300, 315]);
  });
});

describe("the shop", () => {
  const shops = [
    { id: "n", name: "Next" },
    { id: "g", name: "Greenleaf Market" },
  ];
  it("doesn't take an everyday word for a shop's name", () => {
    expect(parseReceipt(T("Deal on your next visit", "PEBBLE CAFE"), { shops }).shop).toBe(
      "PEBBLE CAFE",
    );
    expect(parseReceipt(T("NEXT", "Town Centre 0552"), { shops }).shop).toBe("Next");
  });
  it("knows a big chain on a first visit from its web address", () => {
    expect(parseReceipt(T("XK3PLQ", "www.marksandspencer.com")).shop).toBe("M&S");
  });
});

describe("teaching a shop", () => {
  it("remembers its total and date wording, and the app gets both back", async () => {
    const lines = T("SHOP", "Printed 02/06/2026", "Transaction date 01/06/2026", "Pay this 4.00");
    const day = dateWording(lines, "2026-06-01", today);
    expect(day).toBe("Transaction date");
    const { alex } = await twoAdults();
    const p = (await alex("POST", "payees", { name: "Pebble Cafe" })).body;
    const hint = `Pay this\n${day}`;
    expect((await alex("PUT", `payees/${p.id}/receipt-hint`, { hint })).status).toBe(200);
    const back = (await alex("GET", "overview")).body.payees.find(
      (x: { id: string }) => x.id === p.id,
    ).receipt_hint;
    expect(hintParts(back)).toEqual({ total: "pay this", date: "transaction date" });
    expect(parseReceipt(lines, { hint: back, today })).toMatchObject({
      date: "2026-06-01",
      total_minor: 400,
      total_sure: true,
    });
    expect(hintParts("BALANCE DUE")).toEqual({ total: "balance due", date: "" }); // the older kind
  });
});

describe("photos picked later", () => {
  /** A photo's first bytes, with camera details holding these dates (tag → text). */
  const jpeg = (little: boolean, main: [number, string][], sub: [number, string][]) => {
    const b = new Uint8Array(400);
    const v = new DataView(b.buffer);
    b.set([0xff, 0xd8, 0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0]);
    const at = 12;
    v.setUint16(at, little ? 0x4949 : 0x4d4d);
    v.setUint16(at + 2, 42, little);
    v.setUint32(at + 4, 8, little);
    let text = 200;
    const dir = (o: number, tags: [number, string | number][]) => {
      v.setUint16(at + o, tags.length, little);
      tags.forEach(([id, value], k) => {
        const e = at + o + 2 + k * 12;
        v.setUint16(e, id, little);
        if (typeof value === "string") {
          b.set(new TextEncoder().encode(value), at + text);
          v.setUint32(e + 8, text, little);
          text += 20;
        } else v.setUint32(e + 8, value, little);
      });
    };
    dir(8, sub.length ? [...main, [0x8769, 100]] : main);
    if (sub.length) dir(100, sub);
    return b.buffer;
  };

  it("knows the day a photo was taken, from either kind of camera", () => {
    for (const little of [true, false]) {
      const changed: [number, string][] = [[0x0132, "2026:06:19 10:00:00"]];
      expect(photoTaken(jpeg(little, changed, [[0x9003, "2026:06:12 18:30:00"]]))).toBe(
        "2026-06-12",
      );
      expect(photoTaken(jpeg(little, changed, []))).toBe("2026-06-19");
    }
  });

  it("says nothing when there's no date, a silly one, or the details are cut short", () => {
    expect(photoTaken(new ArrayBuffer(0))).toBeNull();
    expect(photoTaken(new Uint8Array(500).buffer)).toBeNull();
    for (const d of ["0000:00:00 00:00:00", "2026:02:31 09:00:00", "    :  :     :  :  "])
      expect(photoTaken(jpeg(true, [], [[0x9003, d]]))).toBeNull();
    const whole = jpeg(true, [], [[0x9003, "2026:06:12 18:30:00"]]);
    for (let n = 0; n < 230; n += 7) expect(() => photoTaken(whole.slice(0, n))).not.toThrow();
  });

  it("spots a receipt that's already there, and not its lookalikes", () => {
    const mine = { type: "expense", date: "2026-06-12", amount_minor: 1230, payee_id: "a" };
    const has = (over: object, me: object = {}) =>
      sameReceipt([{ ...mine, ...over }], { ...mine, ...me }) !== null;
    expect(has({})).toBe(true);
    expect(has({ payee_id: null })).toBe(true);
    expect(has({}, { payee_id: null })).toBe(true); // a shop not known yet, or misread
    expect(has({ payee_id: "b" })).toBe(false);
    expect(has({ date: "2026-06-13" })).toBe(false);
    expect(has({ amount_minor: 1231 })).toBe(false);
    expect(has({ type: "income" })).toBe(false);
  });

  it("finds the entry a receipt would repeat, by its day and amount", async () => {
    const { alex } = await twoAdults();
    const account_id = (
      await alex("POST", "accounts", { name: "Current", type: "current", opening_minor: 0 })
    ).body.id;
    for (const [amount_minor, date] of [
      [1230, "2026-06-12"],
      [1230, "2026-06-13"],
      [999, "2026-06-12"],
    ])
      expect(
        (await alex("POST", "txns", { type: "expense", account_id, amount_minor, date })).status,
      ).toBeLessThan(300);
    const { txns } = (
      await alex("GET", "txns?from=2026-06-12&to=2026-06-12&type=expense&limit=200&q=12.30")
    ).body;
    expect(txns).toHaveLength(1);
    expect(
      sameReceipt(txns, {
        type: "expense",
        date: "2026-06-12",
        amount_minor: 1230,
        payee_id: null,
      }),
    ).toMatchObject({ amount_minor: 1230 });
  });
});

it("darkens faint print and leaves the paper light", () => {
  const [w, h] = [96, 96];
  const px = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) {
    const ink = Math.floor(i / w) % 12 < 2;
    px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = ink ? 190 : 220;
  }
  darkenReceiptPixels(px, w, h);
  const at = (y: number) => px[(y * w + 48) * 4]!;
  expect(at(48)).toBeLessThan(175);
  expect(at(55)).toBeGreaterThan(230);
});
