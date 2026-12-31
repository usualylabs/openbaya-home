// Helpers between the photo reader (receipt-worker.js) and the parsers: cutting boxes at a
// table's ruled lines before they're read, and laying out what was read as text or words.
import type { OcrWord } from "./layout";
import { wordRows, type PrintBox, type ReceiptWord } from "./receipt";

/** What the reader gives back: a piece of print, its corners and how sure it is (0-1). */
export type PhotoWord = ReceiptWord & { confidence: number };

export interface FoundBox {
  x: number;
  y: number;
  width: number;
  height: number;
  points?: { x: number; y: number }[];
}

/**
 * Tight cells ("10 PM|Everyone") are found as one piece of print and read as a jumble. A ruled
 * line is a thin upright stroke that runs on above and below the print, which no letter does, so
 * boxes are cut there. Works on RGBA pixels; a line may lean a little.
 */
export function cutAtRules<T extends FoundBox>(
  boxes: T[],
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): (T | FoundBox)[] {
  const lum = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return rgba[i]! * 0.3 + rgba[i + 1]! * 0.59 + rgba[i + 2]! * 0.11;
  };
  return boxes.flatMap((b): (T | FoundBox)[] => {
    if (b.width < b.height * 2) return [b];
    // A box on a slope is left alone: cut upright, its print would be lost.
    if (b.points && b.points.length > 1) {
      const [p, q] = b.points as [{ x: number; y: number }, { x: number; y: number }];
      if (Math.abs(q.y - p.y) > b.height * 0.35) return [b];
    }
    const arm = Math.max(2, Math.round(b.height / 8));
    const y0 = Math.max(0, Math.round(b.y - b.height * 0.25));
    const y1 = Math.min(height - 1, Math.round(b.y + b.height * 1.25));
    const need = (y1 - y0 + 1) * 0.93;
    const isRule = (x: number) => {
      // Darker (or lighter) than both sides, all the way down, leaning at most a little.
      for (const sign of [1, -1])
        for (const lean of [0, -0.04, 0.04]) {
          let hits = 0;
          for (let y = y0; y <= y1; y++) {
            const at = Math.round(x + (y - (y0 + y1) / 2) * lean);
            if (at - arm < 0 || at + arm >= width) break;
            const here = sign * lum(at, y);
            const beside = Math.min(sign * lum(at - arm, y), sign * lum(at + arm, y));
            const near = Math.max(sign * lum(at - arm, y), sign * lum(at + arm, y));
            // Print may touch one side of the line, never both.
            if (here < beside - 18 || here < near - 60) hits++;
          }
          if (hits >= need) return true;
        }
      return false;
    };
    const cuts: number[] = [];
    const end = Math.round(b.x + b.width);
    for (let x = Math.max(0, Math.round(b.x)); x <= end; x++)
      if (isRule(x)) {
        let to = x;
        while (to + 1 <= end && isRule(to + 1)) to++;
        cuts.push((x + to) / 2);
        x = to + 1;
      }
    if (!cuts.length || cuts.length > 12) return [b];
    const edges = [b.x, ...cuts, b.x + b.width];
    const pad = Math.max(1, Math.round(arm / 2));
    const parts: FoundBox[] = [];
    for (let i = 1; i < edges.length; i++) {
      const x0 = Math.round(edges[i - 1]! + (i > 1 ? pad : 0));
      const x1 = Math.round(edges[i]! - (i < edges.length - 1 ? pad : 0));
      if (x1 - x0 < b.height * 0.5) continue;
      parts.push({ x: x0, y: b.y, width: x1 - x0, height: b.height });
    }
    return parts.length ? parts : [b];
  });
}

/**
 * Print the reader ran together or misread: "Group2" is "Group 2", and an "o" in a time or a
 * price is a nought ("3:3opm", "£12.5o"), or nothing when the pence are already there.
 */
export const spaced = (text: string) =>
  text
    .replace(/(\d[:.])[oO]{2}(?![a-z]{3})/g, "$100")
    .replace(/(\d[:.]\d\d)[oO](?=\D|$)/g, "$1")
    .replace(/(\d[:.]?\d?)[oO](?=\s*[ap]\.?m\b)/gi, "$10")
    .replace(/(\d[:.])[oO](?=[\doO])/g, "$10")
    .replace(/(\d[:.]\d)[oO](?![a-z])/gi, "$10")
    .replace(/\b([A-Z][a-z]{3,}|[A-Z][a-z]{2}(?=\d{1,2}\b))(\d{1,2})\b/g, "$1 $2")
    .replace(/([a-z]{2}[,;:!?])(?=[A-Za-z])/g, "$1 ")
    .replace(/([A-Za-z0-9]{2})\((?=[A-Z])/g, "$1 (")
    .replace(/\s{2,}/g, " ")
    .trim();

/** The words with the page's tilt taken out, so the gaps between lines can be compared. */
function levelled(words: PhotoWord[]): PhotoWord[] {
  const slopes = words
    .map(({ corners: c }) => ({ run: c[2] - c[0], rise: c[3] - c[1], high: c[7] - c[1] }))
    .filter((s) => s.run > s.high * 4)
    .map((s) => s.rise / s.run)
    .sort((a, b) => a - b);
  const tilt = slopes[slopes.length >> 1] ?? 0;
  if (Math.abs(tilt) < 0.003) return words;
  return words.map((w) => ({
    ...w,
    corners: w.corners.map((v, i, c) => (i % 2 ? v - tilt * c[i - 1]! : v)) as PhotoWord["corners"],
  }));
}

/** What was read as text: a line for each line of print, a blank line where there's a gap. */
export function photoText(words: PhotoWord[]): string {
  const rows = wordRows(levelled(words.filter((w) => w.confidence >= 0.5)));
  if (!rows.length) return "";
  const high = (r: PrintBox[]) => Math.max(...r.map((c) => c.y1 - c.y0));
  const heights = rows.map(high).sort((a, b) => a - b);
  const usual = heights[heights.length >> 1]!;
  const mid = (r: PrintBox[]) => r.reduce((a, c) => a + (c.y0 + c.y1) / 2, 0) / r.length;
  // The usual step from one line to the next; more than that is a new paragraph.
  const steps = rows.slice(1).map((r, i) => mid(r) - mid(rows[i]!));
  const usualStep =
    [...steps].sort((a, b) => a - b)[Math.floor((steps.length - 1) * 0.35)] ?? usual;
  return rows
    .map((r, i) => {
      const gap = i > 0 && steps[i - 1]! > Math.max(usualStep * 1.45, usual * 1.6);
      return (gap ? "\n" : "") + r.map((c) => spaced(c.text)).join(" ");
    })
    .join("\n");
}

/** Lines of print as single words with their own boxes, for the calendar and menu readers. */
export function photoWords(words: PhotoWord[]): OcrWord[] {
  return words.flatMap((w) => {
    const xs = [0, 2, 4, 6].map((i) => w.corners[i]!);
    const ys = [1, 3, 5, 7].map((i) => w.corners[i]!);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    const text = spaced(w.text);
    const each = (x1 - x0) / Math.max(1, text.length);
    return [...text.matchAll(/\S+/g)].map((m) => ({
      text: m[0],
      conf: w.confidence * 100,
      x0: x0 + m.index * each,
      x1: x0 + (m.index + m[0].length) * each,
      y0,
      y1,
    }));
  });
}
