import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { expandIcs, MAX_OCCURRENCES } from "../src/ics";
import { firstOnOrAfter, nextOccurrence, parseRrule } from "../src/recur";
import { sha256Hex } from "../src/secrets";
import { syncSource } from "../src/sources";
import { addDays, localDate } from "../src/time";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// The family side at its edges: what's removed, cleared, for one person only, or run out.
// Every name here is invented.

const api = (home: Home) => async (method: string, path: string, body?: unknown) =>
  call(method, `/api/v0/${path}`, { token: home.token, body });
async function phoneOf(home: Home, person: string) {
  const token = `phone-of-${person}-0123456789`;
  await testEnv.DB.prepare(
    "INSERT INTO device (id, household_id, person_id, kind, platform, name, token_hash) VALUES (?, ?, ?, 'phone', 'ios', 'Theirs', ?)",
  )
    .bind(token, home.household.id, person, await sha256Hex(token))
    .run();
  return api({ ...home, token });
}

describe("Shops and stock", () => {
  it("a shop's day can be changed and cleared, and its items outlive it", async () => {
    const on = api(await setUpHome());
    const shop = (await on("POST", "shops", { name: "Corner", usual_day: "sat" })).body;
    await on("POST", "chores", { title: "Milk", list: "shopping", shop_id: shop.id });
    const renamed = await on("PATCH", `shops/${shop.id}`, { name: "Corner Shop" });
    expect(renamed.body).toEqual({ id: shop.id, name: "Corner Shop", usual_day: "sat" });
    expect((await on("PATCH", `shops/${shop.id}`, { usual_day: null })).body.usual_day).toBeNull();
    expect((await on("DELETE", `shops/${shop.id}`)).status).toBe(204);
    expect((await on("GET", "shops")).body).toEqual([]);
    const [milk] = (await on("GET", "chores?list=shopping")).body;
    expect([milk.title, milk.shop_id]).toEqual(["Milk", null]);
  });

  it("the same thing twice in one go is added once, whatever its spaces and capitals", async () => {
    const on = api(await setUpHome());
    const items = [{ title: "Oat milk" }, { title: " oat  MILK " }, { title: "Bread" }];
    expect((await on("POST", "shopping/items", { items })).body.added).toBe(2);
  });

  it("stock put back in keeps its aisle, and can be removed altogether", async () => {
    const on = api(await setUpHome());
    const add = (more = {}) => on("POST", "stock", { name: "Soap", ...more });
    const soap = (await add({ category: "household" })).body;
    await on("PATCH", `stock/${soap.id}`, { status: "out" });
    const back = (await add()).body;
    expect([back.id, back.status, back.category]).toEqual([soap.id, "in", "household"]);
    expect((await on("DELETE", `stock/${soap.id}`)).status).toBe(204);
    expect((await on("GET", "stock")).body).toEqual([]);
  });
});

describe("Meals and gifts", () => {
  const meals = [{ date: "2027-01-04", slot: "lunch", dish: "Rice and dal" }];
  it("a plan goes with its meals, and a corrected one replaces only its own person's", async () => {
    const home = await setUpHome();
    const on = api(home);
    const all = (await on("POST", "meal-plans", { meals })).body;
    await on("POST", "meal-plans", { meals, person_id: home.kid });
    await on("POST", "meal-plans", {
      meals: [{ ...meals[0], dish: "Soup" }],
      person_id: home.kid,
    });
    const plans = (await on("GET", "meal-plans")).body as { id: string; person_id: string }[];
    expect(plans.map((p) => p.person_id).sort()).toEqual([null, home.kid].sort());
    expect((await on("DELETE", `meal-plans/${all.id}`)).status).toBe(204);
    expect((await on("GET", "meal-plans")).body).toHaveLength(1);
  });

  it("only gifts not given back are open, and one can be deleted", async () => {
    const on = api(await setUpHome());
    const kite = (await on("POST", "gifts", { from_name: "Zed", what: "Kite" })).body;
    await on("POST", "gifts", { from_name: "Yan", what: "Book" });
    await on("PATCH", `gifts/${kite.id}`, { given_back: "Jam", given_back_on: "2027-01-02" });
    const open = (await on("GET", "gifts?open=1")).body;
    expect((open.gifts ?? open).map((g: { what: string }) => g.what)).toEqual(["Book"]);
    expect((await on("DELETE", `gifts/${kite.id}`)).status).toBe(204);
    expect((await on("DELETE", `gifts/${kite.id}`)).status).toBe(404);
  });
});

describe("Library: practice each day", () => {
  const every = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  async function practice() {
    const home = await setUpHome();
    const on = api(home);
    const cards = (await on("GET", "library")).body.cards;
    const id = (n: string) => cards.find((c: { name: string }) => c.name === n).id;
    const add = async (title: string, card: string, more = {}) =>
      (
        await on("POST", "library/items", {
          card_id: id(card),
          title,
          mime: "image/png",
          days: every,
          ...more,
        })
      ).body.id as string;
    return { home, on, kid: await phoneOf(home, home.kid), add };
  }
  type Daily = { items: { title: string; done: boolean; streak: number }[] };
  const titles = (r: { body: Daily }) => r.body.items.map((i) => i.title).sort();

  it("each person sees what's for them: the card's people, unless it names someone", async () => {
    const { home, on, kid, add } = await practice();
    await add("Sums", "Maths"); // a children's card
    await add("Stretches", "Practice"); // an adults' card
    await add("Violin", "Practice", { for_ids: [home.kid] });
    await add("Not today", "Maths", { days: null });
    expect(titles(await on("GET", "library/daily"))).toEqual(["Stretches"]);
    expect(titles(await kid("GET", "library/daily"))).toEqual(["Sums", "Violin"]);
  });

  it("a tick is one person's, can be taken off, and reaches back a week and no further", async () => {
    const { home, on, kid, add } = await practice();
    const id = await add("Sums", "Maths");
    const today = localDate(new Date(), home.household.timezone);
    const tick = (body: object) => kid("POST", `library/items/${id}/done`, body);
    expect((await tick({ done: true })).body).toEqual({ done: true, streak: 1 });
    expect((await tick({ done: true })).body.streak).toBe(1); // twice is still once
    expect((await tick({ done: true, date: addDays(today, -1) })).body.streak).toBe(2);
    expect((await tick({ done: true, date: addDays(today, -7) })).status).toBe(200);
    for (const date of [addDays(today, -8), addDays(today, 1), "yesterday"])
      expect((await tick({ done: true, date })).body.error).toBe("bad_date");
    expect((await tick({ done: false })).body.done).toBe(false);
    expect((await kid("GET", "library/daily")).body.items[0].done).toBe(false);
    expect((await on("GET", "library/daily")).body.items).toEqual([]);
  });

  it("a child's phone can look but not change the cards", async () => {
    const { kid } = await practice();
    const r = await kid("POST", "library/cards", { name: "Mine" });
    expect([r.status, r.body.error]).toEqual([403, "adults_only"]);
  });
});

describe("Showing on the TV", () => {
  it("the remote stays inside the pages, refuses nonsense, and an ended show is over", async () => {
    const home = await setUpHome();
    const on = api(home);
    const card = (await on("GET", "library")).body.cards[0].id;
    const id = (
      await on("POST", "library/items", { card_id: card, title: "Map", mime: "image/png" })
    ).body.id;
    expect((await on("PUT", "library/cast", { item_id: id, minutes: 5 })).body.showing.id).toBe(id);
    expect((await on("PATCH", "library/cast", { page: 99 })).body.page).toBe(1);
    expect((await on("PATCH", "library/cast", { page: -4 })).body.page).toBe(1);
    expect((await on("PATCH", "library/cast", { track: 9 })).body.track).toBe(0);
    for (const [body, code] of [
      [{ page: "x" }, "bad_page"],
      [{ track: "x" }, "bad_track"],
      [{ command: "explode" }, "bad_command"],
    ] as const)
      expect((await on("PATCH", "library/cast", body)).body.error).toBe(code);
    await testEnv.DB.prepare("UPDATE library_cast SET until = '2020-01-01T00:00:00Z'").run();
    expect((await on("GET", "library/cast")).body.showing).toBeNull();
    expect((await on("PATCH", "library/cast", { page: 1 })).status).toBe(409);
    // Nought minutes means until it's stopped.
    await on("PUT", "library/cast", { item_id: id, minutes: 0 });
    expect((await on("GET", "library/cast")).body.until).toBeNull();
    await on("DELETE", "library/cast");
    expect((await on("GET", "library/cast")).body.showing).toBeNull();
  });
});

describe("Pairing a TV", () => {
  it("a code that ran out says so, a wrong secret finds nothing, and a token is given once", async () => {
    const home = await setUpHome();
    const start = async () => (await call("POST", "/api/v0/pair/tv", {})).body;
    const poll = (id: string, secret: string) =>
      call("POST", "/api/v0/pair/tv/poll", { body: { id, secret } });
    const a = await start();
    expect((await poll(a.id, a.secret)).status).toBe(202);
    expect((await poll(a.id, "wrong")).status).toBe(404);
    await call("POST", "/api/v0/pair/tv/confirm", {
      token: home.token,
      body: { code: a.code, name: "Den" },
    });
    expect((await poll(a.id, a.secret)).body.token).toBeTruthy();
    expect((await poll(a.id, a.secret)).status).toBe(404);
    const b = await start();
    await testEnv.DB.prepare("UPDATE tv_pair SET expires_at = '2020-01-01T00:00:00Z'").run();
    const late = await poll(b.id, b.secret);
    expect([late.status, late.body.error]).toEqual([410, "expired"]);
  });

  it("twenty codes waiting is the most", async () => {
    await setUpHome();
    for (let i = 0; i < 20; i++)
      expect((await call("POST", "/api/v0/pair/tv", {})).status).toBe(201);
    expect((await call("POST", "/api/v0/pair/tv", {})).status).toBe(429);
  });
});

describe("The iPhone Share link", () => {
  const share = (url: string, body: BodyInit, type?: string) =>
    handle(
      new Request(url.replace(/^https?:\/\/[^/]+/, "https://hub.test"), {
        method: "POST",
        body,
        headers: type ? { "content-type": type } : {},
      }),
      testEnv,
    );
  it("nothing sent, too big, or ten waiting are each said in words", async () => {
    const on = api(await setUpHome());
    const { url } = (await on("POST", "share-link", {})).body;
    expect((await share(url, "   ", "text/plain")).status).toBe(400);
    const big = await share(url, new Uint8Array(15_000_001), "image/jpeg");
    expect([big.status, await big.text()]).toEqual([413, expect.stringContaining("too big")]);
    for (let i = 0; i < 10; i++)
      expect((await share(url, `Fair ${i}`, "text/plain")).status).toBeLessThan(300);
    expect((await share(url, "One more", "text/plain")).status).toBe(429);
  });
  it("a removed link stops working at once", async () => {
    const on = api(await setUpHome());
    const { url } = (await on("POST", "share-link", {})).body;
    expect((await on("DELETE", "share-link")).status).toBe(204);
    expect((await share(url, "Hello", "text/plain")).status).toBe(403);
  });
});

describe("Linked calendars", () => {
  const window = { from: new Date("2027-01-01T00:00:00Z"), to: new Date("2027-02-01T00:00:00Z") };
  const cal = (...lines: string[]) =>
    ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");
  const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];
  const read = (text: string) => expandIcs(text, window as never, "Europe/London");

  it("leaves out a cancelled event, and one cancelled day of a repeating one", () => {
    const got = read(
      cal(
        ...ev("UID:a", "DTSTART;VALUE=DATE:20270105", "SUMMARY:Gone", "STATUS:CANCELLED"),
        ...ev(
          "UID:b",
          "DTSTART;VALUE=DATE:20270104",
          "SUMMARY:Club",
          "RRULE:FREQ=WEEKLY;COUNT=3",
          "EXDATE;VALUE=DATE:20270111",
        ),
      ),
    );
    expect(got.map((o) => [o.title, o.starts_at])).toEqual([
      ["Club", "2027-01-04"],
      ["Club", "2027-01-18"],
    ]);
  });

  it("keeps a moved day whose repeating event isn't in the feed", () => {
    const got = read(
      cal(
        ...ev(
          "UID:c",
          "RECURRENCE-ID:20270106T100000Z",
          "DTSTART:20270107T110000Z",
          "SUMMARY:Moved",
        ),
      ),
    );
    expect(got.map((o) => [o.title, o.starts_at])).toEqual([["Moved", "2027-01-07T11:00:00Z"]]);
  });

  it("stops at a thousand, however often something repeats", () => {
    const busy = Array.from({ length: MAX_OCCURRENCES + 50 }, (_, i) =>
      ev(`UID:x${i}`, "DTSTART;VALUE=DATE:20270105", `SUMMARY:E${i}`),
    ).flat();
    expect(read(cal(...busy))).toHaveLength(MAX_OCCURRENCES);
  });

  it.each([
    ["not a calendar", new Response("<html>Sign in</html>"), /isn't an iCalendar feed/],
    ["too big", new Response("BEGIN:VCALENDAR" + "x".repeat(2_100_000)), /larger than 2 MB/],
  ])("a feed that's %s says so and keeps the events it had", async (_w, answer, said) => {
    const home = await setUpHome();
    const day = addDays(localDate(new Date(), home.household.timezone), 2).replace(/-/g, "");
    const good = cal(...ev("UID:g", `DTSTART;VALUE=DATE:${day}`, "SUMMARY:Keep me"));
    const { encryptJson } = await import("../src/secrets");
    await testEnv.DB.prepare(
      "INSERT INTO calendar_source (id, household_id, kind, name, config_enc) VALUES ('s1', ?, 'ics', 'Feed', ?)",
    )
      .bind(
        home.household.id,
        await encryptJson({ url: "https://feeds.test/a" }, testEnv.CONFIG_KEY),
      )
      .run();
    const sync = (r: Response) =>
      syncSource(testEnv, "s1", "Europe/London", (async () => r) as unknown as typeof fetch);
    expect(await sync(new Response(good))).toBe(true);
    expect(await sync(answer)).toBe(false);
    const source = (await api(home)("GET", "sources")).body[0];
    expect(source.last_error).toMatch(said);
    const kept = await testEnv.DB.prepare("SELECT title FROM event WHERE source_id = 's1'").all();
    expect(kept.results).toEqual([{ title: "Keep me" }]);
  });
});

describe("Repeats", () => {
  it("reads a rule with or without its prefix, in any case", () => {
    expect(parseRrule("rrule:freq=weekly;byday=mo")).toBe("FREQ=WEEKLY;BYDAY=MO");
    expect(() => parseRrule(`FREQ=DAILY;BYDAY=${"MO,".repeat(80)}TU`)).toThrow();
  });
  it("comes back to a leap day, and ends when it's told to", () => {
    expect(nextOccurrence("FREQ=YEARLY", "2028-02-29", "2028-02-29")).toBe("2029-03-01");
    expect(nextOccurrence("FREQ=YEARLY", "2028-02-29", "2031-12-31")).toBe("2032-02-29");
    expect(nextOccurrence("FREQ=DAILY;COUNT=2", "2027-01-01", "2027-01-02")).toBeNull();
    expect(nextOccurrence("FREQ=DAILY;UNTIL=20270103", "2027-01-01", "2027-01-03")).toBeNull();
  });
  it("a new weekly job starts today only when today is one of its days", () => {
    expect(firstOnOrAfter("FREQ=WEEKLY;BYDAY=MO", "2027-01-04")).toBe("2027-01-04"); // a Monday
    expect(firstOnOrAfter("FREQ=WEEKLY;BYDAY=MO", "2027-01-05")).toBe("2027-01-11");
    expect(firstOnOrAfter("FREQ=DAILY", "2027-01-05")).toBe("2027-01-05");
  });
});

describe("Another family", () => {
  it("can't read, change or delete anything here by knowing its id", async () => {
    const home = await setUpHome();
    const on = api(home);
    const shop = (await on("POST", "shops", { name: "Corner" })).body.id;
    const gift = (await on("POST", "gifts", { from_name: "Zed", what: "Kite" })).body.id;
    const event = (await on("POST", "events", { title: "x", starts_at: "2027-03-01T10:00:00Z" }))
      .body.id;
    const chore = (await on("POST", "chores", { title: "x" })).body.id;
    const db = testEnv.DB;
    await db.batch([
      db.prepare("INSERT INTO household (id, name, timezone) VALUES ('other', 'Other', 'UTC')"),
      db.prepare(
        "INSERT INTO person (id, household_id, display_name, colour, role) VALUES ('op', 'other', 'Pat', '#336699', 'adult')",
      ),
    ]);
    const theirs = await phoneOf({ ...home, household: { id: "other", timezone: "UTC" } }, "op");
    for (const [path, body] of [
      [`shops/${shop}`, { name: "x" }],
      [`gifts/${gift}`, { what: "x" }],
      [`events/${event}`, { title: "y" }],
      [`chores/${chore}`, { title: "y" }],
    ] as const) {
      expect([path, (await theirs("PATCH", path, body)).status]).toEqual([path, 404]);
      expect([path, (await theirs("DELETE", path)).status]).toEqual([path, 404]);
    }
    expect((await on("GET", "shops")).body).toHaveLength(1);
  });
});
