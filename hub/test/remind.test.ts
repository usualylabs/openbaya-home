import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { dueAt } from "../src/remind";
import { call, setUpHome } from "./helpers";

const TZ = "Europe/London";

describe("per-event reminders", () => {
  it("works out when each reminder is due", () => {
    const timed = { starts_at: "2027-01-08T16:30:00Z", all_day: false };
    expect(new Date(dueAt(timed, "1h", TZ)).toISOString()).toBe("2027-01-08T15:30:00.000Z");
    expect(new Date(dueAt(timed, "4h", TZ)).toISOString()).toBe("2027-01-08T12:30:00.000Z");
    expect(new Date(dueAt(timed, "eve", TZ)).toISOString()).toBe("2027-01-07T19:00:00.000Z");
    expect(new Date(dueAt(timed, "morning", TZ)).toISOString()).toBe("2027-01-08T08:00:00.000Z");
    // British Summer Time: 7 pm local is 6 pm UTC.
    const summer = { starts_at: "2027-06-10", all_day: true };
    expect(new Date(dueAt(summer, "eve", TZ)).toISOString()).toBe("2027-06-09T18:00:00.000Z");
    expect(new Date(dueAt(summer, "1d", TZ)).toISOString()).toBe("2027-06-09T08:00:00.000Z");
  });

  it("saves the reminders chosen for an event, and rejects unknown ones", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Dentist", starts_at: "2027-01-08T10:00:00Z", remind: ["1d", "1h"] },
    });
    expect(res.body.remind).toEqual(["1d", "1h"]);
    const bad = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "x", starts_at: "2027-01-08T10:00:00Z", remind: ["3h"] },
    });
    expect(bad.status).toBe(400);
  });

  it("makes a birthday repeat every year, reminding the evening before and that morning", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Priya's birthday", kind: "birthday", all_day: true, starts_at: "2026-03-04" },
    });
    expect(res.body.remind).toEqual(["eve", "morning"]);
    expect(res.body.series_id).toBeTruthy();
    const { results } = await env.DB.prepare(
      "SELECT starts_at, remind FROM event WHERE title = ? ORDER BY starts_at",
    )
      .bind("Priya's birthday")
      .all<{ starts_at: string; remind: string }>();
    expect(results.map((r) => r.starts_at)).toContain("2027-03-04");
    expect(JSON.parse(results[1]!.remind)).toEqual(["eve", "morning"]);
  });
});

describe("birthday reminders and gifts", () => {
  it("finds the name in a birthday and the gifts still owed to them", async () => {
    const { birthdayName, giftsOwed } = await import("../src/remind");
    expect(birthdayName("Priya's birthday")).toBe("Priya");
    expect(birthdayName("Grandma birthday")).toBe("Grandma");
    expect(birthdayName("Dentist")).toBeNull();
    const home = await setUpHome();
    await call("POST", "/api/v0/gifts", {
      token: home.token,
      body: { from_name: "Priya's family", what: "Lego set" },
    });
    await call("POST", "/api/v0/gifts", {
      token: home.token,
      body: { from_name: "Priyanka", what: "Book" },
    });
    const view = await call("GET", "/api/v0/household", { token: home.token });
    expect(await giftsOwed(env, view.body.id, "Priya")).toEqual(["Lego set"]);
  });
});

describe("reminder choices", () => {
  it("accepts every reminder at once", async () => {
    const { readRemind, REMIND_CODES } = await import("../src/remind");
    expect(JSON.parse(readRemind([...REMIND_CODES])!)).toHaveLength(REMIND_CODES.length);
  });
});

describe("thank-you nudge", () => {
  it("nudges once, the evening after a gift, unless we've said thanks", async () => {
    const { runThankYous } = await import("../src/remind");
    const home = await setUpHome();
    const hh = (await call("GET", "/api/v0/household", { token: home.token })).body.id as string;
    const gift = async (from_name: string, received_on: string, thanked_on: string | null = null) =>
      call("POST", "/api/v0/gifts", {
        token: home.token,
        body: { from_name, what: "Flowers", received_on, thanked_on },
      });
    await gift("Priya", "2027-01-07");
    await gift("Sam", "2027-01-07", "2027-01-07");
    await gift("Old friend", "2026-12-01");
    const ctx = { env, householdId: hh, tz: TZ } as unknown as Parameters<typeof runThankYous>[1];
    const nudged = async () =>
      (await env.DB.prepare(
        "SELECT count(*) AS n FROM notification_log WHERE target_key LIKE 'thanks:%'",
      ).first<{ n: number }>())!.n;
    const before = await nudged();
    await runThankYous(env, ctx, Date.parse("2027-01-08T17:00:00Z")); // 5 pm: too early
    expect(await nudged()).toBe(before);
    await runThankYous(env, ctx, Date.parse("2027-01-08T18:05:00Z"));
    await runThankYous(env, ctx, Date.parse("2027-01-08T18:20:00Z"));
    expect(await nudged()).toBe(before + 1);
  });
});
