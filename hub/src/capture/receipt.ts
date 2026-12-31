// Reading a receipt from the words a photo's reader found: joining words into lines, then the
// shop, total, date, items and return days. Runs in the browser; a photo never leaves the phone
// unless it's kept. Every rule here comes from scoring real receipts, though the tests are invented.
import { editDistance, findNamed, nearlyNamed, norm, type Named } from "./money";

export interface ReceiptLine {
  text: string;
  x0?: number;
  y0?: number;
  x1?: number;
  y1?: number;
}

/** A word or run of words as the reader found it: its text and four corners, clockwise from top left. */
export interface ReceiptWord {
  text: string;
  corners: [number, number, number, number, number, number, number, number];
}

export interface ReceiptItem {
  name: string;
  price_minor: number; // below zero for money off
  line: number;
}

export interface ReadReceipt {
  shop: string | null;
  shop_line: number | null;
  total_minor: number | null;
  total_line: number | null;
  /** False when no line said "total" or how it was paid, so the amount is a guess. */
  total_sure: boolean;
  /** The money went back to the buyer. */
  refund: boolean;
  date: string | null;
  date_line: number | null;
  items: ReceiptItem[];
  /** The items (less money off) add up to the total; null when there are none. */
  items_match: boolean | null;
  return_days: number | null;
}

// ---------- words into lines ----------

/**
 * Joins words into lines the way a person would on a tilted or curled receipt: each word knows how
 * its own print slopes, so a price at the far right is followed back along the slope to its label.
 */
export function receiptLines(words: ReceiptWord[]): ReceiptLine[] {
  return wordRows(words).map((line) => ({
    text: line.map((b) => b.text).join(" "),
    x0: Math.min(...line.map((b) => b.x0)),
    y0: Math.min(...line.map((b) => b.y0)),
    x1: Math.max(...line.map((b) => b.x1)),
    y1: Math.max(...line.map((b) => b.y1)),
  }));
}

/** A piece of print and where it sits. */
export interface PrintBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The same lines as the separate pieces of print on them, left to right: a table's cells. */
export function wordRows(words: ReceiptWord[]): PrintBox[][] {
  const boxes = words
    .filter((w) => w.text.trim())
    .map((w) => {
      const [ax, ay, bx, by, cx, cy, dx, dy] = w.corners;
      const wide = Math.max(1, (Math.hypot(bx - ax, by - ay) + Math.hypot(cx - dx, cy - dy)) / 2);
      const high = Math.max(1, (Math.hypot(dx - ax, dy - ay) + Math.hypot(cx - bx, cy - by)) / 2);
      const run = bx - ax + cx - dx;
      return {
        text: w.text.trim(),
        x: (ax + bx + cx + dx) / 4,
        y: (ay + by + cy + dy) / 4,
        x0: Math.min(ax, bx, cx, dx),
        x1: Math.max(ax, bx, cx, dx),
        y0: Math.min(ay, by, cy, dy),
        y1: Math.max(ay, by, cy, dy),
        wide,
        high,
        slope: run > 0 && wide > high * 2 ? (by - ay + cy - dy) / run : null,
      };
    });
  if (!boxes.length) return [];
  const heights = boxes.map((b) => b.high).sort((a, b) => a - b);
  const usual = heights[heights.length >> 1]!;
  // The slope of the print around a word: its neighbours' slopes, wide ones and near ones most.
  const slopeAt = (b: (typeof boxes)[number]) => {
    let sum = 0;
    let all = 0;
    for (const o of boxes) {
      if (o.slope === null || Math.abs(o.slope) > 0.6) continue;
      const w = o.wide * Math.exp(-(((o.y - b.y) / (usual * 4)) ** 2));
      sum += o.slope * w;
      all += w;
    }
    return all > 1e-6 ? sum / all : 0;
  };
  const placed = boxes.map((b) => ({ ...b, tilt: slopeAt(b) })).sort((a, b) => a.x0 - b.x0);
  type Box = (typeof placed)[number];
  const lines: Box[][] = [];
  for (const b of placed) {
    let best: Box[] | null = null;
    let off = Infinity;
    for (const line of lines) {
      const end = line[line.length - 1]!;
      if (b.x0 < end.x1 - 0.35 * Math.min(b.x1 - b.x0, end.x1 - end.x0)) continue; // side by side only
      const expected = end.y + ((end.tilt + b.tilt) / 2) * (b.x - end.x);
      const d = Math.abs(b.y - expected) / Math.min(Math.max(b.high, end.high), usual * 1.6);
      if (d < 0.55 && d < off) {
        best = line;
        off = d;
      }
    }
    if (best) best.push(b);
    else lines.push([b]);
  }
  const left = Math.min(...boxes.map((b) => b.x0));
  return lines
    .map((line) => ({ line, at: line[0]!.y - line[0]!.tilt * (line[0]!.x - left) }))
    .sort((a, b) => a.at - b.at)
    .map(({ line }) => line.map(({ text, x0, y0, x1, y1 }) => ({ text, x0, y0, x1, y1 })));
}

// ---------- misread letters ----------

/** Digits readers give for letters on faint print: "7OTAL", "T0TAL", "101AL". */
const LOOKS: Record<string, string> = { "0": "o", "1": "tli", "7": "t", "5": "s", "4": "a", "8": "b", "6": "gb" }; // prettier-ignore

/** Whether a printed word is `word`, allowing look-alike digits and a letter or two wrong. */
function isWord(printed: string, word: string): boolean {
  if (printed === word) return true;
  if (word.length < 5 || !/[a-z]/.test(printed)) return false;
  let p = printed;
  if (p.length === word.length)
    p = [...p].map((c, i) => (LOOKS[c]?.includes(word[i]!) ? word[i]! : c)).join("");
  return editDistance(p, word) <= (word.length >= 8 ? 2 : 1);
}

const wordsOf = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ");
const says = (words: string[], ...any: string[]) =>
  words.some((w, i) => any.some((a) => isWord(w, a) || isWord(w + (words[i + 1] ?? ""), a)));

/** Fixes what readers do to amounts: "£O.00", "£ 45.60", "3 . 50", "1,99". */
function tidy(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .replace(/(?<![a-z])[a-z](?: [a-z]){3,}(?![a-z])/gi, (m) => m.replace(/ /g, "")) // "T o t a l"
    .replace(/(?<=[\d£.,])[oO](?=[\d.,]|\b)/g, "0")
    .replace(/(£|\$|€|GBP)\s+(?=\d)/gi, "$1")
    .replace(/(\d) ?([.,]) ?(\d{2})(?!\d)/g, "$1$2$3")
    .trim();
}

// ---------- amounts ----------

/** Every amount on a line, wherever it is: "£7.35", "GBP15.30", "3,50", "-0.50", "£-1.99". */
const MONEY_ANY =
  /(?<![\d.,])(-?)(?:£|GBP|\$|€)?(-?)(\d{1,6})[.,](\d{2})(-?)(?![\d%]|[.,]\d|\s?\/?(?:kg|l|ltr|g|ml)\b)/gi;
const amountsOf = (text: string): number[] =>
  [...text.matchAll(MONEY_ANY)]
    .filter((m) => !/@\s?$/.test(text.slice(0, m.index)))
    .map((m) => (m[1] || m[2] ? -1 : 1) * (Number(m[3]) * 100 + Number(m[4])));

/** Amounts whose point didn't print or wasn't read: "£6 35", "£635". Only trusted as a last resort. */
const pointless = (text: string): number[] =>
  [...text.matchAll(/£(\d{1,3}) ?(\d{2})(?![\d.,])/g)].map(
    (m) => Number(m[1]) * 100 + Number(m[2]),
  );

const PRICE_END = /(-?)(?:£|GBP|\$|€)?(-?)(\d{1,6})[.,](\d{2})(-?)\s*[A-Z*<]{0,2}\s*$/i;
function priceOf(text: string): number | null {
  const m = PRICE_END.exec(text.trim());
  if (m) return (m[1] || m[2] || m[5] ? -1 : 1) * (Number(m[3]) * 100 + Number(m[4]));
  // Some readers put a right-hand column first: "£3.50 £3.50A 1 CALPOL".
  const lead = /^(-?)[£$€]?(\d{1,6})[.,](\d{2})(?![\d%])/.exec(text.trim());
  return lead ? (lead[1] ? -1 : 1) * (Number(lead[2]) * 100 + Number(lead[3])) : null;
}

// ---------- dates ----------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function iso(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The latest year that doesn't put the day after `today`. */
function recentYear(mo: number, d: number, today: string): number {
  const y = Number(today.slice(0, 4));
  return (iso(y, mo, d) ?? "") > today ? y - 1 : y;
}

function dateOf(raw: string, today?: string): string | null {
  // Times go first: they may touch the date ("02/04/202612:05", "11:42:3508FEB2026").
  const text = raw.replace(/(?:\d{2}|(?<!\d)\d):\d{2}(?::\d{2})?/g, " ");
  const year = (y: string, mo: number, d: number): number | null => {
    if (/^20\d\d$/.test(y)) return Number(y);
    if (/^\d\d$/.test(y)) return Number(`20${y}`);
    return today && mo >= 1 && mo <= 12 ? recentYear(mo, d, today) : null; // "202e"
  };
  let m = /(?<!\d)(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  const Y = "(20\\d{2}|202[a-z]|\\d{2})(?![\\da-z])";
  m =
    new RegExp(`(?<![\\d.,])(\\d{1,2})[-/](\\d{1,2})[-/]${Y}`, "i").exec(text) ??
    new RegExp(`(?<![\\d.,])(\\d{1,2})[-/. ](\\d{2})[-/. ]${Y}`, "i").exec(text);
  if (m) {
    const [d, mo] = [Number(m[1]), Number(m[2])]; // UK order: day first
    const y = year(m[3]!, mo, d);
    const day = y && iso(y, mo, d);
    if (day) return day; // else it may be a time ("15.21.47"), with the date further on
  }
  m = new RegExp(
    `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s.-]*(${MONTHS.join("|")})[a-z]*\\.?[\\s.,-]*${Y}`,
    "i",
  ).exec(text);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[2]!.toLowerCase().slice(0, 3)) + 1;
  const y = year(m[3]!, mo, Number(m[1]));
  return y ? iso(y, mo, Number(m[1])) : null;
}

/** Words round a date that isn't the day of the shop. */
const OTHER_DATE = /refund|exchange|until|expir|valid|start date|last date|best before|offer/i;

// ---------- the shop ----------

/** Well-known shops, for a first visit: what's printed (or on their web address), and their name. */
const KNOWN: [RegExp, string][] = [
  [/marks ?(and|&) ?spencer|^m&s$/i, "M&S"],
  [/sainsbur/i, "Sainsbury's"],
  [/smyths/i, "Smyths"],
  [/tesco/i, "Tesco"],
  [/\basda\b/i, "Asda"],
  [/morrisons/i, "Morrisons"],
  [/waitrose/i, "Waitrose"],
  [/\bald[il]\b(?=.*stores)|^aldi\b/i, "Aldi"],
  [/\blidl\b/i, "Lidl"],
  [/iceland(?= foods|\.co)/i, "Iceland"],
  [/co-?op(erative)? (food|group)/i, "Co-op"],
  [/costco/i, "Costco"],
  [/mc ?donald'?s/i, "McDonald's"],
  [/pizza ?express/i, "PizzaExpress"],
  [/\bikea\b/i, "IKEA"],
  [/boots uk|boots\.com/i, "Boots"],
  [/superdrug/i, "Superdrug"],
  [/\bprimark\b/i, "Primark"],
  [/flying tiger/i, "Flying Tiger"],
  [/the works stores/i, "The Works"],
  [/john lewis/i, "John Lewis"],
  [/\bargos\b/i, "Argos"],
  [/screwfix/i, "Screwfix"],
  [/b ?& ?q\b/i, "B&Q"],
  [/wickes/i, "Wickes"],
  [/homebase/i, "Homebase"],
  [/halfords/i, "Halfords"],
  [/\bgreggs\b/i, "Greggs"],
  [/\bnando'?s\b/i, "Nando's"],
  [/starbucks/i, "Starbucks"],
  [/costa coffee|costa\.co/i, "Costa Coffee"],
  [/pret a manger/i, "Pret A Manger"],
  [/decathlon/i, "Decathlon"],
  [/sports ?direct/i, "Sports Direct"],
  [/tk ?maxx/i, "TK Maxx"],
  [/wh ?smith/i, "WHSmith"],
  [/waterstones/i, "Waterstones"],
  [/poundland/i, "Poundland"],
  [/\bb ?& ?m\b(?= (stores|retail|bargains))/i, "B&M"],
  [/^next$|next\.co\.uk/i, "Next"],
];

/** Lines near the top that never name the shop. */
const NOT_SHOP =
  /^(\W*(tel|phone|www|http|vat|tax|invoice|receipt|sale|customer|cardholder|copy|duplicate|table|staff|date|reprint|supermarket|item|qty|description|good food|growing since|est\b))|chance to win|your next|tell us|thank you|\b[a-z]{1,2}\d{1,2}[a-z]? ?\d[a-z]{2}\b|\b(road|street|avenue|lane|parade|centre)\b/i;

function readShop(texts: string[], shops: Named[]): { shop: string | null; line: number | null } {
  const top = texts.slice(0, 8);
  // A one-word name must be printed as a name, so "your next visit" isn't the shop Next.
  const asName = (t: string, id: string | null) => {
    if (!id) return null;
    const s = shops.find((x) => x.id === id)!;
    const single = [s.name, ...(s.aliases ?? [])].filter((n) => !/\s/.test(n.trim()));
    const lower = single.some((n) => {
      const word = n.toLowerCase();
      return (
        /^[a-z]+$/.test(word) &&
        new RegExp(`\\b${word}\\b`).test(t) &&
        !new RegExp(`\\b(${word.toUpperCase()}|${word[0]!.toUpperCase()}${word.slice(1)})\\b`).test(
          t,
        )
      );
    });
    return lower && t.trim().length > s.name.length + 4 ? null : id;
  };
  const exact = (t: string) => asName(t, findNamed(norm(t), shops));
  const near = (t: string) => asName(t, nearlyNamed(t, shops));
  const known = (list: string[], find: (t: string) => string | null) => {
    const i = list.findIndex((t) => find(t));
    return i < 0 ? null : { shop: shops.find((s) => s.id === find(list[i]!)!)!.name, line: i };
  };
  const chain = (list: string[]) => {
    for (const [i, t] of list.entries())
      for (const [re, name] of KNOWN) if (re.test(t)) return { shop: name, line: i };
    return null;
  };
  const guess = () => {
    const i = top.findIndex(
      (t) =>
        (t.match(/[a-z]/gi)?.length ?? 0) >= 4 &&
        (t.match(/[a-z]/gi)?.length ?? 0) > t.replace(/\s/g, "").length * 0.7 &&
        !amountsOf(t).length &&
        !dateOf(t) &&
        !NOT_SHOP.test(texts[0] === t ? t.replace(/\b(road|street|centre)$/i, "") : t),
    );
    return i < 0 ? null : { shop: texts[i]!, line: i };
  };
  return (
    (shops.length ? (known(top, exact) ?? known(top, near) ?? known(texts, exact)) : null) ??
    chain(top) ??
    chain(texts) ??
    guess() ?? { shop: null, line: null }
  );
}

// ---------- a photo picked later ----------

/**
 * The day a photo was taken, from the details the camera wrote in it (EXIF, in JPEG and HEIC), or
 * null. The camera's own clock is used, so it's the day where the photo was taken.
 */
export function photoTaken(file: ArrayBuffer): string | null {
  const b = new Uint8Array(file);
  const v = new DataView(file);
  const last = Math.min(b.length, 1024 * 1024) - 14;
  for (let i = 0; i < last; i++) {
    // "Exif", two zeros, then the byte order: II or MM.
    if (b[i] !== 0x45 || b[i + 1] !== 0x78 || b[i + 2] !== 0x69 || b[i + 3] !== 0x66) continue;
    const at = i + 6;
    const order = v.getUint16(at);
    if (order !== 0x4949 && order !== 0x4d4d) continue;
    const little = order === 0x4949;
    const u16 = (o: number) => v.getUint16(at + o, little);
    const u32 = (o: number) => v.getUint32(at + o, little);
    const tag = (dir: number, id: number): number | null => {
      for (let n = u16(dir), k = 0; k < n; k++)
        if (u16(dir + 2 + k * 12) === id) return u32(dir + 2 + k * 12 + 8);
      return null;
    };
    try {
      const main = u32(4);
      const sub = tag(main, 0x8769);
      // Taken, then digitised, then last changed.
      const where = (sub && (tag(sub, 0x9003) ?? tag(sub, 0x9004))) || tag(main, 0x0132);
      if (!where) return null;
      const text = String.fromCharCode(...b.subarray(at + where, at + where + 10));
      const day = text.replace(/:/g, "-");
      const ok = /^\d{4}-\d\d-\d\d$/.test(day) && !Number.isNaN(Date.parse(day));
      return ok && new Date(day).toISOString().startsWith(day) && day > "2000" ? day : null;
    } catch {
      return null; // cut short or not really EXIF
    }
  }
  return null;
}

export interface EntryLike {
  type: string;
  date: string;
  amount_minor: number;
  payee_id: string | null;
}

/**
 * An entry that looks like the same receipt: same day, amount and kind, and the same shop. A shop
 * missing on either side could be anyone's, so that counts too.
 */
export function sameReceipt<E extends EntryLike>(entries: E[], r: EntryLike): E | null {
  const like = entries.filter(
    (e) =>
      e.type === r.type &&
      e.date === r.date &&
      Math.abs(e.amount_minor) === Math.abs(r.amount_minor),
  );
  return (
    like.find((e) => e.payee_id && e.payee_id === r.payee_id) ??
    like.find((e) => !e.payee_id || !r.payee_id) ??
    null
  );
}

// ---------- the whole receipt ----------

/** What a shop taught us: its total line's wording, and its date line's, kept as "total\ndate". */
export function hintParts(hint: string | null | undefined): { total: string; date: string } {
  const [total = "", date = ""] = (hint ?? "").toLowerCase().split("\n");
  return { total: total.trim(), date: date.trim() };
}

/**
 * After someone corrects the date: the wording printed before that date ("transaction date"), to
 * look for on this shop's next receipt. Null when the date isn't printed with any.
 */
export function dateWording(lines: ReceiptLine[], date: string, today: string): string | null {
  for (const l of lines) {
    const t = tidy(l.text);
    if (dateOf(t, today) !== date) continue;
    const label = /^[^\d]*[a-z]{3,}[^\d]*/i
      .exec(t)?.[0]
      .replace(/[^a-z]+$/i, "")
      .trim();
    if (label && !MONTHS.some((m) => label.toLowerCase().endsWith(m))) return label.slice(0, 40);
  }
  return null;
}

/**
 * Reads a receipt's lines. A remembered `hint` for the shop wins ("BALANCE DUE"). `today` lets a
 * date with a smudged or impossible year be put right.
 */
export function parseReceipt(
  lines: ReceiptLine[],
  opts: { shops?: Named[]; hint?: string | null; today?: string } = {},
): ReadReceipt {
  const texts = lines.map((l) => tidy(l.text));
  const words = texts.map(wordsOf);
  const hint = hintParts(opts.hint);
  const { shop, line: shop_line } = readShop(texts, opts.shops ?? []);

  // ---- which lines are what ----
  const kind = words.map((w, i): "total" | "sub" | "paid" | "no" | null => {
    const t = texts[i]!;
    const total = says(w, "total", "nettotal", "grandtotal", "balancedue", "amountdue", "topay", "balancetopay", "feepaid", "parkingfee", "totaldue"); // prettier-ignore
    const sub = says(w, "subtotal") || (total && w.includes("sub"));
    if (sub) return "sub";
    if (
      says(w, "change", "points", "saving", "savings", "discount", "promotions", "previous", "gift") || // prettier-ignore
      /points|\b(qty|quantity|excl|ex\.?vat|net of|refund card|new balance|no\.? of items)\b/i.test(
        t,
      ) ||
      (/\b(vat|tax)\b/i.test(t) && !/incl?[^a-z]*(vat|tax)/i.test(t))
    )
      return "no";
    if (total || /\bbalance\b/i.test(t)) return "total";
    if (says(w, "card", "cards", "visa", "mastercard", "amex", "american", "contactless", "amount", "paid", "tendered", "payment", "debit", "debited", "credit", "sale", "approved")) return "paid"; // prettier-ignore
    return null;
  });

  // ---- items: priced lines above the first total or subtotal ----
  const firstEnd = kind.findIndex(
    (k, i) =>
      (k === "total" || k === "sub") &&
      (amountsOf(texts[i]!).length > 0 ||
        (words[i]!.length <= 4 && !/\b(qty|price|item|amount\b(?! due))/i.test(texts[i]!))),
  );
  const end = firstEnd < 0 ? texts.length : firstEnd;
  const items: ReceiptItem[] = [];
  let nameAbove = "";
  for (let i = (shop_line !== null && shop_line < end ? shop_line : -1) + 1; i < end; i++) {
    const t = texts[i]!;
    let p = priceOf(t);
    if (p === null || dateOf(t) || (kind[i] === "paid" && !/\bsalted?\b/i.test(t))) {
      if (p === null && /[a-z]{3}/i.test(t) && !dateOf(t)) nameAbove = t;
      continue;
    }
    // "7.15 7.15 SAVING 5.30 NOW 9.00": money off what's just above.
    const now = /saving\D*([\d.,]+)\D*\bnow\b/i.exec(t);
    if (now) {
      const off = amountsOf(now[1]!)[0] ?? 0;
      let sum = 0;
      for (let k = items.length - 1; k >= 0 && items[k]!.line >= i - 6; k--) {
        sum += items[k]!.price_minor;
        if (sum === p + off) {
          items.push({ name: "Saving", price_minor: -off, line: i });
          break;
        }
      }
      continue;
    }
    if (p === 0 || (p > 0 && kind[i] === "no") || /original price/i.test(t)) continue;
    // Sold by weight or each: "@1.45/EA 1 1.45", where the 1 may run into the price ("11.45").
    const each = /(\d{1,4}[.,]\d{2}) ?\/ ?[a-z@]{1,3}\b/i.exec(t);
    if (each) {
      const got = (p / 100).toFixed(2);
      const units = [each[1]!, each[1]!.slice(1)].map((u) => u.replace(",", ".")); // "@" read as a digit
      const unit = units.find((u) => /^\d/.test(u) && (got === u || got === `1${u}`));
      if (unit) p = Math.round(Number(unit) * 100);
    }
    let name = t
      .replace(PRICE_END, "")
      .replace(/^-?[£$€]?\d{1,6}[.,]\d{2}(?![\d%])\s*/, "")
      .replace(/\S*\d[.,]\d{2} ?\/ ?[a-z@]{1,3}\b.*$/i, "")
      .replace(/\s+\d+\s*[x@]\s*$/i, "")
      .replace(/\s+[\d.]+$/, "")
      .trim();
    if ((name.match(/[a-z]/gi)?.length ?? 0) < 3) name = nameAbove;
    nameAbove = "";
    if (!/[a-z]{2}/i.test(name)) continue;
    items.push({ name, price_minor: p, line: i });
  }
  const itemSum = items.reduce((a, x) => a + x.price_minor, 0);
  const several = items.length > 1;

  // ---- the total: the amount the total and payment lines agree on ----
  const votes = new Map<number, { score: number; line: number; total: boolean }>();
  const vote = (a: number, score: number, line: number, total: boolean) => {
    const v = votes.get(a) ?? { score: 0, line, total };
    v.score += score;
    if (total && !v.total) {
      v.line = line;
      v.total = true;
    }
    votes.set(a, v);
  };
  const cast = (amounts: (t: string) => number[]) => {
    for (const [i, t] of texts.entries()) {
      const k = kind[i];
      const taught = hint.total !== "" && t.toLowerCase().includes(hint.total);
      if (!taught && k !== "total" && k !== "paid") continue;
      const found = new Set(amounts(t).map(Math.abs));
      for (const a of found)
        if (a > 0) vote(a, taught ? 20 : k === "total" ? 2 : 1, i, k === "total" || taught);
      // The label alone on its line, with the amount just below it.
      if (!found.size && k === "total") {
        const below = texts[i + 1] ?? "";
        const near = /[a-z]{3}/i.test(below) ? [] : amounts(below);
        if (near.length === 1 && near[0]! > 0) vote(near[0]!, 1, i + 1, true);
      }
    }
  };
  cast(amountsOf);
  if (!votes.size) cast(pointless);
  const sure = votes.size > 0;
  // A subtotal, or what the items come to, backs an amount up but doesn't win alone.
  for (const [i, t] of texts.entries())
    if (kind[i] === "sub") for (const a of amountsOf(t)) if (a > 0) vote(a, 0.6, i, false);
  if (several && itemSum > 0 && votes.has(itemSum)) votes.get(itemSum)!.score += 1.5;
  // "£4.75" read once as "84.75": a £ taken for a digit. The shorter one is right if both are there.
  const withPound = new Set(
    texts.flatMap((t) =>
      [...t.matchAll(/(?:£|GBP)(\d+)[.,](\d{2})/gi)].map((m) => Number(m[1]! + m[2])),
    ),
  );
  for (const [a, v] of votes) {
    const cut = Number(String(a).slice(1));
    if (String(a).length >= 4 && votes.has(cut) && withPound.has(cut) && !withPound.has(a)) {
      votes.get(cut)!.score += v.score;
      v.score = 0;
    }
  }
  if (!votes.size)
    // Nothing says total: the amount printed with a £ most often, then the largest.
    for (const [i, t] of texts.entries())
      if (kind[i] !== "no" && !/@|\/|\bwin\b|worth/i.test(t))
        for (const m of t.matchAll(/£(\d{1,5})[.,](\d{2})(?!\d)/g))
          if (Number(m[1]) + Number(m[2])) vote(Number(m[1]) * 100 + Number(m[2]), 1, i, false);
  let best: [number, { score: number; line: number }] | null = null;
  for (const e of votes)
    if (!best || e[1].score > best[1].score || (e[1].score === best[1].score && e[0] > best[0]))
      best = e;

  // ---- the date ----
  const today = opts.today;
  const dates = new Map<string, { score: number; line: number }>();
  for (const [i, t] of texts.entries()) {
    let dt = dateOf(t, today);
    if (!dt) continue;
    let score = 1;
    const about = `${texts[i - 2] ?? ""} ${texts[i - 1] ?? ""}`;
    if (OTHER_DATE.test(t) || /last date|refund\/exchange/i.test(about)) score = 0;
    if (hint.date && t.toLowerCase().includes(hint.date)) score = 20;
    if (today && dt > today) {
      // Ahead of today: a misread year, or a day that isn't the purchase.
      const y = recentYear(Number(dt.slice(5, 7)), Number(dt.slice(8)), today);
      dt = `${y}${dt.slice(4)}`;
      score *= 0.3;
    }
    if (!score) continue;
    const d = dates.get(dt) ?? { score: 0, line: i };
    d.score += score;
    dates.set(dt, d);
  }
  let date: string | null = null;
  for (const [dt, d] of dates) {
    const now = date ? dates.get(date)! : null;
    // The same day in two years is a misread year: the later one is far likelier.
    if (!now || d.score > now.score || (d.score === now.score && today !== undefined && dt > date!))
      date = dt;
  }

  // ---- returns and refunds ----
  let return_days: number | null = null;
  for (const t of texts) {
    const r =
      /\b(\d{1,3})\s*days?\b[^.]*\b(return|refund|exchange)/i.exec(t) ??
      /\b(return|refund|exchange)[^.]*?\b(\d{1,3})\s*days?\b/i.exec(t);
    if (r && return_days === null) return_days = Number(/^\d+$/.test(r[1]!) ? r[1] : r[2]);
  }
  const total_minor = best?.[0] ?? null;
  const refund = texts.some((t) => /\b(total refund|refund total|credit my account)\b/i.test(t));
  const kept = settle(
    refund
      ? items.map((i) => ({ ...i, price_minor: Math.abs(i.price_minor) }))
      : items.filter((i) => best === null || i.line !== best[1].line),
    total_minor,
  );
  return {
    shop,
    shop_line,
    total_minor,
    total_line: best?.[1].line ?? null,
    total_sure: sure,
    refund,
    date,
    date_line: date ? dates.get(date)!.line : null,
    items: kept,
    items_match:
      kept.length && total_minor !== null
        ? kept.reduce((a, x) => a + x.price_minor, 0) === total_minor
        : null,
    return_days,
  };
}

const sumOf = (items: ReceiptItem[]) => items.reduce((a, x) => a + x.price_minor, 0);

/**
 * Items that don't quite add up, put right only where that makes them match the total exactly: a
 * total or payment line taken for an item goes, and a "£" or quantity read as a digit is dropped
 * from one price ("83.15" was "£3.15").
 */
function settle(items: ReceiptItem[], total: number | null): ReceiptItem[] {
  if (total === null || !items.length || sumOf(items) === total) return items;
  for (let n = items.length - 1; n > 0; n--)
    if (sumOf(items.slice(0, n)) === total && Math.abs(items[n]!.price_minor) >= total * 0.95)
      return items.slice(0, n);
  const over = sumOf(items) - total;
  for (const [i, x] of items.entries()) {
    const digits = String(Math.abs(x.price_minor));
    if (digits.length < 3) continue;
    const less = Number(digits.slice(1)) * Math.sign(x.price_minor);
    if (less && x.price_minor - less === over)
      return items.map((y, k) => (k === i ? { ...y, price_minor: less } : y));
  }
  return items;
}
