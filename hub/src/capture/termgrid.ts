// School term dates drawn as month grids where only the colour of a day says the school is
// shut (orange holidays, red bank holidays, purple training days), and a * marks an early
// finish. Reads the month headings and day numbers from the PDF's text, and each day's
// colour from the drawn page. Runs on the phone, like the rest of capture.
import type { Box } from "./bingrid";

export type Shut = "holiday" | "bank" | "training";

export interface TermCalendar {
  school: string | null;
  /** Ranges the school is shut, from and to inclusive (YYYY-MM-DD), each with a title. */
  closures: { from: string; to: string; title: string; kind: Shut }[];
  /** Days the school closes early (the * days). */
  early: string[];
  /** "13:30" when the page says when, else null. */
  early_time: string | null;
  first: string;
  last: string;
}

/** A cell's fill: orange, red, purple, or nothing that closes the school. */
export function shutColour(r: number, g: number, b: number): Shut | null {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  if (mx < 80 || (mx - mn) / mx < 0.15) return null; // text, white, grey, pale weekend shading
  const d = mx - mn;
  const hue =
    mx === r
      ? (60 * ((g - b) / d) + 360) % 360
      : mx === g
        ? 60 * ((b - r) / d) + 120
        : 60 * ((r - g) / d) + 240;
  if (hue < 18 || hue >= 340) return "bank";
  if (hue < 60) return "holiday";
  if (hue >= 250 && hue < 340) return "training";
  return null; // green headings, blue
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

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

interface Heading {
  year: number;
  month: number;
  x: number;
  y: number;
}

function headings(words: Box[]): Heading[] {
  const out: Heading[] = [];
  for (const w of words) {
    const month = MONTHS.indexOf(w.text.toLowerCase());
    if (month < 0) continue;
    const h = w.y1 - w.y0;
    const year = words.find(
      (v) =>
        /^20\d\d$/.test(v.text) &&
        Math.abs(v.y1 - w.y1) < h * 0.5 &&
        v.x0 > w.x0 &&
        v.x0 - w.x1 < h * 3,
    );
    if (!year) continue;
    out.push({ year: Number(year.text), month: month + 1, x: (w.x0 + year.x1) / 2, y: w.y1 });
  }
  return out;
}

/**
 * Reads a term-dates page. `colourAt` gives the drawn page's colour at a point. Returns null
 * when the page isn't month grids with coloured closures.
 */
export function parseTermGrid(
  words: Box[],
  colourAt: (x: number, y: number) => [number, number, number],
): TermCalendar | null {
  const heads = headings(words);
  if (heads.length < 3) return null;
  // How far a month's grid reaches sideways: about half the gap to its neighbour.
  const gaps = heads.flatMap((a) =>
    heads.filter((b) => b !== a && Math.abs(b.y - a.y) < 20 && b.x > a.x).map((b) => b.x - a.x),
  );
  const reach = (gaps.length ? Math.min(...gaps) : 600) * 0.55;

  const status = new Map<string, Shut | null>();
  const early = new Set<string>();
  words.forEach((w, i) => {
    const m = /^(\d{1,2})(\*)?$/.exec(w.text);
    if (!m) return;
    const xc = (w.x0 + w.x1) / 2;
    const head = heads
      .filter((hd) => hd.y < w.y0 && Math.abs(hd.x - xc) < reach)
      .sort((a, b) => b.y - a.y)[0];
    if (!head) return;
    const day = Number(m[1]);
    if (day < 1 || day > daysIn(head.year, head.month)) return;
    const date = iso(head.year, head.month, day);
    const next = words[i + 1];
    if (m[2] || (next?.text === "*" && next.x0 - w.x1 < (w.y1 - w.y0) * 0.6)) early.add(date);
    // The cell's fill, just left of the number: numbers sit at a cell's left, so the other
    // sides can be the cell's border or the next day. The digits themselves are black.
    const h = w.y1 - w.y0;
    const votes = [
      colourAt(w.x0 - h * 0.2, w.y1 - h * 0.4),
      colourAt(w.x0 - h * 0.35, w.y1 - h * 0.4),
      colourAt(w.x0 - h * 0.35, w.y1 - h * 0.15),
    ].map(([r, g, b]) => shutColour(r, g, b));
    const found = votes.find((v, j) => v && votes.indexOf(v, j + 1) >= 0) ?? null;
    if (!status.has(date) || found) status.set(date, found);
  });
  if (status.size < 60) return null;

  const dates = [...status.keys()].sort();
  const shut = dates.filter((d) => status.get(d));
  if (!shut.length) return null;

  // Holidays and bank holidays next to each other are one closure; training days stand alone.
  const closures: TermCalendar["closures"] = [];
  for (const date of shut) {
    const kind = status.get(date)!;
    const group = kind === "training" ? "training" : "holiday";
    const last = closures.at(-1);
    const lastGroup = last && (last.kind === "training" ? "training" : "holiday");
    if (last && lastGroup === group && dayMs(date) - dayMs(last.to) <= 3 * 86_400_000) {
      last.to = date;
      if (kind === "holiday") last.kind = "holiday";
    } else closures.push({ from: date, to: date, title: "", kind });
  }
  for (const c of closures) c.title = closureTitle(c);

  const note = words.map((w) => w.text).join(" ");
  const time = /clos\w*\s+at\s+(\d{1,2})(?:[.:](\d{2}))?\s*(am|pm)?/i.exec(note);
  let early_time: string | null = null;
  if (time) {
    let hh = Number(time[1]);
    if (time[3]?.toLowerCase() === "pm" && hh < 12) hh += 12;
    if (!time[3] && hh < 7) hh += 12;
    early_time = `${pad(hh)}:${time[2] ?? "00"}`;
  }
  // The school's name: the first words up to "School" (or Academy, Primary...).
  const KEY = /^(school|academy|college|primary|infants?|juniors?)$/i;
  const named = words.filter(
    (w) => !/^\d|^term$|^dates$|^-$/i.test(w.text) && !MONTHS.includes(w.text.toLowerCase()),
  );
  const k = named.slice(0, 8).findIndex((w) => KEY.test(w.text));
  let stop = k;
  while (stop >= 0 && named[stop + 1] && KEY.test(named[stop + 1]!.text)) stop++;
  const school =
    k >= 0
      ? named
          .slice(0, stop + 1)
          .map((w) => w.text)
          .join(" ")
      : null;
  return {
    school,
    closures,
    early: [...early].filter((d) => !status.get(d)).sort(),
    early_time,
    first: dates[0]!,
    last: dates.at(-1)!,
  };
}

function closureTitle(c: { from: string; to: string; kind: Shut }): string {
  if (c.kind === "training")
    return c.from === c.to ? "Training day, school closed" : "Training days, school closed";
  const days = (dayMs(c.to) - dayMs(c.from)) / 86_400_000 + 1;
  if (c.kind === "bank" && days === 1) return "Bank holiday, school closed";
  const m = Number(c.from.slice(5, 7));
  if (m === 12 || (m === 1 && days > 3)) return "Christmas holidays";
  if ((m === 3 || m === 4) && days > 5) return "Easter holidays";
  if ((m === 7 || m === 8) && days > 14) return "Summer holidays";
  if (days <= 10 && [2, 5, 6, 10].includes(m)) return "Half term";
  return "School closed";
}
