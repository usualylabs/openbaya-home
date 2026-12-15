// A school lunch menu: usually two or three weeks, each a table of Monday to Friday rows with a
// few dishes across, repeated through the term. The text alone loses the table, so this reads
// the words with their positions on the page. Runs on the phone, like the rest of capture.

export interface PlacedWord {
  str: string;
  x: number;
  /** Up the page, as PDF coordinates go. */
  y: number;
  w: number;
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri";
export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri"];

export interface MenuWeek {
  label: string;
  /** The dishes for each day, in the order they're printed across. */
  days: Record<Weekday, string[]>;
}

export interface SchoolMenu {
  weeks: MenuWeek[];
  /** Which week runs from which Monday, read from the dates printed with each week. */
  schedule: { start: string; week: number; printed: string; not_monday: boolean }[];
}

const DAY_NAMES: Record<string, Weekday> = {
  monday: "mon",
  tuesday: "tue",
  wednesday: "wed",
  thursday: "thu",
  friday: "fri",
};

/** Allergen numbers and marks under a dish: "2, 6", "A/F", "(Cheese) 6". */
const ALLERGENS = /^(\([^)]*\)\s*)?[\d,\s]*$|^a\s*\/\s*f$/i;

/** Is this text a lunch menu laid out by weekday? */
export function looksLikeSchoolMenu(text: string): boolean {
  const days = ["monday", "tuesday", "wednesday", "thursday", "friday"].filter((d) =>
    new RegExp(`\\b${d}\\b`, "i").test(text),
  ).length;
  return days >= 4 && /\bmenu\b|\blunch/i.test(text) && /\bweek\s*\d\b/i.test(text);
}

function isoFrom(printed: string): string | null {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(printed);
  if (!m) return null;
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[1])));
  if (d.getUTCMonth() !== Number(m[2]) - 1) return null;
  return d.toISOString().slice(0, 10);
}

/** The Monday of the week a date is in. */
export function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function readPage(words: PlacedWord[], index: number): { week: MenuWeek; dates: string[] } | null {
  const labels = words
    .map((w) => ({ ...w, day: DAY_NAMES[w.str.trim().toLowerCase()] }))
    .filter((w) => w.day);
  if (labels.length < 4) return null;
  labels.sort((a, b) => b.y - a.y);
  const labelRight = Math.max(...labels.map((l) => l.x + l.w));
  // Each row runs halfway to the next day's name.
  const gap = (labels[0]!.y - labels[labels.length - 1]!.y) / (labels.length - 1);
  const bands = labels.map((l, i) => ({
    day: l.day!,
    top: i === 0 ? l.y + gap / 2 : (labels[i - 1]!.y + l.y) / 2,
    bottom: i === labels.length - 1 ? l.y - gap / 2 : (labels[i + 1]!.y + l.y) / 2,
  }));
  const cells = words.filter(
    (w) => w.x > labelRight + 20 && w.str.trim() && !ALLERGENS.test(w.str.trim()),
  );
  // Columns from where each piece of text is centred: dishes are centred in their cells.
  const centres = [...new Set(cells.map((w) => Math.round(w.x + w.w / 2)))].sort((a, b) => a - b);
  const columns: number[][] = [];
  for (const c of centres) {
    const last = columns[columns.length - 1];
    if (last && c - last[last.length - 1]! < 90) last.push(c);
    else columns.push([c]);
  }
  const columnOf = (w: PlacedWord) => {
    const c = Math.round(w.x + w.w / 2);
    return columns.findIndex((col) => col.includes(c));
  };
  const days = Object.fromEntries(WEEKDAYS.map((d) => [d, [] as string[]])) as MenuWeek["days"];
  for (const band of bands) {
    const inRow = cells.filter((w) => w.y <= band.top && w.y > band.bottom);
    columns.forEach((_, ci) => {
      const text = inRow
        .filter((w) => columnOf(w) === ci)
        .sort((a, b) => b.y - a.y || a.x - b.x)
        .map((w) => w.str.trim())
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) days[band.day].push(text);
    });
  }
  const label =
    words.map((w) => /^week\s*(\d+)$/i.exec(w.str.trim())).find(Boolean)?.[0] ??
    `Week ${index + 1}`;
  // Dates printed beside the table say which Mondays this week runs.
  const side = words
    .filter((w) => w.x + w.w < labels[0]!.x)
    .map((w) => w.str)
    .join(" ");
  const dates = [...side.matchAll(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g)].map((m) => m[0]);
  return { week: { label: label.replace(/\s+/, " "), days }, dates };
}

/** Reads each page that has a Monday-to-Friday table as one week of the menu. */
export function parseSchoolMenu(pages: PlacedWord[][]): SchoolMenu | null {
  const weeks: MenuWeek[] = [];
  const schedule: SchoolMenu["schedule"] = [];
  pages.forEach((words) => {
    const read = readPage(words, weeks.length);
    if (!read) return;
    const week = weeks.push(read.week) - 1;
    for (const printed of read.dates) {
      const iso = isoFrom(printed);
      if (!iso) continue;
      const start = mondayOf(iso);
      schedule.push({ start, week, printed, not_monday: start !== iso });
    }
  });
  if (!weeks.length) return null;
  schedule.sort((a, b) => a.start.localeCompare(b.start));
  return { weeks, schedule };
}
