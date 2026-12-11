import { describe, expect, it } from "vitest";
import { binSchedule, parseBinCalendar } from "../src/capture/bins";
// Text pdf.js reads from two councils' published 2026-27 timetables.
import croydon from "./fixtures/bins-croydon-wednesday-a";
import sutton from "./fixtures/bins-sutton-monday-b";

describe("bin calendar import", () => {
  it("reads a Sutton timetable", () => {
    const cal = parseBinCalendar(sutton)!;
    expect(cal).toMatchObject({ collection_day: "Monday", put_out_by: "6am" });
    expect(cal.streams).toEqual([
      { name: "Food", every: 1 },
      { name: "Paper & card", every: 2 },
      { name: "Plastics, glass & cans", every: 2 },
      { name: "Rubbish", every: 2 },
    ]);
    expect(cal.dates.slice(0, 6)).toEqual([
      { date: "2026-12-07", revised: false },
      { date: "2026-12-14", revised: false },
      { date: "2026-12-21", revised: false },
      { date: "2026-12-30", revised: true },
      { date: "2027-01-06", revised: true },
      { date: "2027-01-12", revised: true },
    ]);
    expect(cal.dates.at(-1)).toEqual({ date: "2027-11-29", revised: false });
    expect(cal.dates).toHaveLength(52);
    expect(cal.notes).toEqual([
      "Real Christmas tree collections start on 6th January. Put your tree out from Wednesday 6th January and it will be collected as soon as possible.",
    ]);
  });

  it("reads a Croydon timetable with its Christmas changes", () => {
    const cal = parseBinCalendar(croydon)!;
    expect(cal).toMatchObject({ collection_day: "Wednesday", put_out_by: "6am" });
    expect(cal.streams.map((s) => s.name)).toEqual([
      "Food",
      "Plastics, glass & cans",
      "Paper & card",
      "Rubbish",
    ]);
    expect(cal.dates.slice(3, 7)).toEqual([
      { date: "2026-12-23", revised: false },
      { date: "2027-01-02", revised: true },
      { date: "2027-01-08", revised: true },
      { date: "2027-01-14", revised: true },
    ]);
    expect(cal.dates).toHaveLength(52);
    expect(cal.notes[0]).toMatch(/11th January/);
  });

  it("alternates fortnightly bins by collection, not by week", () => {
    const cal = parseBinCalendar(croydon)!;
    const plan = binSchedule(cal, ["Plastics, glass & cans"]);
    expect(plan[0]!.bins).toEqual(["Food", "Plastics, glass & cans"]);
    expect(plan[1]!.bins).toEqual(["Food", "Paper & card", "Rubbish"]);
    // The moved Christmas collections keep the pattern going.
    expect(plan[4]).toEqual({
      date: "2027-01-02",
      revised: true,
      bins: ["Food", "Plastics, glass & cans"],
    });
  });

  it("ignores text that isn't a timetable", () => {
    expect(parseBinCalendar("Your blue bin will be collected on Mon 28 Dec")).toBeNull();
    expect(parseBinCalendar("Dentist on Tuesday at 3pm")).toBeNull();
  });
});
