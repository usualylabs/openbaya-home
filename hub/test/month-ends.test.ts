import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextOccurrence } from "../src/recur";
import { datesBetween, topUpSeries } from "../src/series";
import { call, setUpHome, testEnv } from "./helpers";

// "Every month" on the 29th, 30th or 31st falls on the last day of a shorter month and goes back to
// its own day after, as Money's repeats do. Today is 15 January 2027 throughout.

beforeEach(
  () => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T09:00:00Z") }),
);
afterEach(() => void vi.useRealTimers());

const MONTHLY = "FREQ=MONTHLY";

describe("The dates themselves", () => {
  it.each([
    ["2027-01-31", ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"]],
    ["2027-01-30", ["2027-02-28", "2027-03-30", "2027-04-30", "2027-05-30", "2027-06-30"]],
    ["2027-01-29", ["2027-02-28", "2027-03-29", "2027-04-29", "2027-05-29", "2027-06-29"]],
    ["2027-01-28", ["2027-02-28", "2027-03-28", "2027-04-28", "2027-05-28", "2027-06-28"]],
    ["2028-01-31", ["2028-02-29", "2028-03-31", "2028-04-30", "2028-05-31", "2028-06-30"]],
  ])("from %s", (from, dates) => {
    expect(datesBetween(MONTHLY, from, from, `${from.slice(0, 4)}-06-30`)).toEqual(dates);
  });
  it("crosses the year, and keeps every other month, an end date and a number of times", () => {
    expect(datesBetween(MONTHLY, "2027-11-30", "2027-11-30", "2028-03-31")).toEqual([
      "2027-12-30",
      "2028-01-30",
      "2028-02-29",
      "2028-03-30",
    ]);
    expect(datesBetween(`${MONTHLY};INTERVAL=2`, "2026-12-31", "2026-12-31", "2027-06-30")).toEqual(
      ["2027-02-28", "2027-04-30", "2027-06-30"],
    );
    expect(nextOccurrence(`${MONTHLY};UNTIL=20270228`, "2027-01-31", "2027-01-31")).toBe(
      "2027-02-28",
    );
    expect(nextOccurrence(`${MONTHLY};UNTIL=20270227`, "2027-01-31", "2027-01-31")).toBeNull();
    expect(nextOccurrence(`${MONTHLY};COUNT=2`, "2027-01-31", "2027-02-28")).toBeNull();
  });
  it("a rule that names its own days is left as it says", () => {
    expect(nextOccurrence(`${MONTHLY};BYDAY=-1FR`, "2027-01-29", "2027-01-29")).toBe("2027-02-26");
    expect(nextOccurrence(`${MONTHLY};BYMONTHDAY=31`, "2027-01-31", "2027-01-31")).toBe(
      "2027-03-31",
    );
  });
});

const days = async (title: string) =>
  (
    await testEnv.DB.prepare("SELECT starts_at FROM event WHERE title = ? ORDER BY starts_at")
      .bind(title)
      .all<{ starts_at: string }>()
  ).results.map((e) => e.starts_at.slice(0, 10));

async function rent(more: object = {}) {
  const home = await setUpHome();
  const r = await call("POST", "/api/v0/events", {
    token: home.token,
    body: { title: "Rent", all_day: true, starts_at: "2027-01-31", repeat: "monthly", ...more },
  });
  expect(r.status).toBe(201);
  const on = (method: string, path: string, body?: unknown) =>
    call(method, `/api/v0/${path}`, { token: home.token, body });
  const idOn = async (day: string) =>
    (await testEnv.DB.prepare("SELECT id FROM event WHERE title = 'Rent' AND starts_at LIKE ?")
      .bind(`${day}%`)
      .first<{ id: string }>())!.id;
  return { on, idOn, series: r.body.series_id as string };
}

describe("Events every month", () => {
  it("a payment on the 31st is there every month, still marked as a payment", async () => {
    await rent({ meta: { payment: true } });
    expect((await days("Rent")).slice(0, 5)).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
      "2027-05-31",
    ]);
    const feb = await testEnv.DB.prepare(
      "SELECT json_extract(meta, '$.payment') AS p FROM event WHERE starts_at = '2027-02-28'",
    ).first<{ p: number }>();
    expect(feb!.p).toBe(1);
  });
  it("keeps its local time through the clock change, and stops at its last day", async () => {
    await rent({ all_day: false, starts_at: "2027-01-31T18:00:00Z", repeat_until: "2027-04-30" });
    const { results } = await testEnv.DB.prepare(
      "SELECT starts_at FROM event WHERE title = 'Rent' ORDER BY starts_at",
    ).all<{ starts_at: string }>();
    expect(results.map((r) => r.starts_at.slice(0, 16))).toEqual([
      "2027-01-31T18:00",
      "2027-02-28T18:00",
      "2027-03-31T17:00",
      "2027-04-30T17:00",
    ]);
  });
  it("repeats made before this get their missing months once, from today, and none taken out since", async () => {
    const { on, idOn, series } = await rent({ repeat_until: "2027-06-30" });
    // As an older version left it: only the months with a 31st.
    await testEnv.DB.prepare("DELETE FROM event WHERE substr(starts_at, 9, 2) != '31'").run();
    await testEnv.DB.prepare("UPDATE event_series SET short_months = 0 WHERE id = ?")
      .bind(series)
      .run();
    vi.setSystemTime(new Date("2027-03-02T09:00:00Z"));
    await topUpSeries(testEnv);
    const filled = ["2027-01-31", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"];
    expect(await days("Rent")).toEqual(filled); // February has gone by
    await on("DELETE", `events/${await idOn("2027-04-30")}`);
    await topUpSeries(testEnv);
    expect(await days("Rent")).toEqual(filled.filter((d) => d !== "2027-04-30"));
  });
  it("moved to the 27th, then to the 31st: right each time, none missed or doubled", async () => {
    const { on, idOn, series } = await rent();
    const later = async (day: string, to: string) => {
      const r = await on("PATCH", `events/${await idOn(day)}`, {
        starts_at: to,
        scope: "following",
      });
      expect(r.status).toBe(200);
      // A year on, the hub adds more by itself.
      const row = await testEnv.DB.prepare("SELECT generated_to FROM event_series WHERE id = ?")
        .bind(series)
        .first<{ generated_to: string }>();
      expect(row!.generated_to >= (await days("Rent")).at(-1)!).toBe(true);
    };
    await later("2027-02-28", "2027-02-27");
    expect((await days("Rent")).slice(0, 4)).toEqual([
      "2027-01-31",
      "2027-02-27",
      "2027-03-27",
      "2027-04-27",
    ]);
    await later("2027-03-27", "2027-03-31");
    vi.setSystemTime(new Date("2027-06-15T09:00:00Z"));
    await topUpSeries(testEnv);
    const all = await days("Rent");
    expect(all.slice(0, 5)).toEqual([
      "2027-01-31",
      "2027-02-27",
      "2027-03-31",
      "2027-04-30",
      "2027-05-31",
    ]);
    const months = all.map((d) => d.slice(0, 7));
    expect(new Set(months).size).toBe(months.length);
    expect(months.at(-1)).toBe("2028-05");
    expect(months).toHaveLength(17);
    expect(all).toContain("2028-02-29");
  });
  it("one date moved by hand keeps its distance when the rest move", async () => {
    const { on, idOn } = await rent();
    await on("PATCH", `events/${await idOn("2027-04-30")}`, { starts_at: "2027-04-20" });
    await on("PATCH", `events/${await idOn("2027-02-28")}`, {
      starts_at: "2027-02-26",
      scope: "following",
    });
    expect((await days("Rent")).slice(1, 5)).toEqual([
      "2027-02-26",
      "2027-03-26",
      "2027-04-18",
      "2027-05-26",
    ]);
  });
});

describe("The database change", () => {
  it("marks only monthly repeats and to-dos past the 28th, and gives a to-do its day", async () => {
    const { on, series } = await rent();
    const db = testEnv.DB;
    for (const [title, due_on, recurrence] of [
      ["Late", "2027-01-31", MONTHLY],
      ["Early", "2027-01-28", MONTHLY],
      ["Daily", "2027-01-31", "FREQ=DAILY"],
    ])
      await on("POST", "chores", { title, due_on, recurrence });
    await db.prepare("UPDATE chore SET month_day = NULL").run();
    const change = testEnv.TEST_MIGRATIONS.find((m) => m.name.startsWith("0048"))!;
    const updates = change.queries.filter((q) => /^\s*(--.*\s+)*UPDATE/.test(q));
    expect(updates).toHaveLength(2);
    for (const q of updates) await db.prepare(q).run();
    const { results } = await db
      .prepare("SELECT title, month_day FROM chore WHERE title IN ('Late', 'Early', 'Daily')")
      .all<{ title: string; month_day: number | null }>();
    expect(Object.fromEntries(results.map((r) => [r.title, r.month_day]))).toEqual({
      Late: 31,
      Early: null,
      Daily: null,
    });
    const s = await db
      .prepare("SELECT short_months FROM event_series WHERE id = ?")
      .bind(series)
      .first<{ short_months: number }>();
    expect(s!.short_months).toBe(0);
  });
});

describe("To-dos every month", () => {
  const bins = async (due_on = "2027-01-31") => {
    const home = await setUpHome();
    const on = (method: string, path: string, body?: unknown) =>
      call(method, `/api/v0/${path}`, { token: home.token, body });
    const c = (await on("POST", "chores", { title: "Meter", due_on, recurrence: MONTHLY })).body;
    const tick = async (now: string) => {
      vi.setSystemTime(new Date(`${now}T09:00:00Z`));
      return (await on("POST", `chores/${c.id}/complete`, {})).body;
    };
    return { on, id: c.id as string, tick, made: c };
  };
  it("remembers its day: ticked on time or late, it goes back to the 31st", async () => {
    const { tick, made } = await bins();
    expect(made.recurrence).toBe(MONTHLY); // the phone shows "Every month" as before
    expect((await tick("2027-01-31")).due_on).toBe("2027-02-28");
    expect((await tick("2027-02-28")).due_on).toBe("2027-03-31");
    expect((await tick("2027-04-02")).due_on).toBe("2027-04-30");
    expect((await tick("2027-04-30")).due_on).toBe("2027-05-31");
  });
  it("Undo and an ordinary edit don't lose the day; a new date or repeat replaces it", async () => {
    const { on, id, tick } = await bins();
    await tick("2027-01-31");
    expect((await on("POST", `chores/${id}/reopen?due=2027-01-31`)).body.due_on).toBe("2027-01-31");
    expect((await tick("2027-01-31")).due_on).toBe("2027-02-28");
    await on("PATCH", `chores/${id}`, { title: "Read meter", due_on: "2027-02-28" });
    expect((await tick("2027-02-28")).due_on).toBe("2027-03-31");
    await on("PATCH", `chores/${id}`, { due_on: "2027-03-28" });
    expect((await tick("2027-03-28")).due_on).toBe("2027-04-28");
    await on("PATCH", `chores/${id}`, { recurrence: "FREQ=DAILY" });
    expect((await tick("2027-04-28")).due_on).toBe("2027-04-29");
  });
});
