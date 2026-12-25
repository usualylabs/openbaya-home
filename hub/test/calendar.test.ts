import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { dedupeKey, byDay, mergeEvents, onDay, type EventRow } from "../src/events";
import { expandIcs } from "../src/ics";
import { encryptJson } from "../src/secrets";
import { normaliseFeedUrl, syncSource } from "../src/sources";
import { addDays, localDate, offsetMinutes, startOfDay, zonedToUtc } from "../src/time";
import { call, CONFIG_KEY, setUpHome, testEnv } from "./helpers";

const LONDON = "Europe/London";

describe("time", () => {
  it("handles London's clock changes", () => {
    expect(offsetMinutes(Date.parse("2026-07-01T12:00:00Z"), LONDON)).toBe(60);
    expect(offsetMinutes(Date.parse("2026-12-01T12:00:00Z"), LONDON)).toBe(0);
    expect(zonedToUtc(2026, 7, 1, 8, 15, 0, LONDON).toISOString()).toBe("2026-07-01T07:15:00.000Z");
    expect(startOfDay("2026-03-29", LONDON).toISOString()).toBe("2026-03-29T00:00:00.000Z"); // BST starts at 01:00
    expect(startOfDay("2026-03-30", LONDON).toISOString()).toBe("2026-03-29T23:00:00.000Z");
    // 01:30 on 29 Mar 2026 doesn't exist in London; resolves forward.
    expect(zonedToUtc(2026, 3, 29, 1, 30, 0, LONDON).toISOString()).toBe(
      "2026-03-29T01:30:00.000Z",
    );
    expect(localDate("2026-06-30T23:30:00Z", LONDON)).toBe("2026-07-01");
  });
});

describe("a month of events", () => {
  // Every kind of event, across both clock changes and in zones either side of London.
  const make = (from: string, n: number) =>
    Array.from({ length: n }, (_, i) => {
      const start =
        Date.parse(addDays(from, (i * 5) % 48) + "T00:00:00Z") - 3 * 864e5 + i * 47 * 6e4;
      const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";
      const day = iso(start).slice(0, 10);
      const long = [0, 1, 24, 24 * 9][i % 4]! * 36e5;
      return i % 3 === 0
        ? {
            all_day: true,
            starts_at: day,
            ends_at: [null, day, addDays(day, 1), addDays(day, 6)][i % 4]!,
          }
        : { all_day: false, starts_at: iso(start), ends_at: i % 5 ? iso(start + long) : null };
    });

  it("puts each event on the same days as onDay does", () => {
    for (const tz of [LONDON, "America/New_York", "Asia/Kolkata", "UTC"])
      for (const from of ["2026-03-02", "2026-09-28", "2026-11-30"]) {
        const events = make(from, 120);
        const want = Array.from({ length: 42 }, (_, i) =>
          events.filter((e) => onDay(e, addDays(from, i), tz)),
        );
        expect(byDay(events, from, 42, tz)).toEqual(want);
      }
  });

  it("makes no new date formatters for each event", () => {
    const events = make("2026-11-30", 1000);
    byDay(events, "2026-11-30", 42, LONDON);
    let made = 0;
    const Real = Intl.DateTimeFormat;
    Intl.DateTimeFormat = new Proxy(Real, {
      construct: (t, a) => (made++, new t(...(a as []))),
    });
    try {
      byDay(events, "2026-11-30", 42, LONDON);
    } finally {
      Intl.DateTimeFormat = Real;
    }
    expect(made).toBe(0);
  });
});

const row = (over: Partial<EventRow>): EventRow => ({
  id: crypto.randomUUID(),
  source_id: "s",
  source_kind: "ics",
  source_person_id: null,
  is_write_target: 0,
  owner_id: null,
  title: "Swimming",
  location: null,
  starts_at: "2026-12-05T10:00:00Z",
  ends_at: null,
  all_day: 0,
  kind: "other",
  notes: null,
  captured_via: null,
  meta: null,
  ...over,
});

describe("merge", () => {
  it("collapses the same event from two calendars and keeps the best copy", () => {
    const merged = mergeEvents(
      [
        row({ id: "ics", source_kind: "ics", source_person_id: "kid", title: "Swimming!" }),
        row({ id: "google", source_kind: "google", title: "swimming", location: "Leisure centre" }),
        row({ id: "other", title: "Dentist" }),
      ],
      new Map(),
    );
    expect(merged).toHaveLength(2);
    const swim = merged.find((e) => e.id === "google")!;
    expect(swim.owner_id).toBe("kid"); // owner filled from the ICS copy
    expect(swim.location).toBe("Leisure centre");
    expect(swim.also_in).toEqual(["ics"]);
  });

  it("keeps events apart when the start differs", () => {
    expect(dedupeKey("A", "2026-12-05T10:00:00Z")).not.toBe(dedupeKey("A", "2026-12-05T10:30:00Z"));
    expect(dedupeKey("Bins  out", "2026-12-05")).toBe(dedupeKey("bins out", "2026-12-05"));
  });

  it("prefers the write-target calendar", () => {
    const merged = mergeEvents(
      [
        row({ id: "native", source_kind: "native", source_id: null }),
        row({ id: "family", source_kind: "google", is_write_target: 1 }),
      ],
      new Map(),
    );
    expect(merged[0]!.id).toBe("family");
  });

  it("puts events on the right local days", () => {
    expect(
      onDay(
        { starts_at: "2026-07-01T23:30:00Z", ends_at: null, all_day: false },
        "2026-07-02",
        LONDON,
      ),
    ).toBe(true);
    expect(
      onDay(
        { starts_at: "2026-12-05", ends_at: "2026-12-08", all_day: true },
        "2026-12-07",
        LONDON,
      ),
    ).toBe(true);
    expect(
      onDay(
        { starts_at: "2026-12-05", ends_at: "2026-12-08", all_day: true },
        "2026-12-08",
        LONDON,
      ),
    ).toBe(false);
    expect(
      onDay(
        { starts_at: "2026-12-05T22:00:00Z", ends_at: "2026-12-06T02:00:00Z", all_day: false },
        "2026-12-06",
        LONDON,
      ),
    ).toBe(true);
  });
});

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//test//EN
BEGIN:VTIMEZONE
TZID:Europe/London
BEGIN:DAYLIGHT
TZOFFSETFROM:+0000
TZOFFSETTO:+0100
TZNAME:BST
DTSTART:19700329T010000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:+0100
TZOFFSETTO:+0000
TZNAME:GMT
DTSTART:19701025T020000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:bins@council
DTSTART;VALUE=DATE:20261201
DTEND;VALUE=DATE:20261202
RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6
EXDATE;VALUE=DATE:20261215
SUMMARY:Recycling bins
END:VEVENT
BEGIN:VEVENT
UID:swim@school
DTSTART;TZID=Europe/London:20261202T170000
DTEND;TZID=Europe/London:20261202T180000
RRULE:FREQ=WEEKLY
SUMMARY:Swimming
LOCATION:Leisure centre
END:VEVENT
BEGIN:VEVENT
UID:swim@school
RECURRENCE-ID;TZID=Europe/London:20261209T170000
DTSTART;TZID=Europe/London:20261209T173000
DTEND;TZID=Europe/London:20261209T183000
SUMMARY:Swimming (late start)
END:VEVENT
BEGIN:VEVENT
UID:summer@school
DTSTART;TZID=Europe/London:20270701T090000
SUMMARY:Sports day
END:VEVENT
BEGIN:VEVENT
UID:floating@x
DTSTART:20261203T080000
SUMMARY:Floating breakfast
END:VEVENT
BEGIN:VEVENT
UID:gone@x
DTSTART:20261204T100000Z
STATUS:CANCELLED
SUMMARY:Cancelled thing
END:VEVENT
END:VCALENDAR`;

describe("ICS", () => {
  const window = { from: new Date("2026-11-30T00:00:00Z"), to: new Date("2027-07-31T00:00:00Z") };

  it("expands recurrences, honours EXDATE, overrides and cancellations", () => {
    const occ = expandIcs(ICS, window, LONDON);
    const bins = occ.filter((o) => o.title === "Recycling bins").map((o) => o.starts_at);
    expect(bins).toEqual(["2026-12-01", "2026-12-08", "2026-12-22", "2026-12-29", "2027-01-05"]);
    expect(occ.find((o) => o.title === "Recycling bins")!.all_day).toBe(true);

    const swims = occ.filter((o) => o.title.startsWith("Swimming"));
    expect(swims[0]!.starts_at).toBe("2026-12-02T17:00:00Z");
    expect(swims[0]!.location).toBe("Leisure centre");
    expect(swims[1]!.title).toBe("Swimming (late start)");
    expect(swims[1]!.starts_at).toBe("2026-12-09T17:30:00Z");
    expect(new Set(occ.map((o) => o.external_id)).size).toBe(occ.length);

    expect(occ.find((o) => o.title === "Sports day")!.starts_at).toBe("2027-07-01T08:00:00Z"); // BST
    expect(occ.find((o) => o.title === "Floating breakfast")!.starts_at).toBe(
      "2026-12-03T08:00:00Z",
    );
    expect(occ.some((o) => o.title === "Cancelled thing")).toBe(false);
  });

  it("only accepts public https feed links", () => {
    expect(normaliseFeedUrl("webcal://example.com/a.ics")).toBe("https://example.com/a.ics");
    expect(() => normaliseFeedUrl("http://example.com/a.ics")).toThrow();
    expect(() => normaliseFeedUrl("https://localhost/a.ics")).toThrow();
    expect(() => normaliseFeedUrl("https://10.0.0.1/a.ics")).toThrow();
    expect(() => normaliseFeedUrl("https://user:pw@example.com/a.ics")).toThrow();
  });
});

async function addIcsSource(householdId: string, personId: string | null) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO calendar_source (id, household_id, person_id, kind, name, config_enc) VALUES (?, ?, ?, 'ics', 'School', ?)",
  )
    .bind(
      id,
      householdId,
      personId,
      await encryptJson({ url: "https://feeds.test/school.ics" }, CONFIG_KEY),
    )
    .run();
  return id;
}

/** A feed with one event relative to today, so sync's moving window always includes it. */
function feedFor(day: string, title = "Parents evening") {
  const d = day.replace(/-/g, "");
  return `BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:pe@school\nDTSTART:${d}T180000Z\nSUMMARY:${title}\nEND:VEVENT\nEND:VCALENDAR`;
}

describe("sync and agenda", () => {
  it("syncs a feed into the agenda, owned by the source's person, and replaces on resync", async () => {
    const home = await setUpHome();
    const sourceId = await addIcsSource(home.household.id, home.kid);
    const day = addDays(localDate(new Date(), LONDON), 2);

    let feed = feedFor(day);
    const fetcher = (async () => new Response(feed)) as unknown as typeof fetch;
    expect(await syncSource(testEnv, sourceId, LONDON, fetcher)).toBe(true);

    let agenda = await call("GET", `/api/v0/agenda?from=${day}`, { token: home.token });
    expect(agenda.status).toBe(200);
    const event = agenda.body.days[0].events[0];
    expect(event.title).toBe("Parents evening");
    expect(event.source).toBe("ics");
    expect(event.editable).toBe(false);
    expect(event.owner.display_name).toBe("Kid");

    feed = feedFor(day, "Parents evening (moved)");
    await syncSource(testEnv, sourceId, LONDON, fetcher);
    agenda = await call("GET", `/api/v0/agenda?from=${day}`, { token: home.token });
    expect(agenda.body.days[0].events.map((e: { title: string }) => e.title)).toEqual([
      "Parents evening (moved)",
    ]);

    // Synced events are read-only.
    const patch = await call("PATCH", `/api/v0/events/${agenda.body.days[0].events[0].id}`, {
      token: home.token,
      body: { title: "x" },
    });
    expect(patch.status).toBe(403);
  });

  it("keeps the old events and records the error when a feed fails", async () => {
    const home = await setUpHome();
    const sourceId = await addIcsSource(home.household.id, null);
    const day = addDays(localDate(new Date(), LONDON), 1);
    await syncSource(
      testEnv,
      sourceId,
      LONDON,
      (async () => new Response(feedFor(day))) as unknown as typeof fetch,
    );
    const ok = await syncSource(
      testEnv,
      sourceId,
      LONDON,
      (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch,
    );
    expect(ok).toBe(false);
    const sources = await call("GET", "/api/v0/sources", { token: home.token });
    expect(sources.body[0].last_error).toContain("500");
    expect(JSON.stringify(sources.body)).not.toContain("feeds.test"); // URL stays encrypted
    const agenda = await call("GET", `/api/v0/agenda?from=${day}`, { token: home.token });
    expect(agenda.body.days[0].events).toHaveLength(1);
  });

  it("deleting a source removes its events", async () => {
    const home = await setUpHome();
    const sourceId = await addIcsSource(home.household.id, null);
    const day = addDays(localDate(new Date(), LONDON), 1);
    await syncSource(
      testEnv,
      sourceId,
      LONDON,
      (async () => new Response(feedFor(day))) as unknown as typeof fetch,
    );
    expect(
      (await call("DELETE", `/api/v0/sources/${sourceId}`, { token: home.token })).status,
    ).toBe(204);
    const agenda = await call("GET", `/api/v0/agenda?from=${day}`, { token: home.token });
    expect(agenda.body.days[0].events).toHaveLength(0);
  });

  it("refuses new sources without CONFIG_KEY", async () => {
    const home = await setUpHome();
    const { handle } = await import("../src/app");
    const res = await handle(
      new Request("https://hub.test/api/v0/sources", {
        method: "POST",
        headers: { authorization: `Bearer ${home.token}`, "content-type": "application/json" },
        body: JSON.stringify({ kind: "ics", name: "x", url: "https://example.com/a.ics" }),
      }),
      { ...testEnv, CONFIG_KEY: undefined },
    );
    expect(res.status).toBe(503);
  });
});

describe("native events", () => {
  it("creates, edits and deletes, defaulting the owner to the device's person", async () => {
    const home = await setUpHome();
    const created = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Dentist", starts_at: "2026-12-10T16:00:00+00:00", location: "High St" },
    });
    expect(created.status).toBe(201);
    expect(created.body.starts_at).toBe("2026-12-10T16:00:00Z");
    expect(created.body.owner_id).toBe(home.me);
    expect(created.body.editable).toBe(true);

    const moved = await call("PATCH", `/api/v0/events/${created.body.id}`, {
      token: home.token,
      body: { starts_at: "2026-12-11T16:00:00Z", owner_id: home.kid },
    });
    expect(moved.body.starts_at).toBe("2026-12-11T16:00:00Z");
    expect(moved.body.owner.display_name).toBe("Kid");
    expect(moved.body.title).toBe("Dentist");

    const week = await call("GET", "/api/v0/agenda?from=2026-12-07&days=7", { token: home.token });
    expect(week.body.days.map((d: { events: unknown[] }) => d.events.length)).toEqual([
      0, 0, 0, 0, 1, 0, 0,
    ]);
    const kidOnly = await call("GET", `/api/v0/agenda?from=2026-12-11&person=${home.me}`, {
      token: home.token,
    });
    expect(kidOnly.body.days[0].events).toHaveLength(0);

    expect(
      (await call("DELETE", `/api/v0/events/${created.body.id}`, { token: home.token })).status,
    ).toBe(204);
    expect(
      (await call("DELETE", `/api/v0/events/${created.body.id}`, { token: home.token })).status,
    ).toBe(404);
  });

  it("handles all-day events and validates times", async () => {
    const home = await setUpHome();
    const trip = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Half term", all_day: true, starts_at: "2027-02-15", ends_at: "2027-02-20" },
    });
    expect(trip.status).toBe(201);
    const agenda = await call("GET", "/api/v0/agenda?from=2027-02-14&days=7", {
      token: home.token,
    });
    expect(agenda.body.days.map((d: { events: unknown[] }) => d.events.length)).toEqual([
      0, 1, 1, 1, 1, 1, 0,
    ]);

    const bad = (body: unknown) => call("POST", "/api/v0/events", { token: home.token, body });
    expect((await bad({ title: "x", starts_at: "tomorrow" })).body.error).toBe("bad_starts_at");
    expect((await bad({ title: "x", starts_at: "2026-12-10T10:00:00" })).body.error).toBe(
      "bad_starts_at",
    ); // no zone
    expect(
      (
        await bad({
          title: "x",
          starts_at: "2026-12-10T10:00:00Z",
          ends_at: "2026-12-10T09:00:00Z",
        })
      ).body.error,
    ).toBe("bad_ends_at");
    expect(
      (await bad({ title: "x", starts_at: "2026-12-10T10:00:00Z", owner_id: "nobody" })).body.error,
    ).toBe("bad_person_id");
    expect((await bad({ starts_at: "2026-12-10T10:00:00Z" })).body.error).toBe("missing_title");
    expect((await call("GET", "/api/v0/agenda?days=99", { token: home.token })).body.error).toBe(
      "bad_days",
    );
  });

  it("dedupes a native event against a synced copy", async () => {
    const home = await setUpHome();
    const day = addDays(localDate(new Date(), LONDON), 3);
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "parents evening", starts_at: `${day}T18:00:00Z` },
    });
    const sourceId = await addIcsSource(home.household.id, null);
    await syncSource(
      testEnv,
      sourceId,
      LONDON,
      (async () => new Response(feedFor(day))) as unknown as typeof fetch,
    );
    const agenda = await call("GET", `/api/v0/agenda?from=${day}`, { token: home.token });
    expect(agenda.body.days[0].events).toHaveLength(1);
    expect(agenda.body.days[0].events[0].source).toBe("native");
    expect(agenda.body.days[0].events[0].also_in).toEqual(["ics"]);
  });
});

describe("sync at scale", () => {
  it("stores a feed with hundreds of occurrences in one go", async () => {
    const home = await setUpHome();
    const sourceId = await addIcsSource(home.household.id, null);
    const start = localDate(new Date(), LONDON).replace(/-/g, "");
    const feed = `BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:many@x\nDTSTART:${start}T070000Z\nRRULE:FREQ=HOURLY;INTERVAL=6\nSUMMARY:Feed the fish\nEND:VEVENT\nEND:VCALENDAR`;
    expect(
      await syncSource(
        testEnv,
        sourceId,
        LONDON,
        (async () => new Response(feed)) as unknown as typeof fetch,
      ),
    ).toBe(true);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM event WHERE source_id = ?")
      .bind(sourceId)
      .first<{ n: number }>();
    expect(n!.n).toBeGreaterThan(300);
    const one = await env.DB.prepare(
      "SELECT title, all_day, dedupe_key FROM event WHERE source_id = ? LIMIT 1",
    )
      .bind(sourceId)
      .first();
    expect(one).toMatchObject({ title: "Feed the fish", all_day: 0 });
  });
});
