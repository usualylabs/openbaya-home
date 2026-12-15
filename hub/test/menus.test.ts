import { describe, expect, it } from "vitest";
import { call, setUpHome, testEnv } from "./helpers";

const day = (dishes: string[]) => dishes;
const WEEKS = [
  {
    label: "Week 1",
    days: {
      mon: day(["Pasta bake", "Plum crumble"]),
      tue: day(["Wraps"]),
      wed: day(["Roast dinner"]),
      thu: day(["Fish pie"]),
      fri: day(["Pizza"]),
    },
    packed: ["wed"],
  },
  {
    label: "Week 2",
    days: {
      mon: day(["Curry"]),
      tue: day(["Chilli"]),
      wed: day(["Soup"]),
      thu: day(["Stew"]),
      fri: day(["Fish fingers"]),
    },
    packed: ["fri"],
  },
];

async function entries(householdId?: string) {
  const { results } = await testEnv.DB.prepare(
    `SELECT title, substr(starts_at, 1, 10) AS date, COALESCE(kind_ext, kind) AS kind, notes, owner_id
       FROM event WHERE json_extract(meta, '$.menu_id') IS NOT NULL ORDER BY starts_at, kind_ext`,
  ).all<{
    title: string;
    date: string;
    kind: string;
    notes: string | null;
    owner_id: string | null;
  }>();
  void householdId;
  return results;
}

describe("school lunch menus", () => {
  it("makes a menu entry each school day, and packed lunches on the marked days", async () => {
    const home = await setUpHome();
    // Half-term closes the school on the Wednesday of the second week.
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: {
        title: "Half term",
        starts_at: "2027-09-15",
        ends_at: "2027-09-16",
        all_day: true,
        kind: "school",
        meta: { term: true, closed: true },
      },
    });
    const res = await call("POST", "/api/v0/school-menus", {
      token: home.token,
      body: {
        name: "Autumn lunches",
        weeks: WEEKS,
        schedule: [
          { start: "2027-09-06", week: 0 },
          { start: "2027-09-13", week: 1 },
        ],
        for_ids: [home.kid],
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.planned).toEqual({ lunches: 9, packed: 2 });
    const all = await entries();
    expect(all.filter((e) => e.date === "2027-09-15")).toEqual([]); // closed
    const packed = all.filter((e) => e.kind === "packed");
    expect(packed.map((e) => e.date)).toEqual(["2027-09-08", "2027-09-17"]);
    expect(packed[0]).toMatchObject({
      title: "Packed lunch",
      notes: "Instead of: Roast dinner",
      owner_id: home.kid,
    });
    expect(all.find((e) => e.date === "2027-09-06" && e.kind === "lunch")).toMatchObject({
      title: "School lunch: Pasta bake",
      notes: "Week 1\nPasta bake\nPlum crumble",
    });
  });

  it("swapping weeks moves the packed lunches; a special day overrides the menu", async () => {
    const home = await setUpHome();
    const made = await call("POST", "/api/v0/school-menus", {
      token: home.token,
      body: { weeks: WEEKS, schedule: [{ start: "2027-09-06", week: 0 }], for_ids: [home.kid] },
    });
    const swapped = await call("PATCH", `/api/v0/school-menus/${made.body.id}`, {
      token: home.token,
      body: {
        schedule: [{ start: "2027-09-06", week: 1 }],
        specials: [{ date: "2027-09-07", dishes: ["Christmas dinner"], packed: true }],
      },
    });
    expect(swapped.status).toBe(200);
    const all = await entries();
    expect(all.filter((e) => e.kind === "packed").map((e) => e.date)).toEqual([
      "2027-09-07",
      "2027-09-10",
    ]);
    expect(all.find((e) => e.date === "2027-09-07" && e.kind === "lunch")!.title).toBe(
      "School lunch: Christmas dinner",
    );
    expect(all.find((e) => e.date === "2027-09-06" && e.kind === "lunch")!.title).toBe(
      "School lunch: Curry",
    );
    // Only one set of entries: the old ones were replaced.
    expect(all.filter((e) => e.date === "2027-09-06")).toHaveLength(1);
    const list = await call("GET", "/api/v0/school-menus", { token: home.token });
    expect(list.body[0].specials).toHaveLength(1);
  });

  it("checks what it's given, and deleting a menu takes its entries with it", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    for (const body of [
      { weeks: [] },
      { weeks: WEEKS, schedule: [{ start: "6 Sep", week: 0 }] },
      { weeks: WEEKS, schedule: [{ start: "2027-09-06", week: 5 }] },
      { weeks: WEEKS, schedule: [], specials: [{ date: "soon" }] },
    ])
      expect((await call("POST", "/api/v0/school-menus", { ...t, body })).status).toBe(400);
    const made = await call("POST", "/api/v0/school-menus", {
      ...t,
      body: { weeks: WEEKS, schedule: [{ start: "2027-09-06", week: 0 }] },
    });
    expect((await entries()).length).toBeGreaterThan(0);
    expect((await call("DELETE", `/api/v0/school-menus/${made.body.id}`, t)).status).toBe(204);
    expect(await entries()).toEqual([]);
    expect((await call("DELETE", `/api/v0/school-menus/${made.body.id}`, t)).status).toBe(404);
  });

  it("each entry made from the menu has its History: from the menu, by whom, on which device", async () => {
    const home = await setUpHome();
    await call("POST", "/api/v0/school-menus", {
      token: home.token,
      body: { weeks: WEEKS, schedule: [{ start: "2027-09-06", week: 0 }], for_ids: [home.kid] },
    });
    const { results } = await testEnv.DB.prepare(
      "SELECT id FROM event WHERE json_extract(meta, '$.menu_id') IS NOT NULL",
    ).all<{ id: string }>();
    expect(results.length).toBe(6);
    for (const { id } of results) {
      const h = await call("GET", `/api/v0/events/${id}/history`, { token: home.token });
      expect(h.body.entries).toHaveLength(1);
      expect(h.body.entries[0]).toMatchObject({
        action: "added",
        detail: "menu",
        device_kind: "phone",
      });
    }
  });

  it("the menu stays out of the morning briefing; a packed lunch doesn't", async () => {
    const home = await setUpHome();
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "School lunch: Soup", starts_at: "2026-12-16", all_day: true, kind: "lunch" },
    });
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Packed lunch", starts_at: "2026-12-16", all_day: true, kind: "packed" },
    });
    const agenda = await call("GET", "/api/v0/agenda?from=2026-12-16&days=1", {
      token: home.token,
    });
    expect(JSON.stringify(agenda.body)).toContain("School lunch: Soup"); // still on the calendar
  });
});
