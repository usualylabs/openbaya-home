// Festival calendar import (M3, issue #55): a temple's yearly list of festivals and
// observances, as text from its PDF or a photo, becomes dated all-day items to pick
// from. Temples publish dates worked out for where they are (a London date can differ
// from India's), so their list is used as it stands. Free and offline, like capture.
//
// Layouts read:
// - a line per festival with a full date ("14 Jan 2027 Thursday Makar Sankranti");
// - month headings followed by day rows ("January 2027" / "14 Thu Pongal");
// - bilingual boxes, where the date sits on the Tamil line and the English name on the
//   line next to it (the reader only knows English, so the Tamil comes out as junk);
// - grids of monthly observances, months along one side and names along the other,
//   cells like "22 Thur" or "18th Sun" (parseObservanceGrid, from the photo's word boxes).
import * as chrono from "chrono-node";
import type { OcrWord } from "./layout";

export interface Observance {
  date: string; // YYYY-MM-DD
  name: string;
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const MONTH_HEAD = /^([A-Za-z]{3,9})\.?\s+(20\d\d)\b/;
const DAY_NAMES =
  /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|nesday|sday|rsday|urday)?\b\.?/gi;
// "14 Thu Pongal", "14th - Pongal", "14 | Pongal"
const DAY_ROW = /^(\d{1,2})(?:st|nd|rd|th)?\b\s*[-–:|.,]?\s*(.+)$/;
// "01-04-2026", "15.12-2026", "1. 05.09.2026": day first, as printed in the UK and India.
const NUMERIC_DATE = /(?<![\d])(?:\d\.\s?)?(\d{1,2})\s?[-./]\s?(\d{1,2})\s?[-./]\s?(20\d\d)\b/;

const pad = (n: number) => String(n).padStart(2, "0");

function monthIndex(word: string): number {
  const w = word.toLowerCase();
  return MONTHS.findIndex((m) => m === w || (w.length >= 3 && m.slice(0, 3) === w.slice(0, 3)));
}

// ---- Names ----------------------------------------------------------------------

/**
 * Observances that temple calendars list again and again, spelt as families know them.
 * OCR spellings ("Prodosham", "Korthigai", "Chathorthi") are matched to these. Anything
 * not here keeps the calendar's own wording.
 */
const KNOWN = [
  "Amavasai",
  "Amavasya",
  "Pournami",
  "Purnima",
  "Chathurthi",
  "Sankatahara Chathurthi",
  "Pradosham",
  "Sani Pradosham",
  "Shashti",
  "Sashti",
  "Ekadashi",
  "Karthigai",
  "Krithika",
  "Shravana",
  "Thiruvonam",
  "Krishna Paksha Ashtami",
  "Sukla Paksha Dasami",
  "Uttaram",
  "Nadarajar Abishekam",
  "Maha Shivaratri",
  "Masi Magam",
  "Panguni Utharam",
  "Tamil New Year",
  "Akshaya Thrithiyai",
  "Chitra Poornima",
  "Vaikasi Visakam",
  "Aani Utharam",
  "Aadi Amavasai",
  "Aadi Pooram",
  "Varalakshmi Viradham",
  "Vinayagar Chathurthi",
  "Navarathri",
  "Vijayadashami",
  "Deepavali",
  "Kandha Sashti",
  "Thiruvempavai",
  "Vaikunta Ekadashi",
  "Aarudra Darisanam",
  "Thai Pongal",
  "Thai Poosam",
];

function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length]!;
}

/** "Prodosham" -> "Pradosham"; unknown names come back tidied but as written. */
export function knownName(raw: string): string {
  const name = raw.replace(/\s+/g, " ").trim();
  const key = name.toLowerCase();
  let best: [number, string] = [Infinity, name];
  for (const k of KNOWN) {
    const d = distance(key, k.toLowerCase());
    if (d < best[0]) best = [d, k];
  }
  const allowed = name.length >= 6 ? Math.max(2, Math.floor(name.length / 4)) : 1;
  if (best[0] <= allowed) return best[1];
  // One word of a longer name ("Abishekam" for Nadarajar Abishekam), when only one fits.
  if (!key.includes(" ")) {
    const fits = KNOWN.filter((k) =>
      k
        .toLowerCase()
        .split(" ")
        .some((part) => part.length >= 6 && distance(key, part) <= 1),
    );
    if (fits.length === 1) return fits[0]!;
  }
  return name;
}

const ENDINGS =
  /(?:[aeiouy]|[aeiou][a-z]|h|nt|st|nd|rd|ng|ck|ll|ss|rs|ts|ms|ns|ks|rm|rn|lt|ld|ft|pt|sk|mp|nk|ct|ys|ws)$/;
const CONNECTORS = new Set(["of", "and", "the", "day", "end", "starts", "start", "new", "year"]);

/**
 * Could this be an English or romanised word, rather than Tamil script read as Latin
 * letters ("Qeusirerfl", "ugsir", "@miim")? Used to find where a festival's name stops.
 */
function plausible(word: string, first: boolean): boolean {
  if (!/^[A-Za-z][a-z]*$/.test(word) && !/^[A-Z]{2,}$/.test(word)) return false;
  const w = word.toLowerCase();
  if (CONNECTORS.has(w)) return !first;
  if (!/^[A-Z]/.test(word)) return false;
  if (/q(?!u)/.test(w) || !/[aeiouy]/.test(w)) return false;
  if (/[^aeiouyh]{4,}/.test(w)) return false;
  return w.length <= 3 ? /^(sri|new|day)$/.test(w) : ENDINGS.test(w);
}

/** The run of name-like words at the start of a line, before junk or a weekday. */
function leadingName(line: string): string | null {
  const words = line
    .replace(/^[^A-Za-z]+/, "")
    .split(/\s+/)
    .map((w) => w.replace(/^[_'"(]+|[,.;:)]+$/g, ""));
  // The longest run of name-like words in the line, ended by junk or a weekday.
  let run: string[] = [];
  let current: string[] = [];
  for (const w of [...words, ""]) {
    const day = /^(mon|tues?|wed|thur?s?|fri|sat|sun)[a-z]*day$|^(thrusday|tuedsay|sundoy)$/i.test(
      w,
    );
    if (w && !day && plausible(w, current.length === 0)) {
      current.push(w);
      continue;
    }
    if (current.join("").length > run.join("").length) run = current;
    current = [];
  }
  while (run.length && /^(of|and|the)$/i.test(run.at(-1)!)) run.pop();
  const name = run.join(" ");
  return name.replace(/[^a-z]/gi, "").length >= 5 ? name : null;
}

/** "Thursday - Makar Sankranti / Pongal (Uttarayan) 06:42" -> "Makar Sankranti / Pongal (Uttarayan)" */
function cleanName(raw: string): string {
  return raw
    .replace(DAY_NAMES, " ")
    .replace(/\b\d{1,2}[:.]\d{2}\s*(am|pm)?\b/gi, " ") // muhurat times
    .replace(/^[\s\-–:|.,]+|[\s\-–:|.,]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\(\)/g, "")
    .trim();
}

/** A name worth keeping: mostly real words, not OCR noise from another script. */
function nameLike(name: string): boolean {
  if (!/[a-z]{3}/i.test(name) || name.length > 80) return false;
  const words = name.split(/\s+/).filter((w) => /[a-z]/i.test(w));
  const good = words.filter((w, i) => plausible(w.replace(/[^A-Za-z]/g, ""), i === 0));
  return good.length >= Math.ceil(words.length * 0.6);
}

// ---- Lists ----------------------------------------------------------------------

/**
 * Reads a list of festivals. Returns null unless at least five dated names are found,
 * so an ordinary message is never mistaken for a calendar.
 */
export function parseObservanceList(input: string, now = new Date()): Observance[] | null {
  const lines = input
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const out: Observance[] = [];
  let month = -1;
  let year = 0;
  const used = new Set<number>(); // lines whose name went to a date on another line

  lines.forEach((line, i) => {
    const head = MONTH_HEAD.exec(line);
    if (head && monthIndex(head[1]!) >= 0 && line.length <= 20) {
      month = monthIndex(head[1]!);
      year = Number(head[2]);
      return;
    }
    const row = month >= 0 ? DAY_ROW.exec(line) : null;
    if (row && Number(row[1]) >= 1 && Number(row[1]) <= 31 && !NUMERIC_DATE.test(line)) {
      const name = cleanName(row[2]!);
      if (/[a-z]{3}/i.test(name) && name.length <= 80)
        out.push({ date: `${year}-${pad(month + 1)}-${pad(Number(row[1]))}`, name });
      return;
    }

    // A full date somewhere in the line.
    let date: string | null = null;
    let rest = line;
    const numeric = NUMERIC_DATE.exec(line);
    if (numeric) {
      const [d, m, y] = [Number(numeric[1]), Number(numeric[2]), Number(numeric[3])];
      if (d >= 1 && d <= 31 && m >= 1 && m <= 12) date = `${y}-${pad(m)}-${pad(d)}`;
      rest = line.replace(numeric[0], " ");
    } else {
      const [hit] = chrono.en.GB.parse(line, now, { forwardDate: true });
      // A day number must be written: a lone weekday in OCR noise is not a date.
      if (
        hit &&
        /\d/.test(hit.text) &&
        hit.start.isCertain("day") &&
        hit.start.isCertain("month")
      ) {
        const c = hit.start;
        date = `${c.get("year")}-${pad(c.get("month")!)}-${pad(c.get("day")!)}`;
        rest = line.replace(hit.text, " ");
      }
    }
    if (!date) return;

    // The name is on the line itself, or (bilingual boxes) on the line just after it,
    // or just before it.
    const own = cleanName(rest);
    let name = nameLike(own) ? own : null;
    for (const j of [i + 1, i + 2, i - 1]) {
      if (name) break;
      const other = lines[j];
      if (!other || used.has(j) || NUMERIC_DATE.test(other)) continue;
      const found = leadingName(other);
      if (found) {
        name = found;
        used.add(j);
      }
    }
    if (name) out.push({ date, name: knownName(name) });
  });
  return finish(out);
}

function finish(out: Observance[]): Observance[] | null {
  const unique = out.filter(
    (o, i) => out.findIndex((p) => p.date === o.date && p.name === o.name) === i,
  );
  return unique.length >= 5 ? unique.sort((a, b) => a.date.localeCompare(b.date)) : null;
}

// ---- Grids ----------------------------------------------------------------------

const WEEKDAY_CODES: [RegExp, number][] = [
  [/^su/i, 0],
  [/^mo/i, 1],
  [/^tu/i, 2],
  [/^we/i, 3],
  [/^th/i, 4],
  [/^f[ri]/i, 5],
  [/^sa/i, 6],
];
const weekday = (s: string) => WEEKDAY_CODES.find(([re]) => re.test(s))?.[1] ?? null;
const mid = (w: OcrWord, axis: "x" | "y") => (axis === "x" ? w.x0 + w.x1 : w.y0 + w.y1) / 2;
const clean = (t: string) => t.replace(/^[[{(|!]+|[\]})|!:,.]+$/g, "");

interface Cell {
  day: number;
  dow: number | null;
  x: number;
  y: number;
}

/** "22", "18th", "26thSat", "10Mon" (+ the next word if it's a weekday). */
function cellsOf(words: OcrWord[], height: number): Cell[] {
  const cells: Cell[] = [];
  words.forEach((w, i) => {
    // A table rule before the number can read as 1 or 7: "|22" -> "122".
    const text = clean(w.text).replace(/^[17](?=[0-3]\d(?:\D|$))/, "");
    const m = /^(\d{1,2})(?:st|nd|rd|th)?([A-Za-z]{2,6})?$/.exec(text);
    if (!m) return;
    const day = Number(m[1]);
    if (day < 1 || day > 31) return;
    let dow = m[2] ? weekday(m[2]) : null;
    if (!m[2]) {
      const next = words.find(
        (o, j) =>
          j !== i &&
          Math.abs(mid(o, "y") - mid(w, "y")) < height * 0.6 &&
          o.x0 > w.x1 - 2 &&
          o.x0 - w.x1 < height * 1.5,
      );
      const t = next ? clean(next.text) : "";
      if (/^[A-Za-z]{2,6}$/.test(t)) dow = weekday(t);
    }
    cells.push({ day, dow, x: mid(w, "x"), y: mid(w, "y") });
  });
  return cells;
}

/** Positions grouped where they bunch up: the columns (or rows) of a grid. */
function bands(values: number[], gap: number): { at: number; members: number[] }[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out: { at: number; members: number[] }[] = [];
  let last = -Infinity;
  for (const [v, i] of order) {
    if (v - last > gap || !out.length) out.push({ at: v, members: [i] });
    else out.at(-1)!.members.push(i);
    last = v;
  }
  for (const b of out) b.at = b.members.reduce((s, i) => s + values[i]!, 0) / b.members.length;
  return out;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

/**
 * Reads a grid of monthly observances from a photo's word boxes: months one way,
 * observance names the other, and day cells such as "22 Thur" or "18th Sun" where they
 * cross. Month headings aren't needed (they often read badly): the reader tries each
 * way round, each first month and each year, and keeps the one where the most cells'
 * weekdays come out right. A cell whose weekday doesn't fit was probably misread and is
 * left out. Returns null unless it finds at least five dates.
 */
export function parseObservanceGrid(words: OcrWord[], now = new Date()): Observance[] | null {
  if (words.length < 20) return null;
  const height = median(words.map((w) => w.y1 - w.y0));
  const cells = cellsOf(words, height).filter((c) => c.dow !== null);
  if (cells.length < 8) return null;

  const printed = words.map((w) => /^(20\d\d)$/.exec(clean(w.text))?.[1]).filter(Boolean);
  const thisYear = now.getUTCFullYear();
  const years = [...new Set([thisYear - 1, thisYear, thisYear + 1, ...printed.map(Number)])];
  const fits = (year: number, month: number, c: Cell) => {
    const d = new Date(Date.UTC(year, month, c.day));
    return d.getUTCMonth() === month && d.getUTCDay() === c.dow;
  };

  // Which way the months run, where they start, and the year.
  type Plan = { axis: "x" | "y"; index: number[]; first: number; year: number; score: number };
  let best: Plan | null = null;
  const consider = (axis: "x" | "y", index: number[], first: number) => {
    for (const year of years) {
      const score = cells.filter((c, i) => fits(year, first + index[i]!, c)).length;
      if (!best || score > best.score) best = { axis, index, first, year, score };
    }
  };

  // Printed month names, when enough are readable: each cell belongs between them.
  const anchors = new Map<number, OcrWord>();
  for (const w of words) {
    const t = clean(w.text).toLowerCase();
    const m = MONTHS.findIndex((name) => name === t || (t.length === 3 && name.startsWith(t)));
    if (m >= 0 && !anchors.has(m)) anchors.set(m, w);
  }
  if (anchors.size >= 4) {
    const found = [...anchors.entries()];
    const spread = (a: "x" | "y") =>
      Math.max(...found.map(([, w]) => mid(w, a))) - Math.min(...found.map(([, w]) => mid(w, a)));
    const axis: "x" | "y" = spread("x") > spread("y") ? "x" : "y";
    const points = found.map(([m, w]) => [mid(w, axis), m] as const).sort((a, b) => a[0] - b[0]);
    const increasing = points.every((p, i) => !i || p[1] > points[i - 1]![1]);
    if (increasing) {
      const monthAt = (pos: number) => {
        let i = points.findIndex((p) => p[0] > pos);
        if (i <= 0) i = i === 0 ? 1 : points.length - 1;
        const [p0, m0] = points[i - 1]!;
        const [p1, m1] = points[i]!;
        return Math.round(m0 + ((pos - p0) / (p1 - p0)) * (m1 - m0));
      };
      consider(
        axis,
        cells.map((c) => Math.min(11, Math.max(0, monthAt(c[axis])))),
        0,
      );
    }
  }
  for (const axis of ["x", "y"] as const) {
    const pos = cells.map((c) => c[axis]);
    const groups = bands(pos, height * 2);
    if (groups.length < 4) continue;
    const spacing = median(groups.slice(1).map((g, i) => g.at - groups[i]!.at));
    if (!spacing) continue;
    // A month's index from its column's place, so a column that wasn't read leaves a gap.
    const index = cells.map(() => 0);
    for (const g of groups)
      for (const m of g.members) index[m] = Math.round((g.at - groups[0]!.at) / spacing);
    const span = Math.max(...index);
    if (span > 11) continue;
    for (let first = 0; first + span <= 11; first++) consider(axis, index, first);
  }
  const plan = best as Plan | null;
  if (!plan || plan.score < 12 || plan.score < cells.length * 0.4) return null;

  // Names run the other way: in the margin before the first column (or row) of cells.
  const across: "x" | "y" = plan.axis === "x" ? "y" : "x";
  // Where the grid starts: the first column (or row) with a few cells, not a stray one.
  const firstBand = bands(
    cells.map((c) => c[plan.axis]),
    height * 2,
  ).find((b) => b.members.length >= 2);
  const start = firstBand ? Math.min(...firstBand.members.map((i) => cells[i]![plan.axis])) : 0;
  const labelWords = words.filter((w) => {
    const t = clean(w.text);
    return (plausible(t, true) || plausible(t, false)) && mid(w, plan.axis) < start - height;
  });
  const lines = bands(
    cells.map((c) => c[across]),
    height * (across === "y" ? 1.3 : 2.5),
  );
  // Two lines of dates in one row (Pradosham falls twice a month) are much closer
  // together than rows are, so they're read as one row.
  const usual = median(lines.slice(1).map((r, i) => r.at - lines[i]!.at));
  const rows: typeof lines = [];
  for (const line of lines) {
    const last = rows.at(-1);
    if (last && line.at - last.at < usual * 0.6) {
      last.members.push(...line.members);
      last.at = last.members.reduce((s, i) => s + cells[i]![across], 0) / last.members.length;
    } else rows.push({ at: line.at, members: [...line.members] });
  }
  const labels = bands(
    labelWords.map((w) => mid(w, across)),
    height * (across === "y" ? 1.6 : 2.5),
  ).map((g) => {
    const ws = g.members.map((i) => labelWords[i]!);
    const lines = bands(
      ws.map((w) => mid(w, "y")),
      height * 0.5,
    ).map((l) =>
      l.members
        .map((i) => ws[i]!)
        .sort((a, b) => a.x0 - b.x0)
        .map((w) => clean(w.text))
        .join(" "),
    );
    const lo = Math.min(...ws.map((w) => (across === "y" ? w.y0 : w.x0)));
    const hi = Math.max(...ws.map((w) => (across === "y" ? w.y1 : w.x1)));
    return { at: g.at, lo, hi, name: knownName(lines.join(" ")) };
  });
  const rowSpacing = median(rows.slice(1).map((r, i) => r.at - rows[i]!.at)) || height * 3;
  // Names often sit at the bottom of their box (under another script), so a row is
  // matched by how far it is from the label's whole extent, not its middle.
  const gap = (l: (typeof labels)[number], at: number) =>
    at < l.lo ? l.lo - at : at > l.hi ? at - l.hi : 0;
  const nameFor = (at: number) => {
    const near = labels.reduce<(typeof labels)[number] | null>(
      (a, b) => (!a || gap(b, at) < gap(a, at) ? b : a),
      null,
    );
    // Headings over columns sit right above them; names beside rows can be a little off.
    const tolerance = across === "y" ? Math.max(rowSpacing * 0.5, height * 1.5) : rowSpacing * 0.2;
    return near && gap(near, at) <= tolerance ? near.name : null;
  };

  const out: Observance[] = [];
  for (const row of rows) {
    const name = nameFor(row.at);
    if (!name || name.replace(/[^a-z]/gi, "").length < 4) continue;
    for (const i of row.members) {
      const c = cells[i]!;
      const month = plan.first + plan.index[i]!;
      if (fits(plan.year, month, c))
        out.push({ date: `${plan.year}-${pad(month + 1)}-${pad(c.day)}`, name });
    }
  }
  return out.length >= 12 ? finish(out) : null;
}
