import { describe, expect, it } from "vitest";
import { speech } from "../src/agenda";
import type { EventView } from "../src/events";
import { firstOnOrAfter, nextOccurrence, parseRrule } from "../src/recur";
import { addDays, localDate } from "../src/time";
import { call, setUpHome } from "./helpers";

const today = () => localDate(new Date(), "Europe/London");

describe("recurrence", () => {
  it("parses and normalises RRULEs", () => {
    expect(parseRrule("rrule:freq=weekly;byday=tu")).toBe("FREQ=WEEKLY;BYDAY=TU");
    expect(() => parseRrule("FREQ=MINUTELY")).toThrow();
    expect(() => parseRrule("nonsense")).toThrow();
  });

  it("finds the next occurrence", () => {
    // 1 Dec 2026 is a Tuesday.
    expect(nextOccurrence("FREQ=WEEKLY;BYDAY=TU", "2026-12-01", "2026-12-01")).toBe("2026-12-08");
    expect(nextOccurrence("FREQ=WEEKLY;BYDAY=TU", "2026-12-01", "2026-12-20")).toBe("2026-12-22");
    expect(nextOccurrence("FREQ=DAILY;COUNT=2", "2026-12-01", "2026-12-02")).toBeNull();
    expect(firstOnOrAfter("FREQ=WEEKLY;BYDAY=TU", "2026-12-03")).toBe("2026-12-08");
    expect(firstOnOrAfter("FREQ=WEEKLY;BYDAY=TU", "2026-12-01")).toBe("2026-12-01");
    expect(firstOnOrAfter("FREQ=DAILY", "2026-12-03")).toBe("2026-12-03");
  });
});

describe("chores", () => {
  it("creates, lists and completes a one-off chore", async () => {
    const home = await setUpHome();
    const created = await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Empty dishwasher", assignee_id: home.kid },
    });
    expect(created.status).toBe(201);
    expect(created.body.assignee.display_name).toBe("Kid");

    expect((await call("GET", "/api/v0/chores", { token: home.token })).body).toHaveLength(1);
    const done = await call("POST", `/api/v0/chores/${created.body.id}/complete`, {
      token: home.token,
    });
    expect(done.body.done_at).toBeTruthy();
    expect((await call("GET", "/api/v0/chores", { token: home.token })).body).toHaveLength(0);
    expect(
      (await call("GET", "/api/v0/chores?status=done", { token: home.token })).body,
    ).toHaveLength(1);
  });

  it("rolls a recurring chore forward when completed", async () => {
    const home = await setUpHome();
    const created = await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Bins", recurrence: "FREQ=DAILY" },
    });
    expect(created.body.due_on).toBe(today());
    const done = await call("POST", `/api/v0/chores/${created.body.id}/complete`, {
      token: home.token,
    });
    expect(done.body.done_at).toBeNull();
    expect(done.body.last_done_at).toBeTruthy();
    expect(done.body.due_on).toBe(addDays(today(), 1));
  });

  it("shows overdue and undated chores on today, future ones on their day", async () => {
    const home = await setUpHome();
    const t = today();
    await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Overdue", due_on: addDays(t, -2) },
    });
    await call("POST", "/api/v0/chores", { token: home.token, body: { title: "Whenever" } });
    await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Later", due_on: addDays(t, 2) },
    });
    const agenda = await call("GET", `/api/v0/agenda?from=${t}&days=3`, { token: home.token });
    const titles = agenda.body.days.map((d: { chores: { title: string }[] }) =>
      d.chores.map((c) => c.title),
    );
    expect(titles[0]).toEqual(["Overdue", "Whenever"]);
    expect(titles[1]).toEqual([]);
    expect(titles[2]).toEqual(["Later"]);
  });

  it("validates and deletes", async () => {
    const home = await setUpHome();
    expect(
      (
        await call("POST", "/api/v0/chores", {
          token: home.token,
          body: { title: "x", due_on: "31/12/2026" },
        })
      ).body.error,
    ).toBe("bad_due_on");
    expect(
      (
        await call("POST", "/api/v0/chores", {
          token: home.token,
          body: { title: "x", recurrence: "FREQ=HOURLY" },
        })
      ).body.error,
    ).toBe("bad_recurrence");
    const c = await call("POST", "/api/v0/chores", { token: home.token, body: { title: "x" } });
    expect(
      (await call("DELETE", `/api/v0/chores/${c.body.id}`, { token: home.token })).status,
    ).toBe(204);
  });
});

describe("briefs", () => {
  it("builds the morning brief", async () => {
    const home = await setUpHome();
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "School run", starts_at: `${today()}T08:15:00Z` },
    });
    await call("POST", "/api/v0/chores", { token: home.token, body: { title: "Feed cat" } });
    const brief = await call("GET", "/api/v0/brief/morning", { token: home.token });
    expect(brief.body.title).toMatch(/^Good morning · /);
    expect(brief.body.events).toHaveLength(1);
    expect(brief.body.speech).toContain("School run for Alex at");
    expect(brief.body.speech).toContain("One chore to do.");
    expect((await call("GET", "/api/v0/brief/midday", { token: home.token })).status).toBe(400);
  });

  it("speaks naturally", () => {
    const e = (title: string, at: string): EventView => ({
      id: title,
      title,
      starts_at: at,
      ends_at: null,
      all_day: false,
      location: null,
      kind: "other",
      notes: null,
      captured_via: null,
      meta: null,
      owner_id: null,
      owner: null,
      for_ids: [],
      source: "native",
      editable: true,
    });
    expect(speech("evening", [], [], "Europe/London")).toBe("Nothing in the calendar tomorrow.");
    const four = ["A", "B", "C", "D"].map((t, i) =>
      e(t, `2026-12-05T${String(8 + i).padStart(2, "0")}:00:00Z`),
    );
    expect(speech("morning", four, [], "Europe/London")).toBe(
      "Four things today. A at 8:00. B at 9:00. C at 10:00. And 1 more.",
    );
  });
});

describe("a mistaken tick", () => {
  it("on a repeating chore puts its turn back, once", async () => {
    const home = await setUpHome();
    const { id, due_on } = (
      await call("POST", "/api/v0/chores", {
        token: home.token,
        body: { title: "Bins", recurrence: "FREQ=DAILY" },
      })
    ).body;
    const post = (path: string) =>
      call("POST", `/api/v0/chores/${id}/${path}`, { token: home.token });
    expect((await post("reopen")).status).toBe(400);
    await post(`complete?due=${due_on}`);
    const back = await post(`reopen?due=${due_on}`);
    expect([back.body.due_on, back.body.last_done_at]).toEqual([due_on, null]);
    // Nothing was ticked since, so a second Undo has nothing to take back.
    expect((await post(`reopen?due=${addDays(due_on, -1)}`)).status).toBe(400);
  });
});

describe("two phones, and changing how a chore repeats", () => {
  it("ticks a repeating chore once when two phones tick the same turn", async () => {
    const home = await setUpHome();
    const chore = (
      await call("POST", "/api/v0/chores", {
        token: home.token,
        body: { title: "Feed the cat", recurrence: "FREQ=DAILY" },
      })
    ).body;
    const tick = () =>
      call("POST", `/api/v0/chores/${chore.id}/complete?due=${chore.due_on}`, {
        token: home.token,
      });
    expect((await tick()).body.due_on).toBe(addDays(today(), 1));
    expect((await tick()).body.due_on).toBe(addDays(today(), 1));
  });

  it("starts, changes and stops repeating", async () => {
    const home = await setUpHome();
    const { id } = (
      await call("POST", "/api/v0/chores", { token: home.token, body: { title: "Hoover" } })
    ).body;
    const patch = (body: unknown) =>
      call("PATCH", `/api/v0/chores/${id}`, { token: home.token, body });
    const weekly = (await patch({ recurrence: "FREQ=WEEKLY;BYDAY=SA" })).body;
    expect(weekly.recurrence).toBe("FREQ=WEEKLY;BYDAY=SA");
    expect(new Date(`${weekly.due_on}T12:00:00Z`).getUTCDay()).toBe(6);
    // Changing something else leaves the pattern and its date alone.
    const renamed = (await patch({ title: "Hoover upstairs" })).body;
    expect([renamed.recurrence, renamed.due_on]).toEqual([weekly.recurrence, weekly.due_on]);
    expect((await patch({ recurrence: null })).body.recurrence).toBeNull();
    expect((await patch({ recurrence: "nonsense" })).status).toBe(400);
  });
});
