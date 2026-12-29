import { describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import type { ImportRow } from "../src/capture/import/banks";
import { twoAdults } from "./two-adults";

// Every file here is invented: invented banks, shops, accounts and amounts.

const enc = (s: string) => new TextEncoder().encode(s);
const today = "2026-12-20";
async function read(name: string, text: string | Uint8Array) {
  return I.readMoneyFile(name, typeof text === "string" ? enc(text) : text, today);
}
/** Balance moved per account (the account named, or "" for single-account files). */
function sums(rows: ImportRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    out[r.account ?? ""] = (out[r.account ?? ""] ?? 0) + (r.amount_minor ?? 0);
    if (r.transfer_account)
      out[r.transfer_account] =
        (out[r.transfer_account] ?? 0) + (r.received_minor ?? -(r.amount_minor ?? 0));
  }
  return out;
}
function rowsOf(r: Awaited<ReturnType<typeof read>>): ImportRow[] {
  if (r.kind === "rows") return r.rows;
  if (r.kind === "table") return I.statementRows(r.table, r.mapping);
  if (r.kind === "tables") throw new Error("tables");
  return r.bundle.rows;
}

describe("M13: reading bank CSV files", () => {
  it("works out the encoding", () => {
    expect(I.decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])).encoding).toBe("utf-8-bom");
    expect(I.decodeBytes(enc("Café £5")).encoding).toBe("utf-8");
    const w = I.decodeBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0xa3, 0x35, 0x20, 0x80]));
    expect(w).toEqual({ text: "Café £5 €", encoding: "windows-1252" });
  });

  it("works out the separator, skips rows above the header and the footer", async () => {
    const file = [
      "Invented Bank plc",
      "Account;12-34-56 87654321",
      "",
      "Date;Description;Money out;Money in;Balance",
      '01/12/2026;"CORNER BAKERY; HIGH ST";4,50;;1.095,50',
      "02/12/2026;SALARY ACME LTD;;2.000,00;3.095,50",
      "03/12/2026;HILLTOP PIZZA;23,99;;3.071,51",
      "Closing balance;;;;3.071,51",
    ].join("\r\n");
    const r = await read("statement.csv", file);
    expect(r.kind).toBe("table");
    if (r.kind !== "table") return;
    expect(r.table.separator).toBe(";");
    expect(r.mapping).toMatchObject({
      date: 0,
      description: 1,
      out: 2,
      in: 3,
      balance: 4,
      decimal: ",",
    });
    const rows = I.statementRows(r.table, r.mapping);
    expect(rows.map((x) => [x.date, x.amount_minor, x.description])).toEqual([
      ["2026-12-01", -450, "CORNER BAKERY; HIGH ST"],
      ["2026-12-02", 200000, "SALARY ACME LTD"],
      ["2026-12-03", -2399, "HILLTOP PIZZA"],
    ]);
    expect(rows[0]!.balance_minor).toBe(109550);
    expect(rows[0]!.line).toBe(5);
  });

  it("reads tab and bar separated files with a signed amount column", async () => {
    for (const sep of ["\t", "|"]) {
      const file =
        ["Transaction Date", "Details", "Amount", "Reference"].join(sep) +
        "\n" +
        ["2026-12-05", "RIVERSIDE WATER", "-37.99", "DD123"].join(sep) +
        "\n" +
        ["2026-12-06", "REFUND GREENLEAF", "12.00", ""].join(sep);
      const r = await read("s.txt", file);
      if (r.kind !== "table") throw new Error("expected a table");
      const rows = I.statementRows(r.table, r.mapping);
      expect(rows.map((x) => x.amount_minor)).toEqual([-3799, 1200]);
      expect(rows[0]!.reference).toBe("DD123");
    }
  });

  it("reads every common date format", () => {
    const cases: [string, string, "dmy" | "mdy"][] = [
      ["25/12/2026", "2026-12-25", "dmy"],
      ["12/25/2026", "2026-12-25", "mdy"],
      ["2026-12-25", "2026-12-25", "dmy"],
      ["25-12-2026", "2026-12-25", "dmy"],
      ["12-25-2026", "2026-12-25", "mdy"],
      ["25.12.2026", "2026-12-25", "dmy"],
      ["2026/12/25", "2026-12-25", "dmy"],
      ["25/12/26", "2026-12-25", "dmy"],
      ["5/1/2026", "2026-01-05", "dmy"],
      ["25 Dec 2026", "2026-12-25", "dmy"],
      ["25-Dec-2026", "2026-12-25", "dmy"],
      ["Dec 25, 2026", "2026-12-25", "dmy"],
      ["20261225", "2026-12-25", "dmy"],
      ["2026-12-25T10:30:00", "2026-12-25", "dmy"],
      ["25 déc. 2026", "2026-12-25", "dmy"],
    ];
    for (const [raw, want, order] of cases) expect(I.parseDate(raw, order), raw).toBe(want);
    expect(I.parseDate("31/02/2026")).toBeNull();
    expect(I.parseDate("Opening balance")).toBeNull();
  });

  it("asks when day-first and month-first both fit, and not otherwise", () => {
    expect(I.dateOrders(["01/02/2026", "03/04/2026"])).toEqual(["dmy", "mdy"]);
    expect(I.dateOrders(["01/02/2026", "25/04/2026"])).toEqual(["dmy"]);
    expect(I.dateOrders(["01/02/2026", "04/25/2026"])).toEqual(["mdy"]);
    expect(I.dateOrders(["2026-02-01", "2026-04-03"])).toEqual(["dmy"]);
    expect(I.dateOrders(["05/05/2026"])).toEqual(["dmy"]);
  });

  it("reads every common amount format", () => {
    const dot: [string, number][] = [
      ["1,234.56", 123456],
      ["-12.34", -1234],
      ["12.34-", -1234],
      ["(12.34)", -1234],
      ["12.34 DR", -1234],
      ["12.34 CR", 1234],
      ["£12.34", 1234],
      ["-£1,000", -100000],
      ["12.34 GBP", 1234],
      ["+5", 500],
      ["0.5", 50],
    ];
    for (const [raw, want] of dot) expect(I.parseAmount(raw), raw).toBe(want);
    expect(I.parseAmount("1.234,56", ",")).toBe(123456);
    expect(I.parseAmount("-12,34", ",")).toBe(-1234);
    expect(I.parseAmount("1 234,56 €", ",")).toBe(123456);
    expect(I.parseAmount("abc")).toBeNull();
    expect(I.parseAmount("")).toBeNull();
    expect(I.detectDecimal(["1.234,56", "12,30", "4,00"])).toBe(",");
    expect(I.detectDecimal(["1,234.56", "12.30"])).toBe(".");
  });

  it("shows each row's problems", async () => {
    const r = await read(
      "x.csv",
      "Date,Description,Amount\n2026-12-01,OK,1.00\nnot a date,BAD DATE,2.00\n2026-12-02,NO AMOUNT,\n2026-12-03,ZERO,0.00\n",
    );
    if (r.kind !== "table") throw new Error("table");
    const rows = I.statementRows(r.table, r.mapping);
    expect(rows.map((x) => x.problems)).toEqual([[], ["no date"], ["no amount"], ["zero amount"]]);
  });

  it("can treat positive amounts as money out (some card statements)", async () => {
    const r = await read(
      "card.csv",
      "Date,Description,Amount\n01/12/2026,COFFEE,3.20\n02/12/2026,PAYMENT THANK YOU,-100.00\n",
    );
    if (r.kind !== "table") throw new Error("table");
    const rows = I.statementRows(r.table, { ...r.mapping, sign: "positive_out" });
    expect(rows.map((x) => x.amount_minor)).toEqual([-320, 10000]);
  });

  it("uses a debit/credit column for the sign", async () => {
    const r = await read(
      "dc.csv",
      "Date,Description,Amount,Type\n01/12/2026,COFFEE,3.20,DR\n02/12/2026,PAY,100.00,CR\n",
    );
    if (r.kind !== "table") throw new Error("table");
    expect(I.statementRows(r.table, r.mapping).map((x) => x.amount_minor)).toEqual([-320, 10000]);
  });

  it("gives the same fingerprint for the same row, a different one otherwise", () => {
    const a = { date: "2026-12-01", amount_minor: -320, description: "Coffee  Shop" };
    expect(I.fingerprint(a)).toBe(I.fingerprint({ ...a, description: "COFFEE SHOP" }));
    expect(I.fingerprint(a)).not.toBe(I.fingerprint({ ...a, amount_minor: -330 }));
    expect(I.fingerprint({ ...a, reference: "X1" })).not.toBe(
      I.fingerprint({ ...a, reference: "X2" }),
    );
    expect(I.fingerprint(a)).toMatch(/^[0-9a-f]{13}$/);
    expect(I.headerSignature(["Date", " Money Out ", "(1)Type"])).toBe("date|money out|type");
  });
});

describe("M13: other bank formats", () => {
  it("reads OFX (SGML) and QFX", async () => {
    const ofx = `OFXHEADER:100
DATA:OFXSGML
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>GBP
<BANKACCTFROM><ACCTID>99990000<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201120000[0:GMT]<TRNAMT>-4.50<FITID>A001<NAME>CORNER BAKERY<MEMO>CARD 1234
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261202<TRNAMT>2000.00<FITID>A002<NAME>ACME LTD &amp; CO
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const r = await read("x.qfx", ofx);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.source).toBe("QFX");
    expect(r.currency).toBe("GBP");
    expect(r.rows.map((x) => [x.date, x.amount_minor, x.payee, x.reference])).toEqual([
      ["2026-12-01", -450, "CORNER BAKERY", "A001"],
      ["2026-12-02", 200000, "ACME LTD & CO", "A002"],
    ]);
  });

  it("reads OFX (XML)", async () => {
    const ofx = `<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR</CURDEF><BANKTRANLIST>
<STMTTRN><DTPOSTED>20261203</DTPOSTED><TRNAMT>-12.00</TRNAMT><FITID>B1</FITID><NAME>CAFE</NAME></STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const r = await read("x.ofx", ofx);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.rows[0]).toMatchObject({ date: "2026-12-03", amount_minor: -1200, payee: "CAFE" });
  });

  it("reads QIF: one account, splits, categories, cleared marks", async () => {
    const qif = `!Type:Bank
D12/01/2026
T-54.20
PGreenleaf Market
LFood:Groceries
SFood:Groceries
$-40.20
SHousehold
$-14.00
CX
^
D12/02'26
T2,000.00
PAcme Ltd
LSalary
^
`;
    const r = await read("x.qif", qif);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.rows[0]).toMatchObject({
      date: "2026-12-01",
      amount_minor: -5420,
      payee: "Greenleaf Market",
      status: "reconciled",
    });
    expect(r.rows[0]!.splits).toEqual([
      { category: "Food › Groceries", amount_minor: -4020 },
      { category: "Household", amount_minor: -1400 },
    ]);
    expect(r.rows[1]).toMatchObject({
      date: "2026-12-02",
      amount_minor: 200000,
      category: "Salary",
    });
  });

  it("reads QIF with several accounts and pairs their transfers", async () => {
    const qif = `!Option:AutoSwitch
!Account
NJoint current
TBank
^
NRainy day
TBank
^
!Clear:AutoSwitch
!Account
NJoint current
TBank
^
!Type:Bank
D01/12/2026
T-300.00
L[Rainy day]
^
D02/12/2026
T-5.00
PBakery
LFood
^
!Account
NRainy day
TBank
^
!Type:Bank
D01/12/2026
T300.00
L[Joint current]
^
`;
    const r = await read("all.qif", qif);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.multi).toBe(true);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({
      account: "Joint current",
      transfer_account: "Rainy day",
      amount_minor: -30000,
    });
    expect(sums(r.rows)).toEqual({ "Joint current": -30500, "Rainy day": 30000 });
  });

  it("reads CAMT.053", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
<Acct><Id><IBAN>XX00INVENTED0000000001</IBAN></Id><Ccy>EUR</Ccy></Acct>
<Ntry><Amt Ccy="EUR">45.10</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-12-04</Dt></BookgDt>
<AcctSvcrRef>R-77</AcctSvcrRef><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Marché Bleu</Nm></Cdtr></RltdPties>
<RmtInf><Ustrd>Courses &amp; pain</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="EUR">1500.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-12-05</Dt></BookgDt>
<NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Invented Employer</Nm></Dbtr></RltdPties></TxDtls></NtryDtls></Ntry>
</Stmt></BkToCstmrStmt></Document>`;
    const r = await read("camt.xml", xml);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.currency).toBe("EUR");
    expect(r.rows.map((x) => [x.date, x.amount_minor, x.payee, x.reference])).toEqual([
      ["2026-12-04", -4510, "Marché Bleu", "R-77"],
      ["2026-12-05", 150000, "Invented Employer", ""],
    ]);
    expect(r.rows[0]!.description).toContain("Courses & pain");
  });

  it("reads MT940", async () => {
    const mt = `:20:STATEMENT
:25:INVENTED/0001
:28C:1/1
:60F:C261130EUR1000,00
:61:2612011201D12,50NTRFNONREF//REF1
:86:?20Brot und Kuchen?32Baeckerei Sonne
:61:2612021202C2000,00NTRFNONREF
:86:Invented Employer salary
December
:62F:C261202EUR2987,50
-`;
    const r = await read("x.sta", mt);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.currency).toBe("EUR");
    expect(r.rows.map((x) => [x.date, x.amount_minor, x.payee])).toEqual([
      ["2026-12-01", -1250, "Baeckerei Sonne"],
      ["2026-12-02", 200000, ""],
    ]);
    expect(r.rows[1]!.description).toBe("Invented Employer salary December");
  });

  it("reads an Excel file, dates included", async () => {
    const xml = (s: string) => enc(s);
    const zip = I.writeZip([
      { name: "[Content_Types].xml", data: xml("<Types/>") },
      { name: "xl/workbook.xml", data: xml("<workbook/>") },
      {
        name: "xl/sharedStrings.xml",
        data: xml(
          "<sst><si><t>Date</t></si><si><t>Description</t></si><si><t>Amount</t></si><si><t>CORNER BAKERY</t></si><si><r><t>HILLTOP </t></r><r><t>PIZZA</t></r></si></sst>",
        ),
      },
      {
        name: "xl/styles.xml",
        data: xml(
          '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
        ),
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: xml(
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
            '<row r="2"><c r="A2" s="1"><v>46357</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>-4.5</v></c></row>' +
            '<row r="3"><c r="A3" s="1"><v>46358</v></c><c r="B3" t="s"><v>4</v></c><c r="C3"><v>-23.990000000000002</v></c></row></sheetData></worksheet>',
        ),
      },
    ]);
    const r = await read("statement.xlsx", zip);
    if (r.kind !== "table") throw new Error("table");
    const rows = I.statementRows(r.table, r.mapping);
    expect(rows.map((x) => [x.date, x.amount_minor, x.description])).toEqual([
      ["2026-12-01", -450, "CORNER BAKERY"],
      ["2026-12-02", -2399, "HILLTOP PIZZA"],
    ]);
  });

  it("refuses an old .xls with a clear reason", async () => {
    await expect(read("old.xls", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).rejects.toThrow(
      "old_excel",
    );
  });

  it("zips round-trip, compressed entries too", async () => {
    const z = I.writeZip([{ name: "a.csv", data: enc("x,y\r\n1,2\r\n") }]);
    expect(new TextDecoder().decode((await I.readZip(z)).get("a.csv"))).toBe("x,y\r\n1,2\r\n");
    // A deflated entry, made with the platform's own compressor.
    const raw = enc("hello hello hello hello");
    const deflated = new Uint8Array(
      await new Response(
        new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw")),
      ).arrayBuffer(),
    );
    const stored = I.writeZip([{ name: "h.txt", data: deflated }]);
    // Mark it as deflated (method 8) in both headers.
    const dv = new DataView(stored.buffer);
    dv.setUint16(8, 8, true);
    dv.setUint32(22, raw.length, true);
    const cd = 30 + 5 + deflated.length;
    dv.setUint16(cd + 10, 8, true);
    dv.setUint32(cd + 24, raw.length, true);
    expect(new TextDecoder().decode((await I.readZip(stored)).get("h.txt"))).toBe(
      "hello hello hello hello",
    );
  });
});

// ---------- other apps ----------

type AppCase = {
  app: string;
  file: string;
  name?: string;
  want: Record<string, number>;
  count: number;
};
const APP_CASES: AppCase[] = [
  {
    app: "Money Manager",
    file: `Period,Accounts,Category,Subcategory,Note,Amount,Income/Expense,Description,Currency
01/12/2026,Cash jar,Food,Bakery,Bread,4.50,Exp.,,GBP
02/12/2026,Joint current,Salary,,Pay,2000.00,Income,,GBP
03/12/2026,Joint current,Cash jar,,,50.00,Transfer-Out,,GBP
03/12/2026,Cash jar,Joint current,,,50.00,Transfer-In,,GBP`,
    want: { "Cash jar": 4550, "Joint current": 195000 },
    count: 3,
  },
  {
    app: "Wallet by BudgetBakers",
    file: `account;category;currency;amount;ref_currency_amount;type;payment_type;payment_type_local;note;date;gps_latitude;gps_longitude;gps_accuracy_in_meters;warranty_in_month;transfer;payee;labels;envelope_id;custom_category
Joint current;Groceries;GBP;-54.20;-54.20;Expenses;DEBIT_CARD;Debit card;;2026-12-01T10:00:00;;;;0;false;Greenleaf Market;weekly;;
Joint current;Transfer;GBP;-100.00;-100.00;Expenses;TRANSFER;Transfer;;2026-12-02T09:00:00;;;;0;true;;;;
Rainy day;Transfer;GBP;100.00;100.00;Income;TRANSFER;Transfer;;2026-12-02T09:00:00;;;;0;true;;;;`,
    want: { "Joint current": -15420, "Rainy day": 10000 },
    count: 2,
  },
  {
    app: "Spendee",
    file: `Date,Wallet,Type,Category name,Amount,Currency,Note,Labels,Author
2026-12-01T08:00:00+00:00,Everyday,Expense,Food & Drink,-3.20,GBP,Coffee,work,Alex
2026-12-02T08:00:00+00:00,Everyday,Income,Salary,1800.00,GBP,,,Alex`,
    want: { Everyday: 179680 },
    count: 2,
  },
  {
    app: "Money Lover",
    file: `Id;Date;Category;Amount;Currency;Note;Wallet
1;01/12/2026;Food & Beverage;-12.50;GBP;Lunch;Cash
2;02/12/2026;Outgoing Transfer;-20.00;GBP;;Cash
3;02/12/2026;Incoming Transfer;20.00;GBP;;Savings`,
    want: { Cash: -3250, Savings: 2000 },
    count: 2,
  },
  {
    app: "Bluecoins",
    file: `(1)Type,(2)Date,(3)Item or Payee,(4)Amount,(5)Parent Category,(6)Category,(7)Account Type,(8)Account,(9)Notes,(10) Label,(11) Status,(12) Split
Expense,12/01/2026,Greenleaf Market,54.20,Food,Groceries,Bank,Joint current,,weekly,Reconciled,
Income,12/02/2026,Acme Ltd,2000,Income,Salary,Bank,Joint current,,,,`,
    want: { "Joint current": 194580 },
    count: 2,
  },
  {
    app: "Toshl",
    file: `Date,Account,Category,Tags,Expense amount,Income amount,Currency,In main currency,Main currency,Description
12/01/26,Cash,Food,"lunch, work",8.40,0,GBP,8.40,GBP,Sandwich
12/02/26,Cash,Gifts,,0,25.00,GBP,25.00,GBP,Birthday`,
    want: { Cash: 1660 },
    count: 2,
  },
  {
    app: "Monefy",
    file: `date,account,category,amount,currency,converted amount,currency,description
01/12/2026,Cash,Food,-6.10,GBP,-6.10,GBP,Lunch
02/12/2026,Cash,To 'Card',-30.00,GBP,-30.00,GBP,
03/12/2026,Card,Salary,900.00,GBP,900.00,GBP,`,
    want: { Cash: -3610, Card: 93000 },
    count: 3,
  },
  {
    app: "1Money",
    file: `DATE,TYPE,FROM ACCOUNT,TO ACCOUNT / TO CATEGORY,AMOUNT,CURRENCY,AMOUNT 2,CURRENCY 2,TAGS,NOTES
01/12/2026,Expense,Card,Groceries,54.20,GBP,54.20,GBP,,
02/12/2026,Income,Salary,Card,2000,GBP,2000,GBP,,
03/12/2026,Transfer,Card,Euros,86.00,GBP,100.00,EUR,,Holiday money`,
    want: { Card: 185980, Euros: 10000 },
    count: 3,
  },
  {
    app: "YNAB",
    file: `"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"
"Joint current","","01/12/2026","Greenleaf Market","Everyday: Groceries","Everyday","Groceries","","£54.20","£0.00","Reconciled"
"Joint current","","02/12/2026","Acme Ltd","Inflow: Ready to Assign","Inflow","Ready to Assign","","£0.00","£2,000.00","Cleared"
"Joint current","","03/12/2026","Transfer : Rainy day","","","","","£100.00","£0.00","Cleared"
"Rainy day","","03/12/2026","Transfer : Joint current","","","","","£0.00","£100.00","Cleared"`,
    want: { "Joint current": 184580, "Rainy day": 10000 },
    count: 3,
  },
  {
    app: "Goodbudget",
    file: `Date,Envelope,Account,Name,Notes,Amount,Status,Details
12/01/2026,Groceries,Joint current,Greenleaf Market,,-54.20,,
12/02/2026,,Joint current,Acme Ltd,,2000.00,,`,
    want: { "Joint current": 194580 },
    count: 2,
  },
  {
    app: "Monarch",
    file: `Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags
2026-12-01,Greenleaf Market,Groceries,Joint current,GREENLEAF 01,,-54.20,
2026-12-02,Card payment,Credit Card Payment,Joint current,PAYMENT,,-200.00,
2026-12-02,Payment,Credit Card Payment,Family card,PAYMENT RECEIVED,,200.00,`,
    want: { "Joint current": -25420, "Family card": 20000 },
    count: 2,
  },
  {
    app: "Copilot",
    file: `date,name,amount,status,category,parent category,excluded,tags,type,account,account mask,note,recurring
2026-12-01,Greenleaf Market,54.20,posted,Groceries,Food,false,,regular,Joint current,1234,,
2026-12-02,Acme Ltd,-2000.00,posted,Income,,false,,income,Joint current,1234,,`,
    want: { "Joint current": 194580 },
    count: 2,
  },
  {
    app: "Mint",
    file: `"Date","Description","Original Description","Amount","Transaction Type","Category","Account Name","Labels","Notes"
"12/01/2026","Greenleaf Market","GREENLEAF MKT 01","54.20","debit","Groceries","Joint current","",""
"12/02/2026","Acme Ltd","ACME LTD PAYROLL","2000.00","credit","Paycheck","Joint current","",""`,
    want: { "Joint current": 194580 },
    count: 2,
  },
  {
    app: "Emma",
    file: `Date,Counterparty,Amount,Currency,Category,Custom category,Account,Notes,Tags
2026-12-01,Greenleaf Market,-54.20,GBP,Groceries,,Joint current,,
2026-12-02,Acme Ltd,2000.00,GBP,Income,Salary,Joint current,,`,
    want: { "Joint current": 194580 },
    count: 2,
  },
  {
    app: "Snoop",
    file: `Date,Merchant,Category,Amount,Account,Description
01/12/2026,Greenleaf Market,Groceries,-54.20,Joint current,GREENLEAF
02/12/2026,Acme Ltd,Income,2000.00,Joint current,ACME PAY`,
    want: { "Joint current": 194580 },
    count: 2,
  },
  {
    app: "Actual Budget",
    file: `Account,Date,Payee,Notes,Category,Amount,Cleared
Joint current,2026-12-01,Greenleaf Market,,Groceries,-54.20,true
Joint current,2026-12-03,Rainy day,,,-100.00,true
Rainy day,2026-12-03,Joint current,,,100.00,true`,
    want: { "Joint current": -15420, "Rainy day": 10000 },
    count: 2,
  },
  {
    app: "Firefly III",
    file: `user_id,group_id,journal_id,created_at,updated_at,group_title,type,amount,foreign_amount,currency_code,foreign_currency_code,description,date,source_name,source_iban,source_type,destination_name,destination_iban,destination_type,reconciled,category,budget,bill,tags,notes
1,1,1,x,x,,Opening balance,500.00,,GBP,,Opening,2026-11-30,Joint current opening balance,,Initial balance account,Joint current,,Asset account,false,,,,,
1,2,2,x,x,,Withdrawal,-54.20,,GBP,,Groceries,2026-12-01,Joint current,,Asset account,Greenleaf Market,,Expense account,false,Groceries,,,,
1,3,3,x,x,,Deposit,2000.00,,GBP,,Pay,2026-12-02,Acme Ltd,,Revenue account,Joint current,,Asset account,false,Salary,,,,
1,4,4,x,x,,Transfer,-100.00,,GBP,,Save,2026-12-03,Joint current,,Asset account,Rainy day,,Asset account,false,,,,,`,
    want: { "Joint current": 234580, "Rainy day": 10000 },
    count: 4,
  },
  {
    app: "HomeBank",
    name: "homebank.csv",
    file: `date;paymode;info;payee;memo;amount;category;tags
2026-12-01;6;;Greenleaf Market;weekly shop;-54.20;Food:Groceries;weekly
2026-12-02;4;;;;-100.00;;`,
    want: { "": -15420 },
    count: 2,
  },
  {
    app: "Expense Planner",
    file: `\ufeffDate,Account,Amount,Currency,Type,Payee,Category,Tags,Note,Status,Transfer account,Id
2026-12-03,Joint current,-100.00,GBP,TRANSFER,,,,,CLEARED,Rainy day,t1
2026-12-03,Rainy day,100.00,GBP,TRANSFER,,,,,CLEARED,Joint current,t2
2026-12-01,Joint current,-54.20,GBP,EXPENSE,Greenleaf Market,Groceries,"weekly, food",,RECONCILED,,t3`,
    want: { "Joint current": -15420, "Rainy day": 10000 },
    count: 2,
  },
  {
    app: "GnuCash",
    file: `Date,Transaction ID,Number,Description,Notes,Commodity/Currency,Void Reason,Action,Memo,Full Account Name,Account Name,Amount With Sym,Amount Num.,Value With Sym,Value Num.,Reconcile,Reconcile Date,Rate/Price
01/12/2026,a1,,Greenleaf Market,,CURRENCY::GBP,,,,Assets:Current Assets:Joint current,Joint current,-£54.20,-54.20,-£54.20,-54.20,y,,1
,a1,,,,,,,,Expenses:Groceries,Groceries,£40.20,40.20,£40.20,40.20,n,,1
,a1,,,,,,,,Expenses:Household,Household,£14.00,14.00,£14.00,14.00,n,,1
03/12/2026,a2,,Saving,,CURRENCY::GBP,,,,Assets:Current Assets:Joint current,Joint current,-£100.00,-100.00,,,n,,1
,a2,,,,,,,,Assets:Current Assets:Rainy day,Rainy day,£100.00,100.00,,,n,,1`,
    want: { "Joint current": -15420, "Rainy day": 10000 },
    count: 2,
  },
];

describe("M13: other apps' exports", () => {
  for (const c of APP_CASES)
    it(`${c.app}: recognised, balances match`, async () => {
      const r = await read(c.name ?? "export.csv", c.file);
      if (r.kind !== "rows") throw new Error(`${c.app}: read as ${r.kind}`);
      expect(r.source).toBe(c.app);
      expect(r.rows.filter((x) => x.problems.length)).toEqual([]);
      expect(r.rows).toHaveLength(c.count);
      expect(sums(r.rows)).toEqual(c.want);
    });

  it("keeps categories, tags, notes and statuses", async () => {
    const r = await read("ynab.csv", APP_CASES.find((c) => c.app === "YNAB")!.file);
    if (r.kind !== "rows") throw new Error("rows");
    expect(r.rows[0]).toMatchObject({
      category: "Everyday › Groceries",
      payee: "Greenleaf Market",
      status: "reconciled",
    });
    expect(r.rows[1]!.category).toBe("");
    const g = await read("gnucash.csv", APP_CASES.find((c) => c.app === "GnuCash")!.file);
    if (g.kind !== "rows") throw new Error("rows");
    expect(g.rows[0]!.splits).toEqual([
      { category: "Groceries", amount_minor: 4020 },
      { category: "Household", amount_minor: 1400 },
    ]);
    const ep = await read("ep.csv", APP_CASES.find((c) => c.app === "Expense Planner")!.file);
    if (ep.kind !== "rows") throw new Error("rows");
    expect(ep.rows.find((x) => x.payee)).toMatchObject({
      tags: ["weekly", "food"],
      status: "reconciled",
    });
  });

  it("a transfer leg whose other side isn't in the file becomes an ordinary entry, with a note", () => {
    const leg: ImportRow = {
      line: 2,
      date: "2026-12-01",
      amount_minor: -500,
      description: "",
      payee: "",
      reference: "",
      balance_minor: null,
      currency: "",
      category: "",
      problems: [],
      account: "A",
      transfer: true,
    };
    const [r] = I.pairTransfers([leg]);
    expect(r!.transfer).toBeUndefined();
    expect(r!.note).toContain("other side");
  });
});

describe("M13: the Expense Planner's full export", () => {
  it("reads every table into a bundle, and lists what Money can't take yet", async () => {
    const csv = (rows: string[][]) => enc(rows.map((r) => r.join(",")).join("\r\n"));
    const common = ["created_at", "updated_at", "deleted_at", "hlc", "device_id"];
    const t = (head: string[], rows: string[][]) =>
      csv([[...head, ...common], ...rows.map((r) => [...r, "1", "1", "NULL", "h", "d"])]);
    const zip = I.writeZip([
      {
        name: "manifest.csv",
        data: csv([
          ["key", "value"],
          ["format", "expense-planner-full-1"],
          ["exported_at", "1"],
        ]),
      },
      {
        name: "account.csv",
        data: t(
          [
            "id",
            "name",
            "type",
            "currency",
            "opening_balance_minor",
            "opening_date",
            "is_archived",
            "include_in_totals",
          ],
          [
            ["a1", "Joint current", "CURRENT", "GBP", "100000", "2026-01-01", "0", "1"],
            ["a2", "Rainy day", "SAVINGS", "GBP", "50000", "2026-01-01", "0", "1"],
            ["a3", "Card", "CREDIT_CARD", "GBP", "-20000", "2026-01-01", "0", "1"],
          ],
        ),
      },
      {
        name: "category.csv",
        data: t(
          ["id", "name", "kind", "parent_id", "is_archived"],
          [
            ["c1", "Food", "EXPENSE", "NULL", "0"],
            ["c2", "Groceries", "EXPENSE", "c1", "0"],
            ["c3", "Salary", "INCOME", "NULL", "0"],
          ],
        ),
      },
      { name: "tag.csv", data: t(["id", "name"], [["g1", "Weekly"]]) },
      {
        name: "payee.csv",
        data: t(
          ["id", "name", "kind", "default_category_id", "merged_into_id"],
          [["p1", "Greenleaf Market", "PAYEE", "c2", "NULL"]],
        ),
      },
      {
        name: "payee_alias.csv",
        data: t(["id", "payee_id", "alias"], [["al1", "p1", "GREENLEAF MKT"]]),
      },
      {
        name: "payee_rule.csv",
        data: t(
          ["id", "match_type", "pattern", "payee_id", "category_id", "is_enabled"],
          [
            ["r1", "CONTAINS", "GREENLEAF", "p1", "c2", "1"],
            ["r2", "REGEX", "^X.*", "NULL", "NULL", "1"],
          ],
        ),
      },
      {
        name: "recurring_rule.csv",
        data: t(
          [
            "id",
            "name",
            "txn_type",
            "account_id",
            "to_account_id",
            "amount_minor",
            "payee_id",
            "category_id",
            "note",
            "rrule",
            "start_date",
            "end_date",
            "is_paused",
            "cancelled_on",
          ],
          [
            [
              "rr1",
              "Water",
              "EXPENSE",
              "a1",
              "NULL",
              "3799",
              "NULL",
              "NULL",
              "NULL",
              "FREQ=MONTHLY",
              "2026-01-15",
              "NULL",
              "0",
              "NULL",
            ],
          ],
        ),
      },
      {
        name: "exchange_rate.csv",
        data: t(
          ["id", "from_currency", "to_currency", "rate", "effective_date", "source"],
          [["x1", "EUR", "GBP", "0.86", "2026-12-01", "MANUAL"]],
        ),
      },
      {
        name: "txn.csv",
        data: t(
          [
            "id",
            "type",
            "direction",
            "account_id",
            "amount_minor",
            "currency",
            "local_date",
            "payee_id",
            "category_id",
            "is_split",
            "note",
            "status",
          ],
          [
            [
              "t1",
              "EXPENSE",
              "-1",
              "a1",
              "5420",
              "GBP",
              "2026-12-01",
              "p1",
              "NULL",
              "1",
              "Weekly shop",
              "RECONCILED",
            ],
            [
              "t2",
              "INCOME",
              "1",
              "a1",
              "200000",
              "GBP",
              "2026-12-02",
              "NULL",
              "c3",
              "0",
              "NULL",
              "CLEARED",
            ],
            [
              "t3",
              "TRANSFER",
              "-1",
              "a1",
              "10000",
              "GBP",
              "2026-12-03",
              "NULL",
              "NULL",
              "0",
              "NULL",
              "CLEARED",
            ],
            [
              "t4",
              "TRANSFER",
              "1",
              "a2",
              "10000",
              "GBP",
              "2026-12-03",
              "NULL",
              "NULL",
              "0",
              "NULL",
              "CLEARED",
            ],
          ],
        ),
      },
      {
        name: "txn_split.csv",
        data: t(
          ["id", "txn_id", "category_id", "amount_minor", "note", "sort_key"],
          [
            ["s1", "t1", "c2", "4020", "NULL", "a"],
            ["s2", "t1", "c1", "1400", "NULL", "b"],
          ],
        ),
      },
      { name: "txn_tag.csv", data: t(["id", "txn_id", "tag_id"], [["tt1", "t1", "g1"]]) },
      {
        name: "transfer.csv",
        data: t(["id", "kind", "from_txn_id", "to_txn_id"], [["tr1", "STANDARD", "t3", "t4"]]),
      },
      { name: "budget_plan.csv", data: t(["id", "name"], [["b1", "Monthly"]]) },
    ]);
    const r = await read("expense-planner.zip", zip);
    if (r.kind !== "full") throw new Error("full");
    const b = r.bundle;
    expect(b.source).toBe("Expense Planner");
    expect(b.accounts.map((a) => [a.name, a.type, a.opening_minor])).toEqual([
      ["Joint current", "current", 100000],
      ["Rainy day", "savings", 50000],
      ["Card", "credit_card", -20000],
    ]);
    expect(b.categories.map((c) => c.path)).toEqual(["Food", "Salary", "Food › Groceries"]);
    expect(b.payees[0]).toMatchObject({
      name: "Greenleaf Market",
      aliases: ["GREENLEAF MKT"],
      category: "Food › Groceries",
    });
    expect(b.rules).toEqual([
      { contains: "GREENLEAF", payee: "Greenleaf Market", category: "Food › Groceries" },
    ]);
    expect(b.recurring[0]).toMatchObject({
      every: "month",
      next_date: "2027-01-15",
      template: { account: "Joint current", amount_minor: 3799, type: "expense" },
    });
    expect(b.rates).toEqual([{ currency: "EUR", quote: "GBP", date: "2026-12-01", rate: 0.86 }]);
    expect(b.rows).toHaveLength(3);
    expect(b.rows[0]).toMatchObject({
      amount_minor: -5420,
      tags: ["Weekly"],
      status: "reconciled",
      splits: [
        { category: "Food › Groceries", amount_minor: 4020 },
        { category: "Food", amount_minor: 1400 },
      ],
    });
    expect(b.rows[2]).toMatchObject({
      account: "Joint current",
      transfer_account: "Rainy day",
      amount_minor: -10000,
    });
    expect(sums(b.rows)).toEqual({ "Joint current": 184580, "Rainy day": 10000 });
    expect(b.left_out).toEqual(["1 payee rule(s) written as patterns", "1 budget(s)"]);

    // And into Money: every account ends on the balance the Expense Planner shows.
    const { alex } = await twoAdults();
    const start = await alex("POST", "imports", {
      file_name: "expense-planner.zip",
      source: b.source,
      names: { accounts: b.accounts, categories: b.categories, payees: b.payees, tags: b.tags },
      extras: { rules: b.rules, recurring: b.recurring, rates: b.rates },
    });
    expect(start.status).toBe(201);
    const A = (n: string) => start.body.accounts[n.toLowerCase()];
    const C = (kind: string, path?: string | null) =>
      path ? (start.body.categories[`${kind}|${path}`] ?? start.body.categories[path]) : undefined;
    const rows = b.rows.map((x) => {
      const type = x.transfer_account ? "transfer" : x.amount_minor! < 0 ? "expense" : "income";
      return {
        type,
        account_id: A(x.account!),
        transfer_account_id: x.transfer_account ? A(x.transfer_account) : undefined,
        amount_minor: Math.abs(x.amount_minor!),
        date: x.date,
        payee_id: x.payee ? start.body.payees[x.payee.toLowerCase()] : undefined,
        category_id: x.splits?.length ? undefined : C(type, x.category),
        splits: x.splits?.map((s) => ({
          category_id: C(type, s.category),
          amount_minor: Math.abs(s.amount_minor),
        })),
        note: x.note,
        status: x.status,
      };
    });
    const added = await alex("POST", `imports/${start.body.id}/rows`, { rows });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await alex("POST", `imports/${start.body.id}/finish`, {})).status).toBe(200);
    const now = (await alex("GET", "overview")).body.accounts as {
      name: string;
      balance_minor: number;
    }[];
    const bal = Object.fromEntries(now.map((x) => [x.name, x.balance_minor]));
    expect(bal).toMatchObject({ "Joint current": 284580, "Rainy day": 60000, Card: -20000 });
    // The split shop is still split, under its own sub-category.
    const shop = (await alex("GET", "txns?q=weekly%20shop")).body.txns[0];
    expect(shop.splits.map((s: { amount_minor: number }) => s.amount_minor).sort()).toEqual([
      1400, 4020,
    ]);
  });
});

describe("M13: rules", () => {
  const rules = [
    { contains: "pizza", payee_id: "p-pizza", category_id: "c-takeaway", sort: 0 },
    { contains: "hilltop pizza", payee_id: "p-hill", category_id: "c-eatout", sort: 0 },
    { contains: "card payment", payee_id: null, category_id: "c-misc", sort: 5 },
  ];
  const payees = [
    {
      id: "p-green",
      name: "Greenleaf Market",
      aliases: ["GREENLEAF MKT"],
      default_category_id: "c-groc",
    },
    { id: "p-hill", name: "Hilltop Pizza", aliases: [], default_category_id: "c-eatout" },
  ];
  it("lowest sort first, then the longest words; then a named payee; then nothing", () => {
    expect(I.pickRule("CARD PAYMENT HILLTOP PIZZA", rules)!.payee_id).toBe("p-hill");
    expect(I.pickRule("CORNER PIZZA", rules)!.payee_id).toBe("p-pizza");
    expect(
      I.classify(
        { description: "CARD PAYMENT GREENLEAF MKT 0123", payee: "" },
        { rules: [], payees },
      ),
    ).toEqual({ payee_id: "p-green", category_id: "c-groc", rule: null });
    expect(
      I.classify({ description: "CARD PAYMENT GREENLEAF MKT", payee: "" }, { rules, payees }),
    ).toMatchObject({ payee_id: "p-green", category_id: "c-misc" });
    expect(I.classify({ description: "SOMETHING ELSE", payee: "" }, { rules, payees })).toEqual({
      payee_id: null,
      category_id: null,
      rule: null,
    });
    // Short names don't match inside other words.
    expect(I.matchPayee("GREENLEAFY", payees)).toBeNull();
  });
});

describe("M13: Money's own export reads back the same", () => {
  it("export then read gives the same accounts, categories, payees, rules, repeats, rates and entries", () => {
    const data = {
      base_currency: "GBP",
      accounts: [
        {
          id: "a1",
          name: "Joint current",
          type: "current",
          currency: "GBP",
          opening_minor: 100000,
          opening_date: "2026-01-01",
          archived: 0,
          in_totals: 1,
        },
        {
          id: "a2",
          name: "Euros, cash",
          type: "wallet",
          currency: "EUR",
          opening_minor: 0,
          opening_date: "2026-01-01",
          archived: 1,
          in_totals: 0,
        },
      ],
      categories: [
        { id: "c1", kind: "expense", parent_id: null, name: "Food", icon: "🍎", hidden: 0 },
        { id: "c2", kind: "expense", parent_id: "c1", name: "Groceries", icon: null, hidden: 0 },
      ],
      payees: [
        {
          id: "p1",
          name: 'Greenleaf "Market"',
          kind: "payee",
          aliases: '["GREENLEAF MKT"]',
          default_category_id: "c2",
        },
      ],
      tags: [{ id: "g1", name: "Weekly" }],
      rules: [{ contains: "GREENLEAF", payee_id: "p1", category_id: "c2" }],
      recurring: [
        {
          template: JSON.stringify({
            type: "expense",
            account_id: "a1",
            amount_minor: 3799,
            payee_id: "p1",
            category_id: null,
            note: "Water",
          }),
          every: "month",
          next_date: "2027-01-15",
          active: 1,
        },
      ],
      rates: [{ currency: "EUR", quote: "GBP", date: "2026-12-01", rate: 0.86, source: "hand" }],
      txns: [
        {
          id: "t1",
          type: "expense",
          account_id: "a1",
          transfer_account_id: null,
          amount_minor: 5420,
          received_minor: null,
          date: "2026-12-01",
          payee_id: "p1",
          category_id: null,
          note: "Shop, weekly",
          description: "GREENLEAF MKT",
          status: "reconciled",
          splits:
            '[{"category_id":"c2","amount_minor":4020},{"category_id":"c1","amount_minor":1400}]',
          tags: '["g1"]',
        },
        {
          id: "t2",
          type: "transfer",
          account_id: "a1",
          transfer_account_id: "a2",
          amount_minor: 8600,
          received_minor: 10000,
          date: "2026-12-02",
          payee_id: null,
          category_id: null,
          note: null,
          description: null,
          status: "cleared",
          splits: "[]",
          tags: "[]",
        },
      ],
    };
    const files = new Map(
      I.exportFiles(data, "2026-12-20T00:00:00Z").map((f) => [f.name, enc(f.text)]),
    );
    const b = I.readOwnExport(files);
    expect(b.accounts).toEqual([
      {
        name: "Joint current",
        type: "current",
        currency: "GBP",
        opening_minor: 100000,
        opening_date: "2026-01-01",
        archived: false,
        in_totals: true,
      },
      {
        name: "Euros, cash",
        type: "wallet",
        currency: "EUR",
        opening_minor: 0,
        opening_date: "2026-01-01",
        archived: true,
        in_totals: false,
      },
    ]);
    expect(b.categories).toEqual([
      { path: "Food", kind: "expense", icon: "🍎", hidden: false },
      { path: "Food › Groceries", kind: "expense", icon: undefined, hidden: false },
    ]);
    expect(b.payees).toEqual([
      {
        name: 'Greenleaf "Market"',
        kind: "payee",
        aliases: ["GREENLEAF MKT"],
        category: "Food › Groceries",
      },
    ]);
    expect(b.rules).toEqual([
      { contains: "GREENLEAF", payee: 'Greenleaf "Market"', category: "Food › Groceries" },
    ]);
    expect(b.recurring[0]).toEqual({
      every: "month",
      next_date: "2027-01-15",
      active: true,
      template: {
        type: "expense",
        account: "Joint current",
        transfer_account: undefined,
        amount_minor: 3799,
        payee: 'Greenleaf "Market"',
        category: undefined,
        note: "Water",
      },
    });
    expect(b.rates).toEqual([{ currency: "EUR", quote: "GBP", date: "2026-12-01", rate: 0.86 }]);
    expect(b.rows[0]).toMatchObject({
      date: "2026-12-01",
      account: "Joint current",
      amount_minor: -5420,
      payee: 'Greenleaf "Market"',
      note: "Shop, weekly",
      description: "GREENLEAF MKT",
      status: "reconciled",
      tags: ["Weekly"],
      splits: [
        { category: "Food › Groceries", amount_minor: 4020 },
        { category: "Food", amount_minor: 1400 },
      ],
    });
    expect(b.rows[1]).toMatchObject({
      account: "Joint current",
      transfer_account: "Euros, cash",
      amount_minor: -8600,
      received_minor: 10000,
    });
  });
});

describe("M13: import quality bar", () => {
  it("reads at least 99% of rows right across the invented corpus", async () => {
    // Statements in many shapes, each row with its expected date and amount.
    const statements: {
      name: string;
      text: string;
      want: [string, number][];
      sign?: "positive_out";
      order?: "mdy";
    }[] = [
      {
        name: "a.csv",
        text: "Date,Description,Amount\n01/12/2026,A,-1.00\n02/12/2026,B,2.50\n",
        want: [
          ["2026-12-01", -100],
          ["2026-12-02", 250],
        ],
      },
      {
        name: "b.csv",
        text: "Datum;Verwendungszweck;Betrag\n01.12.2026;A;-1.234,56\n02.12.2026;B;10,00\n",
        want: [
          ["2026-12-01", -123456],
          ["2026-12-02", 1000],
        ],
      },
      {
        name: "c.csv",
        text: "Posted Date,Payee,Debit,Credit\n12/01/2026,A,5.00,\n12/02/2026,B,,7.25\n12/13/2026,C,1.00,\n",
        want: [
          ["2026-12-01", -500],
          ["2026-12-02", 725],
          ["2026-12-13", -100],
        ],
      },
      {
        name: "d.csv",
        text: "Transaction Date,Narrative,Value,Balance\n2026-12-01,A,(3.00),97.00\n2026-12-02,B,4.00 CR,101.00\n2026-12-03,C,2.00 DR,99.00\n",
        want: [
          ["2026-12-01", -300],
          ["2026-12-02", 400],
          ["2026-12-03", -200],
        ],
      },
      {
        name: "e.csv",
        text: 'Date,Details,Amount\n01 Dec 2026,A,-9.99\n2 Dec 2026,B,"1,000.00"\n',
        want: [
          ["2026-12-01", -999],
          ["2026-12-02", 100000],
        ],
      },
      {
        name: "f.csv",
        text: "Booking date|Text|Amount\n20261201|A|5.00-\n20261202|B|6.00\n",
        want: [
          ["2026-12-01", -500],
          ["2026-12-02", 600],
        ],
      },
      {
        name: "g.csv",
        text: "Date,Description,Amount\n01/12/2026,Card spend,3.20\n02/12/2026,Payment,-50.00\n",
        want: [
          ["2026-12-01", -320],
          ["2026-12-02", 5000],
        ],
        sign: "positive_out",
      },
    ];
    let right = 0;
    let total = 0;
    for (const s of statements) {
      const r = await read(s.name, s.text);
      if (r.kind !== "table") throw new Error(`${s.name} read as ${r.kind}`);
      const rows = I.statementRows(r.table, {
        ...r.mapping,
        ...(s.sign ? { sign: s.sign } : {}),
        ...(s.order ? { order: s.order } : {}),
      });
      s.want.forEach(([d, a], i) => {
        total++;
        if (rows[i]?.date === d && rows[i]?.amount_minor === a && !rows[i]?.problems.length)
          right++;
      });
      expect(rows.length, s.name).toBe(s.want.length);
    }
    // Every app row counts too.
    for (const c of APP_CASES) {
      const r = await read(c.name ?? "export.csv", c.file);
      const rows = rowsOf(r);
      total += c.count;
      right += rows.filter((x) => !x.problems.length && x.date && x.amount_minor).length;
    }
    expect(right / total).toBeGreaterThanOrEqual(0.99);
  });
});
