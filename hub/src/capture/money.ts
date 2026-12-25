// Money on the device (M12): the quick-add keypad's calculator, reading a spoken entry, and
// reading a receipt from the words a photo's OCR found. All of it runs in the browser; the
// hub never hears audio or sees a photo it isn't sent to keep.

import type { ReadReceipt, ReceiptLine } from "./receipt";

// ---------- the keypad calculator ----------

/**
 * Works out what's typed on the keypad: numbers with + − × ÷ (and * / x), × and ÷ first.
 * Returns minor units (pence), or null if it isn't a sum yet.
 */
export function calcMinor(expr: string): number | null {
  const t = expr
    .replace(/[×xX*]/g, "*")
    .replace(/[÷/]/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/[,£$€\s]/g, "");
  if (!t || !/^[\d.+\-*/]+$/.test(t)) return null;
  const tokens = t.match(/\d+(?:\.\d*)?|\.\d+|[+\-*/]/g);
  if (!tokens || tokens.join("") !== t) return null;
  // Numbers and operators must alternate, starting and ending with a number.
  const nums: number[] = [];
  const ops: string[] = [];
  let expectNum = true;
  for (const tok of tokens) {
    if (expectNum) {
      if (/[+\-*/]/.test(tok)) return null;
      nums.push(Number(tok));
    } else ops.push(tok);
    expectNum = !expectNum;
  }
  if (expectNum) return null;
  // × and ÷ first.
  const n2 = [nums[0]!];
  const o2: string[] = [];
  ops.forEach((op, i) => {
    const b = nums[i + 1]!;
    if (op === "*") n2[n2.length - 1]! *= b;
    else if (op === "/") {
      n2[n2.length - 1] = b === 0 ? NaN : n2[n2.length - 1]! / b;
    } else {
      o2.push(op);
      n2.push(b);
    }
  });
  let total = n2[0]!;
  o2.forEach((op, i) => (total = op === "+" ? total + n2[i + 1]! : total - n2[i + 1]!));
  if (!Number.isFinite(total)) return null;
  return Math.round(total * 100);
}

// ---------- reading a spoken entry ----------

const SMALL: Record<string, number> = {
  zero: 0, oh: 0, one: 1, a: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}; // prettier-ignore
const SCALE: Record<string, number> = { hundred: 100, thousand: 1000 };
const MAJOR = /^(pounds?|quid|dollars?|bucks|euros?|rupees?)$/;
const MINOR = /^(pence|p|pees?|cents?)$/;

interface Heard {
  minor: number;
  start: number; // word index
  end: number;
  money: boolean; // said with a currency word or symbol
}

/** Turns runs of number words into numbers: "twelve pounds fifty" → 12.50. */
function amountsIn(words: string[]): Heard[] {
  const out: Heard[] = [];
  let i = 0;
  const wordNumber = (from: number): { value: number; next: number } | null => {
    let total = 0;
    let current = 0;
    let j = from;
    let any = false;
    while (j < words.length) {
      const w = words[j]!;
      const fits =
        current % 100 === 0 || (current % 100 >= 20 && current % 10 === 0 && SMALL[w]! < 10);
      if (w in SMALL && !(w === "a" && !(words[j + 1]! in SCALE)) && (!any || fits)) {
        current += SMALL[w]!;
        any = true;
      } else if (w in SCALE && any) {
        current = (current || 1) * SCALE[w]!;
        if (w === "thousand") {
          total += current;
          current = 0;
        }
      } else if (w === "and" && any && words[j + 1]! in SMALL) {
        // "a hundred and five"
      } else break;
      j++;
    }
    return any ? { value: total + current, next: j } : null;
  };
  while (i < words.length) {
    const w = words[i]!;
    const digits = /^[£$€]?(\d+(?:[.,]\d{1,2})?)(p)?$/.exec(w);
    let value: number | null = null;
    let next = i + 1;
    let money = /^[£$€]/.test(w);
    let isMinor = false;
    if (digits) {
      value = Number(digits[1]!.replace(",", "."));
      if (digits[2]) isMinor = true;
    } else {
      const wn = wordNumber(i);
      if (wn) {
        value = wn.value;
        next = wn.next;
      }
    }
    if (value === null) {
      i++;
      continue;
    }
    let minor = isMinor ? Math.round(value) : Math.round(value * 100);
    const unit = words[next];
    if (unit && MAJOR.test(unit)) {
      money = true;
      next++;
      // "twelve pounds fifty" / "12 pounds 50 (pence)"
      const after = words[next];
      if (after && /^\d{1,2}$/.test(after)) {
        minor += Number(after);
        next++;
      } else if (after) {
        const wn = wordNumber(next);
        if (wn && wn.value < 100) {
          minor += wn.value;
          next = wn.next;
        }
      }
      if (words[next] && MINOR.test(words[next]!)) next++;
    } else if (unit && MINOR.test(unit)) {
      money = true;
      minor = Math.round(value);
      next++;
    } else if (!digits) {
      // "twelve fifty" means 12.50
      const wn = wordNumber(next);
      if (wn && wn.value < 100 && value < 1000 && next < words.length) {
        minor = value * 100 + wn.value;
        next = wn.next;
      }
    }
    out.push({ minor, start: i, end: next, money });
    i = next;
  }
  return out;
}

export interface Named {
  id: string;
  name: string;
  aliases?: string[];
}

export interface SpeechContext {
  payees: Named[];
  categories: Named[];
  accounts: Named[];
  tags: Named[];
  words?: { heard: string; means: string }[]; // taught words
  today: string; // YYYY-MM-DD
}

export interface SpokenEntry {
  type: "expense" | "income" | "transfer";
  amount_minor: number | null;
  other_amounts: number[]; // "Use 12" offers
  payee_id: string | null;
  category_id: string | null;
  account_id: string | null;
  tag_ids: string[];
  date: string;
  heard: string;
}

export const norm = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9£$€.,\s-]/g, " ")
    .replace(/(\d),(\d{3})/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim()} `;

/** The best name in `list` said in `text` (longest wins; aliases count). */
export function findNamed(text: string, list: Named[]): string | null {
  let best: { id: string; len: number } | null = null;
  for (const item of list) {
    for (const n of [item.name, ...(item.aliases ?? [])]) {
      const k = norm(n).trim();
      if (k.length < 2) continue;
      if (text.includes(` ${k} `) && (!best || k.length > best.len))
        best = { id: item.id, len: k.length };
    }
  }
  return best?.id ?? null;
}

/** Letters apart: the fewest single-letter changes from `a` to `b`. */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * A known name read a little wrong: one of `list` within a letter (two for long names) of one to
 * three words of `text` run together. Names under 4 letters must be exact.
 */
export function nearlyNamed(text: string, list: Named[]): string | null {
  const words = norm(text)
    .trim()
    .replace(/[^a-z0-9 ]/g, "")
    .split(" ")
    .filter(Boolean);
  let best: { id: string; d: number } | null = null;
  for (const item of list)
    for (const n of [item.name, ...(item.aliases ?? [])]) {
      const k = norm(n).replace(/[^a-z0-9]/g, "");
      if (k.length < 4) continue;
      const allowed = k.length >= 8 ? 2 : 1;
      for (let i = 0; i < words.length; i++)
        for (let w = 1; w <= 3 && i + w <= words.length; w++) {
          const d = editDistance(words.slice(i, i + w).join(""), k);
          if (d <= allowed && (!best || d < best.d)) best = { id: item.id, d };
        }
    }
  return best?.id ?? null;
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Reads "Twelve pounds fifty at the bakery for groceries yesterday" into an entry. */
export function parseSpokenEntry(said: string, ctx: SpeechContext): SpokenEntry {
  let text = norm(said);
  for (const w of ctx.words ?? []) {
    const k = norm(w.heard).trim();
    if (k) text = text.split(` ${k} `).join(` ${norm(w.means).trim()} `);
  }
  const words = text.trim().split(" ");
  const amounts = amountsIn(words);
  const main = amounts.find((a) => a.money) ?? amounts[0];
  // Number words that are part of a date ("2 days ago") aren't amounts.
  let date = ctx.today;
  if (/ yesterday /.test(text)) date = addDays(ctx.today, -1);
  const ago = / (\d+|one|two|three|four|five|six|seven) days? ago /.exec(text);
  if (ago) {
    const n = /^\d+$/.test(ago[1]!) ? Number(ago[1]) : SMALL[ago[1]!]!;
    date = addDays(ctx.today, -n);
  }
  const wd = WEEKDAYS.findIndex((d) => text.includes(` on ${d} `) || text.includes(` last ${d} `));
  if (wd >= 0) {
    const todayWd = new Date(`${ctx.today}T12:00:00Z`).getUTCDay();
    date = addDays(ctx.today, -((todayWd - wd + 7) % 7 || 7));
  }
  const dateWords = new Set<number>();
  if (ago) {
    const idx = words.indexOf(ago[1]!);
    if (idx >= 0) dateWords.add(idx);
  }
  const usable = amounts.filter((a) => !dateWords.has(a.start));
  const chosen =
    usable.find((a) => a.money) ??
    usable[0] ??
    (main && !dateWords.has(main.start) ? main : undefined);

  let type: SpokenEntry["type"] = "expense";
  if (/ (transfer|transferred|moved|move) /.test(text)) type = "transfer";
  else if (/ (paid in|received|got paid|income|salary|refund|refunded|earned) /.test(text))
    type = "income";

  return {
    type,
    amount_minor: chosen?.minor ?? null,
    other_amounts: [...new Set(usable.filter((a) => a !== chosen).map((a) => a.minor))],
    payee_id: findNamed(text, ctx.payees),
    category_id: findNamed(text, ctx.categories),
    account_id: findNamed(text, ctx.accounts),
    tag_ids: ctx.tags.filter((t) => findNamed(text, [t])).map((t) => t.id),
    date,
    heard: said,
  };
}

// ---------- cleaning a receipt photo (on the phone, before reading) ----------

/**
 * Turns RGBA pixels into clean black ink on white, in place: grayscale, a light 3×3 blur (so
 * camera noise doesn't become specks), then a local threshold (Bradley's): a pixel is ink when
 * it's clearly darker than the paper around it, so a shadow across the receipt doesn't swallow
 * the text. Smaller to keep and easier for OCR to read. Returns the share of pixels that are ink.
 */
export function cleanReceiptPixels(px: Uint8ClampedArray, w: number, h: number): number {
  const n = w * h;
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++)
    gray[i] = (px[i * 4]! * 299 + px[i * 4 + 1]! * 587 + px[i * 4 + 2]! * 114) / 1000;
  // Summed areas: one for the blur, then the same table gives each pixel's neighbourhood mean.
  const sat = (src: Float32Array) => {
    const t = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += src[y * w + x]!;
        t[(y + 1) * (w + 1) + x + 1] = t[y * (w + 1) + x + 1]! + row;
      }
    }
    return t;
  };
  const mean = (t: Float64Array, x: number, y: number, r: number) => {
    const x0 = Math.max(0, x - r);
    const y0 = Math.max(0, y - r);
    const x1 = Math.min(w, x + r + 1);
    const y1 = Math.min(h, y + r + 1);
    const sum =
      t[y1 * (w + 1) + x1]! - t[y0 * (w + 1) + x1]! - t[y1 * (w + 1) + x0]! + t[y0 * (w + 1) + x0]!;
    return sum / ((x1 - x0) * (y1 - y0));
  };
  let t = sat(gray);
  const blur = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) blur[y * w + x] = mean(t, x, y, 1);
  t = sat(blur);
  const r = Math.max(7, Math.round(Math.max(w, h) / 32));
  let ink = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const dark = blur[i]! < mean(t, x, y, r) * 0.85;
      const v = dark ? 0 : 255;
      if (dark) ink++;
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v;
      px[i * 4 + 3] = 255;
    }
  return ink / Math.max(1, n);
}

/**
 * Darkens faint print in place, keeping it grey (readers like soft edges better than pure black
 * and white): each pixel is compared with the paper round it, and the difference is tripled.
 */
export function darkenReceiptPixels(px: Uint8ClampedArray, w: number, h: number): void {
  const cell = Math.max(8, Math.round(Math.max(w, h) / 48));
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  const sum = new Float64Array(cols * rows);
  const count = new Float64Array(cols * rows);
  const grey = (i: number) => (px[i]! * 299 + px[i + 1]! * 587 + px[i + 2]! * 114) / 1000;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = Math.floor(y / cell) * cols + Math.floor(x / cell);
      sum[c]! += grey((y * w + x) * 4);
      count[c]! += 1;
    }
  const paper = sum.map((s, c) => s / count[c]!);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Between the cells, so their edges don't show.
      const fx = Math.min(cols - 1, Math.max(0, x / cell - 0.5));
      const fy = Math.min(rows - 1, Math.max(0, y / cell - 0.5));
      const [cx, cy] = [Math.floor(fx), Math.floor(fy)];
      const [nx, ny] = [Math.min(cols - 1, cx + 1), Math.min(rows - 1, cy + 1)];
      const at = (a: number, b: number) => paper[b * cols + a]!;
      const p =
        (at(cx, cy) * (1 - fx + cx) + at(nx, cy) * (fx - cx)) * (1 - fy + cy) +
        (at(cx, ny) * (1 - fx + cx) + at(nx, ny) * (fx - cx)) * (fy - cy);
      const i = (y * w + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = 235 + (grey(i) - p) * 3;
      px[i + 3] = 255;
    }
}

/**
 * How far a cleaned receipt is tilted, in degrees (-6 to 6, half-degree steps): the angle whose
 * row profile of ink is sharpest, since text lines are straight when the profile peaks. Cheap:
 * it samples every few ink pixels. Rotate the photo by minus this to straighten it.
 */
export function receiptSkew(px: Uint8ClampedArray, w: number, h: number): number {
  const ink: number[] = [];
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 40000)));
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) if (px[(y * w + x) * 4]! < 128) ink.push(x, y);
  if (ink.length < 40) return 0;
  let best = 0;
  let bestScore = -1;
  const rows = new Float64Array(Math.ceil((h * 2 + w) / step) + 2);
  for (let a = -6; a <= 6; a += 0.5) {
    const tan = Math.tan((a * Math.PI) / 180);
    rows.fill(0);
    for (let i = 0; i < ink.length; i += 2) {
      const r = Math.round((ink[i + 1]! - ink[i]! * tan + w) / step);
      if (r >= 0 && r < rows.length) rows[r]! += 1;
    }
    let score = 0;
    for (let r = 1; r < rows.length; r++) score += (rows[r]! - rows[r - 1]!) ** 2;
    if (
      score > bestScore + 1e-9 ||
      (Math.abs(score - bestScore) < 1e-9 && Math.abs(a) < Math.abs(best))
    ) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

// ---------- a receipt as a small record, in place of the photo ----------

export interface ReceiptRecord {
  v: 1;
  shop: string | null;
  date: string | null;
  total_minor: number | null;
  items: { name: string; price_minor: number }[];
  lines: string[];
}

const RECORD_MAX_LINES = 120;
const RECORD_MAX_TEXT = 160;

/** What a receipt said, as a few KB of data: the shop, date, items, total and every line read. */
export function receiptRecord(
  read: Pick<ReadReceipt, "shop" | "date" | "total_minor" | "items">,
  lines: ReceiptLine[],
): ReceiptRecord {
  const cut = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, RECORD_MAX_TEXT);
  return {
    v: 1,
    shop: read.shop ? cut(read.shop) : null,
    date: read.date,
    total_minor: read.total_minor,
    items: read.items
      .slice(0, RECORD_MAX_LINES)
      .map((i) => ({ name: cut(i.name), price_minor: i.price_minor })),
    lines: lines
      .map((l) => cut(l.text))
      .filter(Boolean)
      .slice(0, RECORD_MAX_LINES),
  };
}

/** Checks a stored record is the shape above, so nothing else is kept as one. */
export function isReceiptRecord(x: unknown): x is ReceiptRecord {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  const str = (s: unknown) => typeof s === "string" && s.length <= RECORD_MAX_TEXT;
  const money = (m: unknown) => Number.isInteger(m) && Math.abs(m as number) < 1e10;
  return (
    r.v === 1 &&
    (r.shop === null || str(r.shop)) &&
    (r.date === null || (typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date))) &&
    (r.total_minor === null || money(r.total_minor)) &&
    Array.isArray(r.items) &&
    r.items.length <= RECORD_MAX_LINES &&
    r.items.every(
      (i) =>
        i &&
        typeof i === "object" &&
        str((i as { name: unknown }).name) &&
        money((i as { price_minor: unknown }).price_minor),
    ) &&
    Array.isArray(r.lines) &&
    r.lines.length <= RECORD_MAX_LINES &&
    r.lines.every(str)
  );
}
