import { describe, expect, it } from "vitest";
import { call, setUpHome, type Home } from "./helpers";

/** Pairs a second device; person_id omitted = a shared device such as the TV. */
async function pairDevice(home: Home, personId?: string): Promise<string> {
  const { code } = (await call("POST", "/api/v0/pair/code", { token: home.token })).body;
  const device = personId
    ? { kind: "phone", platform: "ios", name: "Other phone", person_id: personId }
    : { kind: "tv", platform: "webos", name: "TV" };
  const paired = await call("POST", "/api/v0/pair", { body: { code, device } });
  expect(paired.status).toBe(200);
  return paired.body.token;
}

const add = (token: string, body: unknown) => call("POST", "/api/v0/chores", { token, body });
const titles = async (token: string, query: string) =>
  ((await call("GET", `/api/v0/chores?${query}`, { token })).body as { title: string }[]).map(
    (c) => c.title,
  );

describe("lists", () => {
  it("keeps each list separate and defaults to chores", async () => {
    const home = await setUpHome();
    await add(home.token, { title: "Hoover" });
    await add(home.token, { title: "Milk", list: "shopping" });
    await add(home.token, { title: "New sofa?", list: "thinking" });
    await add(home.token, { title: "Fix shed door", list: "carpark" });

    expect(await titles(home.token, "list=chores")).toEqual(["Hoover"]);
    expect(await titles(home.token, "list=shopping")).toEqual(["Milk"]);
    expect(await titles(home.token, "list=thinking")).toEqual(["New sofa?"]);
    expect(await titles(home.token, "list=carpark")).toEqual(["Fix shed door"]);
    expect(await titles(home.token, "")).toHaveLength(4);

    const bad = await add(home.token, { title: "x", list: "groceries" });
    expect(bad.body.error).toBe("bad_list");
    expect((await call("GET", "/api/v0/chores?list=nope", { token: home.token })).status).toBe(400);
  });

  it("hides private items from everyone else", async () => {
    const home = await setUpHome();
    const kidToken = await pairDevice(home, home.kid);
    const tvToken = await pairDevice(home);

    const secret = await add(home.token, {
      title: "Surprise gift",
      list: "carpark",
      visibility: "private",
    });
    expect(secret.status).toBe(201);
    expect(secret.body.created_by).toBe(home.me);
    await add(home.token, { title: "Book MOT", list: "carpark" });

    expect(await titles(home.token, "list=carpark")).toEqual(["Book MOT", "Surprise gift"]);
    expect(await titles(kidToken, "list=carpark")).toEqual(["Book MOT"]);
    expect(await titles(tvToken, "list=carpark")).toEqual(["Book MOT"]);

    // Others can't see, edit, tick or delete it.
    const id = secret.body.id;
    for (const [method, path] of [
      ["PATCH", `/api/v0/chores/${id}`],
      ["POST", `/api/v0/chores/${id}/complete`],
      ["DELETE", `/api/v0/chores/${id}`],
    ] as const) {
      const res = await call(method, path, {
        token: kidToken,
        body: method === "PATCH" ? {} : undefined,
      });
      expect(res.status).toBe(404);
    }

    // A shared device has no person, so it can't keep private items.
    const tvPrivate = await add(tvToken, { title: "x", list: "carpark", visibility: "private" });
    expect(tvPrivate.body.error).toBe("bad_visibility");
    // Private items can't be handed to someone else.
    const handed = await add(home.token, {
      title: "x",
      list: "carpark",
      visibility: "private",
      assignee_id: home.kid,
    });
    expect(handed.body.error).toBe("bad_assignee_id");
  });

  it("parks undated items, then dates, moves and shares them", async () => {
    const home = await setUpHome();
    const kidToken = await pairDevice(home, home.kid);
    const item = (
      await add(home.token, { title: "Renew passport", list: "carpark", visibility: "private" })
    ).body;
    expect(item.due_on).toBeNull();

    const patch = (token: string, body: unknown) =>
      call("PATCH", `/api/v0/chores/${item.id}`, { token, body });

    const dated = await patch(home.token, { due_on: "2027-01-15", assignee_id: home.me });
    expect(dated.body).toMatchObject({ due_on: "2027-01-15", assignee_id: home.me });
    expect((await patch(home.token, { due_on: "15/01/2027" })).body.error).toBe("bad_due_on");

    const shared = await patch(home.token, { visibility: "family", title: "Renew passports" });
    expect(shared.body).toMatchObject({ visibility: "family", title: "Renew passports" });
    expect(await titles(kidToken, "list=carpark")).toEqual(["Renew passports"]);

    // Only whoever added it can make it private again.
    expect((await patch(kidToken, { visibility: "private" })).body.error).toBe("bad_visibility");

    const moved = await patch(kidToken, { list: "chores", due_on: null });
    expect(moved.body).toMatchObject({ list: "chores", due_on: null });
  });

  it("links prep items to an event", async () => {
    const home = await setUpHome();
    const event = (
      await call("POST", "/api/v0/events", {
        token: home.token,
        body: { title: "Sam's party", starts_at: "2027-01-20T14:00:00Z" },
      })
    ).body;
    const prep = await add(home.token, {
      title: "Buy a present",
      list: "carpark",
      due_on: "2027-01-16",
      event_id: event.id,
    });
    expect(prep.body.event).toEqual({
      id: event.id,
      title: "Sam's party",
      starts_at: "2027-01-20T14:00:00Z",
    });
    expect((await add(home.token, { title: "x", event_id: "nope" })).body.error).toBe(
      "bad_event_id",
    );
  });

  it("lists an event's prep items and unlinks them when the event goes", async () => {
    const home = await setUpHome();
    const event = (
      await call("POST", "/api/v0/events", {
        token: home.token,
        body: { title: "Party", starts_at: "2027-01-20T14:00:00Z" },
      })
    ).body;
    const prep = (await add(home.token, { title: "Present", list: "carpark", event_id: event.id }))
      .body;
    await add(home.token, { title: "Unrelated", list: "carpark" });
    expect(await titles(home.token, `status=all&event_id=${event.id}`)).toEqual(["Present"]);

    await call("DELETE", `/api/v0/events/${event.id}`, { token: home.token });
    const after = await call("GET", "/api/v0/chores?list=carpark", { token: home.token });
    const kept = after.body.find((c: { id: string }) => c.id === prep.id);
    expect(kept).toMatchObject({ event_id: null, event: null });
  });

  it("undoes a tick and clears ticked items, respecting privacy", async () => {
    const home = await setUpHome();
    const kidToken = await pairDevice(home, home.kid);
    const milk = (await add(home.token, { title: "Milk", list: "shopping" })).body;
    const bread = (await add(home.token, { title: "Bread", list: "shopping" })).body;
    const mine = (await add(home.token, { title: "Mine", list: "carpark", visibility: "private" }))
      .body;
    for (const id of [milk.id, bread.id, mine.id])
      await call("POST", `/api/v0/chores/${id}/complete`, { token: home.token });

    const undone = await call("POST", `/api/v0/chores/${milk.id}/reopen`, { token: home.token });
    expect(undone.body.done_at).toBeNull();
    expect(await titles(home.token, "list=shopping")).toEqual(["Milk"]);
    expect(await titles(home.token, "status=done&list=shopping")).toEqual(["Bread"]);

    expect(
      (await call("POST", `/api/v0/chores/${mine.id}/reopen`, { token: kidToken })).status,
    ).toBe(404);
    const cleared = await call("POST", "/api/v0/chores/clear?list=carpark", { token: kidToken });
    expect(cleared.body.deleted).toBe(0);
    const shop = await call("POST", "/api/v0/chores/clear?list=shopping", { token: kidToken });
    expect(shop.body.deleted).toBe(1);
    expect(await titles(home.token, "status=all&list=shopping")).toEqual(["Milk"]);
    expect(await titles(home.token, "status=done&list=carpark")).toEqual(["Mine"]);

    const weekly = (await add(home.token, { title: "Bins", recurrence: "FREQ=WEEKLY" })).body;
    expect(
      (await call("POST", `/api/v0/chores/${weekly.id}/reopen`, { token: home.token })).status,
    ).toBe(400);
  });

  it("shows chores and dated car park items on the agenda, not the other lists", async () => {
    const home = await setUpHome();
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(
      new Date(),
    );
    await add(home.token, { title: "Hoover" });
    await add(home.token, { title: "Call plumber", list: "carpark", due_on: today });
    await add(home.token, { title: "Someday: paint fence", list: "carpark" });
    await add(home.token, { title: "Milk", list: "shopping" });
    await add(home.token, { title: "Idea", list: "thinking" });

    const agenda = await call("GET", `/api/v0/agenda?from=${today}&days=1`, { token: home.token });
    const onToday = agenda.body.days[0].chores.map((c: { title: string }) => c.title).sort();
    expect(onToday).toEqual(["Call plumber", "Hoover"]);
  });
});
