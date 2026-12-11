// Reading order for photos laid out in boxes (M5, issue #69). Tesseract reads straight
// across a page, so a planner with three columns of cards comes out with lines from
// different days mixed together. This takes the word boxes it reports instead, cuts the
// page at its widest blank gaps (a recursive XY-cut), and reads each piece on its own.
// It also merges two readings of the same photo, so white text on coloured boxes counts.

export interface OcrWord {
  text: string;
  conf: number; // 0-100
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const MIN_CONF = 55;

/**
 * A second image for light text on coloured boxes: each pixel's lowest colour channel
 * (white text stays high, any coloured box drops), split at the threshold that best
 * separates the two (Otsu's method), with the light text turned black on white.
 * Works on RGBA pixels in place, as from a canvas.
 */
export function lightTextMask(rgba: Uint8ClampedArray | Uint8Array): void {
  const n = rgba.length / 4;
  const low = new Uint8Array(n);
  const hist = new Array<number>(256).fill(0);
  for (let i = 0; i < n; i++) {
    const v = Math.min(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
    low[i] = v;
    if (v >= 48) hist[v]!++; // borders and dark text don't pick the threshold
  }
  let sum = 0;
  let counted = 0;
  for (let t = 0; t < 256; t++) [sum, counted] = [sum + t * hist[t]!, counted + hist[t]!];
  let below = 0;
  let belowSum = 0;
  let best = 0;
  let threshold = 160;
  for (let t = 0; t < 256; t++) {
    below += hist[t]!;
    if (!below || below === counted) continue;
    belowSum += t * hist[t]!;
    const m0 = belowSum / below;
    const m1 = (sum - belowSum) / (counted - below);
    const between = below * (counted - below) * (m0 - m1) ** 2;
    if (between > best) [best, threshold] = [between, t];
  }
  for (let i = 0; i < n; i++) {
    const v = low[i]! > threshold ? 0 : 255;
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
}

const overlap = (a: OcrWord, b: OcrWord) => {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  const smaller = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
  return smaller > 0 ? (w * h) / smaller : 0;
};

/** Keeps confident words from every reading; where two overlap, the more confident one. */
export function mergeReadings(readings: OcrWord[][]): OcrWord[] {
  const words = readings
    .flatMap((r, reading) => r.map((w) => ({ w, reading })))
    .filter(({ w }) => w.conf >= MIN_CONF && /[a-z0-9]/i.test(w.text) && w.x1 > w.x0 && w.y1 > w.y0)
    .sort((a, b) => b.w.conf - a.w.conf);
  const kept: typeof words = [];
  for (const c of words)
    if (!kept.some((k) => k.reading !== c.reading && overlap(k.w, c.w) > 0.4)) kept.push(c);
  return kept.map((k) => k.w);
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

/** Blank bands between word boxes along one axis, widest first: [size, position]. */
function gaps(words: OcrWord[], axis: "x" | "y"): [number, number][] {
  const spans = words
    .map((w) => (axis === "x" ? [w.x0, w.x1] : [w.y0, w.y1]) as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const found: [number, number][] = [];
  let end = spans[0]?.[1] ?? 0;
  for (const [start, stop] of spans.slice(1)) {
    if (start > end) found.push([start - end, (start + end) / 2]);
    end = Math.max(end, stop);
  }
  return found.sort((a, b) => b[0] - a[0]);
}

/** Words grouped into lines, top to bottom. */
function rows(words: OcrWord[], height: number): OcrWord[][] {
  const sorted = [...words].sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1));
  const rows: OcrWord[][] = [];
  for (const w of sorted) {
    const mid = (w.y0 + w.y1) / 2;
    const row = rows.at(-1);
    const rowMid = row ? median(row.map((r) => (r.y0 + r.y1) / 2)) : -Infinity;
    if (row && Math.abs(mid - rowMid) < height * 0.5) row.push(w);
    else rows.push([w]);
  }
  return rows;
}

/** Words that sit on one line, left to right. */
function lines(words: OcrWord[], height: number): string[] {
  return rows(words, height).map((r) =>
    r
      .sort((a, b) => a.x0 - b.x0)
      .map((w) => w.text)
      .join(" "),
  );
}

const splitAt = (words: OcrWord[], byX: boolean, at: number) => [
  words.filter((w) => (byX ? w.x1 : w.y1) <= at),
  words.filter((w) => (byX ? w.x1 : w.y1) > at),
];

/**
 * Where a gutter between columns is: wider than the space between words, with lines of
 * text on both sides (a wide gap inside one justified line is not a gutter).
 */
function gutter(words: OcrWord[], height: number): number | null {
  const [widest] = gaps(words, "x");
  if (!widest || widest[0] < height * 0.9) return null;
  const [left, right] = splitAt(words, true, widest[1]);
  return rows(left!, height).length >= 2 && rows(right!, height).length >= 2 ? widest[1] : null;
}

function cut(words: OcrWord[], height: number, out: string[][]): void {
  if (words.length > 1) {
    // Columns first, so each card is read whole.
    const x = gutter(words, height);
    let parts = x === null ? null : splitAt(words, true, x);
    if (!parts) {
      // Rows next: prefer a gap that leaves columns to split on one side (a wide card
      // under a row of narrow ones), else the widest gap between lines.
      const ys = gaps(words, "y").filter(([size]) => size >= height * 0.8);
      const pick =
        ys.find(([, at]) => splitAt(words, false, at).some((p) => gutter(p, height) !== null)) ??
        ys[0];
      if (pick) parts = splitAt(words, false, pick[1]);
    }
    if (parts) {
      for (const p of parts) cut(p, height, out);
      return;
    }
  }
  if (words.length) out.push(lines(words, height));
}

const letters = (w: OcrWord) => w.text.replace(/[^a-z0-9]/gi, "").length;

/**
 * Drops specks read from pictures: a word of one or two characters with no real word
 * beside it on its line. "2 egg whites" keeps its 2; a stray "Vo" by a drawing goes.
 */
function dropSpecks(words: OcrWord[], height: number): OcrWord[] {
  return words.filter(
    (w) =>
      letters(w) >= 3 ||
      words.some(
        (o) =>
          o !== w &&
          letters(o) >= 3 &&
          Math.abs(o.y0 + o.y1 - w.y0 - w.y1) < height &&
          Math.max(o.x0 - w.x1, w.x0 - o.x1) < height * 1.5,
      ),
  );
}

/** Text in reading order: each box's lines together, boxes separated by a blank line. */
export function layoutText(found: OcrWord[]): string {
  if (!found.length) return "";
  const height = median(found.map((w) => w.y1 - w.y0)) || 1;
  const words = dropSpecks(found, height);
  const blocks: string[][] = [];
  cut(words, height, blocks);
  return blocks.map((b) => b.join("\n")).join("\n\n");
}
