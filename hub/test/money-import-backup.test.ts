import { describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import { EXPENSE_MANAGER_DB, OTHER_APP_DB } from "./fixtures/money-backups";
import { twoAdults } from "./two-adults";
// @ts-expect-error the app's own page script
import { catNamed, inDates, plan } from "../public/money-import.js";

// Every file here is invented: invented shops, accounts and amounts.

const enc = (s: string) => new TextEncoder().encode(s);
const db = (s: string) => I.inflateRaw(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const read = async (name: string, b: string | Uint8Array) =>
  I.readMoneyFile(name, typeof b === "string" ? enc(b) : b, "2026-12-20");

const EM_CSV = [
  "Date,Amount,Category,Subcategory,Payment Method,Description,Ref/Check No,Payee/Payer,Status,Receipt Picture,Account,Tag,Tax,Quantity,Unit,Split Total,Row Id,Type Id",
  "2026-01-01,100,Income,Initial Balance,,Initial Balance,,,Cleared,,Everyday,,,,,,1,",
  "2026-01-02,-24.50,Food,Groceries,Debit,weekly shop,,Greenleaf Market,Cleared,,Everyday,Monthly shop,,1,PCS,,2,",
  "2026-01-03,-50.0,Account Transfer,,Electronic Transfer|GBPINR=100.5,Transfer:2026-01-03 10:00:00,,Rupee Savings,Cleared,,Everyday,,,,,,3,",
  "2026-01-03,5025.12345,Income,Account Transfer,Electronic Transfer|GBPINR=100.5,Transfer:2026-01-03 10:00:00,,Everyday,Cleared,,Rupee Savings,,,,,,4,",
].join("\n");

describe("Migration import: another app's backup", () => {
  it("reads the Expense Manager database: signs, sub-categories, transfers, opening balance", async () => {
    const r = await read("2026.db", await db(EXPENSE_MANAGER_DB));
    if (r.kind !== "rows") throw new Error(r.kind);
    expect(r.source).toBe("Expense Manager");
    expect(r.rows.flatMap((x) => x.problems)).toEqual([]);
    const [opening, shop, rupees, purse, lent, charge, pizza] = r.rows;
    expect(opening).toMatchObject({ amount_minor: 10000, adjustment: true, category: "" });
    expect(shop).toMatchObject({
      date: "2026-01-02",
      amount_minor: -2450,
      category: "Food › Groceries",
      payee: "Greenleaf Market",
      tags: ["Monthly shop"],
      note: "weekly shop",
      account: "Everyday",
    });
    // Two halves, one transfer, with what arrived in the other currency.
    expect(rupees).toMatchObject({
      amount_minor: -5000,
      received_minor: 502512,
      transfer_account: "Rupee Savings",
    });
    expect(rupees!.note).toBeUndefined();
    // The other account was renamed since: the halves still meet, under its name now.
    expect(purse).toMatchObject({ transfer_account: "Purse", amount_minor: -1000 });
    // Its other side was deleted there: this account still moves, and it isn't spending.
    expect(lent).toMatchObject({ account: "Purse", amount_minor: -300, adjustment: true });
    expect(lent!.note).toContain("Transfer to Closed Account");
    // An account's name as the payee of a bank charge isn't a transfer.
    expect(charge).toMatchObject({ category: "Banking › Charges", status: "pending" });
    expect(charge!.transfer_account).toBeUndefined();
    expect(pizza!.note).toBe("long words ".repeat(140).trim()); // a long one spills over pages
    expect(r.rows.filter((x) => x.payee === "Hilltop Pizza")).toHaveLength(1); // the void one is out
    expect(r.rows.filter((x) => x.payee === "Corner Kiosk")).toHaveLength(40);
  });

  it("reads the same app's CSV the same way", async () => {
    const r = await read("expensemanager.csv", EM_CSV);
    const d = await read("2026.db", await db(EXPENSE_MANAGER_DB));
    if (r.kind !== "rows" || d.kind !== "rows") throw new Error("rows");
    expect(r.source).toBe("Expense Manager");
    const plain = (x: (typeof r.rows)[number]) => ({ ...x, line: 0 });
    expect(r.rows.map(plain)).toEqual(d.rows.slice(0, 3).map(plain));
    expect(r.rows.map(I.fingerprint)).toEqual(d.rows.slice(0, 3).map(I.fingerprint));
  });

  it("offers any other database's tables, entries first, with names for numbers", async () => {
    const r = await read("app.sqlite", await db(OTHER_APP_DB));
    if (r.kind !== "tables") throw new Error(r.kind);
    expect(r.tables.map((t) => t.name)).toEqual(["records", "category", "accounts"]);
    const t = I.fromTable(r.tables[0]!.table, r.source);
    if (t.kind !== "table") throw new Error(t.kind);
    expect(I.statementRows(t.table, t.mapping)).toMatchObject([
      { date: "2026-03-01", amount_minor: -1250, category: "Groceries", account: "Everyday" },
      {
        date: "2026-03-02",
        amount_minor: -300,
        category: "Café",
        account: "Purse",
        note: "coffee",
      },
      { date: "2026-03-03", amount_minor: 2000000025, category: "", account: "Everyday" },
    ]);
  });

  it("says so when a database is cut short or isn't one", async () => {
    const whole = await db(OTHER_APP_DB);
    await expect(read("a.db", whole.slice(0, 1500))).rejects.toThrow("bad_database");
    const locked = whole.slice();
    locked.fill(7, 100);
    await expect(read("a.db", locked)).rejects.toThrow("bad_database");
  });

  it("reads XML with values inside elements or as attributes, and Excel's own XML", async () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE x><backup><info v="1"/><entries>
      <entry id="1"><date>2026-04-01</date><amount>-4.50</amount><category>Food</category><account>Purse</account><payee>Bean &amp; Leaf</payee></entry>
      <entry id="2"><date>2026-04-02</date><amount>-9</amount><category>Fun</category><account>Everyday</account><payee><![CDATA[Film <Club>]]></payee></entry>
      </entries></backup>`;
    const r = await read("b.xml", xml);
    if (r.kind !== "table") throw new Error(r.kind);
    expect(I.statementRows(r.table, r.mapping)).toMatchObject([
      { date: "2026-04-01", amount_minor: -450, category: "Food", account: "Purse" },
      { date: "2026-04-02", amount_minor: -900, description: "Film <Club>" },
    ]);
    const a = await read(
      "c.xml",
      `<l><t date="2026-04-01" amount="-1" memo="a"/><t date="2026-04-02" amount="2" memo="b"/></l>`,
    );
    if (a.kind !== "table") throw new Error(a.kind);
    expect(I.statementRows(a.table, a.mapping).map((x) => x.amount_minor)).toEqual([-100, 200]);
    const cell = (v: string) => `<Cell><Data ss:Type="String">${v}</Data></Cell>`;
    const e = await read(
      "d.xml",
      `<?xml version="1.0"?><Workbook xmlns:ss="u"><Worksheet ss:Name="S"><Table><Row>${["Date", "Description", "Amount"].map(cell).join("")}</Row><Row>${["2026-04-03", "Bus", "-2.10"].map(cell).join("")}</Row></Table></Worksheet></Workbook>`,
    );
    if (e.kind !== "table") throw new Error(e.kind);
    expect(I.statementRows(e.table, e.mapping)[0]).toMatchObject({ amount_minor: -210 });
  });

  it("explains an app's settings file, and refuses broken XML", async () => {
    const map = `<?xml version='1.0'?><map><string name="a">b</string><boolean name="c" value="true" /></map>`;
    await expect(read("p.xml", map)).rejects.toThrow("settings_file");
    await expect(read("p.xml", "<a><b></a>")).rejects.toThrow("bad_xml");
    await expect(read("p.xml", "<a><b>1</b></a>")).rejects.toThrow("no_tables");
  });
});

describe("Migration import: columns and names", () => {
  it("finds the sub-category, account, tags and note columns, and long decimals", async () => {
    const r = await read(
      "x.csv",
      'Date,Amount,Category,Sub-category,Account,Labels,Notes,Payee/Payer\n2026-05-01,-12.345678,Food,Lunch,Everyday,"a, b",hi,Deli\n2026-05-02,-1,Food,,Purse,,,Deli\n2026-05-03,-1,Food,,,,,Deli',
    );
    if (r.kind !== "table") throw new Error(r.kind);
    const rows = I.statementRows(r.table, r.mapping);
    expect(rows[0]).toMatchObject({
      amount_minor: -1235,
      category: "Food › Lunch",
      account: "Everyday",
      tags: ["a", "b"],
      note: "hi",
    });
    expect(rows[1]!.category).toBe("Food");
    expect(rows[2]!.problems).toEqual(["no account"]);
  });

  it("a bank's one account on every line isn't a column to match", async () => {
    const r = await read(
      "bank.csv",
      "Date,Description,Amount,Account\n2026-05-01,Deli,-1,Everyday\n2026-05-02,Bus,-2,Everyday",
    );
    if (r.kind !== "table") throw new Error(r.kind);
    expect(r.mapping.account).toBeUndefined();
  });

  it("reads a list of old and new names", () => {
    expect(
      I.readMatches([
        ["What", "Old name", "New name"],
        ["Category", "Food > Lunch", "Food>Eating out"],
        ["tag", "Monthly shop", ""],
        ["tag", "'=x", "A + B"],
        ["other", "a", "b"],
      ]),
    ).toEqual([
      { what: "category", old: "Food › Lunch", now: "Food › Eating out" },
      { what: "tag", old: "Monthly shop", now: "" },
      { what: "tag", old: "=x", now: "A + B" },
    ]);
    expect(I.readMatches([["Date", "Amount"]])).toBeNull();
  });

  it("reads a mapping file as pairs of columns, from CSV or any sheet of a workbook", async () => {
    const csv = [
      "Old category,Old sub-category,New category,New sub-category,Old tag,New tag",
      "Food,Lunch,Food,Eating out,,",
      "Fun,,Leisure,,Trip,Holiday",
    ].join("\n");
    expect(await I.readMatchFile(enc(csv))).toEqual([
      { what: "category", old: "Food › Lunch", now: "Food › Eating out" },
      { what: "category", old: "Fun", now: "Leisure" },
      { what: "tag", old: "Trip", now: "Holiday" },
    ]);
    const book = I.writeXlsx([
      { name: "Notes", rows: [["Hello"]] },
      {
        name: "Categories",
        rows: [
          ["What", "Old name", "New name", "Note"],
          ["category", "Fun", "Leisure", "x"],
        ],
      },
      {
        name: "Accounts",
        rows: [
          ["Old account", "New account"],
          ["Purse", "Wallet"],
        ],
      },
    ]);
    expect(await I.readMatchFile(book)).toEqual([
      { what: "category", old: "Fun", now: "Leisure" },
      { what: "account", old: "Purse", now: "Wallet" },
    ]);
    expect(await I.readMatchFile(enc("Date,Amount\n2026-01-01,5"))).toBeNull();
  });

  it("brings in only the entries between two dates, both days included", async () => {
    const r = await read("2026.db", await db(EXPENSE_MANAGER_DB));
    if (r.kind !== "rows") throw new Error(r.kind);
    const days = (from: string, to: string) =>
      inDates(r.rows, from, to).map((x: { date: string }) => x.date);
    const all = r.rows.map((x) => x.date);
    expect(days("", "")).toEqual(all);
    expect(days("2026-01-02", "2026-01-03")).toEqual(
      all.filter((d) => d === "2026-01-02" || d === "2026-01-03"),
    );
    expect(days("2026-01-03", "")).toEqual(all.filter((d) => d! >= "2026-01-03"));
    expect(days("", "2026-01-02")).toEqual(all.filter((d) => d! <= "2026-01-02"));
    expect(days("2030-01-01", "")).toEqual([]);
    // A date that can't be read is still listed as a problem.
    expect(inDates([{ date: null, problems: ["date"] }], "2026-01-01", "")).toHaveLength(1);
  });

  it("a mapping file may name a sub-category alone, when only one has that name", () => {
    const c = (id: string, name: string, parent_id: string | null = null) => ({
      id,
      name,
      parent_id,
      kind: "expense",
    });
    const categories = [c("f", "Food"), c("g", "Groceries", "f"), c("x", "Gifts", "f")];
    categories.push(c("h", "Home"), c("y", "Gifts", "h"));
    const K = { data: () => ({ categories }) };
    expect(catNamed(K, "expense", "groceries")?.id).toBe("g");
    expect(catNamed(K, "expense", "Food › Groceries")?.id).toBe("g");
    expect(catNamed(K, "expense", "Gifts")).toBeNull(); // two of them: not guessed
    expect(catNamed(K, "income", "Groceries")).toBeNull();
  });

  it("a mapped name Money doesn't have yet is made under the new name, in split entries too", () => {
    const row = (over: object) => ({
      line: 1,
      date: "2026-01-02",
      amount_minor: -300,
      description: "",
      account: "Everyday",
      problems: [],
      ...over,
    });
    const st = {
      K: { data: () => ({ accounts: [], payees: [], categories: [] }) },
      P: I,
      rules: [],
      read: { kind: "rows" },
      rows: [
        row({ category: "Fun" }),
        row({
          category: "Fun",
          splits: [
            { category: "Fun", amount_minor: -100 },
            { category: "Lunch", amount_minor: -150 },
            { category: "Other", amount_minor: -50 },
          ],
        }),
      ],
      accountMap: { Everyday: "e" },
      names: {
        category: new Map([
          ["expense|Fun", "+Leisure › Days out"],
          ["expense|Lunch", "eating"],
        ]),
        tag: new Map(),
        payee: new Map(),
        currency: new Map(),
      },
    };
    const e = plan(st) as Record<string, unknown>[];
    expect(e[0]).toMatchObject({ category_id: null, category_name: "Leisure › Days out" });
    expect(e[1]!.splits).toEqual([
      { category_name: "Leisure › Days out", amount_minor: 100 },
      { category_id: "eating", amount_minor: 150 },
      { category_name: "Other", amount_minor: 50 },
    ]);
  });

  it("keeps the category an entry had, not the payee's usual one, and follows the matched names", async () => {
    const read = await I.readMoneyFile("2026.db", await db(EXPENSE_MANAGER_DB), "2026-12-20");
    if (read.kind !== "rows") throw new Error(read.kind);
    const data = {
      accounts: [
        { id: "e", name: "Everyday", currency: "GBP" },
        { id: "p", name: "Purse", currency: "GBP" },
        { id: "r", name: "Rupee Savings", currency: "INR" },
      ],
      payees: [
        { id: "g", name: "Greenleaf Market", aliases: [], default_category_id: "usual" },
        { id: "k", name: "Kiosks", aliases: ["Corner Kiosk"], default_category_id: "usual" },
      ],
      categories: [],
    };
    const st = {
      K: { data: () => data },
      P: I,
      rules: [],
      read,
      rows: read.rows,
      accountMap: { Everyday: "e", Purse: "p", "Rupee Savings": "r" },
      names: {
        category: new Map([
          ["expense|Food › Groceries", "mine"],
          ["expense|Food › Snacks", ""],
        ]),
        tag: new Map([["Monthly shop", ["Monthly", "Shop"]]]),
        payee: new Map([["hilltop pizza", ""]]),
        currency: new Map(),
      },
    };
    const e = plan(st) as Record<string, unknown>[];
    expect(e[1]).toMatchObject({
      payee_id: "g",
      category_id: "mine",
      category_name: null,
      tags: ["Monthly", "Shop"],
    });
    expect(e[2]).toMatchObject({ type: "transfer", amount_minor: 5000, received_minor: 502512 });
    expect(e[3]).toMatchObject({ type: "transfer", transfer_account: "p", received_minor: null });
    expect(e[5]).toMatchObject({ category_id: null, category_name: "Banking › Charges" });
    expect(e[6]).toMatchObject({ payee_id: null, payee_name: null });
    expect(e[7]).toMatchObject({ payee_id: "k", category_id: null, category_name: null });
  });

  it("a new account keeps the currency chosen for it, and the received amount lands there", async () => {
    const { alex } = await twoAdults();
    const s = (
      await alex("POST", "imports", {
        file_name: "a.db",
        source: "Expense Manager",
        names: { accounts: [{ name: "Pounds" }, { name: "Rupees", currency: "INR" }] },
      })
    ).body;
    const r = await alex("POST", `imports/${s.id}/rows`, {
      rows: [
        {
          type: "transfer",
          account_id: s.accounts.pounds,
          transfer_account_id: s.accounts.rupees,
          amount_minor: 5000,
          received_minor: 502512,
          date: "2026-01-03",
          tag_ids: [],
          fingerprint: "a",
        },
      ],
    });
    expect(r.status).toBe(200);
    await alex("POST", `imports/${s.id}/finish`, { counts: {}, bills: [] });
    const a = (await alex("GET", "overview")).body.accounts;
    const of = (n: string) => a.find((x: { name: string }) => x.name === n);
    expect(of("Rupees")).toMatchObject({ currency: "INR", balance_minor: 502512 });
    expect(of("Pounds").balance_minor).toBe(-5000);
  });
});
