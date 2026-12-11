// Bin calendars photographed as month grids with coloured ticks (Croydon's layout and
// many like it): the dates are printed, but which bins go out is only shown by colour.
// Reads the month headings and day numbers from OCR word boxes, and the ticks from the
// photo's pixels. Runs on the phone, like the rest of capture.
import type { BinCalendar, BinStream } from "./bins";

export interface Box {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A pixel's colour class: o orange/brown, g green, b blue, k black, w white, . other. */
export type Colour = "o" | "g" | "b" | "k" | "w" | ".";
export type ColourAt = (x: number, y: number) => Colour;

export function colourClass(r: number, g: number, b: number): Colour {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const s = mx ? (mx - mn) / mx : 0;
  if (s < 0.35 || mx < 45) return mx < 90 ? "k" : mn > 150 ? "w" : ".";
  const d = mx - mn;
  const h =
    mx === r
      ? (60 * ((g - b) / d) + 360) % 360
      : mx === g
        ? 60 * ((b - r) / d) + 120
        : 60 * ((r - g) / d) + 240;
  if (h < 45 || h > 340) return "o";
  if (h >= 75 && h <= 165) return "g";
  if (h >= 180 && h <= 235) return "b";
  return ".";
}

/** Colour classes for an RGBA image, sampled every `step` pixels. */
export function colourMap(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  step = 4,
) {
  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  const rows: string[] = [];
  for (let y = 0; y < h; y++) {
    let line = "";
    for (let x = 0; x < w; x++) {
      const i = (y * step * width + x * step) * 4;
      line += colourClass(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
    }
    rows.push(line);
  }
  return {
    step,
    rows,
    at: (x: number, y: number) =>
      (rows[Math.floor(y / step)]?.[Math.floor(x / step)] ?? ".") as Colour,
  };
}

/** Softens a greyscale-ish RGBA image in place (3x3 box blur): photos of screens read better. */
export function softenForOcr(rgba: Uint8ClampedArray, width: number, height: number): void {
  const src = new Uint8ClampedArray(width * height);
  for (let i = 0; i < src.length; i++)
    src[i] = (rgba[i * 4]! * 299 + rgba[i * 4 + 1]! * 587 + rgba[i * 4 + 2]! * 114) / 1000;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy < 0 || yy >= height || xx < 0 || xx >= width) continue;
          sum += src[yy * width + xx]!;
          n++;
        }
      // Same contrast lift as the normal reading pass.
      const v = Math.max(0, Math.min(255, (sum / n) * 1.2 - 25));
      const i = (y * width + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
    }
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
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const DEFAULT_NAMES: Partial<Record<Colour, string>> = {
  o: "Food",
  g: "Plastics, glass & cans",
  b: "Paper & card",
  k: "Rubbish",
};
const LEGEND: [RegExp, string][] = [
  [/^food/i, "Food"],
  [/^garden/i, "Garden waste"],
  [/^(paper|card)/i, "Paper & card"],
  [/^(plastics?|glass|cans|tins|cartons?)/i, "Plastics, glass & cans"],
  [/^(general|rubbish|refuse|residual|landfill)/i, "Rubbish"],
];

const pad = (n: number) => String(n).padStart(2, "0");
const cy = (w: Box) => (w.y0 + w.y1) / 2;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

interface Header {
  month: number;
  year: number | null;
  box: Box;
}

function headers(words: Box[]): Header[] {
  const out: Header[] = [];
  for (const w of words) {
    const month = MONTHS.indexOf(w.text.toLowerCase().replace(/[^a-z]/g, ""));
    if (month < 0) continue;
    const h = w.y1 - w.y0;
    const year = words.find(
      (v) =>
        /^20\d\d\W?$/.test(v.text) &&
        v.x0 > w.x0 &&
        v.x0 - w.x1 < 3 * h &&
        Math.abs(cy(v) - cy(w)) < h,
    );
    out.push({
      month,
      year: year ? Number(year.text.slice(0, 4)) : null,
      box: { ...w, x1: year ? year.x1 : w.x1 },
    });
  }
  return out;
}

/** Runs of y where a colour fills at least `min` samples across [x0, x1). */
function runs(
  at: ColourAt,
  step: number,
  colour: Colour,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  min: number,
) {
  const out: { y0: number; y1: number }[] = [];
  let start = -1;
  for (let y = y0; y <= y1; y += step) {
    let n = 0;
    for (let x = x0; x < x1; x += step) if (at(x, y) === colour) n++;
    const on = n * step >= min && y < y1;
    if (on && start < 0) start = y;
    if (!on && start >= 0) {
      out.push({ y0: start, y1: y });
      start = -1;
    }
  }
  return out;
}

/**
 * The legend's colours, from bin names printed on coloured boxes above the grid (`top`).
 * A name must sit on a box: "RUBBISH" in a green page title doesn't make green the rubbish bin.
 */
function legendNames(words: Box[], at: ColourAt, top: number, h: number, step: number) {
  const names: Partial<Record<Colour, string>> = {};
  for (const w of words) {
    if (w.y1 > top) continue;
    const name = LEGEND.find(([re]) => re.test(w.text))?.[1];
    if (!name) continue;
    const count: Partial<Record<Colour, number>> = {};
    let total = 0;
    for (let y = w.y0 - h / 2; y <= w.y1 + h / 2; y += step)
      for (let x = w.x0 - h / 2; x <= w.x1 + h / 2; x += step) {
        const c = at(x, y);
        count[c] = (count[c] ?? 0) + 1;
        total++;
      }
    const hue = (["o", "g", "b"] as Colour[])
      .map((c) => [c, count[c] ?? 0] as const)
      .sort((a, b) => b[1] - a[1])[0]!;
    const white = count.w ?? 0;
    const black = count.k ?? 0;
    let colour: Colour | null = null;
    if (hue[1] > white && hue[1] >= total * 0.25) colour = hue[0];
    // A black box: dark all round (white text on it), not dark letters on white paper.
    else if (black >= total * 0.4) colour = "k";
    if (colour && !names[colour]) names[colour] = name;
  }
  return (c: Colour) => names[c] ?? DEFAULT_NAMES[c]!;
}

/** PDFs often store "07" as "0" and "7": joins pieces that touch on the same line. */
export function joinPieces(pieces: Box[]): Box[] {
  const sorted = [...pieces].sort((a, b) =>
    Math.abs(cy(a) - cy(b)) < (a.y1 - a.y0) * 0.3 ? a.x0 - b.x0 : cy(a) - cy(b),
  );
  const out: Box[] = [];
  for (const p of sorted) {
    const prev = out.at(-1);
    const h = p.y1 - p.y0;
    if (
      prev &&
      Math.abs(cy(prev) - cy(p)) < h * 0.3 &&
      p.x0 - prev.x1 > -h * 0.2 &&
      p.x0 - prev.x1 < h * 0.15
    ) {
      out[out.length - 1] = {
        text: prev.text + p.text,
        x0: prev.x0,
        x1: Math.max(prev.x1, p.x1),
        y0: Math.min(prev.y0, p.y0),
        y1: Math.max(prev.y1, p.y1),
      };
    } else out.push({ ...p });
  }
  return out;
}

/**
 * A bin calendar from a PDF: the word boxes are exact, so each day number's own row is
 * read to its right for coloured ticks. `at` is the page drawn in the same coordinates.
 */
export function parseBinPdfGrid(pieces: Box[], at: ColourAt, step = 4): BinCalendar | null {
  const words = joinPieces(pieces);
  const heads = headers(words);
  if (heads.length < 4 || !heads.some((x) => x.year)) return null;
  // Years: printed, or carried on in reading order (top to bottom, then left to right).
  const order = [...heads].sort((a, b) =>
    Math.abs(cy(a.box) - cy(b.box)) < (a.box.y1 - a.box.y0) * 1.5
      ? a.box.x0 - b.box.x0
      : cy(a.box) - cy(b.box),
  );
  let year = order.find((x) => x.year)!.year! - (order.findIndex((x) => x.year) > 0 ? 1 : 0);
  let last = -1;
  for (const x of order) {
    if (x.year) year = x.year;
    else if (last >= 0 && x.month < last) year++;
    x.year = year;
    last = x.month;
  }
  const h = median(heads.map((x) => x.box.y1 - x.box.y0));
  const xs = [...new Set(heads.map((x) => Math.round(x.box.x0)))].sort((a, b) => a - b);
  const gaps = xs
    .slice(1)
    .map((x, i) => x - xs[i]!)
    .filter((g) => g > 4 * h);
  const colW = median(gaps) || 10 * h;
  const nameOf = legendNames(words, at, Math.min(...heads.map((x) => x.box.y0)), h, step);

  const found = new Map<string, { date: string; colours: Set<Colour>; starred: boolean }>();
  for (const w of words) {
    const m = /^(\d{1,2})(\W*)$/.exec(w.text);
    if (!m) continue;
    // Its month: the nearest heading above it, in the same column.
    const head = heads
      .filter((x) => x.box.y1 <= w.y0 + 2 && Math.abs(x.box.x0 - w.x0) < 1.5 * (w.y1 - w.y0))
      .sort((a, b) => b.box.y1 - a.box.y1)[0];
    if (!head || w.y0 - head.box.y1 > 12 * (w.y1 - w.y0)) continue;
    const day = Number(m[1]);
    if (day < 1 || day > daysIn(head.year!, head.month)) continue;
    const date = `${head.year}-${pad(head.month + 1)}-${pad(day)}`;
    // The ticks: colours filling the row to the right of the number, within the column.
    const counts: Partial<Record<Colour, number>> = {};
    const y = cy(w);
    for (let dy = -1; dy <= 1; dy++)
      for (let x = w.x1 + step; x < head.box.x0 + colW * 0.92; x += step) {
        const c = at(x, y + (dy * (w.y1 - w.y0)) / 3);
        counts[c] = (counts[c] ?? 0) + 1;
      }
    const colours = new Set(
      (["o", "g", "b", "k"] as Colour[]).filter(
        (c) => (counts[c] ?? 0) * step >= 0.5 * (w.y1 - w.y0) * 3,
      ),
    );
    if (!colours.size) continue;
    const starred =
      Boolean(m[2]) ||
      words.some(
        (v) =>
          /^\*+$/.test(v.text) &&
          v.x0 >= w.x1 - 2 &&
          v.x0 - w.x1 < w.y1 - w.y0 &&
          Math.abs(cy(v) - y) < w.y1 - w.y0,
      );
    found.set(date, { date, colours, starred });
  }
  const dates = [...found.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (dates.length < 8) return null;

  const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const tally = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dates) tally[dow(d.date)]!++;
  const usual = tally.indexOf(Math.max(...tally));
  const seen = new Map<Colour, number>();
  for (const d of dates) for (const c of d.colours) seen.set(c, (seen.get(c) ?? 0) + 1);
  const streams: BinStream[] = [...seen.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([c, n]) => ({ name: nameOf(c), every: n >= dates.length * 0.8 ? 1 : 2 }));
  return {
    streams,
    collection_day: WEEKDAYS[usual]!,
    put_out_by: null,
    notes: [],
    dates: dates.map((d) => ({
      date: d.date,
      revised: d.starred || dow(d.date) !== usual,
      bins: [...d.colours].map(nameOf),
    })),
  };
}

/**
 * Reads a photographed month-grid bin calendar, or returns null if this isn't one.
 * `at` gives the colour class of a pixel in the same coordinates as the word boxes.
 */
export function parseBinGrid(words: Box[], at: ColourAt, step = 4): BinCalendar | null {
  const all = headers(words);
  // Month headings sit in bands of two or more across the page.
  const bands: Header[][] = [];
  for (const hd of [...all].sort((a, b) => cy(a.box) - cy(b.box))) {
    const h = hd.box.y1 - hd.box.y0;
    const band = bands.find((b) => Math.abs(cy(b[0]!.box) - cy(hd.box)) < 1.5 * h);
    if (band) band.push(hd);
    else bands.push([hd]);
  }
  const grid = bands.filter((b) => b.length >= 2).map((b) => b.sort((x, y) => x.box.x0 - y.box.x0));
  const heads = grid.flat();
  if (heads.length < 4 || !heads.some((x) => x.year)) return null;

  // Years: printed, or carried on from the previous month in reading order.
  let year = heads.find((x) => x.year)!.year! - (heads.findIndex((x) => x.year) > 0 ? 1 : 0);
  let last = -1;
  for (const x of heads) {
    if (x.year) year = x.year;
    else if (last >= 0 && x.month < last) year++;
    x.year = year;
    last = x.month;
  }

  const h = median(heads.map((x) => x.box.y1 - x.box.y0));
  const colW = median(grid.flatMap((b) => b.slice(1).map((x, i) => x.box.x0 - b[i]!.box.x0)));
  const rowH = median(grid.slice(1).map((b, i) => cy(b[0]!.box) - cy(grid[i]![0]!.box)));

  const nameOf = legendNames(words, at, Math.min(...heads.map((x) => x.box.y0)), h, step);

  // Day numbers' height, and the spacing between rows (rows are a week apart).
  const isNum = (w: Box) => /^\d{1,2}(\W|$)/.test(w.text);
  const top0 = Math.min(...heads.map((x) => x.box.y1));
  const numsAll = words.filter((w) => isNum(w) && w.y0 > top0);
  const hn = median(numsAll.map((w) => w.y1 - w.y0)) || h * 0.7;

  interface Block {
    year: number;
    month: number;
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    nums: Box[];
    left: number;
    mids: number[];
  }
  const blocks: Block[] = [];
  for (const [bi, band] of grid.entries()) {
    const nextTop = grid[bi + 1] ? Math.min(...grid[bi + 1]!.map((x) => x.box.y0)) : Infinity;
    for (const [i, hd] of band.entries()) {
      const x0 = hd.box.x0 - h;
      const x1 = band[i + 1] ? band[i + 1]!.box.x0 - h : hd.box.x0 + colW - h;
      const y0 = hd.box.y1 + h / 4;
      const y1 = Math.min(nextTop - h, y0 + (rowH > 0 ? rowH - 2 * h : 12 * h));
      const nums = numsAll.filter(
        (w) => w.x0 >= x0 && w.x0 < x0 + colW / 4 && cy(w) > y0 && cy(w) < y1,
      );
      const left = nums.length ? median(nums.map((w) => w.x1)) + hn / 4 : x0 + colW / 6;
      // Rough row centres: day numbers and coloured cells.
      const mids = nums.map(cy);
      for (const col of ["g", "b", "k"] as Colour[])
        for (const r of runs(at, step, col, left, x1, y0, y1, hn * 0.6))
          if (r.y1 - r.y0 >= hn * 0.5 && r.y1 - r.y0 <= hn * 3) mids.push((r.y0 + r.y1) / 2);
      blocks.push({ year: hd.year!, month: hd.month, x0, x1, y0, y1, nums, left, mids });
    }
  }
  const gaps = blocks.flatMap((b) => {
    const s = [...b.mids].sort((p, q) => p - q);
    return s
      .slice(1)
      .map((m, i) => m - s[i]!)
      .filter((d) => d > 1.6 * hn && d < 4 * hn);
  });
  const S = median(gaps);
  if (!S) return null;

  /** Which colours fill the band around a row. */
  const coloursAt = (b: Block, yc: number) => {
    const count: Partial<Record<Colour, number>> = {};
    let lines = 0;
    for (let y = yc - hn * 0.5; y <= yc + hn * 0.5; y += step) {
      lines++;
      for (let x = b.left; x < b.x1; x += step) {
        const c = at(x, y);
        count[c] = (count[c] ?? 0) + 1;
      }
    }
    return (["o", "g", "b", "k"] as Colour[]).filter(
      (c) => ((count[c] ?? 0) / lines) * step >= hn * 0.7,
    );
  };

  const dates: NonNullable<BinCalendar["dates"]> = [];
  let prev: number | null = null; // UTC ms of the last date
  for (const b of blocks.sort((p, q) => p.year - q.year || p.month - q.month)) {
    if (!b.mids.length) continue;
    // Fit the rows to a lattice a week apart.
    const lo = Math.min(...b.mids);
    const r0 = median(b.mids.map((m) => m - Math.round((m - lo) / S) * S));
    const rows: { y: number; k: number; colours: Colour[]; num: Box | undefined }[] = [];
    for (let k = Math.ceil((b.y0 + hn / 2 - r0) / S); r0 + k * S <= b.y1 - hn / 2; k++) {
      const y = r0 + k * S;
      const colours = coloursAt(b, y);
      const num = b.nums.find((w) => Math.abs(cy(w) - y) < S / 2);
      if (colours.length || num) rows.push({ y, k, colours, num });
    }
    if (!rows.length) continue;
    const k0 = rows[0]!.k;
    const votes = new Map<number, number>();
    for (const r of rows)
      if (r.num) {
        const d = Number(/^\d{1,2}/.exec(r.num.text)![0]);
        if (d >= 1 && d <= 31)
          votes.set(d - 7 * (r.k - k0), (votes.get(d - 7 * (r.k - k0)) ?? 0) + 1);
      }
    let first = [...votes].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0]?.[0];
    if (first === undefined && prev !== null) {
      const next: Date = new Date(prev + 7 * 86_400_000);
      if (next.getUTCMonth() === b.month) first = next.getUTCDate();
    }
    if (first === undefined) continue;
    for (const r of rows) {
      let day = first + 7 * (r.k - k0);
      const printed = r.num ? Number(/^\d{1,2}/.exec(r.num.text)![0]) : null;
      // A printed day a few days off the pattern is a holiday change; keep it.
      if (printed !== null && printed !== day && Math.abs(printed - day) <= 4) day = printed;
      if (day < 1 || day > daysIn(b.year, b.month)) continue;
      prev = Date.UTC(b.year, b.month, day);
      dates.push({
        date: `${b.year}-${pad(b.month + 1)}-${pad(day)}`,
        revised: Boolean(r.num?.text.includes("*")),
        bins: r.colours.map(nameOf),
      });
    }
  }
  if (dates.length < 12) return null;

  // The usual weekday; days off it are holiday changes.
  const count = new Map<number, number>();
  for (const d of dates) {
    const wd = new Date(d.date + "T00:00:00Z").getUTCDay();
    count.set(wd, (count.get(wd) ?? 0) + 1);
  }
  const usual = [...count].sort((a, b) => b[1] - a[1])[0]![0];
  for (const d of dates)
    if (new Date(d.date + "T00:00:00Z").getUTCDay() !== usual) d.revised = true;

  const used = new Map<string, number>();
  for (const d of dates) for (const n of d.bins ?? []) used.set(n, (used.get(n) ?? 0) + 1);
  const streams: BinStream[] = [...used].map(([name, n]) => ({
    name,
    every: n >= dates.length * 0.8 ? 1 : 2,
  }));
  return { collection_day: WEEKDAYS[usual]!, put_out_by: null, streams, dates, notes: [] };
}
