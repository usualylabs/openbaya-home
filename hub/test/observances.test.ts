import { describe, expect, it } from "vitest";
import { parseBinCalendar } from "../src/capture/bins";
import { mergeReadings } from "../src/capture/layout";
import { knownName, parseObservanceGrid, parseObservanceList } from "../src/capture/observances";
import * as fx from "./fixtures/mandir-ocr";

const now = new Date("2026-12-08T10:00:00Z");

describe("festival calendar import", () => {
  it("reads a table with a full date on each line", () => {
    const text = [
      "Shri Ganesh Mandir - Festivals 2027 (dates for London)",
      "Date Day Festival",
      "14 Jan 2027 Thursday Makar Sankranti / Pongal",
      "06 Mar 2027 Saturday Maha Shivaratri",
      "22 Mar 2027 Monday Holi",
      "07 Apr 2027 Wednesday Ugadi / Gudi Padwa",
      "15 Apr 2027 Thursday Rama Navami",
      "04 Sep 2027 Saturday Ganesh Chaturthi",
      "29 Oct 2027 Friday Deepavali (Lakshmi Puja 18:05)",
    ].join("\n");
    expect(parseObservanceList(text, now)).toEqual([
      { date: "2027-01-14", name: "Makar Sankranti / Pongal" },
      { date: "2027-03-06", name: "Maha Shivaratri" },
      { date: "2027-03-22", name: "Holi" },
      { date: "2027-04-07", name: "Ugadi / Gudi Padwa" },
      { date: "2027-04-15", name: "Rama Navami" },
      { date: "2027-09-04", name: "Ganesh Chaturthi" },
      { date: "2027-10-29", name: "Deepavali (Lakshmi Puja)" },
    ]);
  });

  it("reads month headings followed by day rows", () => {
    const text = [
      "January 2027",
      "14 Thu Pongal",
      "25 Mon Thai Poosam",
      "February 2027",
      "11th - Vasant Panchami",
      "March 2027",
      "06 Sat Maha Shivaratri",
      "22 | Holi",
      "April 2027",
      "14 Wed Puthandu (Tamil New Year)",
    ].join("\n");
    expect(parseObservanceList(text, now)?.map((o) => `${o.date} ${o.name}`)).toEqual([
      "2027-01-14 Pongal",
      "2027-01-25 Thai Poosam",
      "2027-02-11 Vasant Panchami",
      "2027-03-06 Maha Shivaratri",
      "2027-03-22 Holi",
      "2027-04-14 Puthandu (Tamil New Year)",
    ]);
  });

  it("isn't fooled by ordinary messages or bin calendars", () => {
    expect(parseObservanceList("Party on Saturday 19 Dec at 2pm", now)).toBeNull();
    expect(
      parseObservanceList(
        "Dentist 5 Jan 2027\nSchool starts 6 Jan 2027\nSwim 7 Jan 2027\nNot enough here",
        now,
      ),
    ).toBeNull();
    expect(parseBinCalendar("14 Jan 2027 Thursday Makar Sankranti / Pongal")).toBeNull();
  });
});

describe("a London mandir's calendar, photographed (2026 samples)", () => {
  const now = new Date("2026-01-05T10:00:00Z");
  const dated = (list: { date: string; name: string }[] | null) =>
    list?.map((o) => `${o.date} ${o.name}`) ?? [];

  it("pairs each date in the bilingual boxes with the English name beside it", () => {
    const got = dated(parseObservanceList(fx.festivalBoxesText, now));
    expect(got).toEqual(
      expect.arrayContaining([
        "2026-04-01 Panguni Utharam",
        "2026-04-14 Tamil New Year",
        "2026-04-19 Akshaya Thrithiyai",
        "2026-05-01 Chitra Poornima",
        "2026-07-11 Sani Pradosham",
        "2026-08-13 Aadi Amavasai",
        "2026-08-14 Aadi Pooram",
        "2026-08-21 Varalakshmi Viradham",
      ]),
    );
    // Nothing invented from OCR noise.
    expect(got.every((o) => o.startsWith("2026-0"))).toBe(true);
  });

  it("reads a grid with observances down the side and months across", () => {
    const got = dated(parseObservanceGrid(mergeReadings([fx.gridObservanceRows.dark]), now));
    expect(got).toEqual(
      expect.arrayContaining([
        "2026-01-15 Pradosham",
        "2026-03-30 Pradosham",
        "2026-11-22 Pradosham",
        "2026-07-10 Karthigai",
        "2026-01-03 Nadarajar Abishekam",
        "2026-08-26 Nadarajar Abishekam",
      ]),
    );
    expect(got.length).toBeGreaterThanOrEqual(30);
    expect(got.filter((o) => o.endsWith("Pradosham")).length).toBeGreaterThanOrEqual(18);
  });

  it("reads a grid with months down the side and observances across", () => {
    const got = dated(parseObservanceGrid(mergeReadings([fx.gridMonthRows.dark]), now));
    expect(got).toEqual(
      expect.arrayContaining([
        "2026-01-10 Krishna Paksha Ashtami",
        "2026-01-14 Ekadashi",
        "2026-01-24 Sashti",
        "2026-01-27 Krithika",
        "2026-01-28 Sukla Paksha Dasami",
        "2026-03-18 Amavasya",
        "2026-05-30 Purnima",
        "2026-12-15 Sashti",
      ]),
    );
    expect(got.length).toBeGreaterThanOrEqual(55);
    // A column whose heading couldn't be read is left out rather than given a
    // neighbour's name: 8 Jan is Uttaram on this calendar, not Dasami.
    expect(got).not.toContain("2026-01-08 Sukla Paksha Dasami");
  });

  it("leaves a single day's page and a part-photo alone", () => {
    expect(parseObservanceList(fx.dailyPageText, now)).toBeNull();
    expect(parseObservanceGrid(mergeReadings([fx.dailyPage.dark]), now)).toBeNull();
    expect(parseObservanceGrid(mergeReadings([fx.festivalBoxes.dark]), now)).toBeNull();
  });

  it("knows common spellings", () => {
    expect(knownName("Prodosham")).toBe("Pradosham");
    expect(knownName("Korthigai")).toBe("Karthigai");
    expect(knownName("Pumima")).toBe("Purnima");
    expect(knownName("Abishekam")).toBe("Nadarajar Abishekam");
    expect(knownName("School play")).toBe("School play");
  });
});
