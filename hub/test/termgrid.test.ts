import { describe, expect, it } from "vitest";
import type { Box } from "../src/capture/bingrid";
import { parseTermGrid, shutColour } from "../src/capture/termgrid";

const ORANGE: [number, number, number] = [255, 192, 0];
const RED: [number, number, number] = [255, 0, 0];
const PURPLE: [number, number, number] = [177, 160, 199];
const WHITE: [number, number, number] = [255, 255, 255];
const WEEKEND: [number, number, number] = [220, 230, 241];

const NAMES = [
  "September",
  "October",
  "November",
  "December",
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
];

/** A term-dates page like Hillside's: 12 month grids, 4 across, Monday first. */
function page(colours: Record<string, [number, number, number]>, stars: string[]) {
  const words: Box[] = [];
  const cells: { x: number; y: number; c: [number, number, number] }[] = [];
  const word = (text: string, x: number, y: number) =>
    words.push({ text, x0: x, x1: x + 8 * text.length, y0: y - 12, y1: y });
  for (const w of "Hillside Infant School Term dates 2026 - 2027".split(" ")) word(w, 0, 20);
  NAMES.forEach((name, i) => {
    const year = i < 4 ? 2026 : 2027;
    const month = ((i + 8) % 12) + 1;
    const left = (i % 4) * 400;
    const top = 100 + Math.floor(i / 4) * 300;
    word(name, left + 80, top);
    word(String(year), left + 80 + 8 * name.length + 8, top);
    const first = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (let d = 1; d <= days; d++) {
      const slot = first + d - 1;
      const x = left + (slot % 7) * 40 + 10;
      const y = top + 40 + Math.floor(slot / 7) * 30;
      const date = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      word(stars.includes(date) ? `${d}*` : String(d), x, y);
      cells.push({ x: x - 10, y: y - 22, c: colours[date] ?? (slot % 7 >= 5 ? WEEKEND : WHITE) });
    }
  });
  word("On dates marked * the school will close at 1.30pm", 0, 1100);
  const at = (x: number, y: number) =>
    cells.find((c) => x >= c.x && x < c.x + 40 && y >= c.y && y < c.y + 30)?.c ?? WHITE;
  return { words, at };
}

const range = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
const weekdays = (from: string, to: string) =>
  range(from, to).filter((d) => ![0, 6].includes(new Date(d).getUTCDay()));

describe("term dates grid", () => {
  it("tells closure colours apart", () => {
    expect(shutColour(...ORANGE)).toBe("holiday");
    expect(shutColour(...RED)).toBe("bank");
    expect(shutColour(...PURPLE)).toBe("training");
    expect(shutColour(...WEEKEND)).toBeNull();
    expect(shutColour(0, 176, 80)).toBeNull(); // green heading
  });

  it("reads holidays, training days and early finishes", () => {
    const colours: Record<string, [number, number, number]> = {};
    const paint = (days: string[], c: [number, number, number]) =>
      days.forEach((d) => (colours[d] = c));
    paint(["2026-09-01"], ORANGE);
    paint(weekdays("2026-09-02", "2026-09-04"), PURPLE);
    paint(weekdays("2026-10-26", "2026-10-30"), ORANGE);
    paint(weekdays("2026-12-21", "2026-12-31"), ORANGE);
    paint(["2026-12-25", "2027-01-01"], RED);
    paint(["2027-01-04"], PURPLE);
    paint(["2027-05-03"], RED);
    const { words, at } = page(colours, ["2026-12-18", "2027-03-25"]);
    const cal = parseTermGrid(words, at)!;
    expect(cal.school).toBe("Hillside Infant School");
    expect(cal.early).toEqual(["2026-12-18", "2027-03-25"]);
    expect(cal.early_time).toBe("13:30");
    expect(cal.first).toBe("2026-09-01");
    expect(cal.last).toBe("2027-08-31");
    expect(cal.closures).toEqual([
      { from: "2026-09-01", to: "2026-09-01", kind: "holiday", title: "School closed" },
      {
        from: "2026-09-02",
        to: "2026-09-04",
        kind: "training",
        title: "Training days, school closed",
      },
      { from: "2026-10-26", to: "2026-10-30", kind: "holiday", title: "Half term" },
      { from: "2026-12-21", to: "2027-01-01", kind: "holiday", title: "Christmas holidays" },
      {
        from: "2027-01-04",
        to: "2027-01-04",
        kind: "training",
        title: "Training day, school closed",
      },
      { from: "2027-05-03", to: "2027-05-03", kind: "bank", title: "Bank holiday, school closed" },
    ]);
  });

  it("ignores pages that aren't month grids", () => {
    expect(parseTermGrid([{ text: "hello", x0: 0, x1: 1, y0: 0, y1: 1 }], () => WHITE)).toBeNull();
  });
});
