// The weekly statement's Excel sheet: the family's own columns on the left, the bank's lines
// pasted on the right exactly as they come, headings included, so any bank's layout works. It's
// written and read on the device. Nothing here is specific to one bank.
import type { PayeeLite, Rule } from "./index";
import { classify } from "./index";
import {
  findHeader,
  normHeader,
  parseDate,
  parseDelimited,
  sniffSeparator,
  type Mapping,
  type Table,
} from "./csv";
import { colName, escXml } from "./xlsx";
import { readZip, sheetRows, writeZip } from "./zip";

/** The columns the family fills in, all of them optional. */
export const WEEKLY_COLUMNS = ["Type", "Category", "Tags", "Shop", "Transfer to", "Notes"];
export const WEEKLY_TYPES = ["Expense", "Income", "Transfer", "Leave out"];
const PASTE = "Paste here"; // on H3: G is a narrow gap between theirs and the bank's
const HEAD = 3; // the row both headings are on
const LAST = 1500; // as far down as the lists reach

export interface WeeklyLists {
  accounts: string[];
  /** "Food › Groceries", spending first. */
  categories: string[];
  tags: string[];
  shops: string[];
  /** The account to start with. */
  account?: string;
}

// ---------- writing ----------

const cell = (ref: string, text: string, style: number) =>
  text
    ? `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${escXml(text)}</t></is></c>`
    : `<c r="${ref}" s="${style}"/>`;

/** The .xlsx: a tab to paste into, how to use it, and the lists behind the drop-downs. */
export function writeWeekly(l: WeeklyLists): Uint8Array {
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const lists: [string, string[]][] = [
    ["Accounts", l.accounts],
    ["Types", WEEKLY_TYPES],
    ["Categories", l.categories],
    ["Tags", l.tags],
    ["Shops", l.shops],
  ];
  const range = (i: number) =>
    `Lists!$${colName(i)}$2:$${colName(i)}$${Math.max(2, lists[i]![1].length + 1)}`;
  /** `strict`: only what's listed. The others also take something new, or several tags. */
  const pick = (cells: string, list: number, strict: boolean, title: string, tip: string) =>
    lists[list]![1].length
      ? `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="${strict ? 1 : 0}" errorTitle="${title}" error="Pick one from the list, or leave it empty." promptTitle="${title}" prompt="${escXml(tip)}" sqref="${cells}"><formula1>${range(list)}</formula1></dataValidation>`
      : "";
  const down = (c: string) => `${c}${HEAD + 1}:${c}${LAST}`;
  const checks = [
    pick("B1", 0, true, "Account", "The account this statement is for."),
    pick(
      down("A"),
      1,
      true,
      "Type",
      "Empty is fine: money out is an expense, money in is income. Leave out skips the line.",
    ),
    pick(down("B"), 2, false, "Category", "Empty is fine: the receipt or the shop fills it in."),
    pick(down("C"), 3, false, "Tags", "For several, type them with commas between."),
    pick(down("D"), 4, false, "Shop", "Empty is fine. A new name makes a new shop."),
    pick(down("E"), 0, true, "Transfer to", "For money moved between your own accounts."),
  ].filter(Boolean);
  const widths = [13, 26, 18, 22, 18, 26, 3, 14, 34, 14, 14, 14, 14, 14, 14];
  const statement = `${XML}<worksheet ${NS}><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="${HEAD}" topLeftCell="A${HEAD + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="H${HEAD}" sqref="H${HEAD}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${widths
    .map(
      (w, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${i < 6 ? ' style="4"' : ""}/>`,
    )
    .join(
      "",
    )}</cols><sheetData><row r="1" ht="22" customHeight="1">${cell("A1", "Account", 1)}${cell("B1", l.account ?? "", 5)}${cell("C1", "", 0)}${cell("D1", "", 0)}${cell("E1", "", 0)}${cell("F1", "", 0)}</row><row r="2">${cell("A2", "Yours to fill in. Anything left empty is worked out for you.", 3)}${["B", "C", "D", "E", "F"].map((c) => cell(`${c}2`, "", 0)).join("")}${cell("H2", "Paste the bank's lines in the cell below, headings included.", 3)}</row><row r="${HEAD}" ht="20" customHeight="1">${WEEKLY_COLUMNS.map((c, i) => cell(`${colName(i)}${HEAD}`, c, 1)).join("")}${cell(`H${HEAD}`, PASTE, 2)}</row></sheetData><dataValidations count="${checks.length}">${checks.join("")}</dataValidations><pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/></worksheet>`;

  const steps = [
    ["Your weekly statement", 6],
    ["", 0],
    ["1. On the Statement tab, choose the account at the top.", 0],
    [
      "2. Open the file from your bank, select everything in it (headings too) and copy it. Click the green cell marked Paste here, and paste.",
      0,
    ],
    [
      "3. If you like, fill in the columns on the left beside any line: type, category, tags, shop, transfer to, notes. Everything you leave empty is worked out from your receipts and the shops Money knows, and you can change it on screen before it's saved.",
      0,
    ],
    ["4. Save, then in OpenBaya open Money, Weekly, and choose this file.", 0],
    ["", 0],
    ["Good to know", 6],
    [
      "Weeks may overlap. A line that's in Money already is passed over, so there's no harm in pasting a few extra days.",
      0,
    ],
    [
      "For next week, download a fresh sheet. If you use this one again, clear your own columns as well as the bank's lines first, or last week's categories end up beside this week's lines. For another account, copy the Statement tab.",
      0,
    ],
    [
      "The lists are your accounts, categories, tags and shops on the day you downloaded this. Download it again when they change.",
      0,
    ],
    ["Keep this file private: it holds your bank's lines. It's read on your own device.", 0],
  ] as const;
  const how = `${XML}<worksheet ${NS}><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="100" customWidth="1" style="7"/></cols><sheetData>${steps
    .map(([t, s], i) => `<row r="${i + 1}">${cell(`A${i + 1}`, t, s || 7)}</row>`)
    .join("")}</sheetData></worksheet>`;
  const deep = Math.max(...lists.map(([, v]) => v.length));
  const listSheet = `${XML}<worksheet ${NS}><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="5" width="28" customWidth="1"/></cols><sheetData><row r="1">${lists.map(([n], i) => cell(`${colName(i)}1`, n, 1)).join("")}</row>${Array.from(
    { length: deep },
    (_, r) =>
      `<row r="${r + 2}">${lists.map(([, v], i) => (v[r] ? cell(`${colName(i)}${r + 2}`, v[r]!, 0) : "")).join("")}</row>`,
  ).join("")}</sheetData></worksheet>`;

  const tabs = ["Statement", "How to use it", "Lists"];
  const part = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const enc = new TextEncoder();
  return writeZip(
    Object.entries({
      "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${part}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${part}.styles+xml"/>${tabs.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${part}.worksheet+xml"/>`).join("")}</Types>`,
      "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `${XML}<workbook ${NS} xmlns:r="${rel}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${tabs.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tabs.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${tabs.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
      // Styles: 1 heading, 2 paste here, 3 small note, 4 theirs to fill in, 5 the account, 6 title, 7 wrapped
      "xl/styles.xml": `${XML}<styleSheet ${NS}><fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF5B6B63"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF14532D"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF1F7F3"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2F9E63"/></patternFill></fill></fills><borders count="2"><border/><border><left style="hair"><color rgb="FFC5D5CB"/></left><right style="hair"><color rgb="FFC5D5CB"/></right><top style="hair"><color rgb="FFC5D5CB"/></top><bottom style="hair"><color rgb="FFC5D5CB"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="8"><xf fontId="0"/><xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf fontId="1" fillId="4" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf fontId="2" applyFont="1"/><xf fontId="0" fillId="3" borderId="1" applyFill="1" applyBorder="1"/><xf fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf fontId="4" applyFont="1"/><xf fontId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": statement,
      "xl/worksheets/sheet2.xml": how,
      "xl/worksheets/sheet3.xml": listSheet,
    }).map(([name, text]) => ({ name, data: enc.encode(text) })),
  );
}

// ---------- reading ----------

/** What the family typed beside one of the bank's lines, as typed. */
export interface Beside {
  type: string;
  category: string;
  tags: string;
  shop: string;
  transfer: string;
  note: string;
}
export const NOTHING: Beside = {
  type: "",
  category: "",
  tags: "",
  shop: "",
  transfer: "",
  note: "",
};
export interface WeeklyTab {
  name: string;
  account: string;
  /** The bank's own table. Its `first` is 0, so a row's `line` is its place in `beside` and `at`. */
  table: Table;
  beside: Beside[];
  /** Each row's number in Excel. */
  at: number[];
}

/** Excel's day number as its day: the time of day (an afternoon) never moves it to the next. */
const dayOf = (serial: number) =>
  new Date(Date.UTC(1899, 11, 30) + Math.floor(serial + 1e-9) * 86400000)
    .toISOString()
    .slice(0, 10);

/**
 * The tabs of a weekly sheet that hold a statement. Null when it isn't one (an ordinary file from
 * a bank); an empty list when nothing has been pasted yet.
 */
export async function readWeekly(bytes: Uint8Array): Promise<WeeklyTab[] | null> {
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
  const tabs: WeeklyTab[] = [];
  let ours = false;
  let leftovers = false;
  for (const m of book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)) {
    const path = target.get(attr(m[0], "r:id")) ?? "";
    if (!files.has(path)) continue;
    const { rows, at } = sheetRows(files, path, dayOf);
    if (attr(m[0], "name") === "How to use it") leftovers = true;
    let place: Places | null = null;
    const h = rows.slice(0, 12).findIndex((r, i) => (place = places(r, rows.slice(0, i))));
    if (h < 0) continue;
    const { cols, from } = place as unknown as Places;
    ours = true;
    const account = rows.slice(0, h).find((r) => normHeader(r[0] ?? "") === "account")?.[1] ?? "";
    let block = rows.slice(h).map((r) => r.slice(from));
    // Pasted below the green cell instead of on it: its own words aren't the bank's.
    let skip = 0;
    if (block[0]!.filter(Boolean).join() === PASTE) skip = 1;
    block = block.slice(skip);
    if (!block.some((r) => r.some(Boolean))) continue;
    // An empty gap column, or more of them if theirs were moved along.
    const lead = Math.min(
      ...block.map((r) => r.findIndex((f) => (f ?? "") !== "")).map((i) => (i < 0 ? 99 : i)),
    );
    if (lead === 99) continue;
    block = block.map((r) => r.slice(lead).map((f) => f ?? ""));
    // "12/12/2026,GREENLEAF,-23.40" pasted from a text file is all in one column.
    if (block.every((r) => r.slice(1).every((f) => !f))) {
      const sep = sniffSeparator(block.map((r) => r[0] ?? "").join("\n"));
      const split = block.map((r) => parseDelimited(r[0] ?? "", sep)[0] ?? []);
      if (split.filter((r) => r.length >= 3).length >= split.length / 2) block = split;
    }
    const top = findHeader(block);
    const body = block.slice(top + 1);
    if (!body.some((r) => r.filter((f) => f !== "").length >= 2)) continue;
    const first = h + skip + top + 1;
    const header =
      top >= 0
        ? block[top]!
        : Array.from(
            { length: Math.max(...block.map((r) => r.length)) },
            (_, i) => `Column ${i + 1}`,
          );
    tabs.push({
      name: unescape(attr(m[0], "name")),
      account: account.trim(),
      table: { header, rows: body, first: 0, separator: ",", encoding: "utf-8" },
      // The row of headings says nothing about a line, even when the bank's first line is on it.
      beside: rows.slice(first).map((r, i) => {
        const get = (c: number) => (first + i === h ? "" : (r[cols[c]!] ?? ""));
        return {
          type: get(0),
          category: get(1),
          tags: get(2),
          shop: get(3),
          transfer: get(4),
          note: get(5),
        };
      }),
      at: at.slice(first),
    });
  }
  // The family's sheet, but its headings are gone: reading it as a plain file would drop their work.
  if (!ours && leftovers) throw new Error("weekly_headings");
  return ours ? tabs : null;
}

interface Places {
  /** Where each of WEEKLY_COLUMNS is, or -1. */
  cols: number[];
  /** Where the bank's part can begin. */
  from: number;
}
/** Whether this row is the sheet's headings, and where each one is. One or two may be renamed. */
function places(row: string[], above: string[][]): Places | null {
  const heads = row.slice(0, 14).map((f) => normHeader(f ?? ""));
  const cols = WEEKLY_COLUMNS.map((c) => heads.indexOf(normHeader(c)));
  const found = cols.filter((c) => c >= 0).length;
  const labelled = above.some((r) => normHeader(r[0] ?? "") === "account");
  if (found < WEEKLY_COLUMNS.length && !(found >= 4 && labelled)) return null;
  // A renamed one is still where it was, if the empty column after theirs is too.
  const gap = heads.findIndex((f, i) => i > 0 && !f);
  WEEKLY_COLUMNS.forEach((_, i) => {
    if (
      cols[i]! < 0 &&
      !cols.includes(i) &&
      heads[i] &&
      (gap < 0 || i < gap) &&
      gap <= 6 &&
      gap > 0
    )
      cols[i] = i;
  });
  return { cols, from: Math.max(...cols) + 1 };
}
const unescape = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** How a statement's dates were read, and whether they could be read the other way round. */
export interface DatesRead {
  /** The same table with every date as YYYY-MM-DD. */
  table: Table;
  order: "dmy" | "mdy";
  /** Excel had turned the days and months round, and they're turned back. */
  turned: boolean;
  /** The other way of reading them also gives a date for every line. */
  other: { order: "dmy" | "mdy"; turned: boolean } | null;
}

/**
 * Reads the date column, putting right what Excel does to dates on the way in: "paste values"
 * leaves day numbers (46359), and an Excel set to the other order turns 03/12/2026 into 12 March
 * while leaving 13/12/2026 as text. When dates can be read two ways, the one that makes a
 * statement (not in the future, and days near each other) wins, then last time's.
 */
export function readDates(
  table: Table,
  col: number,
  today: string,
  opts: { usual?: "dmy" | "mdy"; force?: { order: "dmy" | "mdy"; turned: boolean } } = {},
): DatesRead {
  const serial = /^(\d{5})(\.\d+)?$/;
  const all = table.rows.map((r) => (r[col] ?? "").trim());
  const some = all.filter(Boolean);
  const serials = some.filter((v) => serial.test(v)).length >= some.length / 2;
  const values = all.map((v) =>
    serials && serial.test(v) && Number(v) > 32874 && Number(v) < 73051 ? dayOf(Number(v)) : v,
  );
  const isoDay = /^(\d{4})-(\d{2})-(\d{2})$/;
  const one = (v: string, order: "dmy" | "mdy", turned: boolean): string | null => {
    const m = isoDay.exec(v);
    if (!m) return parseDate(v, order);
    if (!turned) return v;
    return Number(m[3]) <= 12 ? parseDate(`${m[1]}-${m[3]}-${m[2]}`) : null;
  };
  const readable = values.filter((v) => one(v, "dmy", false) || one(v, "mdy", false));
  const hasIso = readable.some((v) => isoDay.test(v));
  const hasText = readable.some((v) => one(v, "dmy", false) !== one(v, "mdy", false));
  const day = (d: string) => Date.parse(d) / 86400000;
  const usual = opts.usual ?? "dmy";
  const ways = (["dmy", "mdy"] as const)
    .flatMap((order) => [false, true].map((turned) => ({ order, turned })))
    .filter((w) => (hasIso || !w.turned) && (hasText || w.order === usual))
    .map((w) => {
      const dates = readable.map((v) => one(v, w.order, w.turned));
      const ok = dates.filter((d): d is string => !!d).map(day);
      return {
        ...w,
        dates,
        missing: dates.length - ok.length,
        ahead: ok.filter((d) => d > day(today) + 7).length,
        span: ok.length ? Math.max(...ok) - Math.min(...ok) : 0,
        odd: (w.order === usual ? 0 : 1) + (w.turned ? 2 : 0),
      };
    })
    .sort((a, b) => a.missing - b.missing || a.odd - b.odd);
  // The usual way, unless another reads as many and makes far better sense as a statement.
  let best = ways[0] ?? { order: usual, turned: false, missing: 0, ahead: 0, span: 0, dates: [] };
  for (const w of ways.slice(1))
    if (
      w.missing === best.missing &&
      w.ahead <= best.ahead &&
      (w.ahead < best.ahead || best.span > w.span * 2 + 14)
    )
      best = w;
  const forced = opts.force;
  if (forced)
    best = ways.find((w) => w.order === forced.order && w.turned === forced.turned) ?? best;
  const other =
    ways.find(
      (w) => w.missing === best.missing && w.dates.join() !== best.dates.join() && !w.missing,
    ) ?? null;
  return {
    table: {
      ...table,
      rows: table.rows.map((r, k) => {
        const d = one(values[k]!, best.order, best.turned);
        return d ? r.map((f, c) => (c === col ? d : f)) : r;
      }),
    },
    order: best.order,
    turned: best.turned,
    other: other && { order: other.order, turned: other.turned },
  };
}

/** The columns by what's in them, for headings that say nothing: the dates and the amounts. */
export function dateColumn(table: Table): number | undefined {
  const rows = table.rows.filter((r) => r.some(Boolean)).slice(0, 40);
  for (let c = 0; c < table.header.length; c++) {
    const v = rows.map((r) => r[c] ?? "").filter(Boolean);
    if (
      v.length >= rows.length * 0.7 &&
      v.length &&
      v.every((x) => parseDate(x, "dmy") || parseDate(x, "mdy"))
    )
      return c;
  }
  return undefined;
}

/** A card's statement often shows spending as plain numbers: then most lines are above zero. */
export function looksTurned(
  amounts: (number | null)[],
  map: Mapping,
  accountType: string | undefined,
): boolean {
  if (map.amount === undefined || accountType !== "credit_card") return false;
  const n = amounts.filter((a): a is number => !!a);
  return n.length > 0 && n.filter((a) => a > 0).length > n.length / 2;
}

// ---------- what each line becomes ----------

export interface WeeklyCtx {
  accounts: { id: string; name: string }[];
  categories: { id: string; kind: string; parent_id: string | null; name: string }[];
  tags: { id: string; name: string }[];
  payees: PayeeLite[];
  rules: Rule[];
}
export type WeeklyType = "expense" | "income" | "transfer";

/** What was typed beside a line, with every name found, or asked about. */
export interface Meant {
  leave_out: boolean;
  type: WeeklyType;
  payee_id: string | null;
  payee_name: string | null;
  category_id: string | null;
  /** Emptied on screen: left empty, whatever could be worked out. */
  no_payee?: boolean;
  no_category?: boolean;
  tag_ids: string[];
  new_tags: string[];
  transfer_account_id: string | null;
  note: string | null;
  /** What couldn't be followed, in words for the screen. */
  asks: string[];
}

const low = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** A category by "Food › Groceries" (or >, / and :), or by its own name when only one has it. */
export function categoryNamed(
  text: string,
  kind: string,
  cats: WeeklyCtx["categories"],
): { id: string | null; other: boolean } {
  const parts = text.split(/\s*[›>/:]\s*/).map(low).filter(Boolean); // prettier-ignore
  const whole = low(text);
  const find = (k: string) => {
    const list = cats.filter((c) => c.kind === k);
    const top = (c: (typeof cats)[number]) =>
      c.parent_id ? low(cats.find((p) => p.id === c.parent_id)?.name ?? "") : "";
    const exact = list.filter((c) => low(c.name) === whole);
    const path =
      parts.length > 1
        ? list.filter((c) => low(c.name) === parts.slice(1).join(" ") && top(c) === parts[0])
        : [];
    // A main category's own name wins over a sub-category called the same.
    const main = exact.filter((c) => !c.parent_id);
    const hit = path.length ? path : main.length ? main : exact;
    return hit.length === 1 ? hit[0]!.id : null;
  };
  const id = find(kind);
  return { id, other: !id && !!find(kind === "income" ? "expense" : "income") };
}

export function whatTheyMeant(b: Beside, amount: number, account: string, ctx: WeeklyCtx): Meant {
  const out: Meant = {
    leave_out: false,
    type: amount < 0 ? "expense" : "income",
    payee_id: null,
    payee_name: null,
    category_id: null,
    tag_ids: [],
    new_tags: [],
    transfer_account_id: null,
    note: b.note.trim().slice(0, 500) || null,
    asks: [],
  };
  const t = low(b.type);
  if (/^(leave out|skip|ignore|exclude)$/.test(t)) out.leave_out = true;
  else if (/^(transfer|move|moved)$/.test(t) || (!t && b.transfer.trim())) out.type = "transfer";
  else if (/^(expense|spending|spend|out)$/.test(t)) {
    if (amount > 0) out.asks.push("The sheet says expense, but this is money in");
  } else if (/^(income|in)$/.test(t)) {
    if (amount < 0) out.asks.push("The sheet says income, but this is money out");
  } else if (t) out.asks.push(`“${b.type.trim()}” isn't a type`);

  if (out.type === "transfer") {
    const name = low(b.transfer);
    const other = name ? ctx.accounts.filter((a) => low(a.name) === name) : [];
    if (other.length === 1 && other[0]!.id !== account) out.transfer_account_id = other[0]!.id;
    else
      out.asks.push(
        !name
          ? "Which account was it moved to or from?"
          : other[0]?.id === account
            ? "It can't move to the same account"
            : `“${b.transfer.trim()}” isn't one of your accounts`,
      );
  } else {
    if (b.transfer.trim() && !out.leave_out)
      out.asks.push("It has an account to transfer to, but it isn't a transfer");
    if (b.category.trim()) {
      const c = categoryNamed(b.category, out.type, ctx.categories);
      out.category_id = c.id;
      if (!c.id)
        out.asks.push(
          c.other
            ? `“${b.category.trim()}” is for ${out.type === "income" ? "spending, and this is money in" : "income, and this is money out"}`
            : `“${b.category.trim()}” isn't one of your categories`,
        );
    }
    const shop = b.shop.trim().slice(0, 120);
    if (shop) {
      const p = ctx.payees.find((x) => [x.name, ...x.aliases].some((n) => low(n) === low(shop)));
      if (p) out.payee_id = p.id;
      else out.payee_name = shop;
    }
  }
  for (const raw of b.tags.split(/[,;]/)) {
    const name = raw.trim().replace(/^#/, "").slice(0, 40);
    if (!name) continue;
    const tag = ctx.tags.find((x) => low(x.name) === low(name));
    if (tag) {
      if (!out.tag_ids.includes(tag.id)) out.tag_ids.push(tag.id);
    } else if (!out.new_tags.some((x) => low(x) === low(name))) out.new_tags.push(name);
  }
  return out;
}

export interface WaitingLite {
  id: string;
  shop: string | null;
  payee_id: string | null;
  category_id: string | null;
  refund: number | boolean;
  owner_id?: string | null;
}
/** What a due bill says about itself. */
export interface BillLite {
  type: string;
  payee_id: string | null;
  category_id: string | null;
  transfer_account_id: string | null;
}

/**
 * Who it was and what it was for: what they typed first, then the receipt, then the shops and
 * rules Money knows from the bank's wording, then the name the bank gives.
 */
export function fillIn(
  line: { description: string; payee: string },
  meant: Meant,
  receipt: WaitingLite | null,
  ctx: WeeklyCtx,
  bill: BillLite | null = null,
): { payee_id: string | null; payee_name: string | null; category_id: string | null } {
  if (meant.type === "transfer") return { payee_id: null, payee_name: null, category_id: null };
  const known = classify(line, ctx);
  let payee_id = meant.payee_id;
  let payee_name = meant.payee_name;
  if (!payee_id && !payee_name && !meant.no_payee && receipt) {
    const named = receipt.shop
      ? ctx.payees.find((p) => [p.name, ...p.aliases].some((n) => low(n) === low(receipt.shop!)))
      : null;
    payee_id = receipt.payee_id ?? named?.id ?? null;
    // The list of shops is the family's: a private receipt adds nothing to it.
    if (!payee_id && !receipt.owner_id) payee_name = receipt.shop;
  }
  if (!payee_id && !payee_name && !meant.no_payee && bill) payee_id = bill.payee_id;
  // The rule's category goes with the rule's shop; another shop brings its own usual one.
  const typed = !!(payee_id || payee_name);
  if (meant.no_payee) payee_id = payee_name = null;
  else {
    if (!typed) payee_id = known.payee_id;
    if (!payee_id && !payee_name) payee_name = line.payee.trim().slice(0, 120) || null;
  }
  const usual =
    typed && payee_id !== known.payee_id
      ? (ctx.payees.find((p) => p.id === payee_id)?.default_category_id ?? null)
      : known.category_id;
  const fits = (id: string | null) =>
    id && ctx.categories.find((c) => c.id === id)?.kind === meant.type ? id : null;
  const back = receipt?.refund
    ? (ctx.categories.find((c) => c.kind === "income" && c.name === "Refunds")?.id ?? null)
    : null;
  return {
    payee_id,
    payee_name,
    category_id: meant.no_category
      ? null
      : (meant.category_id ??
        fits(receipt?.category_id ?? null) ??
        fits(bill?.category_id ?? null) ??
        fits(usual) ??
        fits(back)),
  };
}

/**
 * The part of the bank's wording that stays the same from week to week, to know the shop by:
 * "CARD PAYMENT TO GREENLEAFMKT 0021 LEEDS GB" → "GREENLEAFMKT".
 */
export function bankWords(description: string): string {
  const s = description
    .replace(
      /^\s*((visa|debit|credit|contactless|card|pos|direct|faster|payments?|purchase|transaction|dd|so|to|from|at|ref)\b[\s:*-]*)+/i,
      "",
    )
    .trim();
  const words: string[] = [];
  for (const w of s.split(/\s{2,}|,/)[0]!.split(/\s+/)) {
    if (/\d{2,}/.test(w)) break;
    words.push(w);
    if (words.length === 3) break;
  }
  const out = words.join(" ").trim();
  return out.length >= 4 ? out.slice(0, 80) : "";
}
