import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { topUpSeries } from "../src/series";
import { call, setUpHome } from "./helpers";

type Ev = {
  id: string;
  title: string;
  starts_at: string;
  location: string | null;
  series_id: string;
};

async function seriesEvents(_token: string, title: string): Promise<Ev[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, title, starts_at, location, series_id FROM event WHERE title = ? ORDER BY starts_at",
  )
    .bind(title)
    .all<Ev>();
  return results;
}

async function weeklyClass(token: string) {
  const res = await call("POST", "/api/v0/events", {
    token,
    body: {
      title: "Art Class",
      starts_at: "2027-01-02T16:45:00Z", // Saturday 16:45 in London (GMT)
      ends_at: "2027-01-02T17:45:00Z",
      location: "Village hall",
      repeat: "weekly",
    },
  });
  expect(res.status).toBe(201);
  return res.body as Ev;
}

describe("repeating events", () => {
  it("adds a weekly repeat at the same local time, across the clock change", async () => {
    const home = await setUpHome();
    const first = await weeklyClass(home.token);
    expect(first.series_id).toBeTruthy();
    const all = await seriesEvents(home.token, "Art Class");
    expect(all.length).toBeGreaterThanOrEqual(15);
    expect(all[1]!.starts_at).toBe("2027-01-09T16:45:00.000Z");
    // 3 April 2027 is in British Summer Time: 16:45 local is 15:45 UTC.
    expect(all.find((e) => e.starts_at.startsWith("2027-04-03"))!.starts_at).toBe(
      "2027-04-03T15:45:00.000Z",
    );
  });

  it("skips the holiday weeks only, and the top-up doesn't bring them back", async () => {
    const home = await setUpHome();
    await weeklyClass(home.token);
    const all = await seriesEvents(home.token, "Art Class");
    const feb13 = all.find((e) => e.starts_at.startsWith("2027-02-13"))!;
    const del = await call("DELETE", `/api/v0/events/${feb13.id}?scope=until&until=2027-02-20`, {
      token: home.token,
    });
    expect(del.status).toBe(204);
    await topUpSeries(env);
    const after = (await seriesEvents(home.token, "Art Class")).map((e) =>
      e.starts_at.slice(0, 10),
    );
    expect(after).toContain("2027-02-06");
    expect(after).not.toContain("2027-02-13");
    expect(after).not.toContain("2027-02-20");
    expect(after).toContain("2027-02-27");
  });

  it("changes this and later ones, leaving earlier ones alone", async () => {
    const home = await setUpHome();
    await weeklyClass(home.token);
    const all = await seriesEvents(home.token, "Art Class");
    const third = all[2]!;
    const res = await call("PATCH", `/api/v0/events/${third.id}`, {
      token: home.token,
      body: { location: "School gym", scope: "following" },
    });
    expect(res.status).toBe(200);
    const after = await seriesEvents(home.token, "Art Class");
    expect(after[1]!.location).toBe("Village hall");
    expect(after[2]!.location).toBe("School gym");
    expect(after[6]!.location).toBe("School gym");
  });

  it("moving this and later ones to another day moves every later date, and new ones follow", async () => {
    const home = await setUpHome();
    await weeklyClass(home.token); // Saturdays
    const all = await seriesEvents(home.token, "Art Class");
    const second = all[1]!; // Sat 9 Jan
    const res = await call("PATCH", `/api/v0/events/${second.id}`, {
      token: home.token,
      body: {
        starts_at: "2027-01-07T16:45:00Z",
        ends_at: "2027-01-07T17:45:00Z",
        scope: "following",
      },
    });
    expect(res.status).toBe(200);
    const weekday = (iso: string) => new Date(iso).getUTCDay(); // 4 Thursday, 6 Saturday
    let after = await seriesEvents(home.token, "Art Class");
    expect(weekday(after[0]!.starts_at)).toBe(6); // the first stays on Saturday
    expect(after.slice(1).every((e) => weekday(e.starts_at) === 4)).toBe(true);
    // Later dates the hub adds as time goes on are Thursdays too, a week apart, no repeats.
    await env.DB.prepare(
      "DELETE FROM event WHERE title = 'Art Class' AND starts_at > '2027-02-01'",
    ).run();
    await env.DB.prepare("UPDATE event_series SET generated_to = '2027-01-28' WHERE id = ?")
      .bind(second.series_id)
      .run();
    await topUpSeries(env);
    after = await seriesEvents(home.token, "Art Class");
    const later = after.filter((e) => e.starts_at > "2027-01-07");
    expect(later.length).toBeGreaterThan(6);
    expect(later.every((e) => weekday(e.starts_at) === 4)).toBe(true);
    const days = later.map((e) => Date.parse(e.starts_at.slice(0, 10)) / 86_400_000);
    expect(days.slice(1).every((d, i) => d - days[i]! === 7)).toBe(true);
  });

  it("moving to a later day doesn't add a second copy when the series tops up", async () => {
    const home = await setUpHome();
    await weeklyClass(home.token);
    const all = await seriesEvents(home.token, "Art Class");
    await call("PATCH", `/api/v0/events/${all[1]!.id}`, {
      token: home.token,
      body: {
        starts_at: "2027-01-11T16:45:00Z",
        ends_at: "2027-01-11T17:45:00Z",
        scope: "following",
      }, // Monday
    });
    await topUpSeries(env);
    const dates = (await seriesEvents(home.token, "Art Class")).map((e) =>
      e.starts_at.slice(0, 10),
    );
    expect(new Set(dates).size).toBe(dates.length);
    expect(dates.slice(1).every((d) => new Date(d).getUTCDay() === 1)).toBe(true);
  });

  it("ends the series from a date", async () => {
    const home = await setUpHome();
    await weeklyClass(home.token);
    const all = await seriesEvents(home.token, "Art Class");
    await call("DELETE", `/api/v0/events/${all[3]!.id}?scope=following`, { token: home.token });
    await topUpSeries(env);
    expect(await seriesEvents(home.token, "Art Class")).toHaveLength(3);
  });

  it("rejects an unknown repeat", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "x", starts_at: "2027-01-02T10:00:00Z", repeat: "hourly" },
    });
    expect(res.status).toBe(400);
  });
});

describe("birthday ages", () => {
  it("shows the age each year from the birth year", async () => {
    const home = await setUpHome();
    const made = await call("POST", "/api/v0/events", {
      token: home.token,
      body: {
        title: "Priya's birthday",
        kind: "birthday",
        all_day: true,
        starts_at: "2026-12-01",
        meta: { born: 2018 },
      },
    });
    expect(made.body.turns).toBe(8);
    const { results } = await env.DB.prepare(
      "SELECT starts_at, meta FROM event WHERE title = ? ORDER BY starts_at",
    )
      .bind("Priya's birthday")
      .all<{ starts_at: string; meta: string }>();
    expect(results[1]).toMatchObject({ starts_at: "2027-12-01", meta: '{"born":2018}' });
  });
});

describe("events for several people", () => {
  it("keeps everyone it's for, on each repeat and in each person's agenda", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/events", {
      token: home.token,
      body: {
        title: "Swimming",
        starts_at: "2027-01-02T10:00:00Z",
        owner_id: home.me,
        also_for: [home.kid, home.me],
        repeat: "weekly",
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.for_ids).toEqual([home.me, home.kid]);
    const kidDay = await call("GET", `/api/v0/agenda?from=2027-01-09&days=1&person=${home.kid}`, {
      token: home.token,
    });
    expect(kidDay.body.days[0].events.map((e: { title: string }) => e.title)).toEqual(["Swimming"]);
    const back = await call("PATCH", `/api/v0/events/${res.body.id}`, {
      token: home.token,
      body: { also_for: [] },
    });
    expect(back.body.for_ids).toEqual([home.me]);
    const bad = await call("PATCH", `/api/v0/events/${res.body.id}`, {
      token: home.token,
      body: { also_for: ["nobody"] },
    });
    expect(bad.status).toBe(400);
  });
});
