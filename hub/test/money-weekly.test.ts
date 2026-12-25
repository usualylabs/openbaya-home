import { describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import { matchHeld, matchReceipts, type Line, type Waiting } from "../src/money/match";
import { testEnv } from "./helpers";
import { twoAdults, type Money } from "./two-adults";

// The weekly statement: receipts wait, the bank's lines find them. Every name here is invented.

const line = (date: string, amount_minor: number, text: string, payee_id?: string): Line => ({
  date,
  amount_minor,
  text,
  payee_id,
});
const wait = (id: string, date: string, amount_minor: number | null, shop: string | null) =>
  ({ id, date, amount_minor, shop, refund: false, payee_id: null }) as Waiting;

describe("which receipt a bank line is", () => {
  it("joins the exact amount up to five days later, and never before the receipt or after", () => {
    const w = [wait("a", "2026-12-01", 2340, "Greenleaf Market")];
    const at = (d: string) => matchReceipts([line(d, -2340, "GREENLEAFMKT 21")], w)[0]!;
    expect(at("2026-12-01").sure).toBe("a");
    expect(at("2026-12-06").sure).toBe("a");
    expect(at("2026-12-07")).toEqual({ sure: null, maybe: ["a"] });
    expect(at("2026-11-30")).toEqual({ sure: null, maybe: ["a"] });
    expect(at("2026-12-20")).toEqual({ sure: null, maybe: [] });
  });
  it("lets the shop's name decide between two of the same amount, and asks when it can't", () => {
    const w = [
      wait("a", "2026-12-01", 1234, "Greenleaf Market"),
      wait("b", "2026-12-01", 1234, "Bob's Café"),
    ];
    const both = [line("2026-12-02", -1234, "BOBS CAFE LEEDS"), line("2026-12-02", -1234, "ZX 9")];
    expect(matchReceipts(both, w).map((m) => m.sure)).toEqual(["b", "a"]);
    const one = matchReceipts([line("2026-12-02", -1234, "ZX 9")], w)[0]!;
    expect(one.sure).toBeNull();
    expect(one.maybe.sort()).toEqual(["a", "b"]);
  });
  it("only offers a round sum under another name", () => {
    const m = matchReceipts(
      [line("2026-12-02", -500, "CITY BUSES")],
      [wait("a", "2026-12-01", 500, "Bob's Café")],
    )[0]!;
    expect(m).toEqual({ sure: null, maybe: ["a"] });
  });
  it("offers a tip at the same shop, never a refund for a payment", () => {
    const w = [
      wait("a", "2026-12-01", 4000, "Olive Tree"),
      { ...wait("r", "2026-12-01", 999, "Olive Tree"), refund: true },
    ];
    expect(matchReceipts([line("2026-12-02", -4500, "OLIVE TREE")], w)[0]).toEqual({
      sure: null,
      maybe: ["a"],
    });
    expect(matchReceipts([line("2026-12-02", -999, "OLIVE TREE")], w)[0]).toEqual({
      sure: null,
      maybe: [],
    });
    expect(matchReceipts([line("2026-12-02", 999, "OLIVE TREE")], w)[0]!.sure).toBe("r");
  });
  it("pairs the same fare twice in order, and asks when there are more lines than receipts", () => {
    const w = [
      wait("b", "2026-12-02", 280, "City Buses"),
      wait("a", "2026-12-01", 280, "City Buses"),
    ];
    const l = (d: string) => line(d, -280, "CITY BUSES");
    expect(matchReceipts([l("2026-12-02"), l("2026-12-03")], w).map((m) => m.sure)).toEqual([
      "a",
      "b",
    ]);
    expect(
      matchReceipts([l("2026-12-02"), l("2026-12-03"), l("2026-12-04")], w).filter((m) => m.sure),
    ).toHaveLength(0);
  });
  it("knows an entry that's here already, one entry for one line", () => {
    const held = [
      { id: "e", date: "2026-12-01", amount_minor: -500, payee_id: null, transfer: false },
    ];
    expect(matchHeld([line("2026-12-02", -500, "x"), line("2026-12-02", -500, "x")], held)).toEqual(
      ["e", null],
    );
  });
});

// ---------- the sheet ----------

const lists = {
  accounts: ["Joint", "Saver"],
  categories: ["Food › Groceries", "Salary"],
  tags: ["Holiday"],
  shops: ["Bob's & Co <Café>"],
  account: "Joint",
};
/** The sheet with cells added, as Excel would save it. */
async function filled(cells: Record<string, string | number>, opts = lists): Promise<Uint8Array> {
  const files = await I.readZip(I.writeWeekly(opts));
  const name = "xl/worksheets/sheet1.xml";
  let xml = new TextDecoder().decode(files.get(name)!);
  const rows = new Map<number, [string, string | number][]>();
  for (const [ref, v] of Object.entries(cells)) {
    const n = Number(ref.replace(/\D/g, ""));
    rows.set(n, [...(rows.get(n) ?? []), [ref, v]]);
  }
  const c = ([ref, v]: [string, string | number]) =>
    typeof v === "number"
      ? `<c r="${ref}"><v>${v}</v></c>`
      : `<c r="${ref}" t="inlineStr"><is><t>${I.escXml(v)}</t></is></c>`;
  // Row 3's "Paste here" is what the bank's headings go over.
  const three = rows.get(3)?.map(c).join("") ?? "";
  if (three) xml = xml.replace(/<c r="H3"[^>]*>.*?<\/c>/, three);
  rows.delete(3);
  xml = xml.replace(
    "</sheetData>",
    [...rows]
      .sort((a, b) => a[0] - b[0])
      .map(([n, r]) => `<row r="${n}">${r.map(c).join("")}</row>`)
      .join("") + "</sheetData>",
  );
  files.set(name, new TextEncoder().encode(xml));
  return I.writeZip([...files].map(([n, data]) => ({ name: n, data })));
}
const HEADS = { H3: "Date", I3: "Description", J3: "Money Out", K3: "Money In" };

describe("the Excel sheet", () => {
  it("is empty until something is pasted, and another file isn't one", async () => {
    expect(await I.readWeekly(I.writeWeekly(lists))).toEqual([]);
    expect(
      await I.readWeekly(I.writeXlsx([{ name: "Sheet", rows: [["Date", "Amount"]] }])),
    ).toBeNull();
  });
  it("keeps what was typed beside each line, past blank rows and lines above the headings", async () => {
    const tabs = await I.readWeekly(
      await filled({
        H3: "Account name: Joint",
        H5: "Date",
        I5: "Description",
        J5: "Money Out",
        K5: "Money In",
        A6: "Transfer",
        E6: "Saver",
        H6: "01/12/2026",
        I6: "TO SAVER",
        J6: 50,
        B9: "Food › Groceries",
        H9: "02/12/2026",
        I9: "GREENLEAF",
        J9: 12.5,
      }),
    );
    expect(tabs).toHaveLength(1);
    const t = tabs![0]!;
    expect(t.account).toBe("Joint");
    expect(t.table.header.slice(0, 2)).toEqual(["Date", "Description"]);
    expect(t.at).toEqual([6, 9]);
    expect(t.beside[0]).toMatchObject({ type: "Transfer", transfer: "Saver" });
    expect(t.beside[1]!.category).toBe("Food › Groceries");
    const m = I.completeMapping(t.table, I.guessMapping(t.table.header)).mapping;
    expect(I.statementRows(t.table, m).map((r) => [r.date, r.amount_minor])).toEqual([
      ["2026-12-01", -5000],
      ["2026-12-02", -1250],
    ]);
  });
  it("reads lines pasted from a text file into one column", async () => {
    const [t] = (await I.readWeekly(
      await filled({
        H3: "Date,Description,Amount",
        H4: '01/12/2026,"BOBS, LEEDS",-5.00',
        H5: "02/12/2026,PAY,100.00",
      }),
    ))!;
    expect(t!.table.header).toEqual(["Date", "Description", "Amount"]);
    expect(t!.table.rows[0]).toEqual(["01/12/2026", "BOBS, LEEDS", "-5.00"]);
  });
  it("puts right dates Excel turned round, and dates left as numbers", async () => {
    const table = (rows: string[]) => ({
      header: ["Date"],
      rows: rows.map((r) => [r]),
      first: 0,
      separator: "," as const,
      encoding: "utf-8" as const,
    });
    const read = (rows: string[], opts = {}, today = "2026-12-25") =>
      I.readDates(table(rows), 0, today, opts);
    const mend = (rows: string[], opts = {}, today?: string) =>
      read(rows, opts, today).table.rows.map((r) => r[0]);
    // 03/12 read as 12 March by a US Excel; 13/12 it couldn't read.
    expect(mend(["2026-03-12", "13/12/2026"])).toEqual(["2026-12-03", "2026-12-13"]);
    expect(mend(["46359", "46360.5"])).toEqual(["2026-12-03", "2026-12-04"]);
    // All read well: nothing is touched.
    expect(mend(["2026-12-03", "2026-12-13"])).toEqual(["2026-12-03", "2026-12-13"]);
    // Every day is 12 or less, so nothing was left as text: turned, they'd be spread over a year.
    const week = ["2026-01-12", "2026-02-12", "2026-05-12", "2026-08-12"];
    expect(mend(week)).toEqual(["2026-12-01", "2026-12-02", "2026-12-05", "2026-12-08"]);
    // A real week that could be read both ways stays as it is, with the other way on offer.
    const real = read(["2026-12-01", "2026-12-02"], {}, "2026-12-10");
    expect(real.table.rows.map((r) => r[0])).toEqual(["2026-12-01", "2026-12-02"]);
    expect(real.other).toEqual({ order: "dmy", turned: true });
    const swapped = read(["2026-12-01"], { force: real.other! });
    expect(swapped.table.rows[0]![0]).toBe("2026-01-12");
    expect(swapped.other).toEqual({ order: "dmy", turned: false });
    // Last time's order stands when nothing in the file says otherwise.
    expect(mend(["12/05/2026"], { usual: "mdy" })).toEqual(["2026-12-05"]);
    expect(mend(["12/05/2026"])).toEqual(["2026-05-12"]);
  });
  it("still knows its columns when a heading was renamed, and says so when they're gone", async () => {
    const files = await I.readZip(
      await filled({
        ...HEADS,
        B4: "Groceries",
        D4: "Bob",
        H4: "01/12/2026",
        I4: "BOB",
        J4: "5.00",
      }),
    );
    const name = "xl/worksheets/sheet1.xml";
    const xml = new TextDecoder().decode(files.get(name)!);
    const swap = (from: string[], to: string) => {
      const s = from.reduce((x, f) => x.replace(`>${f}<`, `>${to}<`), xml);
      const all = new Map(files).set(name, new TextEncoder().encode(s));
      return I.readWeekly(I.writeZip([...all].map(([n, data]) => ({ name: n, data }))));
    };
    const [t] = (await swap(["Category"], "Kind of thing"))!;
    expect(t!.beside[0]).toMatchObject({ category: "Groceries", shop: "Bob" });
    expect(t!.table.header).toEqual(["Date", "Description", "Money Out", "Money In"]);
    await expect(swap(["Type", "Category", "Tags", "Shop"], "x")).rejects.toThrow(
      "weekly_headings",
    );
  });
  it("reads lines pasted without the bank's headings, on the green cell or under it", async () => {
    const row = (n: number, d: string) => ({
      [`H${n}`]: d,
      [`I${n}`]: "BOBS LEEDS",
      [`J${n}`]: "-5.00",
    });
    const [on] = (await I.readWeekly(
      await filled({ ...row(3, "01/12/2026"), ...row(4, "02/12/2026"), B4: "Groceries" }),
    ))!;
    expect(on!.table.rows).toHaveLength(2);
    expect(on!.beside.map((b) => b.category)).toEqual(["", "Groceries"]);
    const [under] = (await I.readWeekly(
      await filled({ ...row(4, "01/12/2026"), ...row(5, "02/12/2026"), B4: "Groceries" }),
    ))!;
    expect(under!.table.rows.map((r) => r[0])).toEqual(["01/12/2026", "02/12/2026"]);
    expect(under!.beside.map((b) => b.category)).toEqual(["Groceries", ""]);
    expect(under!.at).toEqual([4, 5]);
  });
  it("leaves empty what was emptied, and fills from a due bill", () => {
    const ctx = {
      accounts: [],
      tags: [],
      rules: [],
      categories: [{ id: "g", kind: "expense", parent_id: null, name: "Groceries" }],
      payees: [{ id: "p", name: "Bob", aliases: [], default_category_id: "g" }],
    } as never;
    const row = { date: "2026-12-01", amount_minor: -500, description: "BOB LEEDS", payee: "" };
    const meant = I.whatTheyMeant({ ...I.NOTHING }, -500, "j", ctx);
    const bill = { type: "expense", payee_id: "p", category_id: "g", transfer_account_id: null };
    expect(I.fillIn(row as never, meant, null, ctx, bill)).toMatchObject({
      payee_id: "p",
      category_id: "g",
    });
    const off = { ...meant, no_payee: true, no_category: true };
    expect(I.fillIn(row as never, off, null, ctx, bill)).toMatchObject({
      payee_id: null,
      payee_name: null,
      category_id: null,
    });
  });
  it("understands what was typed, and asks about what it can't follow", () => {
    const ctx = {
      accounts: [
        { id: "j", name: "Joint" },
        { id: "s", name: "Saver" },
      ],
      categories: [
        { id: "f", kind: "expense", parent_id: null, name: "Food" },
        { id: "g", kind: "expense", parent_id: "f", name: "Groceries" },
        { id: "i", kind: "income", parent_id: null, name: "Salary" },
      ],
      tags: [{ id: "h", name: "Holiday" }],
      payees: [{ id: "p", name: "Bob's", aliases: ["BC"], default_category_id: "g" }],
      rules: [],
    };
    const is = (b: object, amount = -500) =>
      I.whatTheyMeant({ ...I.NOTHING, ...b }, amount, "j", ctx as never);
    expect(
      is({ category: "food > groceries", tags: "holiday, New one", shop: "bc" }),
    ).toMatchObject({
      type: "expense",
      category_id: "g",
      tag_ids: ["h"],
      new_tags: ["New one"],
      payee_id: "p",
      asks: [],
    });
    expect(is({ transfer: "saver" })).toMatchObject({
      type: "transfer",
      transfer_account_id: "s",
      asks: [],
    });
    expect(is({ type: "Transfer" }).asks).toHaveLength(1);
    expect(is({ transfer: "Joint" }).asks).toHaveLength(1);
    expect(is({ category: "Nope" })).toMatchObject({ category_id: null });
    expect(is({ category: "Salary" }).asks[0]).toContain("income");
    expect(is({ type: "Income" })).toMatchObject({ type: "expense" }); // the bank's sign is right
    expect(is({ type: "Leave out" }).leave_out).toBe(true);
    // Typed first, then the receipt, then what the bank's words are known by.
    const l = { description: "SOMEWHERE", payee: "" };
    const receipt = { id: "w", shop: "Olive Tree", payee_id: null, category_id: "g", refund: 0 };
    expect(I.fillIn(l, is({}), receipt, ctx as never)).toEqual({
      payee_id: null,
      payee_name: "Olive Tree",
      category_id: "g",
    });
    expect(I.fillIn(l, is({ shop: "Bob's" }), receipt, ctx as never).payee_id).toBe("p");
  });
  it("finds the words to know a shop by", () => {
    expect(I.bankWords("CARD PAYMENT TO GREENLEAFMKT 0021 LEEDS GB")).toBe("GREENLEAFMKT");
    expect(I.bankWords("DD 123456")).toBe("");
  });
});

// ---------- the hub ----------

const D = "2026-12-02";
type Row = Record<string, unknown>;
/** What the Weekly screen does with a statement's lines. */
async function statement(m: Money, account_id: string, lines: [string, number, string, Row?][]) {
  const fp = lines.map(([date, amount_minor, description]) =>
    I.fingerprint({ date, amount_minor, description } as never),
  );
  const checked = await m("POST", "statement/check", {
    account_id,
    lines: lines.map(([date, amount_minor, text], i) => ({
      date,
      amount_minor,
      text,
      fingerprint: fp[i],
    })),
  });
  expect(checked.status).toBe(200);
  const results = checked.body.results as any[];
  const rows = lines
    .map(([date, amount, description, more], i) => ({
      type: amount < 0 ? "expense" : "income",
      account_id,
      amount_minor: Math.abs(amount),
      date,
      description,
      fingerprint: fp[i],
      merge: results[i].txn_id,
      receipt: results[i].receipt,
      ...more,
    }))
    .filter((r, i) => results[i].status !== "imported" || r.receipt);
  const imp = (await m("POST", "statement", { file_name: "week.xlsx", account_id, names: {} }))
    .body;
  const sent = rows.length
    ? await m("POST", `statement/${imp.id}/rows`, { already: 0, at: checked.body.at, rows })
    : null;
  const fin = await m("POST", `statement/${imp.id}/finish`, {
    bills: results.filter((r) => r.status === "bill").map((r) => r.recurring_id),
  });
  return { results, rows, imp, sent, fin };
}
const balance = async (m: Money, name: string) =>
  (await m("GET", "overview")).body.accounts.find((a: Row) => a.name === name).balance_minor;
const txns = async (m: Money) =>
  (await m("GET", "txns?from=2026-11-01&to=2027-12-31&limit=100")).body.txns as any[];
const waiting = async (m: Money) => (await m("GET", "waiting")).body.waiting as any[];
const receipt = async (m: Money, more: Row = {}) =>
  (
    await m("POST", "waiting", {
      date: "2026-12-01",
      amount_minor: 2340,
      shop: "Greenleaf Market",
      ...more,
    })
  ).body;

describe("receipts waiting", () => {
  it("wait outside every total, and can be changed, removed and put back", async () => {
    const { alex, sam } = await twoAdults();
    const w = await receipt(alex, { items: [{ name: "Apples", price_minor: 2340 }] });
    const ov = (await alex("GET", "overview")).body;
    expect(ov.waiting).toEqual({ n: 1, minor: 2340 });
    expect(await balance(alex, "Joint")).toBe(100000);
    expect(await txns(alex)).toHaveLength(0);
    expect((await sam("PATCH", `waiting/${w.id}`, { amount_minor: 2400 })).status).toBe(200);
    expect((await waiting(alex))[0]).toMatchObject({ amount_minor: 2400, mine: true });
    expect((await alex("DELETE", `waiting/${w.id}`)).status).toBe(200);
    expect(await waiting(alex)).toHaveLength(0);
    expect((await alex("POST", `waiting/${w.id}/restore`)).status).toBe(200);
    expect(await waiting(alex)).toHaveLength(1);
    expect((await alex("POST", "waiting", { amount_minor: -1 })).status).toBe(400);
  });
  it("paid in cash becomes an entry with its photo, and Undo and Redo move it both ways", async () => {
    const { alex, acc, home } = await twoAdults();
    const w = await receipt(alex);
    await testEnv.DB.prepare(
      "INSERT INTO money_waiting_file (id, household_id, waiting_id, mime, size, data, created_at) VALUES ('f1', ?, ?, 'image/webp', 3, x'010203', '2026-12-01')",
    )
      .bind(home.household.id, w.id)
      .run();
    const r = await alex("POST", `waiting/${w.id}/entry`, { account_id: acc("Joint") });
    expect(r.status).toBe(201);
    const [t] = await txns(alex);
    expect(t).toMatchObject({ amount_minor: 2340, date: "2026-12-01", to_finish: 0 });
    expect(t.payee_id).toBeTruthy();
    expect(await balance(alex, "Joint")).toBe(100000 - 2340);
    expect(await waiting(alex)).toHaveLength(0);
    const pics = async () =>
      (await testEnv.DB.prepare("SELECT txn_id FROM money_receipt").all()).results.length;
    expect(await pics()).toBe(1);
    const undone = await alex("POST", `history/${r.body.batch_id}/undo`);
    expect(undone.status).toBeLessThan(300);
    expect(await balance(alex, "Joint")).toBe(100000);
    expect((await waiting(alex))[0].files).toHaveLength(1);
    expect(await pics()).toBe(0);
    // Twice is refused rather than doubled.
    expect((await alex("POST", `history/${undone.body.batch_id}/undo`)).status).toBeLessThan(300);
    expect(await waiting(alex)).toHaveLength(0);
    expect(await balance(alex, "Joint")).toBe(100000 - 2340);
    expect(await pics()).toBe(1);
    expect((await alex("POST", `waiting/${w.id}/entry`, { account_id: acc("Joint") })).status).toBe(
      409,
    );
  });
  it("joins an entry typed already, filling only what's empty", async () => {
    const { alex, acc, cat } = await twoAdults();
    const t = (
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 2340,
        date: D,
        category_id: cat("Groceries"),
      })
    ).body;
    const w = await receipt(alex, { category_id: cat("Eating out"), note: "from the receipt" });
    expect((await waiting(alex))[0].fits[0].id).toBe(t.id);
    const r = await alex("POST", `waiting/${w.id}/join`, { txn_id: t.id });
    expect(r.status).toBe(200);
    expect((await txns(alex))[0]).toMatchObject({
      category_id: cat("Groceries"),
      note: "from the receipt",
    });
    expect((await alex("POST", `history/${r.body.batch_id}/undo`)).status).toBeLessThan(300);
    expect((await txns(alex))[0].note).toBeNull();
    expect(await waiting(alex)).toHaveLength(1);
  });
  it("a private receipt stays with its adult and out of shared accounts", async () => {
    const { alex, sam, acc, own } = await twoAdults();
    const w = await receipt(alex, { private: true });
    expect(await waiting(sam)).toHaveLength(0);
    expect((await sam("GET", "overview")).body.waiting.n).toBe(0);
    expect((await sam("PATCH", `waiting/${w.id}`, { shop: "x" })).status).toBe(404);
    expect((await sam("DELETE", `waiting/${w.id}`)).status).toBe(404);
    const refused = await alex("POST", `waiting/${w.id}/entry`, { account_id: acc("Joint") });
    expect(refused.status).toBe(409);
    const t = (
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 2340,
        date: D,
      })
    ).body;
    expect((await alex("POST", `waiting/${w.id}/join`, { txn_id: t.id })).status).toBe(409);
    const shared = (
      await alex("POST", "statement/check", {
        account_id: acc("Joint"),
        lines: [{ date: D, amount_minor: -2340, text: "GREENLEAF", fingerprint: "a" }],
      })
    ).body.results[0];
    expect([shared.receipt, shared.maybe]).toEqual([null, []]);
    const mine = (
      await alex("POST", "statement/check", {
        account_id: own,
        lines: [{ date: D, amount_minor: -2340, text: "GREENLEAF", fingerprint: "a" }],
      })
    ).body.results[0];
    expect(mine.receipt).toBe(w.id);
    expect(
      (await sam("GET", "history")).body.history.some((h: Row) =>
        String(h.summary).includes("Greenleaf"),
      ),
    ).toBe(false);
    expect((await sam("POST", "statement/check", { account_id: own, lines: [] })).status).toBe(400);
  });
  it("made private later, leaves nothing behind for the other adult", async () => {
    const { alex, sam, own } = await twoAdults();
    const said = async () =>
      JSON.stringify((await sam("GET", "history")).body) +
      JSON.stringify((await sam("GET", "overview")).body.payees) +
      JSON.stringify((await sam("GET", "imports")).body);
    const w = await receipt(alex, { shop: "Secret Jeweller" });
    expect(await said()).toContain("Secret Jeweller");
    expect((await alex("PATCH", `waiting/${w.id}`, { private: true })).status).toBe(200);
    expect(await said()).not.toContain("Secret Jeweller");
    // As an entry, and after its Undo, still nothing.
    const e = await alex("POST", `waiting/${w.id}/entry`, { account_id: own });
    expect(e.status).toBeLessThan(300);
    expect(await said()).not.toContain("Secret Jeweller");
    expect((await alex("POST", `history/${e.body.batch_id}/undo`)).status).toBeLessThan(300);
    expect(await said()).not.toContain("Secret Jeweller");
    // Nor a statement for a private account that was given up half-way.
    const imp = await alex("POST", "statement", {
      file_name: "Secret Jeweller.xlsx",
      account_id: own,
      names: {},
    });
    await alex("DELETE", `imports/${imp.body.id}`);
    expect(await said()).not.toContain("Secret Jeweller");
  });
  it("won't bring an entry back once its receipt has gone to another", async () => {
    const { alex, acc } = await twoAdults();
    const w = await receipt(alex);
    const e = (await alex("POST", `waiting/${w.id}/entry`, { account_id: acc("Joint") })).body;
    const undo = (await alex("POST", `history/${e.batch_id}/undo`)).body;
    await alex("POST", `waiting/${w.id}/entry`, { account_id: acc("Saver") });
    const redo = await alex("POST", `history/${undo.batch_id}/undo`);
    expect(redo.status).toBe(409);
    expect(redo.body.message).toMatch(/count it twice/);
    expect(await txns(alex)).toHaveLength(1);
  });
  it("shared receipts can't be made private by the other adult", async () => {
    const { alex, sam } = await twoAdults();
    const w = await receipt(alex);
    expect((await sam("PATCH", `waiting/${w.id}`, { private: true })).status).toBe(403);
  });
});

describe("a week's statement", () => {
  it("joins receipts, adds the rest, and one Undo takes it all back", async () => {
    const { alex, acc, cat } = await twoAdults();
    const w = await receipt(alex, {
      category_id: cat("Groceries"),
      items: [{ name: "Apples", price_minor: 2340 }],
    });
    const lines: [string, number, string, Row?][] = [
      [D, -2340, "GREENLEAFMKT 0021", { category_id: cat("Groceries") }],
      [D, 5000, "REFUND FROM ACME"],
      ["2026-12-03", -10000, "TO SAVER", { type: "transfer", transfer_account_id: acc("Saver") }],
    ];
    const r = await statement(alex, acc("Joint"), lines);
    expect(r.results.map((x) => x.status)).toEqual(["new", "new", "new"]);
    expect(r.results[0]).toMatchObject({ receipt: w.id, named: true });
    expect(r.sent!.status).toBe(200);
    expect(r.fin.status).toBeLessThan(300);
    expect(r.fin.body.counts).toMatchObject({ added: 3, joined: 1, filled: 0 });
    expect(await balance(alex, "Joint")).toBe(100000 - 2340 + 5000 - 10000);
    expect(await balance(alex, "Saver")).toBe(10000);
    expect(await waiting(alex)).toHaveLength(0);
    const t = (await txns(alex)).find((x) => x.amount_minor === 2340);
    expect(t).toMatchObject({ date: D, category_id: cat("Groceries") });
    // Next week's file overlaps: nothing twice, and the transfer is known from the other side too.
    const again = await statement(alex, acc("Joint"), lines);
    expect(again.results.map((x) => x.status)).toEqual(["imported", "imported", "imported"]);
    const other = await alex("POST", "statement/check", {
      account_id: acc("Saver"),
      lines: [{ date: "2026-12-04", amount_minor: 10000, text: "FROM JOINT", fingerprint: "z" }],
    });
    expect(other.body.results[0].status).toBe("entered");
    // The whole of it back.
    const undo = await alex("POST", `history/${r.fin.body.batch_id}/undo`);
    expect(undo.status).toBeLessThan(300);
    expect(await txns(alex)).toHaveLength(0);
    expect(await balance(alex, "Joint")).toBe(100000);
    expect((await waiting(alex))[0]).toMatchObject({ id: w.id, amount_minor: 2340 });
    // And in again: the receipt joins its entry once more.
    const redo = () => alex("POST", `imports/${r.imp.id}/redo`);
    expect((await redo()).status).toBe(200);
    expect(await balance(alex, "Joint")).toBe(100000 - 2340 + 5000 - 10000);
    expect(await waiting(alex)).toHaveLength(0);
    const e = (await txns(alex)).find((x) => x.amount_minor === 2340);
    expect(e.id).toBe(t.id);
    // Taken out, and the receipt paid in cash meanwhile: putting it back would count it twice.
    expect((await alex("DELETE", `imports/${r.imp.id}`)).status).toBe(200);
    const cash = (await alex("POST", "accounts", { name: "Purse", type: "cash" })).body.id;
    expect((await alex("POST", `waiting/${w.id}/entry`, { account_id: cash })).status).toBeLessThan(
      300,
    );
    expect((await redo()).body.error).toBe("changed_since");
  });
  it("matches what was typed, adding only what was empty, and Undo empties it again", async () => {
    const { alex, acc, cat } = await twoAdults();
    const tag = (await alex("POST", "tags", { name: "Mine" })).body.id;
    const tag2 = (await alex("POST", "tags", { name: "Sheet" })).body.id;
    const t = (
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 2340,
        date: D,
        category_id: cat("Eating out"),
        tags: [tag],
      })
    ).body;
    const w = await receipt(alex);
    const r = await statement(alex, acc("Joint"), [
      [
        "2026-12-03",
        -2340,
        "GREENLEAF",
        { category_id: cat("Groceries"), tag_ids: [tag2], note: "from the sheet" },
      ],
    ]);
    expect(r.results[0]).toMatchObject({ status: "entered", txn_id: t.id, receipt: w.id });
    expect(r.fin.body.counts).toMatchObject({ added: 0, joined: 1, filled: 1 });
    const now = (await txns(alex))[0];
    expect(now).toMatchObject({ category_id: cat("Eating out"), note: "from the sheet", date: D });
    expect(now.tag_ids ?? now.tags).toEqual([tag]);
    expect(await balance(alex, "Joint")).toBe(100000 - 2340);
    expect((await alex("POST", `history/${r.fin.body.batch_id}/undo`)).status).toBeLessThan(300);
    const back = await txns(alex);
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ category_id: cat("Eating out"), note: null });
    expect(await waiting(alex)).toHaveLength(1);
    const redo = await alex("POST", `imports/${r.imp.id}/redo`);
    expect(redo.body).toMatchObject({ left: 0 });
    expect((await txns(alex))[0]).toEqual(now);
    expect(await waiting(alex)).toHaveLength(0);
    expect((await alex("DELETE", `imports/${r.imp.id}`)).status).toBe(200);
    // Changed between the two: it stays as it is, and the answer says so.
    await new Promise((x) => setTimeout(x, 5));
    await alex("PATCH", `txns/${t.id}`, { note: "mine now" });
    expect((await alex("POST", `imports/${r.imp.id}/redo`)).body).toMatchObject({ left: 1 });
    expect((await txns(alex))[0].note).toBe("mine now");
  });
  it("won't undo over a change made since", async () => {
    const { alex, acc } = await twoAdults();
    const t = (
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 700,
        date: D,
      })
    ).body;
    const r = await statement(alex, acc("Joint"), [[D, -700, "SHOP", { note: "sheet" }]]);
    await new Promise((x) => setTimeout(x, 5));
    expect((await alex("PATCH", `txns/${t.id}`, { note: "mine now" })).status).toBeLessThan(300);
    expect((await alex("POST", `history/${r.fin.body.batch_id}/undo`)).status).toBe(409);
    expect((await txns(alex))[0].note).toBe("mine now");
    // Agreed to on the Data screen, it's undone around that change.
    expect((await alex("DELETE", `imports/${r.imp.id}?anyway=1`)).status).toBe(200);
    expect((await txns(alex))[0].note).toBe("mine now");
  });
  it("sent twice, or with a receipt that's gone, writes nothing more", async () => {
    const { alex, sam, acc } = await twoAdults();
    const w = await receipt(alex);
    const imp = (
      await alex("POST", "statement", { file_name: "w.csv", account_id: acc("Joint"), names: {} })
    ).body;
    const at = new Date(Date.now() - 1000).toISOString();
    const row = {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 2340,
      date: D,
      fingerprint: "k",
      receipt: w.id,
    };
    const { receipt: _, ...plain } = row;
    const send = async (m: Money, already: number, r: Row) =>
      (await m("POST", `statement/${imp.id}/rows`, { already, at, rows: [r] })).status;
    expect(await send(alex, 0, plain)).toBe(200);
    expect(await send(alex, 0, plain)).toBe(409);
    expect(await send(sam, 1, plain)).toBe(404);
    await alex("DELETE", `waiting/${w.id}`);
    expect(await send(alex, 1, row)).toBe(409);
    expect(await txns(alex)).toHaveLength(1);
    expect(await balance(alex, "Joint")).toBe(100000 - 2340);
    // Given up half-way: all of it goes.
    expect((await alex("DELETE", `imports/${imp.id}`)).status).toBeLessThan(300);
    expect(await txns(alex)).toHaveLength(0);
    expect(await balance(alex, "Joint")).toBe(100000);
  });
  it("saved from two phones at once, only the first goes in", async () => {
    const { alex, sam, acc } = await twoAdults();
    const line = { date: D, amount_minor: -2340, text: "GREENLEAF", fingerprint: "g" };
    const check = async (m: Money) =>
      (await m("POST", "statement/check", { account_id: acc("Joint"), lines: [line] })).body.at;
    const [a, b] = [await check(alex), await check(sam)];
    const save = async (m: Money, at: string) => {
      const imp = (
        await m("POST", "statement", { file_name: "w", account_id: acc("Joint"), names: {} })
      ).body;
      const row = { type: "expense", account_id: acc("Joint"), amount_minor: 2340, date: D };
      return m("POST", `statement/${imp.id}/rows`, {
        already: 0,
        at,
        rows: [{ ...row, fingerprint: "g", description: "GREENLEAF" }],
      });
    };
    expect((await save(alex, a)).status).toBe(200);
    const second = await save(sam, b);
    expect(second.status).toBe(409);
    expect(second.body.message).toMatch(/checked again/);
    expect(await txns(alex)).toHaveLength(1);
    expect(await balance(alex, "Joint")).toBe(100000 - 2340);
  });
  it("says nothing of the other adult's private account, and still saves the rest", async () => {
    const { alex, sam, acc, own } = await twoAdults();
    await alex("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: own,
      amount_minor: 5000,
      date: D,
      note: "Surprise fund",
    });
    const r = await statement(sam, acc("Joint"), [
      [D, -5000, "TO A SMITH"],
      [D, -700, "SHOP"],
    ]);
    expect(r.results[0]).toMatchObject({ status: "imported", txn_id: null, entry: null });
    expect(JSON.stringify(r.results)).not.toMatch(/Surprise/);
    expect(JSON.stringify(r.results)).not.toContain(own);
    expect(r.sent!.status).toBe(200);
    expect(await balance(alex, "Joint")).toBe(100000 - 5700);
  });
  it("a transfer between currencies is one entry, with the bank's own figure at each end", async () => {
    const { alex, acc } = await twoAdults();
    await alex("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: acc("Euros"),
      amount_minor: 10000,
      received_minor: 11500,
      date: D,
    });
    expect(await balance(alex, "Euros")).toBe(21500);
    const r = await statement(alex, acc("Euros"), [["2026-12-04", 11380, "FROM JOINT"]]);
    expect(r.results[0]).toMatchObject({ status: "entered", entry: { amount_minor: 11500 } });
    expect(r.sent!.status).toBe(200);
    expect(await txns(alex)).toHaveLength(1);
    expect((await txns(alex))[0]).toMatchObject({ amount_minor: 10000, received_minor: 11380 });
    expect(await balance(alex, "Euros")).toBe(21380);
    expect((await alex("POST", `history/${r.fin.body.batch_id}/undo`)).status).toBeLessThan(300);
    expect((await txns(alex))[0]).toMatchObject({ amount_minor: 10000, received_minor: 11500 });
    expect(await balance(alex, "Euros")).toBe(21500);
    expect(await balance(alex, "Joint")).toBe(90000);
  });
  it("asks about a line imported before under other wording, not about next week's same shop", async () => {
    const { alex, acc } = await twoAdults();
    await statement(alex, acc("Joint"), [[D, -900, "CARD PAYMENT TO BOBS CAFE"]]);
    const like = async (date: string, text: string) =>
      (
        await alex("POST", "statement/check", {
          account_id: acc("Joint"),
          lines: [{ date, amount_minor: -900, text, fingerprint: `${date}${text}` }],
        })
      ).body.results[0];
    expect((await like("2026-12-03", "Bobs Cafe")).like).toMatchObject({ date: D });
    expect((await like("2026-12-03", "CARD PAYMENT TO BOBS CAFE")).like).toBeUndefined();
    expect((await like("2026-12-03", "CITY BUSES")).like).toBeUndefined();
    expect((await like("2026-12-09", "Bobs Cafe")).like).toBeUndefined();
  });
  it("a due bill says what it is: a transfer stays a transfer", async () => {
    const { alex, acc } = await twoAdults();
    const made = await alex("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: acc("Saver"),
      amount_minor: 15000,
      date: "2026-11-02",
      repeat: "month",
    });
    expect(made.status).toBeLessThan(300);
    const lines = [{ date: D, amount_minor: -15000, text: "STANDING ORDER", fingerprint: "s" }];
    const r = (await alex("POST", "statement/check", { account_id: acc("Joint"), lines })).body;
    expect(r.results[0]).toMatchObject({
      status: "bill",
      bill: { type: "transfer", transfer_account_id: acc("Saver") },
    });
  });
  it("only offers a receipt on an account in another currency", async () => {
    const { alex, acc } = await twoAdults();
    const w = await receipt(alex);
    const lines = [{ date: D, amount_minor: -2340, text: "GREENLEAF", fingerprint: "a" }];
    const r = (await alex("POST", "statement/check", { account_id: acc("Euros"), lines })).body;
    expect(r.results[0]).toMatchObject({ receipt: null, maybe: [w.id] });
  });
  it("money moved in comes from the other account", async () => {
    const { alex, acc } = await twoAdults();
    const r = await statement(alex, acc("Joint"), [
      [
        D,
        3000,
        "FROM SAVER",
        { type: "transfer", transfer_account_id: acc("Saver"), incoming: true },
      ],
    ]);
    expect(r.sent!.status).toBe(200);
    expect(await balance(alex, "Joint")).toBe(103000);
    expect(await balance(alex, "Saver")).toBe(-3000);
    const again = await statement(alex, acc("Joint"), [[D, 3000, "FROM SAVER"]]);
    expect(again.results[0].status).toBe("entered");
  });
  it("merging shops or categories takes the waiting receipts along", async () => {
    const { alex } = await twoAdults();
    const a = (await alex("POST", "payees", { name: "Greenleaf" })).body.id;
    const b = (await alex("POST", "payees", { name: "Greenleaf Market" })).body.id;
    await receipt(alex, { payee_id: a });
    const merged = await alex("POST", `payees/${a}/merge`, { into: b });
    expect(merged.status).toBeLessThan(300);
    expect((await waiting(alex))[0].payee_id).toBe(b);
  });
  it("a whole month of lines fits in one go", async () => {
    const { alex, acc } = await twoAdults();
    const lines = Array.from(
      { length: 300 },
      (_, i) => [D, -(100 + i), `SHOP ${i}`] as [string, number, string],
    );
    const r = await statement(alex, acc("Joint"), lines);
    expect(r.fin.body.counts.added).toBe(300);
  });
});
