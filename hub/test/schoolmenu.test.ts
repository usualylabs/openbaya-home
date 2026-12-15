import { describe, expect, it } from "vitest";
import {
  looksLikeSchoolMenu,
  mondayOf,
  parseSchoolMenu,
  type PlacedWord,
} from "../src/capture/schoolmenu";

// Invented dishes, laid out like a printed two-week menu: day names down the left, four
// centred columns, allergen numbers under each dish, and the Mondays each week runs beside it.
const COLS = [640, 840, 1040, 1270];
const ROWS = { MONDAY: 786, TUESDAY: 642, WEDNESDAY: 522, THURSDAY: 414, FRIDAY: 300 };
function page(label: string, dishes: Record<string, string[][]>, dates: string[]): PlacedWord[] {
  const words: PlacedWord[] = [{ str: label, x: 830, y: 890, w: 60 }];
  dates.forEach((d, i) => words.push({ str: d, x: 72, y: 630 - i * 30, w: 120 }));
  words.push({ str: "AVAILABLE", x: 406, y: 294, w: 70 }, { str: "DAILY", x: 436, y: 264, w: 40 });
  for (const [day, y] of Object.entries(ROWS)) {
    words.push({ str: day, x: 420, y, w: 60 });
    (dishes[day] ?? []).forEach((lines, c) => {
      lines.forEach((line, i) => {
        const w = line.length * 8;
        words.push({ str: line, x: COLS[c]! - w / 2, y: y + 24 - i * 18, w });
      });
      words.push({ str: c % 2 ? "2, 6" : "A/F", x: COLS[c]! - 12, y: y - 30, w: 24 });
    });
  }
  return words;
}
const WEEK1 = page(
  "Week 1",
  {
    MONDAY: [["Pea & Mint", "Risotto"], ["Veggie Pasta"], ["Garden Salad"], ["Plum Crumble"]],
    TUESDAY: [["Turkey Wrap"], ["Bean Wrap"], ["Corn Cobs"], ["Lemon Cake"]],
    WEDNESDAY: [["Roast Dinner"], ["Nut Roast"], ["Roast Potatoes"], ["Jelly"]],
    THURSDAY: [["Fish Pie"], ["Lentil Pie"], ["Green Beans"], ["Rice Pudding"]],
    FRIDAY: [["Pizza Slice"], ["Cheese Pizza"], ["Wedges"], ["Ice Lolly"]],
  },
  ["06/09/27, 20/09/27,", "04/10/27"],
);
const WEEK2 = page(
  "Week 2",
  {
    MONDAY: [["Mac Cheese"], ["Mac Cheese"], ["Peas"], ["Fruit Pot"]],
    TUESDAY: [["Chilli"], ["Bean Chilli"], ["Rice"], ["Flapjack"]],
    WEDNESDAY: [["Chicken Roast"], ["Quorn Roast"], ["Carrots"], ["Sponge"]],
    THURSDAY: [["Curry"], ["Veg Curry"], ["Naan"], ["Mousse"]],
    FRIDAY: [["Fish Fingers"], ["Veggie Fingers"], ["Chips"], ["Cookie"]],
  },
  ["13/09/27, 29/09/27"],
);

describe("school lunch menu", () => {
  it("knows a menu when it sees one", () => {
    expect(looksLikeSchoolMenu("MENU Week 1 MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY")).toBe(true);
    expect(looksLikeSchoolMenu("Term dates Monday Tuesday Wednesday Thursday Friday")).toBe(false);
  });

  it("reads each week's dishes by day, without the allergen numbers", () => {
    const menu = parseSchoolMenu([WEEK1, WEEK2])!;
    expect(menu.weeks.map((w) => w.label)).toEqual(["Week 1", "Week 2"]);
    expect(menu.weeks[0]!.days.mon).toEqual([
      "Pea & Mint Risotto",
      "Veggie Pasta",
      "Garden Salad",
      "Plum Crumble",
    ]);
    expect(menu.weeks[0]!.days.fri).toEqual(["Pizza Slice", "Cheese Pizza", "Wedges", "Ice Lolly"]);
    expect(menu.weeks[1]!.days.thu).toEqual(["Curry", "Veg Curry", "Naan", "Mousse"]);
    expect(JSON.stringify(menu)).not.toMatch(/A\/F|"2, 6"|AVAILABLE|DAILY/);
  });

  it("reads which Monday each week runs, and flags a date that isn't a Monday", () => {
    const menu = parseSchoolMenu([WEEK1, WEEK2])!;
    expect(menu.schedule.map((s) => [s.start, s.week])).toEqual([
      ["2027-09-06", 0],
      ["2027-09-13", 1],
      ["2027-09-20", 0],
      ["2027-09-27", 1],
      ["2027-10-04", 0],
    ]);
    // 29/09/27 is a Wednesday: kept on its week's Monday, and flagged to check.
    expect(menu.schedule.find((s) => s.printed === "29/09/27")).toMatchObject({ not_monday: true });
    expect(menu.schedule.filter((s) => s.not_monday)).toHaveLength(1);
    expect(mondayOf("2027-09-29")).toBe("2027-09-27");
  });

  it("a page without a weekday table is not a menu", () => {
    expect(parseSchoolMenu([[{ str: "Hello", x: 1, y: 1, w: 10 }]])).toBeNull();
  });
});
