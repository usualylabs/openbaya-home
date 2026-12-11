import { describe, expect, it } from "vitest";
import {
  binSchedule,
  colourClass,
  parseBinGrid,
  parseBinPdfGrid,
  type Colour,
} from "../src/capture";
import { binGridColours, binGridWords } from "./fixtures/bin-grid";
import { pdfGrids } from "./fixtures/bin-pdf";

const rows = binGridColours.map((r) =>
  r.replace(/(\D)(\d*)/g, (_, c: string, n: string) => c.repeat(n ? Number(n) : 1)),
);
const at = (x: number, y: number) =>
  (rows[Math.floor(y / 4)]?.[Math.floor(x / 4)] ?? ".") as Colour;

describe("bin calendar photographed as month grids", () => {
  const cal = parseBinGrid(binGridWords, at, 4)!;

  it("finds a year of Wednesday collections", () => {
    expect(cal).not.toBeNull();
    expect(cal.collection_day).toBe("Wednesday");
    expect(cal.dates.length).toBe(52);
    expect(cal.dates[0]!.date).toBe("2026-12-02");
    expect(cal.dates.at(-1)!.date).toBe("2027-11-24");
  });

  it("reads which bins go out from the colours", () => {
    const plan = binSchedule(cal, []);
    const byDate = Object.fromEntries(plan.map((d) => [d.date, d.bins]));
    expect(byDate["2026-12-02"]).toEqual(
      expect.arrayContaining(["Food", "Paper & card", "Rubbish"]),
    );
    expect(byDate["2026-12-09"]).toEqual(
      expect.arrayContaining(["Food", "Plastics, glass & cans"]),
    );
    expect(plan.every((d) => d.bins.includes("Food"))).toBe(true);
  });

  it("flags the holiday changes", () => {
    const moved = cal.dates.filter((d) => d.revised).map((d) => d.date);
    expect(moved).toEqual(expect.arrayContaining(["2027-01-02", "2027-01-08", "2027-01-14"]));
  });

  it("classes dark green as green, not black", () => {
    expect(colourClass(30, 90, 50)).toBe("g");
    expect(colourClass(20, 20, 20)).toBe("k");
  });
});

describe("bin calendar PDFs drawn as month grids", () => {
  const read = (key: keyof typeof pdfGrids) => {
    const { words, rows } = pdfGrids[key];
    const full = rows.map((r) =>
      r.replace(/(\D)(\d*)/g, (_, c: string, n: string) => c.repeat(n ? Number(n) : 1)),
    );
    const at = (x: number, y: number) =>
      (full[Math.floor(y / 4)]?.[Math.floor(x / 4)] ?? ".") as Colour;
    const boxes = words.map(([text, x0, y0, x1, y1]) => ({ text, x0, y0, x1, y1 }));
    return parseBinPdfGrid(boxes, at, 4)!;
  };
  const day = (cal: ReturnType<typeof read>, date: string) =>
    [...cal.dates.find((d) => d.date === date)!.bins!].sort();

  it("reads Sutton's Monday B calendar, digits split into pieces and all", () => {
    const cal = read("sutton");
    expect(cal.collection_day).toBe("Monday");
    expect(cal.dates.length).toBe(52);
    expect(day(cal, "2026-12-07")).toEqual(["Food", "Plastics, glass & cans", "Rubbish"]);
    expect(day(cal, "2026-12-14")).toEqual(["Food", "Paper & card"]);
    const moved = cal.dates.filter((d) => d.revised).map((d) => d.date);
    expect(moved).toEqual(expect.arrayContaining(["2026-12-30", "2027-01-06", "2027-01-12"]));
  });

  it("reads Croydon's Wednesday A calendar, not taking the green title for a bin", () => {
    const cal = read("croydon");
    expect(cal.collection_day).toBe("Wednesday");
    expect(cal.dates.length).toBe(52);
    expect(day(cal, "2026-12-02")).toEqual(["Food", "Paper & card", "Rubbish"]);
    expect(day(cal, "2026-12-09")).toEqual(["Food", "Plastics, glass & cans"]);
  });
});
