import { afterEach, describe, expect, it, vi } from "vitest";
import { basic, unescapeXml } from "../src/caldav";
import { daysFor, sameDayIn } from "../src/alexa/skill";
import { scheduled } from "../src/app";
import { runCriticalChores } from "../src/critical";
import { notifyPerson } from "../src/notify";
import { runRules } from "../src/rules";
import { missed } from "../src/voice";
import { call, setUpHome, SETUP_KEY, testEnv, type Home } from "./helpers";

// Every name here is invented. Things that went wrong quietly: a private to-do said aloud, a
// repeating alert that never stopped, one failing job stopping the rest.

const T0 = Date.parse("2026-12-15T15:00:10Z");
const DAY = "2026-12-15";
const api = (home: Home) => (method: string, path: string, body?: unknown) =>
  call(method, `/api/v0/${path}`, { token: home.token, body });
const ctxOf = (home: Home, personId: string | null = null) => ({
  env: testEnv,
  householdId: home.household.id,
  deviceId: "",
  personId,
  tz: home.household.timezone,
});
async function addSam(home: Home) {
  await testEnv.DB.prepare(
    "INSERT INTO person (id, household_id, display_name, colour, role) VALUES ('sam', ?, 'Sam', '#336699', 'adult')",
  )
    .bind(home.household.id)
    .run();
}
const alertsFor = async () =>
  (
    await testEnv.DB.prepare(
      "SELECT person_id, title, acked_at FROM critical_alert ORDER BY person_id",
    ).all<{ person_id: string; title: string; acked_at: string | null }>()
  ).results;

afterEach(() => vi.restoreAllMocks());

describe("private to-dos stay private", () => {
  it("a critical one alerts only its owner, and isn't listed for or said to anyone else", async () => {
    const home = await setUpHome();
    await addSam(home);
    await api(home)("POST", "chores", {
      title: "Book the surprise party",
      critical: true,
      due_on: DAY,
      visibility: "private",
    });
    await api(home)("POST", "chores", { title: "Boiler visit", critical: true, due_on: DAY });
    const { sendDueCritical } = await import("../src/critical");
    await runCriticalChores(testEnv, ctxOf(home), T0);
    const got = await alertsFor();
    expect(
      got.filter((a) => a.title === "Book the surprise party").map((a) => a.person_id),
    ).toEqual([home.me]);
    expect(got.filter((a) => a.title === "Boiler visit").length).toBeGreaterThan(1);
    const { listAlerts } = await import("../src/critical");
    const seen = async (who: string) =>
      JSON.stringify(await (await listAlerts(ctxOf(home, who))).json());
    expect(await seen(home.me)).toContain("surprise");
    expect(await seen("sam")).not.toContain("surprise");
    expect(await seen("sam")).toContain("Boiler");
    await sendDueCritical(testEnv, T0);
    const said = await missed(testEnv, home.household.id);
    expect(said).toContain("Boiler visit");
    expect(said).not.toContain("surprise");
  });

  it("due today: the phone hears all of it, the Echos only the family's", async () => {
    const home = await setUpHome();
    const at = Date.parse(`${DAY}T07:30:10Z`);
    await testEnv.DB.prepare("UPDATE household SET timezone = 'UTC'").run();
    await api(home)("POST", "chores", {
      title: "Wrap presents",
      list: "carpark",
      due_on: DAY,
      visibility: "private",
    });
    await api(home)("POST", "chores", {
      title: "Pack the car",
      list: "carpark",
      due_on: DAY,
      assignee_id: home.me,
    });
    // With no keys for phone notifications the Echos still hear it.
    const noPhones = {
      ...testEnv,
      VAPID_PUBLIC_KEY: undefined,
      VAPID_PRIVATE_KEY: undefined,
      VAPID_SUBJECT: undefined,
    };
    await runRules(noPhones, at);
    const said = await missed(testEnv, home.household.id);
    expect(said).toContain("Pack the car");
    expect(said).not.toContain("Wrap presents");
  });

  it("a notice can be kept from the Echos", async () => {
    const home = await setUpHome();
    await notifyPerson(testEnv, home.household.id, home.me, { title: "Quiet one", voice: null });
    expect(await missed(testEnv, home.household.id)).not.toContain("Quiet one");
  });
});

describe("alerts stop when the thing is done", () => {
  it("for a to-do that repeats", async () => {
    const home = await setUpHome();
    const c = (
      await api(home)("POST", "chores", {
        title: "Take the tablets",
        critical: true,
        due_on: DAY,
        recurrence: "FREQ=DAILY",
      })
    ).body;
    await runCriticalChores(testEnv, ctxOf(home), T0);
    expect((await alertsFor()).some((a) => !a.acked_at)).toBe(true);
    await api(home)("POST", `chores/${c.id}/complete`);
    expect((await alertsFor()).every((a) => a.acked_at)).toBe(true);
  });

  it("and when it's deleted", async () => {
    const home = await setUpHome();
    const c = (
      await api(home)("POST", "chores", { title: "Call the vet", critical: true, due_on: DAY })
    ).body;
    await runCriticalChores(testEnv, ctxOf(home), T0);
    await api(home)("DELETE", `chores/${c.id}`);
    expect((await alertsFor()).every((a) => a.acked_at)).toBe(true);
  });
});

describe("the scheduled jobs", () => {
  it("one that fails doesn't stop the others", async () => {
    await setUpHome();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const asked: string[] = [];
    // The database refuses the first thing each job asks for.
    const DB = new Proxy(testEnv.DB, {
      get(db, k) {
        if (k === "prepare")
          return (sql: string) => {
            asked.push(sql);
            throw new Error("out of reach");
          };
        const v = Reflect.get(db, k) as unknown;
        return typeof v === "function" ? (v as () => unknown).bind(db) : v;
      },
    });
    await scheduled("*/15 * * * *", { ...testEnv, DB });
    await scheduled("*/5 * * * *", { ...testEnv, DB });
    await scheduled("* * * * *", { ...testEnv, DB });
    const names = errors.mock.calls.map((c) => String(c[0]));
    expect(names).toEqual(expect.arrayContaining(["routines failed", "repeating events failed"]));
    expect(asked.length).toBeGreaterThan(3);
  });
});

describe("recovering the primary phone", () => {
  const device = { kind: "phone", platform: "ios", name: "New phone" };
  const recover = (setup_key: string, more: object = {}) =>
    call("POST", "/api/v0/recover", { body: { setup_key, device: { ...device, ...more } } });

  it("holds its limit when wrong keys arrive all at once", async () => {
    await setUpHome();
    const tries = await Promise.all(Array.from({ length: 12 }, () => recover("nope")));
    expect(tries.filter((r) => r.status === 403)).toHaveLength(5);
    expect(tries.filter((r) => r.status === 429)).toHaveLength(7);
    expect((await recover(SETUP_KEY)).status).toBe(429);
  });

  it("gives an adult's new phone back its Money, and never a child's", async () => {
    const home = await setUpHome();
    const ok = async () =>
      (await testEnv.DB.prepare("SELECT adult_ok FROM device WHERE is_primary = 1").first<{
        adult_ok: number;
      }>())!.adult_ok;
    const mine = await recover(SETUP_KEY, { person_id: home.me });
    expect(mine.status).toBe(200);
    expect(await ok()).toBe(1);
    expect((await call("GET", "/api/v0/money/lock", { token: mine.body.token })).status).toBe(200);
    const kid = await recover(SETUP_KEY, { person_id: home.kid });
    expect(await ok()).toBe(0);
    expect((await call("GET", "/api/v0/money/lock", { token: kid.body.token })).status).toBe(403);
  });
});

describe("Library playlists", () => {
  it("go when their last item does, and take the next item's picture", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ title: "Clip" }));
    const home = await setUpHome();
    const lib = async () => (await api(home)("GET", "library")).body.cards;
    const card = (await lib())[0].id;
    const add = async (yt: string) =>
      (
        await api(home)("POST", "library/items", {
          card_id: card,
          youtube: `https://youtu.be/${yt}`,
        })
      ).body.id;
    const [a, b] = [await add("aaaaaaaaaa1"), await add("bbbbbbbbbb2")];
    const list = (
      await api(home)("POST", "library/items", {
        card_id: card,
        title: "Two clips",
        youtube_list: [{ item: a }, { item: b }],
      })
    ).body;
    const find = async () =>
      (await lib())
        .flatMap((c: { items: { id: string }[] }) => c.items)
        .find((i: { id: string }) => i.id === list.id);
    expect((await find()).thumb).toContain("aaaaaaaaaa1");
    await api(home)("DELETE", `library/items/${a}`);
    expect((await find()).thumb).toContain("bbbbbbbbbb2");
    await api(home)("DELETE", `library/items/${b}`);
    expect(await find()).toBeUndefined();
  });
});

describe("dates and letters", () => {
  it("29 February has a day in every year", () => {
    expect(sameDayIn(2027, "2024-02-29")).toBe("2027-02-28");
    expect(sameDayIn(2028, "2024-02-29")).toBe("2028-02-29");
    expect(sameDayIn(2100, "2024-02-29")).toBe("2100-02-28");
    expect(sameDayIn(2027, "2024-03-01")).toBe("2027-03-01");
  });
  it("a week that's over is the whole week", () => {
    expect(daysFor("2026-W49", "2026-12-08")).toHaveLength(7);
  });
  it("calendars: emoji in titles, and accents in a sign-in", () => {
    expect(unescapeXml("&#127874; &#x1F389;")).toBe("🎂 🎉");
    expect(unescapeXml("&#99999999;")).toBe("");
    expect(
      new TextDecoder().decode(Uint8Array.from(atob(basic("zoë", "ŵord")), (c) => c.charCodeAt(0))),
    ).toBe("zoë:ŵord");
  });
});
