import { describe, expect, it } from "vitest";
import { parseCapture } from "../src/capture/parse";
import { call, setUpHome } from "./helpers";

// Monday 7 December 2026, 10:00 London.
const now = new Date("2026-12-07T10:00:00Z");
const people = ["Alex", "Sam", "Maya", "Leo"];
const parse = (text: string) => parseCapture(text, { now, people });

describe("capture parser", () => {
  it("reads a WhatsApp party invite", () => {
    const d = parse(
      "Hi all! Priya is turning 7 🎉 Party on Saturday 19th Dec, 2-4pm at Jump Zone, Riverside Way, Leeds LS1 4AB. Would love Maya to come!",
    );
    expect(d).toMatchObject({
      date: "2026-12-19",
      start_time: "14:00",
      end_time: "16:00",
      all_day: false,
      kind: "birthday",
      person_names: ["Maya"],
    });
    expect(d.location).toBe("Jump Zone, Riverside Way, Leeds LS1 4AB");
    expect(d.title).toMatch(/^Priya is turning 7/);
    expect(d.prep.map((p) => p.title)).toContain("Buy a present");
  });

  it("reads a GP appointment text", () => {
    const d = parse(
      "Your appointment with Dr Shah at Park Lane Surgery is confirmed for Tue 15 Dec 2026 at 09:40. Reply CANCEL to cancel.",
    );
    expect(d).toMatchObject({ date: "2026-12-15", start_time: "09:40", kind: "appointment" });
    expect(d.title).toMatch(/appointment with Dr Shah/i);
  });

  it("reads a school letter with a labelled venue", () => {
    const d = parse(
      "Dear Parents and Carers,\nYear 3 Nativity Performance\nWhen: Thursday 17 December, 2:15pm\nWhere: School hall\nChildren should wear their costumes.",
    );
    expect(d).toMatchObject({
      title: "Year 3 Nativity Performance",
      date: "2026-12-17",
      start_time: "14:15",
      location: "School hall",
      kind: "school",
    });
  });

  it("treats a date with no time as all day, and relative days from today", () => {
    const d = parse("Non-uniform day this Friday, £1 donation");
    expect(d).toMatchObject({
      title: "Non-uniform day",
      date: "2026-12-11",
      all_day: true,
      kind: "school",
    });
    expect(d.amount).toBeNull();
  });

  it("reads a renewal with its price", () => {
    const d = parse(
      "Your car insurance policy renews on 14 March 2027. Last year you paid £412.50. Your renewal quote is £455.20.",
    );
    expect(d).toMatchObject({
      title: "Car insurance renewal",
      date: "2027-03-14",
      kind: "renewal",
      amount: 412.5,
      provider: null,
      all_day: true,
    });
    expect(d.prep[0]).toEqual({ title: "Compare quotes", days_before: 30 });
  });

  it("reads a renewal letter's provider but never its policy number", () => {
    const d = parse(
      "Acme Insure\nDear Alex,\nYour home insurance with Acme Insure is due for renewal on 1 February 2027.\nPolicy number: AB123456\nLast year you paid £289.00.",
    );
    expect(d).toMatchObject({
      title: "Home insurance renewal",
      date: "2027-02-01",
      provider: "Acme Insure",
      amount: 289,
      location: null,
    });
    expect(JSON.stringify(d)).not.toContain("AB123456");
  });

  it("names other renewals by what they are", () => {
    expect(parse("Your TV Licence expires on 31 May 2027").title).toBe("TV licence renewal");
    expect(parse("Reminder: MOT due 3 April 2027 for your car").title).toBe("MOT renewal");
  });

  it("reads a bin message without inventing a place", () => {
    const d = parse(
      "Christmas collections: your blue recycling bin will be collected on Mon 28 Dec",
    );
    expect(d).toMatchObject({ date: "2026-12-28", kind: "bin", location: null });
  });

  it("takes the title from the dated line, not the letterhead", () => {
    const d = parse(
      "Oakfield Primary School\n\nDear Parents,\n\nChristmas Jumper Day is on Friday 18 December.\nPlease bring a £2 donation.\n\nMrs Patel, Year 3",
    );
    expect(d).toMatchObject({
      title: "Christmas Jumper Day",
      date: "2026-12-18",
      all_day: true,
      kind: "school",
    });
  });

  it("doesn't read a time after a comma as the year", () => {
    const d = parse(
      "Hi all! Leo's football training moves to Sunday 13 Dec, 10-11am at Hyde Park pitches.",
    );
    expect(d).toMatchObject({
      date: "2026-12-13",
      start_time: "10:00",
      end_time: "11:00",
      location: "Hyde Park",
      person_names: ["Leo"],
    });
    expect(d.title).toBe("Leo's football training");
  });

  it("uses UK day-month order", () => {
    expect(parse("Dentist 05/01/2027 at 3pm").date).toBe("2027-01-05");
  });

  it("reads times and days the way a family says them", () => {
    const now = new Date("2026-12-24T10:00:00"); // a Thursday
    for (const [text, date, start, end] of [
      ["Party Saturday at 2", "2026-12-26", "14:00", null],
      ["Party from 2 to 4 on Saturday", "2026-12-26", "14:00", "16:00"],
      ["Open day Saturday 10 to 2", "2026-12-26", "10:00", "14:00"],
      ["Swimming Tuesday at half past 4", "2026-12-29", "16:30", null],
      ["Swimming Tuesday at quarter to 5", "2026-12-29", "16:45", null],
      ["Swimming Tuesday at quarter past five", "2026-12-29", "17:15", null],
      ["Dentist on the 3rd at 9.15", "2027-01-03", "09:15", null],
      ["Party on Tuesday the 5th at 3", "2027-01-05", "15:00", null],
      ["Parents evening on Tuesday", "2026-12-29", null, null],
      ["Parents' evening Tuesday at 6", "2026-12-29", "18:00", null],
      ["Film night on Friday", "2026-12-25", null, null],
      // Said plainly, it stays as said.
      ["Flight Tuesday at 6am", "2026-12-29", "06:00", null],
      ["Flight Tuesday at 02:00", "2026-12-29", "02:00", null],
      ["Airport Tuesday at 6 in the morning", "2026-12-29", "06:00", null],
      ["Assembly Friday morning at 9.15", "2026-12-25", "09:15", null],
      ["Club Tuesday evening at 7", "2026-12-29", "19:00", null],
      ["Party 2-4pm Saturday 2 January", "2027-01-02", "14:00", "16:00"],
    ] as const) {
      const d = parseCapture(text, { now });
      expect([d.date, d.start_time, d.end_time], text).toEqual([date, start, end]);
    }
  });

  it("leaves fields empty when it can't tell", () => {
    const d = parse("Can someone remember to call Grandma?");
    expect(d).toMatchObject({ date: null, start_time: null, all_day: false, kind: "other" });
    expect(d.title).toMatch(/call Grandma/);
  });
});

describe("event kinds", () => {
  it("stores kind, notes, how it was captured and small details", async () => {
    const home = await setUpHome();
    const post = (body: unknown) => call("POST", "/api/v0/events", { token: home.token, body });
    const made = await post({
      title: "Car insurance renewal",
      starts_at: "2027-03-14",
      all_day: true,
      kind: "renewal",
      notes: "Last year £412.50",
      captured_via: "paste",
      meta: { amount: 412.5, provider: "Acme Insure" },
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      kind: "renewal",
      captured_via: "paste",
      meta: { amount: 412.5, provider: "Acme Insure" },
    });
    const patched = await call("PATCH", `/api/v0/events/${made.body.id}`, {
      token: home.token,
      body: { title: "Car insurance renews" },
    });
    expect(patched.body).toMatchObject({ kind: "renewal", notes: "Last year £412.50" });

    const plain = await post({ title: "Swim", starts_at: "2027-01-05T10:00:00Z" });
    expect(plain.body).toMatchObject({ kind: "other", captured_via: null, meta: null });
    expect(
      (await post({ title: "x", starts_at: "2027-01-05", all_day: true, kind: "party" })).body
        .error,
    ).toBe("bad_kind");
    expect(
      (await post({ title: "x", starts_at: "2027-01-05", all_day: true, meta: { a: { b: 1 } } }))
        .body.error,
    ).toBe("bad_meta");
  });
});
