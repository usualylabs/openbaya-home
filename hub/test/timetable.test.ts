import { describe, expect, it } from "vitest";
import { parseTimetable, parseTimetableText, timesIn } from "../src/capture/timetable";
import { cutAtRules, photoText, spaced } from "../src/capture/photo";
import { parseCapture } from "../src/capture/parse";
import { type ReceiptWord, wordRows } from "../src/capture/receipt";

// Every name and address here is invented.
type Corners = ReceiptWord["corners"];
const today = "2026-12-31";

/** A table drawn as the photo reader gives it: a box for each cell, left to right. */
function table(rows: string[][], x = [0, 96, 192, 530, 620], lean = 0) {
  const words = rows.flatMap((r, i) =>
    r.flatMap((text, j) => {
      if (!text) return [];
      const [x0, y0] = [x[j]! + 4, i * 29 + 5 + x[j]! * lean];
      const x1 = Math.min(x0 + text.length * 7, (x[j + 1] ?? 1000) - 3);
      const y = y0 + (x1 - x0) * lean;
      return [
        { text, confidence: 0.95, corners: [x0, y0, x1, y, x1, y + 18, x0, y0 + 18] as Corners },
      ];
    }),
  );
  return wordRows(words);
}
const read = (rows: string[][], x?: number[], lean?: number) =>
  parseTimetable(table(rows, x, lean), { today });

const REHEARSALS = [
  ["Date", "Day", "Venue", "Time", "Group"],
  ["Jan-03", "Sunday", "AB1 2CD ( Robin Home )", "3 to 5 PM", "Everyone"],
  ["Jan-08", "Friday", "AB1 2CD (Robin Home)", "830 PM to 10 PM", "Group 1"],
  ["Jan-10", "Sunday", "AB1 2CD (Robin Home)", "3 to 5 PM", "Everyone"],
  ["Jan-17", "", "AB1 2CD (Robin Home)", "3 to 5 PM", "Group2"],
  ["Jan-22", "Friday", "TBD", "8 30 PM to 10 PM", "Everyone"],
  ["Jan-23", "Saturday", "Floor Hiring in Maple Hall", "TBD", "Everyone"],
  ["Jan-24", "Sunday", "FINAL PERFORMANCE", "", ""],
];

describe("a table of dates", () => {
  for (const lean of [0, 0.02, -0.02])
    it(`gives one event a row${lean ? `, tilted ${lean}` : ""}`, () => {
      const got = read(REHEARSALS, undefined, lean)!;
      expect(
        got.rows.map((r) => [r.date, r.start_time, r.end_time, r.location, r.group, r.title]),
      ).toEqual([
        ["2027-01-03", "15:00", "17:00", "AB1 2CD (Robin Home)", null, null],
        ["2027-01-08", "20:30", "22:00", "AB1 2CD (Robin Home)", "Group 1", null],
        ["2027-01-10", "15:00", "17:00", "AB1 2CD (Robin Home)", null, null],
        ["2027-01-17", "15:00", "17:00", "AB1 2CD (Robin Home)", "Group 2", null],
        ["2027-01-22", "20:30", "22:00", null, null, null],
        ["2027-01-23", null, null, "Floor Hiring in Maple Hall", null, null],
        ["2027-01-24", null, null, null, null, "Final performance"],
      ]);
      expect(got.groups).toEqual(["Group 1", "Group 2"]);
      expect(got.rows.map((r) => r.notes)).toEqual([
        null,
        null,
        null,
        null,
        "Place to be confirmed",
        "Time to be confirmed",
        null,
      ]);
      expect(got.rows.every((r) => r.check === null)).toBe(true);
    });

  it("says so when the weekday and the date don't agree", () => {
    const got = read([
      ["Date", "Day", "Venue"],
      ["3 Jan", "Sunday", "Hall"],
      ["10 Jan", "Sunday", "Hall"],
      ["18 Jan", "Sunday", "Hall"],
    ])!;
    expect(got.rows.map((r) => r.check)).toEqual([
      null,
      null,
      "The table says Sunday, but this date is a Monday.",
    ]);
  });

  it("reads fixtures with a title, a kick-off and numeric dates", () => {
    const got = read(
      [
        ["Under 9s spring fixtures"],
        ["Date", "Opponent", "Venue", "Kick off"],
        ["16/01/27", "Oakfield Rovers", "Home", "10:30"],
        ["23/01/27", "Birch Town", "Away", "9.45am"],
        ["30/01/27", "Elm Park", "Home", "2"],
      ],
      [0, 120, 320, 460],
    )!;
    expect(got.heading).toBe("Under 9s spring fixtures");
    expect(got.rows.map((r) => [r.date, r.title, r.location, r.start_time])).toEqual([
      ["2027-01-16", "Oakfield Rovers", "Home", "10:30"],
      ["2027-01-23", "Birch Town", "Away", "09:45"],
      ["2027-01-30", "Elm Park", "Home", "14:00"],
    ]);
  });

  it("reads a list without headings, over the new year", () => {
    const got = read(
      [
        ["Sat 12 Dec 2026", "Carol practice", "6pm - 7.30pm"],
        ["Sat 19 Dec", "Carol concert", "5pm"],
        ["Sat 9 Jan", "First class back", "10am-11am"],
      ],
      [0, 200, 400],
    )!;
    expect(got.rows.map((r) => [r.date, r.title, r.start_time, r.end_time])).toEqual([
      ["2026-12-12", "Carol practice", "18:00", "19:30"],
      ["2026-12-19", "Carol concert", "17:00", null],
      ["2027-01-09", "First class back", "10:00", "11:00"],
    ]);
  });

  it("keeps wrapped words with their row", () => {
    const w = (text: string, x: number, y: number) => ({
      text,
      confidence: 1,
      corners: [x, y, x + text.length * 7, y, x + text.length * 7, y + 16, x, y + 16] as Corners,
    });
    const got = parseTimetable(
      wordRows([
        w("Date", 0, 0),
        w("Event", 120, 0),
        w("Time", 400, 0),
        w("5 Feb", 0, 40),
        w("Museum trip, bring a", 120, 32),
        w("packed lunch", 120, 50),
        w("9am", 400, 40),
        w("12 Feb", 0, 90),
        w("Cake sale", 120, 90),
        w("3.15pm", 400, 90),
      ]),
      { today },
    )!;
    expect(got.rows.map((r) => r.title)).toEqual([
      "Museum trip, bring a packed lunch",
      "Cake sale",
    ]);
  });

  it("reads days that run together, and separate start and end columns", () => {
    const got = read(
      [
        ["Date", "Activity", "Start", "Finish"],
        ["15 Feb to 19 Feb", "Half-term camp", "9", "3"],
        ["22 Feb", "Swimming gala", "10.30", "12.30"],
      ],
      [0, 200, 400, 500],
    )!;
    expect(got.rows.map((r) => [r.date, r.end_date, r.title, r.start_time, r.end_time])).toEqual([
      ["2027-02-15", "2027-02-19", "Half-term camp", "09:00", "15:00"],
      ["2027-02-22", null, "Swimming gala", "10:30", "12:30"],
    ]);
  });

  it("reads one pasted from a spreadsheet, empty cells and all", () => {
    const got = parseTimetableText(REHEARSALS.map((r) => r.join("\t")).join("\n"), { today })!;
    expect(got.rows).toHaveLength(7);
    expect(got.rows[3]).toMatchObject({
      date: "2027-01-17",
      start_time: "15:00",
      group: "Group 2",
    });
  });

  it("reads one from a PDF, which gives every word on its own", () => {
    const x = [0, 96, 192, 447, 618];
    const words = REHEARSALS.flatMap((r, i) =>
      r.flatMap((text, j) =>
        [...text.matchAll(/\S+/g)].map((m) => {
          const [x0, y0] = [x[j]! + 4 + m.index * 7, i * 29];
          const x1 = x0 + m[0].length * 7;
          return { text: m[0], corners: [x0, y0, x1, y0, x1, y0 + 18, x0, y0 + 18] as Corners };
        }),
      ),
    );
    const got = parseTimetable(wordRows(words), { today })!;
    expect(got.rows).toHaveLength(7);
    expect(got.rows[1]).toMatchObject({
      date: "2027-01-08",
      start_time: "20:30",
      end_time: "22:00",
      location: "AB1 2CD (Robin Home)",
      group: "Group 1",
    });
    expect(got.rows[6]).toMatchObject({ title: "Final performance", location: null });
  });

  it("leaves letters and messages alone", () => {
    const letters = [
      "Dear parents,\nThe trip is on 12 January 2027 at 9am.\nPlease pay by 5 January.\nThank you",
      "12 January is the school fair.\nCome along!",
      "Hi! Party on Saturday 3 to 5pm at Robin's, RSVP by 2 Jan",
    ];
    for (const t of letters) {
      const lines = t.split("\n").map((text, i) => [{ text, x0: 0, x1: text.length * 7, y0: i * 25, y1: i * 25 + 16 }]); // prettier-ignore
      expect(parseTimetable(lines, { today })).toBeNull();
      expect(parseTimetableText(t, { today })).toBeNull();
    }
  });
});

describe("times as people write them", () => {
  const cases: [string, string | null, string | null][] = [
    ["3 to 5 PM", "15:00", "17:00"],
    ["8 30 PM to 10 PM", "20:30", "22:00"],
    ["830 PM to 10 PM", "20:30", "22:00"],
    ["11 to 1 pm", "11:00", "13:00"],
    ["10-11.30am", "10:00", "11:30"],
    ["10am - 2", "10:00", "14:00"],
    ["19:30 - 21:00", "19:30", "21:00"],
    ["3:15 - 4:15", "15:15", "16:15"],
    ["l0 PM", "22:00", null],
    ["12 noon to 1pm", "13:00", null],
    ["Ages 5-7", null, null],
    ["Room 12", null, null],
    ["Year 3 to 5", null, null],
  ];
  for (const [text, start, end] of cases)
    it(text, () => expect(timesIn(text)).toMatchObject({ start, end }));
});

describe("before and after the photo is read", () => {
  it("cuts a piece of print where a table's line runs through it", () => {
    const [w, h] = [200, 40];
    const px = new Uint8ClampedArray(w * h * 4).fill(255);
    const ink = (x: number, y: number) => px.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
    for (let y = 0; y < h; y++) ink(100, y);
    // A letter's upright stops where the print does.
    for (let y = 12; y < 28; y++) ink(40, y);
    const got = cutAtRules([{ x: 10, y: 10, width: 180, height: 20 }], px, w, h);
    expect(got).toHaveLength(2);
    expect(got[0]!.x + got[0]!.width).toBeLessThanOrEqual(100);
    expect(got[1]!.x).toBeGreaterThanOrEqual(100);
  });

  it("puts back spaces the reader dropped, but not in postcodes", () => {
    expect(spaced("Group2")).toBe("Group 2");
    expect(spaced("AB1 2CD")).toBe("AB1 2CD");
    expect(spaced("Covid19")).toBe("Covid 19");
  });

  it("reads an o in a time or a price as a nought", () => {
    expect(spaced("back by 3:3opm")).toBe("back by 3:30pm");
    expect(spaced("1Oam to 4.oopm")).toBe("10am to 4.00pm");
    expect(spaced("costs £12.50o each")).toBe("costs £12.50 each");
    expect(spaced("£2.5o")).toBe("£2.50");
    expect(spaced("go to Room 2 or 3")).toBe("go to Room 2 or 3");
  });

  it("keeps paragraphs apart", () => {
    const at = (text: string, y: number) => ({
      text,
      confidence: 1,
      corners: [0, y, 200, y, 200, y + 16, 0, y + 16] as Corners,
    });
    const got = photoText([
      at("Dear all,", 0),
      at("One line", 60),
      at("and the next", 82),
      at("Bye", 140),
    ]);
    expect(got).toBe("Dear all,\n\nOne line\nand the next\n\nBye");
  });

  it("knows May: 'the 3rd' in May isn't June", () => {
    const got = parseCapture("Dentist on the 3rd", { now: new Date(2027, 3, 20) });
    expect(got.date).toBe("2027-05-03");
  });
});
