import { describe, expect, it } from "vitest";
import { call, setUpHome, testEnv, type Home } from "./helpers";

async function pairPhone(home: Home, name: string) {
  const code = (await call("POST", "/api/v0/pair/code", { token: home.token })).body.code;
  const res = await call("POST", "/api/v0/pair", {
    body: { code, device: { kind: "phone", platform: "android", name } },
  });
  return res.body.token as string;
}

describe("history at the bottom of each item", () => {
  it("records who added and changed an event, from which device", async () => {
    const home = await setUpHome();
    const other = await pairPhone(home, "Kitchen tablet");
    const ev = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Dentist", starts_at: "2026-12-20T10:00:00Z", captured_via: "photo" },
    });
    await call("PATCH", `/api/v0/events/${ev.body.id}`, {
      token: other,
      body: { starts_at: "2026-12-20T11:00:00Z", location: "Clinic" },
    });
    const h = await call("GET", `/api/v0/events/${ev.body.id}/history`, { token: other });
    expect(h.status).toBe(200);
    expect(h.body.entries).toHaveLength(2);
    const [changed, added] = h.body.entries;
    expect(changed).toMatchObject({
      action: "changed",
      detail: "time, place",
      device_name: "Kitchen tablet",
      platform: "android",
    });
    expect(added).toMatchObject({ action: "added", detail: "photo", device_kind: "phone" });
    expect(added.at).toMatch(/^20\d\d-/);
  });

  it("a refused change records nothing", async () => {
    const home = await setUpHome();
    const ev = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Swim", starts_at: "2026-12-20T10:00:00Z" },
    });
    await call("PATCH", `/api/v0/events/${ev.body.id}`, { token: home.token, body: { title: "" } });
    const h = await call("GET", `/api/v0/events/${ev.body.id}/history`, { token: home.token });
    expect(h.body.entries).toHaveLength(1);
  });

  it("to-dos keep history too: added, done, reopened", async () => {
    const home = await setUpHome();
    const c = await call("POST", "/api/v0/chores", { token: home.token, body: { title: "Bins" } });
    await call("POST", `/api/v0/chores/${c.body.id}/complete`, { token: home.token });
    await call("POST", `/api/v0/chores/${c.body.id}/reopen`, { token: home.token });
    const h = await call("GET", `/api/v0/chores/${c.body.id}/history`, { token: home.token });
    expect(h.body.entries.map((e: { action: string }) => e.action)).toEqual([
      "reopened",
      "done",
      "added",
    ]);
  });

  it("a Just me to-do's history stays private, and history goes with the item", async () => {
    const home = await setUpHome();
    const other = await pairPhone(home, "Other phone");
    const c = await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Secret", list: "carpark", visibility: "private" },
    });
    expect(
      (await call("GET", `/api/v0/chores/${c.body.id}/history`, { token: other })).status,
    ).toBe(404);
    const ev = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Gone", starts_at: "2026-12-20T10:00:00Z" },
    });
    await call("DELETE", `/api/v0/events/${ev.body.id}`, { token: home.token });
    await call("DELETE", `/api/v0/chores/${c.body.id}`, { token: home.token });
    const left = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM item_history WHERE event_id = ? OR chore_id = ?",
    )
      .bind(ev.body.id, c.body.id)
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});
