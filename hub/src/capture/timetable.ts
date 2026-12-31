// A table of dates (a rehearsal plan, fixtures, a club's term, a rota) as a list of events: one
// row, one event. Works on pieces of print with their places, from a photo or a PDF, and on text
// pasted with tabs or bars between the columns. Whatever isn't sure is said, never guessed.
import { spaced } from "./photo";
import type { PrintBox as Cell } from "./receipt";

export interface TimetableRow {
  date: string; // YYYY-MM-DD
  end_date: string | null; // the last day, when it runs over several
  start_time: string | null;
  end_time: string | null;
  title: string | null; // null: the table doesn't say, so the family names it once for all
  location: string | null;
  group: string | null; // "Group 1"; null when it's for everyone
  notes: string | null;
  /** Something to look at: "The table says Saturday, but this is a Friday." */
  check: string | null;
  /** The row as it was read. */
  text: string;
}

export interface Timetable {
  heading: string | null; // the words above the table
  rows: TimetableRow[];
  groups: string[];
}

const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"; // prettier-ignore
const DAY = "mon(?:day)?|tues?(?:day)?|wed(?:nesday)?|thu(?:rs?)?(?:day)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?"; // prettier-ignore
const NUM = "[0-3]?\\d(?:\\s?(?:st|nd|rd|th))?";
const YEAR = "(?:20\\d\\d|['’]?\\d\\d(?!\\s*[:.]?\\d|\\s*(?:am|pm|to\\b|[-–])))";
const DATE = new RegExp(
  `(?:\\b(?:${DAY})\\b[\\s,.]*)?(?:` +
    `\\b(?<d1>${NUM})[\\s\\-/.]*(?:of\\s+)?(?<m1>${MONTH})(?![a-z])(?:[\\s\\-/.,]*(?<y1>${YEAR})\\b)?|` +
    `\\b(?<m2>${MONTH})[\\s\\-/.]*(?<d2>${NUM})(?![\\d:])\\b(?:[\\s\\-/.,]*(?<y2>${YEAR})\\b)?|` +
    `\\b(?<y4>20\\d\\d)-(?<m4>[01]\\d)-(?<d4>[0-3]\\d)\\b|` +
    `\\b(?<d3>[0-3]?\\d)[/.](?<m3>[01]?\\d)(?:[/.](?<y3>20\\d\\d|\\d\\d))?\\b(?!\\s*(?:am|pm)))`,
  "i",
);
const WEEKDAY = new RegExp(`(?<![a-z])(${DAY})(?![a-z])`, "i");
const CLOCK =
  "(?:[01]?\\d|2[0-4])(?:\\s?[:.]\\s?[0-5]\\d|\\s?[0-5]\\d(?=\\s*(?:[ap]\\.?\\s?m|to\\b|[-–]|$)))?";
const AMPM = "\\s*(?:([ap])\\.?\\s?m\\b\\.?)?";
const SPAN = new RegExp(
  `(?<![\\d:/])(${CLOCK})${AMPM}\\s*(?:to|till?|until|[-–—])\\s*(${CLOCK})${AMPM}(?![\\d:/])`,
  "i",
);
const ONE_TIME = /(?<![\d:/])((?:[01]?\d|2[0-3])\s?[:.]\s?[0-5]\d|(?:0?\d|1[0-2])(?:\s?[0-5]\d)?(?=\s*[ap]\.?\s?m))\s*(?:([ap])\.?\s?m\b\.?)?(?![\d:/])/i; // prettier-ignore
const UNKNOWN = /^\W*(?:tb[acd]|to be (?:confirmed|advised|announced|decided)|not (?:yet )?known|n\/?a|\?+|[-–—.]*)\W*$/i; // prettier-ignore
const EVERYONE =
  /^\W*(?:every\s?(?:one|body)|all|whole (?:group|team|cast|class)|both)\W*(?:groups?)?\W*$/i;
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const PLACE = /\b(?:hall|centre|center|school|church|temple|park|road|street|avenue|lane|studio|theatre|room|gym|pool|field|pitch|court|home|house|library|online|zoom|teams)\b/i; // prettier-ignore

type Column = "date" | "until" | "day" | "time" | "start" | "end" | "place" | "title" | "group" | "notes" | "skip"; // prettier-ignore
const HEADERS: [Column, RegExp][] = [
  ["until", /^(?:end date|date to|last (?:day|date)|until|to)$/i],
  ["date", /^(?:dates?|start date|date from|when|day (?:and|&) date|date (?:and|&) day)$/i],
  ["day", /^(?:days?|weekday|day of (?:the )?week)$/i],
  ["start", /^(?:start(?:s|ing)?(?: time)?|from|begins?|kick ?-?off|k\.?o\.?|arrive|doors)$/i],
  ["end", /^(?:end(?:s|ing)?(?: time)?|finish(?:es)?(?: time)?|pick ?-?up)$/i],
  ["time", /^(?:times?|timings?|hours|time slot|slot)$/i],
  ["place", /^(?:venue|where|location|place|address|room|hall|pitch|ground|home ?\/ ?away|h ?\/ ?a)$/i],
  ["group", /^(?:groups?|teams?|class(?:es)?|year(?: groups?)?|who|for|attend(?:ees|ance)?|participants?|cast|age(?: group)?)$/i],
  ["title", /^(?:events?|activit(?:y|ies)|what|sessions?|subjects?|titles?|topics?|details?|description|fixtures?|match(?:es)?|opponents?|opposition|theme|exam|paper|lesson|occasion|item)$/i],
  ["notes", /^(?:notes?|comments?|remarks?|info(?:rmation)?|bring|kit|other|duration)$/i],
  ["skip", /^(?:no\.?|#|s\.? ?no\.?|sl\.? ?no\.?|week|wk|week no\.?)$/i],
]; // prettier-ignore

const pad = (n: number) => String(n).padStart(2, "0");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthOf = (m: string) =>
  "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(m.slice(0, 3).toLowerCase()) / 3 + 1;
const weekdayOf = (d: string) =>
  DAYS.findIndex((x) => x.slice(0, 2).toLowerCase() === d.slice(0, 2).toLowerCase());
const cleanCell = (s: string) =>
  spaced(s.replace(/^[\s|[\]_]+|[\s|[\]_]+$/g, ""))
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")");

/** Letters readers give for digits, beside digits only: "Jan-O3", "3 to 5", "l0 PM". */
const digits = (s: string) =>
  s
    .replace(/(?<=\d|[-/:])[oOQ](?=\d|\b)|(?<=\b|[-/:])[oOQ](?=\d)/g, "0")
    .replace(/(?<=\d|[-/:])[lI|](?=\d|\b)|(?<=\b|[-/:])[lI|](?=\d)/g, "1");

interface Found {
  day: number;
  month: number;
  year: number | null;
  weekday: number | null;
  rest: string;
}

/** The first date in the words, and the words without it. */
function dateIn(words: string): Found | null {
  const s = digits(words);
  const m = DATE.exec(s);
  if (!m) return null;
  const g = m.groups!;
  const day = parseInt(g.d1 ?? g.d2 ?? g.d3 ?? g.d4!, 10);
  const name = g.m1 ?? g.m2;
  const month = name ? monthOf(name) : Number(g.m3 ?? g.m4);
  const y = (g.y1 ?? g.y2 ?? g.y3 ?? g.y4)?.replace(/\D/g, "");
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(2024, month, 0)).getUTCDate())
    return null;
  let rest = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
  let wd = WEEKDAY.exec(m[0]);
  if (!wd) {
    // The weekday beside the date, as its own column: not one inside a sentence.
    wd = new RegExp(`^[\\s,.|(-]*(${DAY})(?![a-z])[\\s,.|)]*`, "i").exec(rest);
    if (wd) rest = rest.slice(wd[0].length);
  }
  return {
    day,
    month,
    year: y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null,
    weekday: wd ? weekdayOf(wd[1]!) : null,
    rest,
  };
}

/** Whether a line of print starts with a date, as a row of the table does. */
function startsWithDate(line: string): boolean {
  const s = digits(line).replace(/^[\s|[\]_•*-]+/, "");
  const m = DATE.exec(s);
  // A row number or the weekday may come first.
  return Boolean(
    m &&
    dateIn(s) &&
    s
      .slice(0, m.index)
      .replace(new RegExp(DAY, "gi"), "")
      .replace(/\b(?:week|wk)\b/gi, "")
      .replace(/[^a-z]/gi, "").length === 0 &&
    m.index < 16,
  );
}

function clock(t: string, half: string | undefined): { mins: number; sure: boolean } | null {
  const d = digits(t).replace(/\s/g, "");
  const m = /^(\d{1,2})[:.]?(\d\d)?$/.exec(d);
  if (!m) return null;
  let h = Number(m[1]);
  const mins = Number(m[2] ?? 0);
  if (h > 24 || mins > 59) return null;
  if (half) {
    if (h > 12) return { mins: h * 60 + mins, sure: true };
    h = (h % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }
  return { mins: (h % 24) * 60 + mins, sure: Boolean(half) || h > 12 || /^0/.test(d) };
}
const hhmm = (n: number) => `${pad(Math.floor(n / 60) % 24)}:${pad(n % 60)}`;

/** The times in the words, and the words without them. "3 to 5 PM" is three in the afternoon. */
export function timesIn(words: string): { start: string | null; end: string | null; rest: string } {
  const s = digits(words);
  const span = SPAN.exec(s);
  if (span) {
    const a = clock(span[1]!, span[2]);
    const b = clock(span[3]!, span[4]);
    // "Ages 5-7" and "3-4" alone aren't times: something has to say so.
    const said = span[2] || span[4] || /[:.]\d/.test(span[0]);
    if (a && b && said) {
      let [from, to] = [a.mins, b.mins];
      if (!a.sure && b.sure) {
        // The end's half of the day, unless that starts after it ends: "11 to 1 PM".
        const same = (from % 720) + (to >= 720 ? 720 : 0);
        from = same < to ? same : from % 720;
      } else if (!a.sure && !b.sure && from >= 60 && from < 7 * 60) from += 720;
      if (!b.sure && to <= from)
        to = (to % 720) + (to % 720 > from % 720 ? from - (from % 720) : 720);
      const rest = `${s.slice(0, span.index)} ${s.slice(span.index + span[0].length)}`;
      return { start: hhmm(from), end: to === from ? null : hhmm(to), rest };
    }
  }
  const one = ONE_TIME.exec(s);
  if (one) {
    const t = clock(one[1]!, one[2]);
    if (t) {
      const mins = !t.sure && t.mins >= 60 && t.mins < 7 * 60 ? t.mins + 720 : t.mins;
      const rest = `${s.slice(0, one.index)} ${s.slice(one.index + one[0].length)}`;
      return { start: hhmm(mins), end: null, rest };
    }
  }
  return { start: null, end: null, rest: words };
}

const headerOf = (text: string): Column | null => {
  const t = cleanCell(text)
    .replace(/[:*]+$/, "")
    .trim();
  return HEADERS.find(([, re]) => re.test(t))?.[0] ?? null;
};

/** The header cells, even when a few came out as one piece ("Date Day Venue"). */
function headerCells(line: Cell[]): { col: Column; x0: number; x1: number }[] {
  const out: { col: Column; x0: number; x1: number }[] = [];
  for (const c of line) {
    const whole = headerOf(c.text);
    if (whole) {
      out.push({ col: whole, x0: c.x0, x1: c.x1 });
      continue;
    }
    const each = (c.x1 - c.x0) / Math.max(1, c.text.length);
    const parts = [...c.text.matchAll(/[^\s|]+/g)];
    const cols = parts.map((p) => headerOf(p[0]));
    if (parts.length > 1 && cols.every(Boolean))
      parts.forEach((p, i) =>
        out.push({
          col: cols[i]!,
          x0: c.x0 + p.index * each,
          x1: c.x0 + (p.index + p[0].length) * each,
        }),
      );
  }
  return out;
}

const middle = (c: { y0: number; y1: number }) => (c.y0 + c.y1) / 2;
const joined = (cells: Cell[]) => cells.map((c) => c.text).join(" ");

/** Pieces of print close together on a line are one cell: PDFs give each word on its own. */
function cellsOf(line: Cell[]): Cell[] {
  const out: Cell[] = [];
  for (const c of [...line].sort((a, b) => a.x0 - b.x0)) {
    const last = out[out.length - 1];
    if (last && c.x0 - last.x1 < (c.y1 - c.y0) * 0.45) {
      last.text += ` ${c.text}`;
      last.x1 = Math.max(last.x1, c.x1);
      last.y0 = Math.min(last.y0, c.y0);
      last.y1 = Math.max(last.y1, c.y1);
    } else out.push({ ...c });
  }
  return out;
}

/** Each dated line with the lines that belong to it: a cell's words may wrap. */
function rowsOf(lines: Cell[][], dated: number[]): Cell[][][] {
  const mid = (l: Cell[]) => l.reduce((a, c) => a + middle(c), 0) / l.length;
  const rows = dated.map((i) => [lines[i]!]);
  const steps = dated.slice(1).map((i, n) => mid(lines[i]!) - mid(lines[dated[n]!]!));
  const step = [...steps].sort((a, b) => a - b)[steps.length >> 1] ?? 0;
  const first = dated[0]!;
  for (let i = first + 1; i < lines.length; i++) {
    if (dated.includes(i)) continue;
    const above = dated.filter((d) => d < i).length - 1;
    const y = mid(lines[i]!);
    const up = lines[dated[above]!]!;
    const below = dated[above + 1];
    if (below === undefined) {
      // After the last row: only what still sits inside a row's height.
      if (y - mid(up) < step * 0.6) rows[above]!.push(lines[i]!);
      continue;
    }
    // It goes with the row it sits nearer to, counting the lines already joined.
    const gapUp = y - mid(lines[i - 1]!);
    const gapDown = mid(lines[i + 1]!) - y;
    const toUp =
      Math.abs(gapUp - gapDown) > 2 ? gapUp < gapDown : y - mid(up) <= mid(lines[below]!) - y;
    rows[toUp ? above : above + 1]!.push(lines[i]!);
  }
  return rows.map((r) => r.sort((a, b) => mid(a) - mid(b)));
}

/** The year the table means: the one whose weekdays fit, else the coming one. */
function yearFor(found: Found[], today: string): number[] {
  const said = found.find((f) => f.year)?.year;
  const now = Number(today.slice(0, 4));
  const spread = (base: number) => {
    let year = base;
    return found.map((f, i) => {
      // December then January is a new year; a small step back is only an untidy table.
      if (i && f.month < found[i - 1]!.month - 5) year++;
      return f.year ?? year;
    });
  };
  if (said) {
    const at = found.findIndex((f) => f.year);
    const plain = spread(0);
    return spread(said - (found[at]!.year === plain[at] ? 0 : plain[at]!)).map((y, i) =>
      found[i]!.year
        ? y
        : i < at && found[i]!.month > found[at]!.month + 5
          ? said - 1
          : y < said - 1
            ? said
            : y,
    );
  }
  const score = (years: number[]) =>
    found.reduce((sum, f, i) => {
      const at = new Date(Date.UTC(years[i]!, f.month - 1, f.day));
      const iso = at.toISOString().slice(0, 10);
      return sum + (f.weekday === at.getUTCDay() ? 3 : 0) + (iso >= today ? 2 : 0);
    }, 0);
  const tries = [now, now + 1, now - 1].map(spread);
  return tries.reduce((a, b) => (score(b) > score(a) ? b : a));
}

function rowEvent(row: Cell[][], cols: ReturnType<typeof headerCells>) {
  // One list of cells for the row, top line first, each put under the heading it lines up with.
  const cells = row.flatMap(cellsOf);
  const nearest = (c: Cell): Column | null => {
    let best: Column | null = null;
    let off = Infinity;
    for (const h of cols) {
      const over = Math.min(c.x1, h.x1) - Math.max(c.x0, h.x0);
      const d = Math.min(
        Math.abs(c.x0 - h.x0),
        Math.abs(c.x1 - h.x1),
        Math.abs((c.x0 + c.x1) / 2 - (h.x0 + h.x1) / 2),
      );
      const score = d - (over > 0 ? 4 : 0);
      if (score < off) [best, off] = [h.col, score];
    }
    return best;
  };
  const by: Partial<Record<Column, string[]>> = {};
  const spare: string[] = [];
  let found: Found | null = null;
  let until: Found | null = null;
  let start: string | null = null;
  let end: string | null = null;
  let weekday: number | null = null;
  const inOrder = [...cells].sort((a, b) =>
    Math.abs(middle(a) - middle(b)) < 4 ? a.x0 - b.x0 : 0,
  );
  // A date can come in two pieces ("3" and "Jan"), so the first few are tried together.
  let from = 0;
  for (let n = 1; n <= Math.min(4, inOrder.length) && !found; n++) {
    const words = joined(inOrder.slice(0, n));
    const f = startsWithDate(words) ? dateIn(words) : null;
    if (!f) continue;
    found = f;
    from = n;
  }
  if (!found) return null;
  weekday = found.weekday;
  const pieces: { text: string; col: Column | null; first: boolean }[] = [
    { text: found.rest, col: null, first: true },
    ...inOrder.slice(from).map((c) => ({ text: c.text, col: nearest(c), first: false })),
  ];
  let unknownTime = false;
  let unknownPlace = false;
  for (const p of pieces) {
    let text = p.text;
    if (!until && (p.col === "until" || p.first || p.col === "date")) {
      const again = dateIn(text.replace(/^\s*(?:to|until|[-–—])\s*/i, ""));
      if (again) [until, text] = [again, again.rest];
    }
    if (weekday === null) {
      const only = new RegExp(`^[\\s|,.(]*(${DAY})[\\s|,.)]*$`, "i").exec(text);
      if (only) {
        weekday = weekdayOf(only[1]!);
        continue;
      }
    }
    if (p.col === "start" || p.col === "end") {
      const t = timesIn(text);
      const bare = t.start ?? timesIn(`${text}:00`).start;
      if (bare) {
        if (p.col === "start") [start, end] = [bare, t.end ?? end];
        else end = bare;
        continue;
      }
    }
    if (!start && p.col !== "notes") {
      // "3-5" under Time is a time, though it wouldn't be elsewhere.
      let t = timesIn(text);
      if (!t.start && p.col === "time") {
        const bare = /^\W*(\d{1,2})\s*(?:to|[-–—])\s*(\d{1,2})\W*$/i.exec(digits(text));
        if (bare) t = timesIn(`${bare[1]}:00 to ${bare[2]}:00`);
      }
      if (t.start) [start, end, text] = [t.start, t.end ?? end, t.rest];
    }
    text = cleanCell(text).replace(/^[\s,;:|–—-]+|[\s,;:|–—-]+$/g, "");
    if (UNKNOWN.test(text)) {
      if (/[a-z?]/i.test(text)) {
        if (p.col === "time" || p.col === "start") unknownTime = true;
        else if (p.col === "place") unknownPlace = true;
      }
      continue;
    }
    if (p.col === "skip") continue;
    if (p.col && !["date", "day", "time", "start", "end", "until"].includes(p.col))
      (by[p.col] ??= []).push(text);
    else spare.push(text);
  }
  if (!cols.length)
    // No headings: a postcode or "Hall" is the place, "Group 1" who it's for, the rest its name.
    for (const text of spare.splice(0)) {
      if (EVERYONE.test(text) || /^(?:group|team|class|year|set)\s*\w{1,3}$/i.test(text))
        (by.group ??= []).push(text);
      else if (!by.place && (POSTCODE.test(text) || PLACE.test(text))) (by.place ??= []).push(text);
      else (by.title ??= []).push(text);
    }
  else if (spare.length) {
    // Two cells read as one: "10 PM Group 1" leaves who it's for once the time is out.
    const who = by.group
      ? -1
      : spare.findIndex((t) => EVERYONE.test(t) || /^(?:group|team|set)\s*\w{1,2}$/i.test(t));
    if (who >= 0) by.group = spare.splice(who, 1);
    if (spare.length) (by.title ? (by.notes ??= []) : (by.title ??= [])).push(...spare);
  }
  const say = (c: Column) => by[c]?.join(" ").trim() || null;
  let [title, place] = [say("title"), say("place")];
  let group = say("group");
  // "FINAL PERFORMANCE" alone on its row names the day, whichever column it's in.
  if (!title && !start && !group && place && !unknownTime && !POSTCODE.test(place))
    [title, place] = [place, null];
  if (group && EVERYONE.test(group)) group = null;
  if (title && title.length > 3 && title === title.toUpperCase())
    title = title.charAt(0) + title.slice(1).toLowerCase();
  const notes = [
    say("notes"),
    unknownTime && !start ? "Time to be confirmed" : null,
    unknownPlace ? "Place to be confirmed" : null,
  ].filter(Boolean);
  return {
    found: { ...found, weekday },
    until,
    start_time: start,
    end_time: end,
    title: title?.slice(0, 120) ?? null,
    location: place?.slice(0, 200) ?? null,
    group: group?.slice(0, 60) ?? null,
    notes: notes.length ? notes.join(". ").slice(0, 500) : null,
    text: row
      .map((l) =>
        cellsOf(l)
          .map((c) => cleanCell(c.text))
          .join(" · "),
      )
      .join(" · "),
  };
}

/** The table's rows as events, or null when it isn't a table of dates (three rows, or two under headings). */
export function parseTimetable(lines: Cell[][], opts: { today: string }): Timetable | null {
  const full = lines.filter((l) => l.length);
  let dated = full.flatMap((l, i) => (startsWithDate(joined(l)) ? [i] : []));
  if (dated.length < 2) return null;
  // The headings are on a line above the first row.
  let cols: ReturnType<typeof headerCells> = [];
  let head = -1;
  for (let i = dated[0]! - 1; i >= Math.max(0, dated[0]! - 4); i--) {
    const h = headerCells(cellsOf(full[i]!));
    if (new Set(h.map((c) => c.col)).size >= 2) {
      [cols, head] = [h, i];
      break;
    }
  }
  if (dated.length < 3 && !cols.length) return null;
  // A letter has a date here and there in sentences; a table has them one under another.
  if (!cols.length) {
    const left = dated.map((i) => full[i]![0]!.x0).sort((a, b) => a - b);
    const usual = left[left.length >> 1]!;
    const high = full[dated[0]!]![0]!.y1 - full[dated[0]!]![0]!.y0;
    dated = dated.filter((i) => Math.abs(full[i]![0]!.x0 - usual) < Math.max(8, high * 5));
    const wordy = dated.filter((i) => joined(full[i]!).length > 140).length;
    if (dated.length < 3 || wordy > dated.length / 3) return null;
  }
  const events = rowsOf(full, dated)
    .map((r) => rowEvent(r, cols))
    .filter((r) => r !== null);
  // Something has to be said about most days, or it's only a list of dates.
  if (
    events.length < 2 ||
    events.filter((e) => e.title || e.location || e.start_time || e.group).length <
      events.length / 2
  )
    return null;
  const years = yearFor(
    events.map((e) => e.found),
    opts.today,
  );
  const rows = events.map(({ found: f, until, ...e }, i): TimetableRow => {
    const at = new Date(Date.UTC(years[i]!, f.month - 1, f.day));
    const date = at.toISOString().slice(0, 10);
    let end_date: string | null = null;
    if (until) {
      const y = until.year ?? years[i]! + (until.month < f.month ? 1 : 0);
      const last = new Date(Date.UTC(y, until.month - 1, until.day)).toISOString().slice(0, 10);
      if (last > date) end_date = last;
    }
    const wrong = f.weekday !== null && f.weekday !== at.getUTCDay();
    return {
      date,
      end_date,
      ...e,
      check: wrong
        ? `The table says ${DAYS[f.weekday!]}, but this date is a ${DAYS[at.getUTCDay()]}.`
        : null,
    };
  });
  const above = full
    .slice(Math.max(0, (head < 0 ? dated[0]! : head) - 2), head < 0 ? dated[0]! : head)
    .map((l) => cleanCell(joined(l)))
    .filter((t) => /[a-z]{3}/i.test(t) && t.length <= 80);
  const groups = [...new Set(rows.map((r) => r.group).filter((g): g is string => Boolean(g)))];
  return { heading: above[0] ?? null, rows, groups };
}

/** The same from pasted text, with tabs, bars or wide gaps between the columns. */
export function parseTimetableText(text: string, opts: { today: string }): Timetable | null {
  const split = /\t|\s*\|\s*|\s{3,}/;
  const raw = text
    .slice(0, 20000)
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (raw.filter((l) => split.test(l.trim())).length < Math.max(2, raw.length * 0.5)) return null;
  const lines = raw.map((l, y) =>
    l
      .replace(/^\s*\|/, "")
      .split(split)
      // Each column gets its own place, so an empty cell doesn't move the rest along.
      .map((t, x) => ({
        text: t.trim(),
        x0: x * 1000,
        x1: x * 1000 + 500,
        y0: y * 20,
        y1: y * 20 + 10,
      }))
      .filter((c) => c.text),
  );
  return parseTimetable(lines, opts);
}
