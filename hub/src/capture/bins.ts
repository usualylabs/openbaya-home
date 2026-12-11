// Bin calendar import (M3, issue #53): reads a council collection timetable, as text
// from its PDF or a photo, into a list of collection dates and the bins collected.
// Free and offline like the rest of capture. Councils mark which bin goes out which
// week with colour, which text can't carry, so the person says which bins go out on
// the first date and the fortnightly bins alternate from there.

export interface BinStream {
  name: string; // "Food", "Paper & card"
  every: 1 | 2; // weeks
}

export interface BinCalendar {
  collection_day: string | null; // "Monday"
  put_out_by: string | null; // "6am"
  streams: BinStream[];
  // YYYY-MM-DD, in order. `bins` is set when the timetable shows which bins go out
  // (photos of colour-coded grids); otherwise they alternate from the first week.
  dates: { date: string; revised: boolean; bins?: string[] }[];
  notes: string[]; // e.g. Christmas tree collections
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

// Bins councils commonly name, and how to show them.
const STREAM_NAMES: [RegExp, string][] = [
  [/\bfood\b/i, "Food"],
  [/\bgarden\b/i, "Garden waste"],
  [/paper|card/i, "Paper & card"],
  [/plastic|glass|cans|tins|cartons|mixed recycling/i, "Plastics, glass & cans"],
  [/rubbish|general waste|refuse|residual|landfill/i, "Rubbish"],
];

const pad = (n: number) => String(n).padStart(2, "0");

/** Reads a timetable, or returns null when the text isn't one. */
export function parseBinCalendar(input: string): BinCalendar | null {
  const text = input.replace(/\r\n?/g, "\n");
  if (!/\b(collection|bin|recycling|rubbish|waste)\b/i.test(text)) return null;

  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const dates: BinCalendar["dates"] = [];
  let month = -1;
  let year = 0;
  let headerEnd = -1;
  for (const [i, line] of lines.entries()) {
    const heading = /^([A-Za-z]+)\s+(20\d\d)$/.exec(line);
    const m = heading ? MONTHS.indexOf(heading[1]!.toLowerCase()) : -1;
    if (heading && m >= 0) {
      if (headerEnd < 0) headerEnd = i;
      month = m;
      year = Number(heading[2]);
      continue;
    }
    // PDFs often space out digits ("0 7", "0 6* *"); asterisks mark a changed day.
    const day = /^(\d)\s?(\d)?\s*(\*[\s*]*)?$/.exec(line);
    if (month >= 0 && day) {
      const d = Number(day[1]! + (day[2] ?? ""));
      if (d >= 1 && d <= 31)
        dates.push({ date: `${year}-${pad(month + 1)}-${pad(d)}`, revised: Boolean(day[3]) });
    }
  }
  if (dates.length < 6) return null;

  // Streams are listed before the first month as "NAME … Every WEEK / Every 2 WEEKS".
  const header = lines.slice(0, headerEnd).join(" ");
  const streams: BinStream[] = [];
  const re = /([A-Z][A-Z&,:\s]+?)\s+Every\s+(\d\s+)?WEEKS?\b/g;
  for (let m = re.exec(header); m; m = re.exec(header)) {
    const label = m[1]!.replace(/^.*\b(?:TIMETABLE|6AM)\b/i, "");
    const name = STREAM_NAMES.find(([rule]) => rule.test(label))?.[1];
    if (name && !streams.some((s) => s.name === name))
      streams.push({ name, every: m[2] && Number(m[2]) === 2 ? 2 : 1 });
  }

  const day = /collection day is\s+([A-Za-z]+)/i.exec(text)?.[1];
  const by = /bins? out by\s+(\d{1,2}(?::\d{2})?\s*[ap]m)/i.exec(text)?.[1];
  // Christmas notes: the sentence that mentions them and, if it follows, "Put your tree out…".
  const flat = text.replace(/\s+/g, " ").replace(/(\d)\s(\d)/g, "$1$2");
  const notes: string[] = [];
  for (const m of flat.matchAll(
    /(?:real )?christmas tree collections?[^.]*\.|bank holiday[^.]*\./gi,
  )) {
    let note = m[0];
    const next = /^\s*(put your tree out[^.]*\.)/i.exec(flat.slice(m.index! + note.length));
    if (next) note += ` ${next[1]}`;
    notes.push(note.charAt(0).toUpperCase() + note.slice(1));
  }
  return {
    collection_day: day ? day[0]!.toUpperCase() + day.slice(1).toLowerCase() : null,
    put_out_by: by ? by.replace(/\s+/g, "") : null,
    streams,
    dates: dates.sort((a, b) => a.date.localeCompare(b.date)),
    notes: notes.slice(0, 3),
  };
}

/**
 * Which bins go out on each date. Weekly bins every time; fortnightly bins ticked
 * for the first date go on the 1st, 3rd, 5th… collections, the others in between.
 * Counting collections, not weeks, keeps it right when Christmas moves a day.
 */
export function binSchedule(
  cal: BinCalendar,
  firstWeek: string[],
): { date: string; bins: string[]; revised: boolean }[] {
  return cal.dates.map((d, i) => ({
    date: d.date,
    revised: d.revised,
    bins:
      d.bins ??
      cal.streams
        .filter((s) => s.every === 1 || firstWeek.includes(s.name) === (i % 2 === 0))
        .map((s) => s.name),
  }));
}
