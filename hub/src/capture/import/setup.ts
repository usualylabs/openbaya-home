// The setup workbook: every account, category, sub-category, payee, tag, rule, currency and rate,
// a tab each, to change in Excel and bring back. It's written and read on the device.
//
// Each row carries its id in a hidden column, so renaming something isn't adding another; and the
// workbook remembers how everything was when it was made, so only what was changed in the file is
// taken from it. An old workbook never puts back what was changed in Money since.
import { parseAmount, parseDate } from "./csv";
import { colName, escXml } from "./xlsx";
import { excelDate, isZip, readZip, sheetRows, writeZip } from "./zip";

type Flag = 0 | 1;
export interface SetupData {
  base_currency: string;
  currencies: string[];
  accounts: {
    id: string;
    name: string;
    type: string;
    currency: string;
    opening_minor: number;
    opening_date: string;
    private: Flag;
    in_totals: Flag;
    round_ups: Flag;
    archived: Flag;
    used: Flag;
    updated_at: string;
  }[];
  categories: {
    id: string;
    kind: string;
    parent_id: string | null;
    name: string;
    icon: string | null;
    fixed: Flag;
    hidden: Flag;
    used: Flag;
    updated_at: string;
  }[];
  payees: {
    id: string;
    name: string;
    kind: string;
    aliases: string[];
    default_category_id: string | null;
    default_account_id: string | null;
    hidden: Flag;
    used: Flag;
    updated_at: string;
  }[];
  tags: { id: string; name: string; hidden: Flag; used: Flag; updated_at: string }[];
  rules: {
    id: string;
    contains: string;
    payee_id: string | null;
    category_id: string | null;
    updated_at: string;
  }[];
  rates: { id: string; currency: string; quote: string; date: string; rate: number }[];
}

// ---------- the tabs ----------

type Kind = "account" | "category" | "payee" | "tag" | "rule" | "rate";
type TabKey = "account" | "top" | "sub" | "payee" | "tag" | "rule" | "currency" | "rate";
type Look = "text" | "money" | "date" | "rate" | "yes" | "remove";
interface Col {
  k: string;
  head: string;
  width: number;
  look?: Look;
  /** The drop-down's list, on the Lists tab; `strict` takes nothing else. */
  list?: string;
  strict?: boolean;
  tip?: string;
  need?: boolean;
}
const REMOVE: Col = {
  k: "remove",
  head: "Remove",
  width: 11,
  look: "remove",
  list: "yes",
  strict: true,
  tip: "Choose Yes to remove this row from Money. Anything with entries is closed or hidden instead, so its history stays.",
};
const yes = (k: string, head: string, width: number, tip?: string): Col => ({
  k,
  head,
  width,
  look: "yes",
  list: "yesno",
  strict: true,
  tip,
});
const TYPES: Record<string, string> = {
  current: "Current",
  savings: "Savings",
  credit_card: "Credit card",
  cash: "Cash",
  wallet: "Wallet",
  loan: "Loan",
  mortgage: "Mortgage",
};
const KINDS: Record<string, string> = { expense: "Spending", income: "Income" };
const PAYEE_KINDS: Record<string, string> = {
  payee: "I pay them",
  payer: "They pay me",
  both: "Both",
};

export const SETUP_TABS: { key: TabKey; t: Kind | "currency"; name: string; cols: Col[] }[] = [
  {
    key: "account",
    t: "account",
    name: "Bank accounts",
    cols: [
      { k: "name", head: "Account", width: 30, need: true },
      { k: "type", head: "Type", width: 14, list: "types", strict: true, need: true },
      {
        k: "currency",
        head: "Currency",
        width: 11,
        list: "codes",
        need: true,
        tip: "Three letters, like GBP. An account with entries keeps its currency.",
      },
      {
        k: "opening",
        head: "Opening balance",
        width: 17,
        look: "money",
        need: true,
        tip: "What was in it on the opening date. Put a minus in front for money owed.",
      },
      { k: "opening_date", head: "Opening date", width: 14, look: "date", need: true },
      yes(
        "private",
        "Only I see it",
        14,
        "Yes keeps this account to you. The other adult never sees it.",
      ),
      yes("in_totals", "In net worth", 14),
      yes("round_ups", "Round-ups", 12),
      yes("archived", "Closed", 10),
      REMOVE,
    ],
  },
  {
    key: "top",
    t: "category",
    name: "Categories",
    cols: [
      { k: "name", head: "Category", width: 30, need: true },
      { k: "kind", head: "Spending or income", width: 20, list: "kinds", strict: true, need: true },
      { k: "icon", head: "Icon", width: 8, tip: "One emoji." },
      yes(
        "fixed",
        "Fixed cost",
        12,
        "Rent, insurance and the like, which don't change from day to day.",
      ),
      yes("hidden", "Hidden", 10),
      REMOVE,
    ],
  },
  {
    key: "sub",
    t: "category",
    name: "Sub-categories",
    cols: [
      { k: "name", head: "Sub-category", width: 30, need: true },
      {
        k: "parent",
        head: "Inside category",
        width: 28,
        list: "tops",
        need: true,
        tip: "The category it belongs to. A new one goes on the Categories tab first.",
      },
      { k: "icon", head: "Icon", width: 8, tip: "One emoji." },
      yes(
        "fixed",
        "Fixed cost",
        12,
        "Rent, insurance and the like, which don't change from day to day.",
      ),
      yes("hidden", "Hidden", 10),
      REMOVE,
    ],
  },
  {
    key: "payee",
    t: "payee",
    name: "Payees",
    cols: [
      { k: "name", head: "Payee", width: 30, need: true },
      { k: "kind", head: "Who pays", width: 14, list: "payeeKinds", strict: true, need: true },
      {
        k: "aliases",
        head: "Other names",
        width: 36,
        tip: "How it shows on statements. For several, put a semicolon between them.",
      },
      { k: "category", head: "Usual category", width: 30, list: "categories" },
      { k: "account", head: "Usual account", width: 24, list: "accounts" },
      yes("hidden", "Hidden", 10),
      REMOVE,
    ],
  },
  {
    key: "tag",
    t: "tag",
    name: "Tags",
    cols: [{ k: "name", head: "Tag", width: 30, need: true }, yes("hidden", "Hidden", 10), REMOVE],
  },
  {
    key: "rule",
    t: "rule",
    name: "Payee rules",
    cols: [
      {
        k: "contains",
        head: "When the statement says",
        width: 32,
        need: true,
        tip: "A few letters of the bank's wording, at least two.",
      },
      { k: "payee", head: "Payee", width: 28, list: "payees" },
      { k: "category", head: "Category", width: 30, list: "categories" },
      REMOVE,
    ],
  },
  {
    key: "currency",
    t: "currency",
    name: "Currencies",
    cols: [
      { k: "code", head: "Currency", width: 12, need: true, tip: "Three letters, like EUR." },
      { k: "label", head: "Name", width: 28, tip: "Only to read. It's filled in for you." },
      yes("main", "Main currency", 16, "One Yes only. Totals and reports are in this one."),
      REMOVE,
    ],
  },
  {
    key: "rate",
    t: "rate",
    name: "Forex rates",
    cols: [
      {
        k: "currency",
        head: "Currency",
        width: 12,
        list: "codes",
        need: true,
        tip: "1 of this one…",
      },
      { k: "quote", head: "Is worth, in", width: 14, list: "codes", need: true },
      {
        k: "rate",
        head: "Rate",
        width: 14,
        look: "rate",
        need: true,
        tip: "How much of the second currency 1 of the first is worth.",
      },
      { k: "date", head: "From date", width: 14, look: "date", need: true },
      REMOVE,
    ],
  },
];
const tabOf = (key: TabKey) => SETUP_TABS.find((x) => x.key === key)!;

type Values = Record<string, string>;
interface Line {
  id: string;
  v: Values;
}

const lower = (s: unknown) =>
  String(s ?? "")
    .trim()
    .toLowerCase();
const yn = (v: unknown) => (v ? "Yes" : "No");
const PATH = " › ";

/** What each category is called in a cell: "Food › Groceries", with "(income)" when it's needed. */
function categoryNames(cats: SetupData["categories"]): Map<string, string> {
  const by = new Map(cats.map((c) => [c.id, c]));
  const path = (c: SetupData["categories"][number]) => {
    const up = c.parent_id ? by.get(c.parent_id) : null;
    return up ? `${up.name}${PATH}${c.name}` : c.name;
  };
  const spending = new Set(cats.filter((c) => c.kind === "expense").map((c) => lower(path(c))));
  return new Map(
    cats.map((c) => [
      c.id,
      c.kind === "income" && spending.has(lower(path(c))) ? `${path(c)} (income)` : path(c),
    ]),
  );
}

/** Everything Money has, as the workbook's cells say it. */
export function setupLines(d: SetupData): Record<TabKey, Line[]> {
  const cat = categoryNames(d.categories);
  const acc = new Map(d.accounts.map((a) => [a.id, a.name]));
  const pay = new Map(d.payees.map((p) => [p.id, p.name]));
  const codes = [
    ...new Set([
      d.base_currency,
      ...d.currencies,
      ...d.accounts.map((a) => a.currency),
      ...d.rates.flatMap((r) => [r.currency, r.quote]),
    ]),
  ];
  const catLine = (c: SetupData["categories"][number], more: Values): Line => ({
    id: c.id,
    v: { name: c.name, ...more, icon: c.icon ?? "", fixed: yn(c.fixed), hidden: yn(c.hidden) },
  });
  return {
    account: d.accounts.map((a) => ({
      id: a.id,
      v: {
        name: a.name,
        type: TYPES[a.type] ?? a.type,
        currency: a.currency,
        opening: (a.opening_minor / 100).toFixed(2),
        opening_date: a.opening_date,
        private: yn(a.private),
        in_totals: yn(a.in_totals),
        round_ups: yn(a.round_ups),
        archived: yn(a.archived),
      },
    })),
    top: d.categories
      .filter((c) => !c.parent_id)
      .map((c) => catLine(c, { kind: KINDS[c.kind] ?? c.kind })),
    sub: d.categories
      .filter((c) => c.parent_id)
      .sort((a, b) => {
        const [x, y] = [cat.get(a.id)!, cat.get(b.id)!];
        return x < y ? -1 : x > y ? 1 : 0;
      })
      .map((c) => catLine(c, { parent: cat.get(c.parent_id!) ?? "" })),
    payee: d.payees.map((p) => ({
      id: p.id,
      v: {
        name: p.name,
        kind: PAYEE_KINDS[p.kind] ?? "Both",
        aliases: p.aliases.join("; "),
        category: cat.get(p.default_category_id ?? "") ?? "",
        account: acc.get(p.default_account_id ?? "") ?? "",
        hidden: yn(p.hidden),
      },
    })),
    tag: d.tags.map((t) => ({ id: t.id, v: { name: t.name, hidden: yn(t.hidden) } })),
    rule: d.rules.map((r) => ({
      id: r.id,
      v: {
        contains: r.contains,
        payee: pay.get(r.payee_id ?? "") ?? "",
        category: cat.get(r.category_id ?? "") ?? "",
      },
    })),
    currency: codes.map((c) => ({
      id: c,
      v: { code: c, label: currencyName(c), main: yn(c === d.base_currency) },
    })),
    rate: d.rates.map((r) => ({
      id: r.id,
      v: { currency: r.currency, quote: r.quote, rate: plain(r.rate), date: r.date },
    })),
  };
}
/** A number written out in full, never as 1.2e-7. */
const plain = (n: number) => {
  const t = Number(n.toPrecision(12));
  return /e/i.test(String(t)) ? t.toFixed(20).replace(/0+$/, "") : String(t);
};
function currencyName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? "";
  } catch {
    return "";
  }
}

// ---------- writing ----------

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const LAST = 3000; // as far down as the lists reach
const MEMORY = "OpenBaya"; // the hidden tab that remembers how everything was
const ID = "Id (leave as it is)";
// Styles: 1 heading, 2 text, 3 money, 4 date, 5 rate, 6 centred, 7 title, 8 wrapped, 9 remove
const STYLE: Record<Look, number> = { text: 2, money: 3, date: 4, rate: 5, yes: 6, remove: 9 };

const serial = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000) + 25569;

function cellXml(ref: string, value: string, look: Look | "head" | "title" | "wrap"): string {
  const s = look === "head" ? 1 : look === "title" ? 7 : look === "wrap" ? 8 : STYLE[look];
  if (!value) return `<c r="${ref}" s="${s}"/>`;
  if ((look === "money" || look === "rate") && /^-?\d+(\.\d+)?$/.test(value))
    return `<c r="${ref}" s="${s}"><v>${value}</v></c>`;
  // Excel's days start in 1900; an older date stays as words.
  if (look === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "1900-03-01")
    return `<c r="${ref}" s="${s}"><v>${serial(value)}</v></c>`;
  return `<c r="${ref}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
}

/** The .xlsx, with everything as it is now. `today` is written in it, so an old one can say so. */
export function writeSetup(d: SetupData, today: string): Uint8Array {
  const lines = setupLines(d);
  const cats = categoryNames(d.categories);
  const live = <T extends { hidden: Flag }>(l: T[]) => l.filter((x) => !x.hidden);
  const lists: [string, string[]][] = [
    ["types", Object.values(TYPES)],
    ["kinds", Object.values(KINDS)],
    ["payeeKinds", Object.values(PAYEE_KINDS)],
    ["yesno", ["Yes", "No"]],
    ["yes", ["Yes"]],
    ["codes", lines.currency.map((c) => c.id)],
    [
      "tops",
      live(d.categories)
        .filter((c) => !c.parent_id)
        .map((c) => cats.get(c.id)!),
    ],
    [
      "categories",
      live(d.categories)
        .map((c) => cats.get(c.id)!)
        .sort(),
    ],
    ["accounts", d.accounts.filter((a) => !a.archived).map((a) => a.name)],
    ["payees", live(d.payees).map((p) => p.name)],
  ];
  const range = (name: string) => {
    const i = lists.findIndex(([n]) => n === name);
    const n = lists[i]![1].length;
    return n ? `Lists!$${colName(i)}$2:$${colName(i)}$${n + 1}` : "";
  };

  const sheet = (tab: (typeof SETUP_TABS)[number]) => {
    const cols = tab.cols;
    const rows = lines[tab.key];
    const last = colName(cols.length - 1);
    const idCol = colName(cols.length);
    const removeCol = colName(cols.findIndex((c) => c.k === "remove"));
    const checks = cols
      .map((c, i) => {
        const l = colName(i);
        const from = c.list ? range(c.list) : "";
        const tip = c.tip
          ? ` showInputMessage="1" promptTitle="${escXml(c.head).slice(0, 32)}" prompt="${escXml(c.tip)}"`
          : "";
        if (!from && !tip) return "";
        return from
          ? `<dataValidation type="list" allowBlank="1"${tip} showErrorMessage="${c.strict ? 1 : 0}" errorTitle="${escXml(c.head).slice(0, 32)}" error="Pick one from the list." sqref="${l}2:${l}${LAST}"><formula1>${from}</formula1></dataValidation>`
          : `<dataValidation allowBlank="1"${tip} sqref="${l}2:${l}${LAST}"/>`;
      })
      .filter(Boolean);
    const body = rows
      .map(
        (r, i) =>
          `<row r="${i + 2}">${cols
            .map((c, j) => cellXml(`${colName(j)}${i + 2}`, r.v[c.k] ?? "", c.look ?? "text"))
            .join("")}${cellXml(`${idCol}${i + 2}`, r.id, "text")}</row>`,
      )
      .join("");
    return `${XML}<worksheet ${NS}><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="B2" sqref="B2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols
      .map(
        (c, i) =>
          `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1" style="${STYLE[c.look ?? "text"]}"/>`,
      )
      .join(
        "",
      )}<col min="${cols.length + 1}" max="${cols.length + 1}" width="12" hidden="1" customWidth="1"/></cols><sheetData><row r="1" ht="22" customHeight="1">${[...cols.map((c) => c.head), ID].map((t, i) => cellXml(`${colName(i)}1`, t, "head")).join("")}</row>${body}</sheetData><autoFilter ref="A1:${last}${Math.max(2, rows.length + 1)}"/><conditionalFormatting sqref="A2:${last}${LAST}"><cfRule type="expression" dxfId="0" priority="1"><formula>$${removeCol}2="Yes"</formula></cfRule></conditionalFormatting>${checks.length ? `<dataValidations count="${checks.length}">${checks.join("")}</dataValidations>` : ""}<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/></worksheet>`;
  };

  const how: [string, "title" | "wrap"][] = [
    ["Your Money setup", "title"],
    [
      `Made on ${today}. A tab for each: ${SETUP_TABS.map((t) => t.name.toLowerCase()).join(", ")}.`,
      "wrap",
    ],
    ["", "wrap"],
    [
      "1. Change whatever you like: type over a name, pick from a list, or add a row at the bottom.",
      "wrap",
    ],
    ["2. To take something out, choose Yes under Remove. The row turns red.", "wrap"],
    [
      "3. Save, then in OpenBaya open Money, Data, Setup data, and choose this file. You see every change before anything is saved, and can leave any of them out.",
      "wrap",
    ],
    ["", "wrap"],
    ["Good to know", "title"],
    [
      "Only what you change here is taken in. If something was changed in Money after this file was made, that stays.",
      "wrap",
    ],
    [
      "Renaming is safe: each row knows what it is, so its entries stay with it. Rename it on its own tab; there's no need to change the name on the others.",
      "wrap",
    ],
    [
      "Something new goes on its own tab first: a category on Categories, then its sub-categories, then the payees that use them.",
      "wrap",
    ],
    [
      "Anything with entries can't be removed, so its history stays right. It's closed or hidden instead.",
      "wrap",
    ],
    [
      "Card and loan terms, budgets, bills and goals aren't in here. They're changed in the app.",
      "wrap",
    ],
    [
      "Keep this file private: it has your accounts and opening balances. It's read on your own device.",
      "wrap",
    ],
  ];
  const howSheet = `${XML}<worksheet ${NS}><sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="105" customWidth="1"/></cols><sheetData>${how
    .map(([t, s], i) => `<row r="${i + 1}">${cellXml(`A${i + 1}`, t, s)}</row>`)
    .join("")}</sheetData></worksheet>`;
  const deep = Math.max(...lists.map(([, v]) => v.length));
  const listSheet = `${XML}<worksheet ${NS}><sheetData><row r="1">${lists.map(([n], i) => cellXml(`${colName(i)}1`, n, "text")).join("")}</row>${Array.from(
    { length: deep },
    (_, r) =>
      `<row r="${r + 2}">${lists.map(([, v], i) => (v[r] ? cellXml(`${colName(i)}${r + 2}`, v[r]!, "text") : "")).join("")}</row>`,
  ).join("")}</sheetData></worksheet>`;
  // How everything was, in pieces a cell can hold.
  const memory = JSON.stringify({ v: 1, made: today, lines });
  const pieces: string[] = [];
  for (let i = 0; i < memory.length;) {
    let end = Math.min(memory.length, i + 30000);
    // Never between the two halves of an emoji.
    if (end < memory.length && /[\ud800-\udbff]/.test(memory[end - 1]!)) end--;
    pieces.push(memory.slice(i, end));
    i = end;
  }
  const memorySheet = `${XML}<worksheet ${NS}><sheetData>${pieces
    // The bar keeps a piece's own spaces: readers trim what's in a cell.
    .map((p, i) => `<row r="${i + 1}">${cellXml(`A${i + 1}`, `|${p}|`, "text")}</row>`)
    .join("")}</sheetData></worksheet>`;

  const sheets: { name: string; xml: string; state?: string }[] = [
    { name: "How to use it", xml: howSheet },
    ...SETUP_TABS.map((t) => ({ name: t.name, xml: sheet(t) })),
    { name: "Lists", xml: listSheet, state: "hidden" },
    { name: MEMORY, xml: memorySheet, state: "veryHidden" },
  ];
  const part = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const enc = new TextEncoder();
  const font = (inner: string) => `<font>${inner}<name val="Calibri"/></font>`;
  const fill = (rgb: string) =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/></patternFill></fill>`;
  const xf = (o: string, align = "") =>
    `<xf ${o}${align ? ` applyAlignment="1"><alignment ${align}/></xf>` : "/>"}`;
  const styles = `${XML}<styleSheet ${NS}><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="0.00######"/></numFmts><fonts count="3">${font('<sz val="11"/>')}${font('<b/><sz val="11"/><color rgb="FFFFFFFF"/>')}${font('<b/><sz val="14"/>')}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill("FF14532D")}</fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="10">${[
    xf('numFmtId="0" fontId="0"'),
    xf('numFmtId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"', 'vertical="center"'),
    xf('numFmtId="0" fontId="0"'),
    xf('numFmtId="4" fontId="0" applyNumberFormat="1"'),
    xf('numFmtId="164" fontId="0" applyNumberFormat="1"', 'horizontal="center"'),
    xf('numFmtId="165" fontId="0" applyNumberFormat="1"'),
    xf('numFmtId="0" fontId="0"', 'horizontal="center"'),
    xf('numFmtId="0" fontId="2" applyFont="1"'),
    xf('numFmtId="0" fontId="0"', 'vertical="top" wrapText="1"'),
    xf('numFmtId="0" fontId="0"', 'horizontal="center"'),
  ].join(
    "",
  )}</cellXfs><dxfs count="1"><dxf><font><strike/><color rgb="FF9F1239"/></font><fill><patternFill><bgColor rgb="FFFDE8EC"/></patternFill></fill></dxf></dxfs></styleSheet>`;
  return writeZip(
    Object.entries({
      "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${part}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${part}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${part}.worksheet+xml"/>`).join("")}</Types>`,
      "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `${XML}<workbook ${NS} xmlns:r="${rel}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ""} r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
      "xl/styles.xml": styles,
      ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.xml])),
    }).map(([name, text]) => ({ name, data: enc.encode(text) })),
  );
}

// ---------- reading ----------

interface FileRow {
  /** Its row in Excel. */
  at: number;
  id: string;
  v: Values;
  /** The columns the tab still has. */
  has: Set<string>;
}
export interface SetupFile {
  tabs: Partial<Record<TabKey, FileRow[]>>;
  /** How everything was when the file was made; null when the file no longer says. */
  was: Record<TabKey, Line[]> | null;
  made: string | null;
  /** Tabs whose headings were changed, so they can't be read. */
  unread: string[];
}

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** Reads the workbook back. Throws "not_setup" for any other file. */
export async function readSetup(bytes: Uint8Array): Promise<SetupFile> {
  if (!isZip(bytes)) throw new Error("not_setup");
  const files = await readZip(bytes);
  const dec = new TextDecoder();
  const book = dec.decode(files.get("xl/workbook.xml") ?? new Uint8Array());
  const rels = dec.decode(files.get("xl/_rels/workbook.xml.rels") ?? new Uint8Array());
  const attr = (tag: string, name: string) =>
    new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
  const target = new Map(
    [...rels.matchAll(/<Relationship\s[^>]*>/g)].map((m) => [
      attr(m[0], "Id"),
      attr(m[0], "Target").replace(/^\/?(xl\/)?/, "xl/"),
    ]),
  );
  const out: SetupFile = { tabs: {}, was: null, made: null, unread: [] };
  let ours = 0;
  for (const m of book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)) {
    const path = target.get(attr(m[0], "r:id")) ?? "";
    const name = unescape(attr(m[0], "name")).trim();
    if (!files.has(path)) continue;
    const { rows, at } = sheetRows(files, path, excelDate, true);
    if (name === MEMORY) {
      try {
        const m = JSON.parse(rows.map((r) => (r[0] ?? "").replace(/^\||\|$/g, "")).join("")) as {
          made?: string;
          lines?: Record<TabKey, Line[]>;
        };
        if (m.lines && SETUP_TABS.every((t) => Array.isArray(m.lines![t.key]))) {
          out.was = m.lines;
          out.made = typeof m.made === "string" ? m.made : null;
          ours++;
        }
      } catch {
        // Saved by an app that cut it short: everything is compared with Money as it is now.
      }
      continue;
    }
    const tab = SETUP_TABS.find((t) => lower(t.name) === lower(name));
    if (!tab) continue;
    const head = rows
      .slice(0, 10)
      .findIndex((r) => r.some((c) => lower(c) === lower(tab.cols[0]!.head)));
    if (head < 0) {
      if (rows.length) out.unread.push(tab.name);
      continue;
    }
    ours++;
    const place = new Map<string, number>();
    for (const c of tab.cols) {
      const i = rows[head]!.findIndex((x) => lower(x) === lower(c.head));
      if (i >= 0) place.set(c.k, i);
    }
    const idAt = rows[head]!.findIndex((x) => lower(x) === lower(ID));
    out.tabs[tab.key] = rows.slice(head + 1).map((r, i) => ({
      at: at[head + 1 + i]!,
      id: idAt >= 0 ? (r[idAt] ?? "") : "",
      v: Object.fromEntries([...place].map(([k, j]) => [k, (r[j] ?? "").trim()])),
      has: new Set(place.keys()),
    }));
  }
  if (!ours) throw new Error("not_setup");
  return out;
}

// ---------- what's different ----------

interface Op {
  t: Kind;
  id: string;
  add?: boolean;
  remove?: boolean;
  was?: unknown;
  set?: Record<string, unknown>;
  at?: string;
}
export interface SetupChange {
  key: string;
  tab: string;
  did: "add" | "change" | "remove" | "hide";
  title: string;
  lines: { label: string; from: string; to: string }[];
  note?: string;
  /** Ticked to begin with. */
  on: boolean;
  /** The changes this one can't go without. */
  needs: string[];
  ops: Op[];
}
export interface SetupPlan {
  changes: SetupChange[];
  problems: string[];
  /** The main currency and the others, when they change (it's one change in the list as well). */
  currency: { key: string; base_currency: string; currencies: string[] } | null;
  same: number;
  made: string | null;
  notes: string[];
}

/** A cell as Money would write it, so "yes", "YES" and TRUE are one thing. Null: can't be read. */
function tidy(c: Col, raw: string): string | null {
  const s = raw.trim();
  if (!s) return "";
  const pickOf = (all: Record<string, string>) =>
    Object.entries(all).find(
      ([k, v]) => lower(v) === lower(s) || k === lower(s).replace(/[\s-]+/g, "_"),
    )?.[1] ?? null;
  if (c.look === "yes" || c.look === "remove") {
    if (/^(y|yes|true|1|x|✓|✔)$/i.test(s)) return "Yes";
    return /^(n|no|false|0)$/i.test(s) ? "No" : null;
  }
  if (c.look === "money") {
    const n = parseAmount(s);
    return n === null ? null : (n / 100).toFixed(2);
  }
  if (c.look === "date") {
    if (/^\d{5}(\.\d+)?$/.test(s)) return excelDate(Math.floor(Number(s)));
    return parseDate(s);
  }
  if (c.look === "rate") {
    const n = Number(s.replace(/\s/g, "").replace(/^(\d+),(\d+)$/, "$1.$2"));
    return Number.isFinite(n) && n > 0 ? plain(n) : null;
  }
  if (c.list === "types") return pickOf(TYPES);
  if (c.list === "kinds") return pickOf(KINDS) ?? (/^expen/i.test(s) ? KINDS.expense! : null);
  if (c.list === "payeeKinds") return pickOf(PAYEE_KINDS);
  if (c.list === "codes" || c.k === "code") return /^[a-z]{3}$/i.test(s) ? s.toUpperCase() : null;
  if (c.k === "aliases")
    return [
      ...new Set(
        s
          .split(/[;\n]/)
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ].join("; ");
  if (c.k === "parent" || c.k === "category")
    return s
      .split(/\s*[›>]\s*/)
      .map((x) => x.trim())
      .filter(Boolean)
      .join(PATH);
  return s;
}
const MAX: Record<string, number> = { account: 80, category: 80, payee: 120, tag: 40, rule: 80 };
const codeOf = (all: Record<string, string>, v: string) =>
  Object.entries(all).find(([, x]) => x === v)?.[0] ?? "";

/** Compares the workbook with Money as it is now. Nothing is changed here. */
export function planSetup(file: SetupFile, d: SetupData): SetupPlan {
  const now = setupLines(d);
  const changes: SetupChange[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  let same = 0;
  for (const t of file.unread)
    problems.push(`${t}: its headings were changed, so this tab was passed over.`);

  // Another home's workbook, or this one's from before a reset: nothing in it is known here.
  const known = (key: TabKey) => new Set(now[key].map((l) => l.id));
  const ids = { account: known("account"), top: known("top"), sub: known("sub") };
  const stranger =
    !!file.was &&
    ![...file.was.account, ...file.was.top, ...file.was.sub].some(
      (l) => ids.account.has(l.id) || ids.top.has(l.id) || ids.sub.has(l.id),
    );

  // ---- names, for the cells that point at something ----
  // By the name in this file, then as the file had it, then as Money has it now.
  const refs = {
    account: new Map<string, string>(),
    category: new Map<string, string>(),
    payee: new Map<string, string>(),
  };
  const point = (m: Map<string, string>, name: string, id: string) => {
    if (name && !m.has(lower(name))) m.set(lower(name), id);
  };
  /** Which change adds what a cell points at. */
  const adds = new Map<string, string>();

  type Row = {
    tab: (typeof SETUP_TABS)[number];
    key: string;
    at: string;
    /** The row in Money it's about, or null for something new. */
    cur: Line | null;
    base: Line | null;
    v: Values;
    raw: FileRow | null;
    remove: boolean;
    back: boolean; // was in Money when the file was made, and isn't now
    typed: Set<string>; // cells that say something different from how the file was made
    id: string; // its id, or "+n" for something new
  };
  const rows: Record<TabKey, Row[]> = {
    account: [],
    top: [],
    sub: [],
    payee: [],
    tag: [],
    rule: [],
    currency: [],
    rate: [],
  };
  const missing: { tab: (typeof SETUP_TABS)[number]; cur: Line }[] = [];

  const nameOf = (tab: (typeof SETUP_TABS)[number], v: Values) =>
    tab.key === "rate"
      ? `${v.currency}|${v.quote}|${v.date}`
      : tab.key === "sub"
        ? `${lower(v.parent)}|${lower(v.name)}`
        : tab.key === "top"
          ? `${v.kind || KINDS.expense}|${lower(v.name)}`
          : lower(v[tab.cols[0]!.k]);

  for (const tab of SETUP_TABS) {
    const list = file.tabs[tab.key];
    if (!list) continue;
    const cur = new Map(now[tab.key].map((l) => [l.id, l]));
    const was = new Map((file.was?.[tab.key] ?? []).map((l) => [l.id, l]));
    const byName = new Map(now[tab.key].map((l) => [nameOf(tab, l.v), l]));
    // A copied row carries its id along: the id stays with the one that kept its name.
    const owner = new Map<string, FileRow>();
    for (const r of list) {
      if (!r.id) continue;
      const b = was.get(r.id) ?? cur.get(r.id);
      const first = tab.cols[0]!.k;
      const o = owner.get(r.id);
      if (
        !o ||
        (b && lower(o.v[first]) !== lower(b.v[first]) && lower(r.v[first]) === lower(b.v[first]))
      )
        owner.set(r.id, r);
    }
    const taken = new Set<string>();
    const names = new Map<string, number>();
    for (const r of list) {
      const at = `${tab.name}, row ${r.at}`;
      if (!Object.entries(r.v).some(([k, x]) => x && k !== "remove" && k !== "label")) {
        if (r.id && cur.has(r.id)) taken.add(r.id); // emptied, not removed
        if (r.id && owner.get(r.id) === r && cur.has(r.id))
          problems.push(
            `${at}: this row was emptied, so "${cur.get(r.id)!.v[tab.cols[0]!.k]}" was left as it is. To take it out, choose Yes under Remove.`,
          );
        continue;
      }
      const v: Values = {};
      const bad: string[] = [];
      for (const c of tab.cols) {
        if (!r.has.has(c.k)) continue;
        const t = tidy(c, r.v[c.k] ?? "");
        if (t === null) bad.push(`"${(r.v[c.k] ?? "").slice(0, 40)}" isn't ${what(c)}`);
        else v[c.k] = t;
      }
      const mineId = r.id && owner.get(r.id) === r ? r.id : "";
      let line = mineId ? (cur.get(mineId) ?? null) : null;
      const base = mineId ? (was.get(mineId) ?? null) : null;
      const back = !!mineId && !line && !!base;
      if (!line && !bad.length) {
        const hit = byName.get(nameOf(tab, v));
        if (hit && !taken.has(hit.id) && !list.some((x) => owner.get(hit.id) === x)) line = hit;
      }
      if (line) taken.add(line.id);
      // A rate is known by its currencies and date, and a currency by its letters: with those
      // changed it's another one.
      const other = tab.key === "rate" || tab.key === "currency";
      if (other && line && !bad.length && nameOf(tab, v) !== nameOf(tab, line.v)) {
        line = byName.get(nameOf(tab, v)) ?? null;
        if (line) taken.add(line.id);
      }
      const remove = v.remove === "Yes";
      if (bad.length && !remove) {
        problems.push(`${at}: ${bad.join("; ")}.`);
        continue;
      }
      // Changed in this file: against how the file was made, or else against Money now. Without an
      // id, an empty cell says nothing.
      const typed = new Set<string>();
      for (const c of tab.cols) {
        if (c.k === "remove" || c.k === "label" || v[c.k] === undefined) continue;
        const from = base ?? (line && mineId ? line : null);
        if (from ? v[c.k] !== (from.v[c.k] ?? "") : v[c.k] !== "") typed.add(c.k);
      }
      // The same row keeps its key when the file is compared again.
      const id = `+${tab.key}${r.at}`;
      const row: Row = {
        tab,
        key: `${tab.key}:${line?.id ?? id}`,
        at,
        cur: line,
        base,
        v,
        raw: r,
        remove,
        back,
        typed,
        id: line?.id ?? id,
      };
      if (!remove) {
        const empty = tab.cols.find(
          (c) => c.need && r.has.has(c.k) && !v[c.k] && (mineId ? true : c === tab.cols[0]),
        );
        if (empty) {
          problems.push(`${at}: ${empty.head.toLowerCase()} is empty.`);
          continue;
        }
        // Twins within the file.
        const key = nameOf(tab, v);
        const first = names.get(key);
        if (first !== undefined && (typed.size || !line)) {
          problems.push(`${at}: the same as row ${first}, so it was passed over.`);
          continue;
        }
        names.set(key, r.at);
      }
      rows[tab.key].push(row);
    }
    if (file.was)
      for (const [id] of was) {
        const line = cur.get(id);
        if (line && !taken.has(id) && !list.some((r) => r.id === id))
          missing.push({ tab, cur: line });
      }
  }

  // ---- what cells can point at ----
  const kindOfTop = new Map<string, string>(); // category id → its kind once this is in
  for (const c of d.categories) if (!c.parent_id) kindOfTop.set(c.id, c.kind);
  for (const r of rows.top)
    if (r.v.kind && (!r.cur || r.typed.has("kind"))) kindOfTop.set(r.id, codeOf(KINDS, r.v.kind));
  const tops = new Map<string, string>();
  const topName = new Map(now.top.map((l) => [l.id, l.v.name!]));
  for (const pass of ["file", "was", "now"] as const) {
    const lines = (key: TabKey): Line[] =>
      pass === "file"
        ? rows[key].filter((r) => !r.remove).map((r) => ({ id: r.id, v: r.v }))
        : pass === "was"
          ? // An id from another home means nothing here; its rows are found by the file's names.
            (file.was?.[key] ?? []).filter((l) => now[key].some((x) => x.id === l.id))
          : now[key];
    for (const l of lines("account")) point(refs.account, l.v.name!, l.id);
    for (const l of lines("payee")) point(refs.payee, l.v.name!, l.id);
    // Spending first: a bare name that's in both means the spending one.
    const top = lines("top").sort(
      (a, b) => Number(kindOfTop.get(a.id) === "income") - Number(kindOfTop.get(b.id) === "income"),
    );
    for (const l of top) {
      point(tops, l.v.name!, l.id);
      if (kindOfTop.get(l.id) === "income") point(tops, `${l.v.name} (income)`, l.id);
      if (pass === "file") topName.set(l.id, l.v.name!);
    }
  }
  for (const [name, id] of tops) refs.category.set(name, id);
  for (const l of [
    ...rows.sub.filter((r) => !r.remove).map((r) => ({ id: r.id, v: r.v })),
    ...(file.was?.sub ?? []).filter((l) => now.sub.some((x) => x.id === l.id)),
    ...now.sub,
  ]) {
    const up = tops.get(lower(l.v.parent));
    const said = (l.v.parent ?? "").replace(/ \(income\)$/i, "");
    const income = up && kindOfTop.get(up) === "income";
    for (const p of new Set([said, up ? (topName.get(up) ?? said) : said])) {
      point(refs.category, `${p}${PATH}${l.v.name}`, l.id);
      if (income) point(refs.category, `${p}${PATH}${l.v.name} (income)`, l.id);
    }
  }
  for (const key of ["account", "top", "sub", "payee"] as const)
    for (const r of rows[key]) if (!r.cur) adds.set(`${tabOf(key).t} ${r.id}`, r.key);

  // ---- one change for each row that says something new ----
  const usedCat = new Map(d.categories.map((c) => [c.id, !!c.used]));
  const kids = (id: string) => d.categories.filter((c) => c.parent_id === id);
  const rec = {
    account: new Map(d.accounts.map((x) => [x.id, x])),
    category: new Map(d.categories.map((x) => [x.id, x])),
    payee: new Map(d.payees.map((x) => [x.id, x])),
    tag: new Map(d.tags.map((x) => [x.id, x])),
    rule: new Map(d.rules.map((x) => [x.id, { ...x, used: 0 }])),
    rate: new Map(d.rates.map((x) => [x.id, { ...x, used: 0, updated_at: x.rate }])),
  } as Record<Kind, Map<string, { used: Flag; updated_at: unknown }>>;
  const stamp = (t: Kind, id: string) => rec[t].get(id)?.updated_at;

  const removal = (tab: (typeof SETUP_TABS)[number], line: Line, on: boolean, why?: string) => {
    if (tab.t === "currency") return;
    const t = tab.t;
    const title = titleOf(tab, line.v);
    const used = !!rec[t].get(line.id)?.used;
    changes.push({
      key: `${tab.key}:${line.id}`,
      tab: tab.name,
      did: used ? "hide" : "remove",
      title,
      lines: [],
      note: [
        why,
        used
          ? t === "account"
            ? "It has entries, so it's closed instead."
            : "It's in use, so it's hidden instead."
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      on,
      needs: [],
      ops: [
        used
          ? {
              t,
              id: line.id,
              was: stamp(t, line.id),
              set: t === "account" ? { archived: true } : { hidden: true },
              at: tab.name,
            }
          : { t, id: line.id, was: stamp(t, line.id), remove: true, at: tab.name },
      ],
    });
  };

  for (const tab of SETUP_TABS) {
    if (tab.t === "currency") continue;
    const t = tab.t;
    for (const r of rows[tab.key]) {
      if (r.remove) {
        if (r.cur) removal(tab, r.cur, true);
        else same++;
        continue;
      }
      const set: Record<string, unknown> = {};
      const lines: SetupChange["lines"] = [];
      const needs = new Set<string>();
      const wrong: string[] = [];
      const clash: string[] = [];
      const follow = (kind: "account" | "category" | "payee", c: Col): string | null => {
        const v = r.v[c.k]!;
        if (!v) return null;
        const id = refs[kind].get(lower(v));
        if (!id) {
          wrong.push(
            `there's no ${kind} called "${v}". Add it on its own tab first, or pick one from the list`,
          );
          return null;
        }
        const from = adds.get(`${kind} ${id}`);
        if (from) needs.add(from);
        return id;
      };
      for (const c of tab.cols) {
        if (!r.typed.has(c.k)) continue;
        const v = r.v[c.k]!;
        // A name that only follows what it points at (the category was renamed on its own tab).
        const cur = r.cur?.v[c.k] ?? "";
        if (r.cur && v === cur) continue;
        if (c.k === "name" || c.k === "contains") {
          if (v.length > MAX[t]!)
            wrong.push(`"${v.slice(0, 20)}…" is longer than ${MAX[t]} letters`);
          if (c.k === "contains" && v.length < 2) wrong.push("needs at least two letters");
          set[c.k] = v;
        } else if (c.k === "type") set.type = codeOf(TYPES, v);
        else if (c.k === "kind") {
          if (t === "payee") set.kind = codeOf(PAYEE_KINDS, v);
          else {
            set.kind = codeOf(KINDS, v);
            if (r.cur && (usedCat.get(r.id) || kids(r.id).some((k) => k.used)))
              wrong.push(`it has entries, so it stays as ${cur.toLowerCase()}`);
          }
        } else if (c.k === "currency" && t === "account") {
          set.currency = v;
          if (r.cur && rec.account.get(r.id)?.used)
            wrong.push("it has entries, so it keeps its currency");
        } else if (c.k === "opening") {
          set.opening_minor = Math.round(Number(v) * 100);
          if (Math.abs(Number(v)) > 1e11) wrong.push("that opening balance is too large");
        } else if (c.k === "parent") {
          const up = tops.get(lower(v));
          if (!up) {
            wrong.push(`there's no category called "${v}". Add it on the Categories tab first`);
            continue;
          }
          const from = adds.get(`category ${up}`);
          if (from) needs.add(from);
          const is = rec.category.get(r.id) as SetupData["categories"][number] | undefined;
          if (is?.parent_id === up) continue; // only its name changed
          set.parent_id = up;
          const kind = kindOfTop.get(up) ?? "expense";
          if (is && is.kind !== kind) {
            if (is.used)
              wrong.push(`it has entries, so it can't move to ${KINDS[kind]!.toLowerCase()}`);
            set.kind = kind;
          } else if (!is) set.kind = kind;
        } else if (c.k === "category") {
          const id = follow("category", c);
          const field = t === "payee" ? "default_category_id" : "category_id";
          if (r.cur && (rec[t].get(r.id) as unknown as Row)?.[field as never] === id && id)
            continue;
          set[field] = id;
        } else if (c.k === "account") {
          const id = follow("account", c);
          if (
            r.cur &&
            (rec.payee.get(r.id) as unknown as Record<string, unknown>)?.default_account_id ===
              id &&
            id
          )
            continue;
          set.default_account_id = id;
        } else if (c.k === "payee") {
          const id = follow("payee", c);
          if (
            r.cur &&
            (rec.rule.get(r.id) as unknown as Record<string, unknown>)?.payee_id === id &&
            id
          )
            continue;
          set.payee_id = id;
        } else if (c.k === "aliases") {
          const a = v ? v.split("; ") : [];
          if (a.length > 50 || a.some((x) => x.length > 120))
            wrong.push("up to 50 other names, each up to 120 letters");
          set.aliases = a;
        } else if (c.k === "icon") {
          if (v.length > 8) wrong.push("the icon is one emoji");
          set.icon = v || null;
        } else if (c.k === "rate") set.rate = Number(v);
        else if (c.look === "yes") set[c.k] = v === "Yes";
        else set[c.k] = v;
        const label = c.k === "name" ? "Name" : c.head;
        lines.push({ label, from: r.cur ? cur : "", to: v });
        if (
          r.cur &&
          r.base &&
          (r.base.v[c.k] ?? "") !== cur &&
          !["parent", "category", "account", "payee"].includes(c.k)
        )
          clash.push(label.toLowerCase());
      }
      if (t === "rule" && !r.v.payee && !r.v.category && (!r.cur || lines.length))
        wrong.push("needs a payee or a category");
      if (t === "rate" && r.v.currency === r.v.quote) wrong.push("the two currencies are the same");
      if (r.cur && !lines.length) {
        same++;
        continue;
      }
      if (wrong.length) {
        problems.push(`${r.at}: ${wrong.join("; ")}.`);
        const gone = r.cur ? null : `${t} ${r.id}`;
        if (gone) adds.delete(gone);
        continue;
      }
      const ops: Op[] = [];
      if (!r.cur && t === "rate") {
        // Its currencies or its date were changed: that's another rate, in place of the old one.
        const old = r.raw?.id && r.base ? rec.rate.get(r.raw.id) : null;
        ops.push({
          t,
          id: r.id,
          add: true,
          set: { currency: r.v.currency, quote: r.v.quote, date: r.v.date, rate: Number(r.v.rate) },
          at: r.at,
        });
        if (old && !r.back)
          ops.push({
            t,
            id: r.raw!.id,
            was: (old as unknown as { rate: number }).rate,
            remove: true,
            at: r.at,
          });
      } else if (!r.cur) {
        // Something new needs every cell it has, not only the ones that differ from the file's start.
        for (const c of tab.cols) {
          if (r.typed.has(c.k) || !r.v[c.k] || c.k === "remove") continue;
          fillNew(
            t,
            c,
            r.v[c.k]!,
            set,
            (k) => follow(k, c),
            (v) => tops.get(lower(v)),
          );
        }
        if (tab.key === "sub") {
          const up = tops.get(lower(r.v.parent));
          if (up) {
            set.kind = kindOfTop.get(up) ?? "expense";
            const from = adds.get(`category ${up}`);
            if (from) needs.add(from);
          }
        }
        if (wrong.length) {
          problems.push(`${r.at}: ${wrong.join("; ")}.`);
          continue;
        }
        ops.push({ t, id: r.id, add: true, set, at: r.at });
      } else {
        ops.push({
          t,
          id: r.id,
          was:
            t === "rate"
              ? (rec.rate.get(r.id) as unknown as { rate: number }).rate
              : stamp(t, r.id),
          set,
          at: r.at,
        });
        // Its sub-categories go with it to the other side.
        if (tab.key === "top" && set.kind)
          for (const k of kids(r.id))
            if (!rows.sub.some((s) => s.id === k.id && s.typed.size))
              ops.push({ t, id: k.id, was: k.updated_at, set: { kind: set.kind }, at: r.at });
      }
      changes.push({
        key: r.key,
        tab: tab.name,
        did: r.cur ? "change" : "add",
        title: titleOf(tab, r.cur ? r.cur.v : r.v),
        // Something new is named already: only what else it is.
        lines: r.cur ? lines : lines.filter((l, i) => i > 0 && l.to && l.to !== "No"),
        note:
          r.back && !stranger
            ? "It was removed from Money after this file was made."
            : clash.length
              ? `Money changed its ${clash.join(" and ")} after this file was made; the file's would replace that.`
              : undefined,
        on: !(r.back && !stranger),
        needs: [...needs],
        ops,
      });
    }
  }
  for (const m of missing)
    if (m.tab.t !== "currency") removal(m.tab, m.cur, false, "Its row isn't in the file any more.");

  // ---- currencies ----
  const currency = planCurrencies();
  // A removal goes together with whatever pointed at it.
  settleRemovals();

  return {
    changes: dropOrphans(changes, problems),
    problems,
    currency,
    same,
    made: file.made,
    notes:
      file.was || !Object.keys(file.tabs).length
        ? notes
        : [
            ...notes,
            "This file lost its record of how things were when it was made, so every difference from Money now is shown. Look through them.",
          ],
  };

  function planCurrencies(): SetupPlan["currency"] {
    const list = rows.currency;
    if (!list.length) return null;
    const before = { base: d.base_currency, list: d.currencies };
    const mains = list.filter((r) => !r.remove && r.v.main === "Yes" && r.v.code);
    const moved = mains.filter((r) => r.v.code !== before.base);
    let base = before.base;
    if (moved.length === 1 && (moved[0]!.typed.has("main") || !moved[0]!.cur))
      base = moved[0]!.v.code!;
    else if (moved.length > 1)
      problems.push("Currencies: more than one is marked as the main currency.");
    const inUse = new Set([
      ...d.accounts.map((a) => a.currency),
      ...rows.account.map((r) => r.v.currency ?? ""),
    ]);
    const out: string[] = [];
    for (const r of list) {
      if (!r.remove || !r.v.code) continue;
      if (r.v.code === base || inUse.has(r.v.code))
        problems.push(
          `${r.at}: ${r.v.code} is ${r.v.code === base ? "the main currency" : "used by an account"}, so it stays.`,
        );
      else out.push(r.v.code);
    }
    const added = list.filter((r) => !r.cur && !r.remove && !r.back).map((r) => r.v.code!);
    const next = [
      ...new Set([...before.list, ...added, ...(base !== before.base ? [before.base] : [])]),
    ].filter((c) => c !== base && !out.includes(c));
    const gone = out.filter((c) => before.list.includes(c));
    const lines: SetupChange["lines"] = [];
    if (base !== before.base) lines.push({ label: "Main currency", from: before.base, to: base });
    if (added.length) lines.push({ label: "Added", from: "", to: added.join(", ") });
    if (gone.length) lines.push({ label: "Removed", from: gone.join(", "), to: "" });
    if (!lines.length) return null;
    changes.push({
      key: "currency",
      tab: "Currencies",
      did: "change",
      title: base !== before.base ? "Main currency" : "Currencies you use",
      lines,
      note:
        base !== before.base
          ? "Every total and report is worked out again in the new one."
          : undefined,
      on: true,
      needs: [],
      ops: [],
    });
    return { key: "currency", base_currency: base, currencies: next };
  }

  /** What a payee, a rule or a sub-category that stays still points at can only be hidden. */
  function settleRemovals() {
    const going = new Map(
      changes.filter((c) => c.did === "remove").map((c) => [`${c.ops[0]!.t} ${c.ops[0]!.id}`, c]),
    );
    if (!going.size) return;
    const later = new Map<string, Record<string, unknown>>();
    for (const c of changes) for (const o of c.ops) if (o.set) later.set(`${o.t} ${o.id}`, o.set);
    const keyOf = new Map<string, string>(
      changes.flatMap((c) => c.ops.map((o) => [`${o.t} ${o.id}`, c.key] as const)),
    );
    const holds = (
      t: Kind,
      id: string | null,
      whoT: Kind,
      whoId: string,
      field: string,
      who: string,
    ) => {
      if (!id) return;
      const c = going.get(`${t} ${id}`);
      if (!c) return;
      const mine = `${whoT} ${whoId}`;
      const moved = later.get(mine);
      if (going.has(mine) || (moved && field in moved && moved[field] !== id)) {
        c.needs.push(keyOf.get(mine)!);
        return;
      }
      if (c.did !== "remove") return;
      c.did = "hide";
      c.note = [
        c.note,
        `${who} still uses it, so it's ${t === "account" ? "closed" : "hidden"} instead.`,
      ]
        .filter(Boolean)
        .join(" ");
      const { remove, ...op } = c.ops[0]!;
      c.ops = [{ ...op, set: t === "account" ? { archived: true } : { hidden: true } }];
    };
    for (const p of d.payees) {
      holds("category", p.default_category_id, "payee", p.id, "default_category_id", p.name);
      holds("account", p.default_account_id, "payee", p.id, "default_account_id", p.name);
    }
    for (const r of d.rules) {
      holds("category", r.category_id, "rule", r.id, "category_id", `The rule for "${r.contains}"`);
      holds("payee", r.payee_id, "rule", r.id, "payee_id", `The rule for "${r.contains}"`);
    }
    for (const c of d.categories)
      holds("category", c.parent_id, "category", c.id, "parent_id", `Its sub-category ${c.name}`);
  }
}

/** Something new's cells that are the same as when the file was made still count: it's new here. */
function fillNew(
  t: Kind,
  c: Col,
  v: string,
  set: Record<string, unknown>,
  follow: (k: "account" | "category" | "payee") => string | null,
  top: (v: string) => string | undefined,
) {
  if (c.k === "type") set.type = codeOf(TYPES, v);
  else if (c.k === "kind") set.kind = codeOf(t === "payee" ? PAYEE_KINDS : KINDS, v);
  else if (c.k === "opening") set.opening_minor = Math.round(Number(v) * 100);
  else if (c.k === "parent") set.parent_id = top(v) ?? null;
  else if (c.k === "category")
    set[t === "payee" ? "default_category_id" : "category_id"] = follow("category");
  else if (c.k === "account") set.default_account_id = follow("account");
  else if (c.k === "payee") set.payee_id = follow("payee");
  else if (c.k === "aliases") set.aliases = v.split("; ");
  else if (c.look === "yes") set[c.k] = v === "Yes";
  else set[c.k] = v;
}

/** A row that needed one which turned out to be wrong can't go either. */
function dropOrphans(changes: SetupChange[], problems: string[]): SetupChange[] {
  let list = changes;
  for (;;) {
    const there = new Set(list.map((c) => c.key));
    const lost = list.filter((c) => c.needs.some((k) => !there.has(k)));
    if (!lost.length) return list;
    for (const c of lost)
      problems.push(
        `${c.ops[0]?.at ?? c.tab}: "${c.title}" needs a row that has a problem, so it was passed over.`,
      );
    list = list.filter((c) => !lost.includes(c));
  }
}

function titleOf(tab: (typeof SETUP_TABS)[number], v: Values): string {
  if (tab.key === "rate") return `1 ${v.currency} = ${v.rate} ${v.quote} from ${v.date}`;
  if (tab.key === "sub") return `${v.parent}${PATH}${v.name}`;
  return v[tab.cols[0]!.k] ?? "";
}

function what(c: Col): string {
  if (c.look === "yes" || c.look === "remove") return `Yes or No (${c.head.toLowerCase()})`;
  if (c.look === "money") return "an amount";
  if (c.look === "date") return "a date. Write it like 2026-01-31";
  if (c.look === "rate") return "a rate above zero";
  if (c.list === "types") return `an account type (${Object.values(TYPES).join(", ")})`;
  if (c.list === "kinds") return "Spending or Income";
  if (c.list === "payeeKinds") return `one of: ${Object.values(PAYEE_KINDS).join(", ")}`;
  return "a currency's three letters, like EUR";
}

/**
 * What goes in one go: up to `max` of the ticked changes, each with those it needs. The rest is
 * compared again once this has gone in, and follows.
 */
export function setupPart(plan: SetupPlan, ticked: Set<string>, max: number): Set<string> {
  const by = new Map(plan.changes.map((c) => [c.key, c]));
  const out = new Set<string>();
  for (const c of plan.changes) {
    if (!ticked.has(c.key) || out.has(c.key)) continue;
    const with_ = new Set([c.key]);
    for (const k of with_)
      for (const n of by.get(k)?.needs ?? []) if (!out.has(n) && ticked.has(n)) with_.add(n);
    if (out.size && out.size + with_.size > max) break;
    for (const k of with_) out.add(k);
  }
  return out;
}

/** Whether an Excel file is this workbook, told from its tabs. */
export async function isSetupBook(bytes: Uint8Array): Promise<boolean> {
  if (!isZip(bytes)) return false;
  const book = (await readZip(bytes)).get("xl/workbook.xml");
  if (!book) return false;
  const names = [
    ...new TextDecoder().decode(book).matchAll(/<(?:\w+:)?sheet\s[^>]*?name="([^"]*)"/g),
  ];
  const have = new Set(names.map((m) => lower(m[1])));
  return SETUP_TABS.filter((t) => have.has(lower(t.name))).length >= 4;
}

/** The ticked changes, as the hub takes them. */
export function setupOps(plan: SetupPlan, ticked: Set<string>) {
  return {
    changes: plan.changes.filter((c) => ticked.has(c.key)).flatMap((c) => c.ops),
    settings:
      plan.currency && ticked.has(plan.currency.key)
        ? { base_currency: plan.currency.base_currency, currencies: plan.currency.currencies }
        : undefined,
  };
}
