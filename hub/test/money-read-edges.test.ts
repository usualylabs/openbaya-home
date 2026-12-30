import { describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import { colourClass, colourMap, softenForOcr } from "../src/capture/bingrid";
import { lightTextMask } from "../src/capture/layout";
import { calcMinor, editDistance, nearlyNamed, parseSpokenEntry } from "../src/capture/money";
import { tableColumns } from "../src/capture/import/sqlite";
import { readXml } from "../src/capture/import/xml";

// Files and photos that aren't quite right: cut short, padded, oddly written. Reading one may say
// no, in a way the screen has words for, but never hangs, guesses, or takes the page down.

const file = (s: string) => new TextEncoder().encode(s);
const read = (name: string, s: string | Uint8Array) =>
  I.readMoneyFile(name, typeof s === "string" ? file(s) : s, "2027-01-15") as Promise<any>;

describe("Databases", () => {
  it("knows the columns past comments, quotes, checks and keys", () => {
    expect(
      tableColumns(`CREATE TABLE t (
        "the id" INTEGER PRIMARY KEY, -- one, two
        [paid on] TEXT, /* a, b */ \`kind\` TEXT DEFAULT 'a,b',
        amount DECIMAL(10,2) CHECK (amount > 0),
        CONSTRAINT k UNIQUE (kind, amount), FOREIGN KEY (kind) REFERENCES x(id))`),
    ).toEqual({ columns: ["the id", "paid on", "kind", "amount"], rowid: 0 });
  });
  it("finds the row's own number when the key is written apart, and not for a text key", () => {
    const t = (type: string) => tableColumns(`CREATE TABLE t (a TEXT, b ${type}, PRIMARY KEY (b))`);
    expect(t("INTEGER").rowid).toBe(1);
    expect(t("TEXT").rowid).toBe(-1);
  });
  it.each([
    ["a page size that can't be", 16, [0x03, 0x00]],
    ["no page size", 16, [0, 0]],
  ])("refuses %s", (_w, at, put) => {
    const b = new Uint8Array(4096);
    b.set(file("SQLite format 3\0"));
    b.set([0x10, 0x00], 16);
    b.set(put, at);
    expect(() => I.readSqlite(b)).toThrow("bad_database");
  });
  it("a page that points back at itself doesn't go round for ever", () => {
    const b = new Uint8Array(1024);
    const v = new DataView(b.buffer);
    b.set(file("SQLite format 3\0"));
    v.setUint16(16, 1024);
    v.setUint32(56, 1);
    b[100] = 5; // an inner page whose only child is page 1: itself
    v.setUint16(103, 0);
    v.setUint32(108, 1);
    let out: unknown = "threw";
    try {
      out = I.readSqlite(b);
    } catch (e) {
      expect((e as Error).message).toBe("bad_database");
    }
    expect(out === "threw" || (Array.isArray(out) && out.length === 0)).toBe(true);
  });
});

describe("XML", () => {
  it("reads entities and CDATA, and never fetches or expands made-up ones", () => {
    const [t] = readXml(
      `<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>
        <e><shop>Tom &amp; Co &#163;&#x41;</shop><n><![CDATA[<b>]]></n></e>
        <e><shop>&x;</shop><n>2</n></e></r>`,
    );
    expect(t!.rows).toEqual([
      ["Tom & Co £A", "<b>"],
      ["&x;", "2"],
    ]);
  });
  it("refuses one nested absurdly deep, unclosed, or closed in the wrong order", () => {
    expect(() => readXml("<a>".repeat(300) + "</a>".repeat(300))).toThrow("bad_xml");
    expect(() => readXml("<a><b></a></b>")).toThrow("bad_xml");
    expect(() => readXml("<a><b>")).toThrow("bad_xml");
  });
  it("keeps Excel XML's skipped cells in their own columns", () => {
    const cell = (v: string, at = "") => `<Cell${at}><Data>${v}</Data></Cell>`;
    const [t] = readXml(
      `<Workbook><Worksheet><Table>
        <Row>${cell("Date")}${cell("Shop")}${cell("Amount")}</Row>
        <Row>${cell("2027-01-01")}${cell("-5", ' Index="3"')}</Row></Table></Worksheet></Workbook>`,
    );
    expect(t!.columns).toEqual(["Date", "Shop", "Amount"]);
    expect(t!.rows[0]).toEqual(["2027-01-01", "", "-5"]);
  });
});

describe("Zips", () => {
  const zip = () => I.writeZip([{ name: "a.txt", data: file("hello") }]);
  it("refuses one cut short, with a broken list, too many files, or too big when opened", async () => {
    await expect(I.readZip(zip().slice(0, 30))).rejects.toThrow("not_a_zip");
    const end = (b: Uint8Array) => b.length - 22;
    const bad = zip();
    const dv = new DataView(bad.buffer, bad.byteOffset);
    const list = dv.getUint32(end(bad) + 16, true);
    dv.setUint32(list, 0, true);
    await expect(I.readZip(bad)).rejects.toThrow("bad_zip");
    const many = zip();
    new DataView(many.buffer, many.byteOffset).setUint16(end(many) + 10, 201, true);
    await expect(I.readZip(many)).rejects.toThrow("zip_too_big");
    const bomb = zip();
    new DataView(bomb.buffer, bomb.byteOffset).setUint32(list + 24, 60 * 1024 * 1024, true);
    await expect(I.readZip(bomb)).rejects.toThrow("zip_too_big");
  });
});

describe("Bank files with gaps", () => {
  it("an empty file, or one with only headings, brings nothing in", async () => {
    for (const text of ["", "\n\n", "Date,Description,Amount\n"]) {
      let rows = 0;
      try {
        const r = await read("x.csv", text);
        rows = r.kind === "table" ? I.statementRows(r.table, r.mapping).length : r.rows.length;
      } catch (e) {
        expect((e as Error).message).toBeTruthy();
      }
      expect(rows).toBe(0);
    }
  });
  it("lines ending the old Mac way, and a quoted line break, stay one entry each", () => {
    expect(I.parseDelimited('a,"b\nc"\r"d ""e""",f', ",")).toEqual([
      ["a", "b\nc"],
      ['d "e"', "f"],
    ]);
  });
  it("a transfer's lone half still moves its own account, and says why", () => {
    const row = (over: object) =>
      ({
        line: 1,
        date: "2027-01-01",
        amount_minor: -500,
        description: "",
        payee: "",
        reference: "",
        balance_minor: null,
        currency: "GBP",
        category: "",
        problems: [],
        account: "A",
        ...over,
      }) as any;
    const pair = I.pairTransfers([
      row({ transfer: true }),
      row({ transfer: true, account: "B", amount_minor: 500, date: "2027-01-04" }),
    ]);
    expect(pair).toHaveLength(1);
    expect(pair[0]!.transfer_account).toBe("B");
    const far = I.pairTransfers([
      row({ transfer: true }),
      row({ transfer: true, account: "B", amount_minor: 500, date: "2027-01-05" }), // 4 days
    ]);
    expect(far).toHaveLength(2);
    expect(far[0]!.note).toContain("other side wasn't in the file");
    const [inward] = I.pairTransfers([row({ amount_minor: 700, transfer_account: "B" })]);
    expect([inward!.account, inward!.transfer_account, inward!.amount_minor]).toEqual([
      "B",
      "A",
      -700,
    ]);
  });
});

describe("Said out loud, and the keypad", () => {
  const ctx = {
    today: "2027-01-15", // a Friday
    payees: [{ id: "p", name: "Bob's Bakery", aliases: ["the bakery"] }],
    categories: [{ id: "c", name: "Groceries" }],
    accounts: [{ id: "a", name: "Joint" }],
    tags: [{ id: "t", name: "Holiday" }],
  };
  it.each([
    ["five pounds fifty at the bakery", 550, "2027-01-15", "expense"],
    ["£1,250 on groceries yesterday", 125000, "2027-01-14", "expense"],
    ["2 days ago 3 pounds at bobs bakery", 300, "2027-01-13", "expense"],
    ["ten pounds last friday", 1000, "2027-01-08", "expense"],
    ["received twenty pounds", 2000, "2027-01-15", "income"],
    ["moved forty pounds to joint", 4000, "2027-01-15", "transfer"],
    ["at the bakery", null, "2027-01-15", "expense"],
  ])("“%s”", (said, minor, date, type) => {
    const e = parseSpokenEntry(said, ctx as never);
    expect([e.amount_minor, e.date, e.type]).toEqual([minor, date, type]);
  });
  it.each([
    ["2+3×4", 1400],
    ["10÷4", 250],
    ["0.1+0.2", 30],
    ["5÷0", null],
    ["5+", null],
    ["+5", null],
    ["1..2", null],
    ["", null],
  ])("works out “%s”", (sum, minor) => expect(calcMinor(sum)).toBe(minor));
  it("knows a shop read a letter wrong, never a short name", () => {
    const shops = [
      { id: "g", name: "Greenleaf" },
      { id: "z", name: "Zed" },
    ];
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(nearlyNamed("GREENLEAF MKT 21", shops)).toBe("g");
    expect(nearlyNamed("GREEHLEAF", shops)).toBe("g");
    expect(nearlyNamed("ZEB", shops)).toBeNull();
  });
});

describe("Photos, before they're read", () => {
  const image = (w: number, h: number, at: (x: number, y: number) => number[]) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) px.set([...at(x, y), 255], (y * w + x) * 4);
    return px;
  };
  it("names a bin calendar's colours", () => {
    expect(
      [
        [230, 120, 20],
        [40, 160, 60],
        [30, 90, 200],
        [10, 10, 10],
        [250, 250, 250],
        [130, 130, 130],
        [200, 60, 200],
      ].map(([r, g, b]) => colourClass(r!, g!, b!)),
    ).toEqual(["o", "g", "b", "k", "w", ".", "."]);
  });
  it("samples a grid of colours, and off the picture is no colour", () => {
    const map = colourMap(
      image(16, 8, (x) => (x < 8 ? [40, 160, 60] : [30, 90, 200])),
      16,
      8,
    );
    expect(map.rows).toEqual(["ggbb", "ggbb"]);
    expect([map.at(0, 0), map.at(15, 7), map.at(99, 0), map.at(0, 99)]).toEqual([
      "g",
      "b",
      ".",
      ".",
    ]);
  });
  it("softening leaves plain areas even and keeps every pixel grey", () => {
    const px = image(5, 5, (x, y) => (x === 2 && y === 2 ? [0, 0, 0] : [200, 200, 200]));
    softenForOcr(px, 5, 5);
    expect(px[0]).toBe(215);
    expect(px[(2 * 5 + 2) * 4]).toBeLessThan(215);
    for (let i = 0; i < px.length; i += 4)
      expect(px[i] === px[i + 1] && px[i] === px[i + 2]).toBe(true);
  });
  it("turns white words on a coloured box to black on white", () => {
    const px = image(10, 10, (x) => (x === 4 ? [255, 255, 255] : [60, 120, 200]));
    lightTextMask(px);
    expect([px[4 * 4], px[0]]).toEqual([0, 255]);
  });
});

describe("The page's own rules", () => {
  it("lets the page reach under an iPhone's status bar, so the tabs sit level on every screen", async () => {
    const { env } = await import("cloudflare:test");
    const css = (env as any).TEST_PAGES["app.css"] as string;
    expect(css.replace(/\s+/g, " ")).toMatch(
      /html \{[^}]*min-height: calc\(100% \+ env\(safe-area-inset-top/,
    );
  });
});
