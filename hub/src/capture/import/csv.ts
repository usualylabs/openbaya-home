// Reading a bank's CSV the way banks really write them (M13). Runs on the phone or laptop:
// statements are never parsed on the hub. Nothing here assumes any particular bank.

/** Windows-1252's characters for bytes 0x80 to 0x9F (the rest match Latin-1). */
const CP1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ";

export type Encoding = "utf-8" | "utf-8-bom" | "windows-1252";

/** Bytes to text: a BOM says UTF-8; else valid UTF-8; else Windows-1252. */
export function decodeBytes(bytes: Uint8Array): { text: string; encoding: Encoding } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8-bom" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    let out = "";
    for (const b of bytes)
      out += b >= 0x80 && b <= 0x9f ? CP1252[b - 0x80] : String.fromCharCode(b);
    return { text: out, encoding: "windows-1252" };
  }
}

export type Separator = "," | ";" | "\t" | "|";
const SEPARATORS: Separator[] = [",", ";", "\t", "|"];

/** Splits text into rows of fields (RFC 4180 quotes; CRLF, LF or CR line ends). */
export function parseDelimited(text: string, sep: Separator): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += c;
      i++;
      continue;
    }
    if (c === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else field += c;
    i++;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Blank lines stay (as one empty field) so line numbers match the file.
  return rows.map((r) => r.map((f) => f.trim()));
}

/** The separator giving the most consistent number of fields (more than one) per line. */
export function sniffSeparator(text: string): Separator {
  const sample = text
    .split(/\r?\n|\r/)
    .slice(0, 60)
    .join("\n");
  let best: Separator = ",";
  let bestScore = -1;
  for (const sep of SEPARATORS) {
    const rows = parseDelimited(sample, sep).filter((r) => r.some((f) => f !== ""));
    if (!rows.length) continue;
    const counts = new Map<number, number>();
    for (const r of rows) if (r.length > 1) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    let mode = 0;
    let modeCount = 0;
    for (const [k, v] of counts)
      if (v > modeCount || (v === modeCount && k > mode)) [mode, modeCount] = [k, v];
    const score = modeCount * Math.min(mode, 12);
    if (score > bestScore) [best, bestScore] = [sep, score];
  }
  return best;
}

// ---------- values ----------

export type DecimalMark = "." | ",";

/** Which decimal mark the amounts use: "1.234,56" and "12,34" say comma. */
export function detectDecimal(values: string[]): DecimalMark {
  let comma = 0;
  let dot = 0;
  for (const raw of values) {
    const v = raw.replace(/[^\d.,]/g, "");
    const m = /[.,](\d+)$/.exec(v);
    if (!m) continue;
    const mark = v[v.length - m[1]!.length - 1];
    if (m[1]!.length === 3 && !/[.,].*[.,]/.test(v)) continue; // "1,234" could be either
    if (mark === ",") comma++;
    else dot++;
  }
  return comma > dot ? "," : ".";
}

/**
 * An amount in minor units: 1,234.56 · 1.234,56 · -12.34 · 12.34- · (12.34) · 12.34 DR (out) ·
 * 12.34 CR (in) · £12.34 · 12.34 GBP. Null when it isn't an amount.
 */
export function parseAmount(raw: string, decimal: DecimalMark = "."): number | null {
  let s = raw.trim();
  if (!s) return null;
  let sign = 1;
  if (/\b(DR|D|Debit)\.?$/i.test(s)) {
    sign = -1;
    s = s.replace(/\s*(DR|D|Debit)\.?$/i, "");
  } else if (/\b(CR|C|Credit)\.?$/i.test(s)) s = s.replace(/\s*(CR|C|Credit)\.?$/i, "");
  s = s.replace(/[A-Z]{3}/g, "").replace(/[£$€¥₹\s\u00a0']/g, "");
  if (/^\(.*\)$/.test(s)) {
    sign = -sign;
    s = s.slice(1, -1);
  }
  if (s.endsWith("-")) {
    sign = -sign;
    s = s.slice(0, -1);
  } else if (s.startsWith("-") || s.startsWith("−")) {
    sign = -sign;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  const group = decimal === "." ? /,/g : /\./g;
  s = s.replace(group, "");
  if (decimal === ",") s = s.replace(",", ".");
  if (!/^\d+(\.\d{1,15})?$|^\.\d{1,15}$/.test(s)) return null;
  return sign * Math.round(Number(s) * 100);
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  janv: 1,
  fev: 2,
  févr: 2,
  mars: 3,
  avr: 4,
  mai: 5,
  juin: 6,
  juil: 7,
  aout: 8,
  août: 8,
  déc: 12,
  mär: 3,
  mrz: 3,
  okt: 10,
  dez: 12,
  ene: 1,
  abr: 4,
  ago: 8,
  dic: 12,
  gen: 1,
  mag: 5,
  giu: 6,
  lug: 7,
  set: 9,
  ott: 10,
};

export type DateOrder = "dmy" | "mdy" | "ymd";

function fullYear(y: number): number {
  return y < 100 ? (y < 70 ? 2000 + y : 1900 + y) : y;
}
function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || y < 1900 || y > 2100) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A date in any common form, read in the given order for all-number dates. */
export function parseDate(raw: string, order: DateOrder = "dmy"): string | null {
  const s = raw
    .trim()
    .replace(/[T ]\d{1,2}:\d{2}.*$/, "")
    .trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[-/. ]([A-Za-zÀ-ÿ]{3,5})\.?[-/. ,]+(\d{2,4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2]!.toLowerCase()];
    return mon ? iso(fullYear(+m[3]!), mon, +m[1]!) : null;
  }
  m = /^([A-Za-zÀ-ÿ]{3,5})\.?[-/. ](\d{1,2}),?[-/. ](\d{2,4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[1]!.toLowerCase()];
    return mon ? iso(fullYear(+m[3]!), mon, +m[2]!) : null;
  }
  m = /^(\d{1,2})[-/.'](\d{1,2})[-/.'](\d{2,4})$/.exec(s);
  if (m) {
    const a = +m[1]!;
    const b = +m[2]!;
    const y = fullYear(+m[3]!);
    return order === "mdy" ? iso(y, a, b) : iso(y, b, a);
  }
  return null;
}

/** The orders that read every date. Both dmy and mdy means the person chooses. */
export function dateOrders(values: string[]): DateOrder[] {
  const used = values.filter((v) => v.trim());
  if (!used.length) return [];
  const ok = (o: DateOrder) => used.every((v) => parseDate(v, o) !== null);
  const d = ok("dmy");
  const m = ok("mdy");
  if (d && m)
    return used.every((v) => parseDate(v, "dmy") === parseDate(v, "mdy"))
      ? ["dmy"]
      : ["dmy", "mdy"];
  return d ? ["dmy"] : m ? ["mdy"] : [];
}

// ---------- the table: header, footer, columns ----------

export type Field =
  | "date"
  | "value_date"
  | "description"
  | "payee"
  | "amount"
  | "out"
  | "in"
  | "balance"
  | "reference"
  | "currency"
  | "category"
  | "subcategory"
  | "account"
  | "transfer_account"
  | "tags"
  | "note"
  | "type";

export type Mapping = Partial<Record<Field, number>> & {
  /** "negative_out": -12 is money out (most banks). "positive_out": 12 is money out (some cards). */
  sign?: "negative_out" | "positive_out";
  decimal?: DecimalMark;
  order?: DateOrder;
};

const NAMES: [Field, RegExp][] = [
  ["value_date", /^(value ?date|valuta|wertstellung|date de valeur|fecha valor)$/],
  [
    "date",
    /^(date|transaction date|trans(action)?\.? ?date|posting date|posted( date)?|booking date|buchungstag|datum|fecha|data|date opération|completed date|started date|txn date|date of transaction)$/,
  ],
  [
    "out",
    /^(money out|paid out|debit( amount)?|debits|withdrawals?|out|outflow|amount out|spent|soll|débit|cargo|uscite)$/,
  ],
  [
    "in",
    /^(money in|paid in|credit( amount)?|credits|deposits?|in|inflow|amount in|received|haben|crédit|abono|entrate)$/,
  ],
  [
    "amount",
    /^(amount|value|transaction amount|amount \(\w+\)|betrag|montant|importe|importo|sum|net amount|amount gbp|amount eur|amount usd)$/,
  ],
  ["balance", /^(balance|running balance|saldo|solde|account balance|balance \(\w+\))$/],
  [
    "payee",
    /^(payee|payee ?\/ ?payer|merchant|counterparty|name|beneficiary|payee name|merchant name|empfänger|bénéficiaire)$/,
  ],
  [
    "description",
    /^(description|details|transaction description|narrative|memo|reference text|particulars|transaction details|verwendungszweck|libellé|concepto|descrizione|text)$/,
  ],
  [
    "reference",
    /^(reference|ref|ref\.|transaction id|id|cheque( number)?|check( number)?|fitid|transaction reference|referenz)$/,
  ],
  ["currency", /^(currency|ccy|währung|devise|moneda)$/],
  ["category", /^(category|categories|category name|main category|kategorie|catégorie|categoría)$/],
  ["subcategory", /^(sub[- ]?category|sub[- ]?categories|sub[- ]?category name|unterkategorie)$/],
  ["transfer_account", /^(transfer account|to account|transfer to)$/],
  ["account", /^(account|accounts|account name|from account|wallet)$/],
  ["tags", /^(tags?|labels?|hashtags?)$/],
  ["note", /^(notes?|comments?)$/],
  ["type", /^(type|transaction type|direction|debit\/credit|cr\/dr|dr\/cr)$/],
];

export function normHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/^\(\d+\)\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/[:*]$/, "")
    .trim();
}

/** Guesses which column is which from the header names. */
export function guessMapping(header: string[]): Mapping {
  const map: Mapping = {};
  header.forEach((raw, i) => {
    const h = normHeader(raw);
    for (const [field, re] of NAMES)
      if (map[field] === undefined && re.test(h)) {
        map[field] = i;
        break;
      }
  });
  if (map.description === undefined && map.payee !== undefined) {
    map.description = map.payee;
    delete map.payee;
  }
  if (map.out !== undefined && map.in !== undefined) delete map.amount;
  return map;
}

const looksDate = (v: string) => parseDate(v, "dmy") !== null || parseDate(v, "mdy") !== null;
const looksAmount = (v: string) => parseAmount(v) !== null || parseAmount(v, ",") !== null;

/** The header row: the first mostly-text row above rows holding dates and amounts. */
export function findHeader(rows: string[][]): number {
  const width = (r: string[]) => r.filter((f) => f !== "").length;
  for (let i = 0; i < Math.min(rows.length - 1, 40); i++) {
    const r = rows[i]!;
    if (width(r) < 2) continue;
    const texty = r.filter((f) => f && !looksAmount(f) && !looksDate(f)).length;
    if (texty < Math.max(2, width(r) * 0.6)) continue;
    const next = rows.slice(i + 1, i + 4);
    if (
      next.length &&
      next.every((n) => n.some(looksDate) && n.some((f) => looksAmount(f) && !looksDate(f)))
    )
      return i;
    if (Object.keys(guessMapping(r)).length >= 2) return i;
  }
  return -1;
}

export type StatementRow = {
  line: number;
  date: string | null;
  amount_minor: number | null; // signed: + money in, - money out
  description: string;
  payee: string;
  reference: string;
  balance_minor: number | null;
  currency: string;
  category: string;
  problems: string[];
  account?: string;
  transfer_account?: string;
  tags?: string[];
  note?: string;
};

export type Table = {
  header: string[];
  rows: string[][];
  first: number;
  separator: Separator;
  encoding: Encoding;
};

/** A CSV file's lines, as they are. */
export function parseCsv(bytes: Uint8Array): string[][] {
  const { text } = decodeBytes(bytes);
  return parseDelimited(text, sniffSeparator(text));
}

/** A CSV file as a table: header found, rows above it skipped, footer rows dropped later. */
export function readCsvTable(bytes: Uint8Array): Table {
  const { text, encoding } = decodeBytes(bytes);
  const separator = sniffSeparator(text);
  const all = parseDelimited(text, separator);
  const h = findHeader(all);
  const header = h >= 0 ? all[h]! : all[0]!.map((_, i) => `Column ${i + 1}`);
  return { header, rows: all.slice(h + 1), first: h + 2, separator, encoding };
}

/** Fills in the decimal mark and the date order(s) a mapping needs, from the data. */
export function completeMapping(
  table: Table,
  map: Mapping,
): { mapping: Mapping; orders: DateOrder[] } {
  const col = (i: number | undefined) => (i === undefined ? [] : table.rows.map((r) => r[i] ?? ""));
  const amounts = [...col(map.amount), ...col(map.out), ...col(map.in), ...col(map.balance)];
  const dates = col(map.date).filter(looksDate);
  const orders = dateOrders(dates);
  // A bank writes its one account on every line: that's no reason to ask which is which.
  if (map.account !== undefined && new Set(col(map.account).filter(Boolean)).size < 2) {
    map = { ...map };
    delete map.account;
  }
  return {
    mapping: {
      sign: "negative_out",
      decimal: detectDecimal(amounts),
      order: orders.includes("dmy") ? "dmy" : (orders[0] ?? "dmy"),
      ...map,
    },
    orders,
  };
}

/** The rows as entries, each with its problems; footer rows with no date are left out. */
export function statementRows(table: Table, map: Mapping): StatementRow[] {
  const out: StatementRow[] = [];
  const get = (r: string[], i: number | undefined) => (i === undefined ? "" : (r[i] ?? "").trim());
  // Trailing rows without a date ("Closing balance") are a footer.
  let end = table.rows.length;
  while (end > 0 && !looksDate(get(table.rows[end - 1]!, map.date))) end--;
  table.rows.slice(0, end).forEach((r, k) => {
    if (!r.some((f) => f !== "")) return;
    const problems: string[] = [];
    const date = parseDate(get(r, map.date), map.order);
    if (!date) problems.push("no date");
    let amount: number | null = null;
    if (map.amount !== undefined) {
      amount = parseAmount(get(r, map.amount), map.decimal);
      if (amount !== null && map.sign === "positive_out") amount = -amount;
      const t = get(r, map.type).toLowerCase();
      if (amount !== null && amount > 0 && /^(debit|dr|d|out|withdrawal|expense|payment)$/.test(t))
        amount = -amount;
      if (amount !== null && amount < 0 && /^(credit|cr|c|in|deposit|income)$/.test(t))
        amount = -amount;
    } else {
      const o = parseAmount(get(r, map.out), map.decimal);
      const i = parseAmount(get(r, map.in), map.decimal);
      if (o || i) amount = (i ? Math.abs(i) : 0) - (o ? Math.abs(o) : 0);
      else if (o === 0 || i === 0) amount = 0;
    }
    if (amount === null) problems.push("no amount");
    else if (amount === 0) problems.push("zero amount");
    const description = get(r, map.description);
    const top = get(r, map.category);
    const sub = get(r, map.subcategory);
    const row: StatementRow = {
      line: table.first + k,
      date,
      amount_minor: amount,
      description,
      payee: get(r, map.payee),
      reference: get(r, map.reference),
      balance_minor:
        map.balance === undefined ? null : parseAmount(get(r, map.balance), map.decimal),
      currency: get(r, map.currency).toUpperCase(),
      category: top && sub && top !== sub ? `${top} › ${sub}` : sub || top,
      problems,
    };
    if (map.account !== undefined) {
      row.account = get(r, map.account);
      if (!row.account) problems.push("no account");
    }
    const to = get(r, map.transfer_account);
    if (to && to !== row.account) row.transfer_account = to;
    if (map.tags !== undefined)
      row.tags = get(r, map.tags)
        .split(/[,;|]/)
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean);
    if (get(r, map.note)) row.note = get(r, map.note);
    out.push(row);
  });
  return out;
}

/** The header's pattern, to recognise the same bank's file next time. */
export function headerSignature(header: string[]): string {
  return header.map(normHeader).join("|");
}

/** One row's content, to spot it again in a later, overlapping statement. */
export function fingerprint(r: {
  date: string | null;
  amount_minor: number | null;
  description?: string;
  reference?: string;
  payee?: string;
}): string {
  const words = `${r.description ?? ""} ${r.payee ?? ""}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const base = `${r.date}|${r.amount_minor}|${r.reference ? `#${r.reference.trim().toLowerCase()}` : words}`;
  // FNV-1a, 52 bits, as hex: short, stable and the same on every device.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < base.length; i++) {
    const c = base.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + (h2 & 0xfffff).toString(16).padStart(5, "0");
}
