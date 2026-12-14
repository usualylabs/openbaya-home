import { describe, expect, it } from "vitest";
import {
  nextDeadline,
  planRoutine,
  planRuns,
  runMinutes,
  TEMPLATES,
  type PlanInput,
} from "../src/routines";
import { addDays } from "../src/time";
import { call, setUpHome, testEnv } from "./helpers";

const uniforms = TEMPLATES.uniforms!;
const SUN_6PM = 18 * 60;

/** A run that starts at 09:00 on `day` and takes `minutes`: when it finishes. */
const finish = (day: string, minutes: number) => Date.parse(`${day}T09:00:00Z`) + minutes * 60_000;

describe("routine planner (#76, #77, #78)", () => {
  it("a dryer shortens a run; switching it off lengthens drying", () => {
    expect(runMinutes(uniforms.steps, new Set(["dryer"]))).toBe(120 + 180 + 30);
    expect(runMinutes(uniforms.steps, new Set())).toBe(120 + 24 * 60 + 30);
  });

  it("finds the next ready-by time", () => {
    // Wednesday 9 Dec 2026, Sunday 13 Dec.
    expect(nextDeadline("sun", "18:00", "2026-12-09", 600)).toEqual({
      date: "2026-12-13",
      minute: SUN_6PM,
    });
    // On Sunday after 18:00 it's next Sunday.
    expect(nextDeadline("sun", "18:00", "2026-12-13", 19 * 60).date).toBe("2026-12-20");
    expect(nextDeadline(null, "18:00", "2026-12-13", 19 * 60)).toEqual({
      date: "2026-12-13",
      minute: 24 * 60 - 1,
    });
  });

  it("uniforms are always ready by Sunday 18:00, in busy and quiet weeks", () => {
    const deadline = { date: "2026-12-13", minute: SUN_6PM };
    const days = Array.from({ length: 7 }, (_, i) => addDays("2026-12-07", i));
    const weeks: Record<string, number>[] = [
      {}, // quiet
      Object.fromEntries(days.map((d) => [d, 4])), // busy every day
      { "2026-12-07": 3, "2026-12-08": 5, "2026-12-09": 2, "2026-12-10": 4, "2026-12-11": 1 },
      { "2026-12-11": 0, "2026-12-12": 0, "2026-12-07": 6, "2026-12-08": 6, "2026-12-09": 6 },
    ];
    for (const dryer of [true, false]) {
      const minutes = runMinutes(uniforms.steps, new Set(dryer ? ["dryer"] : []));
      for (const busy of weeks) {
        for (const today of days.slice(0, 5)) {
          const p: PlanInput = {
            deadline,
            today,
            nowMinute: 8 * 60,
            minutes,
            count: 1,
            busy,
            taken: [],
          };
          const [day] = planRuns(p);
          expect(day, `${today} ${dryer}`).toBeDefined();
          expect(day! >= today).toBe(true);
          expect(finish(day!, minutes)).toBeLessThanOrEqual(Date.parse("2026-12-13T18:00:00Z"));
        }
      }
    }
  });

  it("avoids busy days and spreads repeated runs across the week", () => {
    const runs = planRuns({
      deadline: { date: "2026-12-13", minute: 24 * 60 - 1 },
      today: "2026-12-07",
      nowMinute: 8 * 60,
      minutes: runMinutes(TEMPLATES.laundry!.steps, new Set(["dryer"])),
      count: 3,
      busy: { "2026-12-07": 3, "2026-12-09": 2 },
      taken: [],
    });
    expect(runs).toHaveLength(3);
    expect(runs).not.toContain("2026-12-07");
    expect(runs).not.toContain("2026-12-09");
    for (let i = 1; i < runs.length; i++) expect(runs[i]! > addDays(runs[i - 1]!, 1)).toBe(true);
  });

  it("without a dryer, a late-week start that can't dry in time is not offered", () => {
    const minutes = runMinutes(uniforms.steps, new Set());
    const runs = planRuns({
      deadline: { date: "2026-12-13", minute: SUN_6PM },
      today: "2026-12-12",
      nowMinute: 8 * 60,
      minutes,
      count: 1,
      busy: {},
      taken: [],
    });
    expect(runs).toEqual(["2026-12-12"]);
    expect(planRuns({ ...runsInput(minutes), today: "2026-12-13" })).toEqual([]);
  });
});

function runsInput(minutes: number): PlanInput {
  return {
    deadline: { date: "2026-12-13", minute: SUN_6PM },
    today: "2026-12-07",
    nowMinute: 8 * 60,
    minutes,
    count: 1,
    busy: {},
    taken: [],
  };
}

describe("routines API (#79, #80)", () => {
  it("adds a template in one call and plans its runs as chores", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    const templates = (await call("GET", "/api/v0/routine-templates", t)).body;
    expect(templates.map((x: { id: string }) => x.id)).toEqual(["laundry", "uniforms", "bedding"]);

    const made = await call("POST", "/api/v0/routines", {
      ...t,
      body: { template: "uniforms", owner_id: home.me },
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      name: "School uniforms",
      ready_by_day: "sun",
      owner_id: home.me,
    });
    expect(made.body.runs.length).toBeLessThanOrEqual(1);

    const edited = await call("PATCH", `/api/v0/routines/${made.body.id}`, {
      ...t,
      body: { name: "Uniforms", times_per_week: 2 },
    });
    expect(edited.body.name).toBe("Uniforms");
    expect((await call("GET", "/api/v0/routines", t)).body).toHaveLength(1);

    expect((await call("DELETE", `/api/v0/routines/${made.body.id}`, t)).status).toBe(204);
    const chores = (await call("GET", "/api/v0/chores", t)).body as { title: string }[];
    expect(chores.some((c) => c.title === "Uniforms")).toBe(false);
  });

  it("several ready-by days: one run before each, in its own window", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    const bad = await call("POST", "/api/v0/routines", {
      ...t,
      body: { template: "laundry", ready_by_days: ["tue", "funday"] },
    });
    expect(bad.status).toBe(400);
    const made = await call("POST", "/api/v0/routines", {
      ...t,
      body: { template: "laundry", ready_by_days: ["fri", "tue"] },
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      ready_by_days: ["tue", "fri"],
      ready_by_day: "tue",
      times_per_week: 2,
    });
    const row = await testEnv.DB.prepare("SELECT * FROM routine WHERE id = ?")
      .bind(made.body.id)
      .first();
    await testEnv.DB.prepare("DELETE FROM chore WHERE routine_id = ?").bind(made.body.id).run();
    // Monday 14 Dec, 08:00: a run before Tuesday 18:00 and another before Friday 18:00.
    const now = new Date("2026-12-14T08:00:00Z");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await planRoutine(testEnv, (row as any).household_id, "Europe/London", row as any, {
      now,
    });
    expect(r.created).toBe(2);
    const { results } = await testEnv.DB.prepare(
      "SELECT due_on, plan_key FROM chore WHERE routine_id = ? ORDER BY due_on",
    )
      .bind(made.body.id)
      .all<{ due_on: string; plan_key: string }>();
    expect(results.map((c) => c.plan_key)).toEqual(["2026-12-15", "2026-12-18"]);
    expect(results[0]!.due_on <= "2026-12-14").toBe(true);
    expect(results[1]!.due_on > "2026-12-15" && results[1]!.due_on < "2026-12-18").toBe(true);
  });

  it("switching the dryer off lengthens the run", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    const r = (await call("POST", "/api/v0/routines", { ...t, body: { template: "uniforms" } }))
      .body;
    expect(r.run_minutes).toBe(120 + 24 * 60 + 30);
    const res = await call("GET", "/api/v0/resources", t);
    expect(res.body.suggestions.map((s: { key: string }) => s.key)).toContain("dryer");
    const dryer = (
      await call("POST", "/api/v0/resources", {
        ...t,
        body: { key: "dryer", name: "Tumble dryer" },
      })
    ).body;
    expect((await call("GET", "/api/v0/routines", t)).body[0].run_minutes).toBe(330);
    await call("PATCH", `/api/v0/resources/${dryer.id}`, { ...t, body: { available: false } });
    expect((await call("GET", "/api/v0/routines", t)).body[0].run_minutes).toBe(1590);
  });

  it("a busy event on the planned day moves the wash day", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    const r = (
      await call("POST", "/api/v0/routines", {
        ...t,
        body: { template: "uniforms", owner_id: home.me },
      })
    ).body;
    const db = testEnv.DB;
    const row = await db.prepare("SELECT * FROM routine WHERE id = ?").bind(r.id).first();
    const now = new Date("2027-01-04T15:00:00Z"); // Monday afternoon: too late to start today
    const tz = home.household.timezone;
    const planned = await planRoutine(testEnv, home.household.id, tz, row as never, { now });
    expect(planned.created).toBe(1);
    const due = async () =>
      (
        await db
          .prepare("SELECT due_on FROM chore WHERE routine_id = ? AND plan_key = '2027-01-10'")
          .bind(r.id)
          .all<{ due_on: string }>()
      ).results.map((c) => c.due_on);
    expect(await due()).toEqual(["2027-01-05"]);

    for (const hour of ["10", "14", "17"])
      await call("POST", "/api/v0/events", {
        ...t,
        body: { title: `Busy ${hour}`, starts_at: `2027-01-05T${hour}:00:00Z` },
      });
    const replanned = await planRoutine(testEnv, home.household.id, tz, row as never, {
      now,
      notify: true,
    });
    expect(replanned.moved).toEqual([{ from: "2027-01-05", to: "2027-01-06" }]);
    expect(await due()).toEqual(["2027-01-06"]);
  });
});
