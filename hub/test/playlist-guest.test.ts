import { afterEach, describe, expect, it, vi } from "vitest";
import { call, setUpHome, testEnv, type Home } from "./helpers";

const IDS = ["aaaaaaaaaa1", "bbbbbbbbbb2", "ccccccccccc"];

/** YouTube's "can this be shown elsewhere?" check, answered here instead of over the network. */
function fakeYoutube(blocked: string[] = []) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const u = decodeURIComponent(String(input instanceof Request ? input.url : input));
    const id = /v=([\w-]{11})/.exec(u)?.[1] ?? "";
    if (blocked.includes(id)) return new Response("no", { status: 401 });
    return Response.json({ title: `Title ${id.slice(0, 1)}` });
  });
}
afterEach(() => vi.restoreAllMocks());

async function pairTv(home: Home, guestUntil?: string) {
  const start = await call("POST", "/api/v0/pair/tv");
  const ok = await call("POST", "/api/v0/pair/tv/confirm", {
    token: home.token,
    body: {
      code: start.body.code,
      name: guestUntil ? "Holiday TV" : "Lounge TV",
      guest_until: guestUntil,
    },
  });
  if (ok.status !== 200) return { status: ok.status, code: ok.body.error };
  const got = await call("POST", "/api/v0/pair/tv/poll", {
    body: { id: start.body.id, secret: start.body.secret },
  });
  return { status: 200, token: got.body.token as string, id: got.body.device.id as string };
}

async function science(home: Home) {
  const lib = await call("GET", "/api/v0/library", { token: home.token });
  return lib.body.cards.find((c: { name: string }) => c.name === "Science").id as string;
}

describe("Library: YouTube playlists", () => {
  it("keeps the links in order, refuses a video YouTube won't let out, and can be reordered", async () => {
    fakeYoutube([IDS[2]!]);
    const home = await setUpHome();
    const card = await science(home);
    const links = IDS.slice(0, 2).map((i) => `https://www.youtube.com/watch?v=${i}`);
    const made = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: card, title: "Space mix", youtube_list: links },
    });
    expect(made.status).toBe(201);
    expect(made.body.type).toBe("playlist");
    expect(made.body.playlist.map((v: { id: string }) => v.id)).toEqual(IDS.slice(0, 2));
    expect(made.body.playlist[0].title).toBe("Title a");
    expect(made.body.thumb).toContain(IDS[0]);
    expect(made.body.url).toBeNull();
    const blocked = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: card, youtube_list: [...links, `https://youtu.be/${IDS[2]}`] },
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe("playlist_blocked");
    expect(blocked.body.message).toContain("Video 3 can't be played");
    const kept = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: {
        card_id: card,
        youtube_list: [...links, `https://youtu.be/${IDS[2]}`],
        skip_blocked: true,
      },
    });
    expect(kept.body.playlist.map((v: { id: string }) => v.id)).toEqual(IDS.slice(0, 2));
    const one = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: card, youtube_list: [links[0]] },
    });
    expect(one.body.error).toBe("bad_playlist");
    const swapped = await call("PATCH", `/api/v0/library/items/${made.body.id}`, {
      token: home.token,
      body: { youtube_list: [IDS[1], IDS[0]] },
    });
    expect(swapped.body.playlist.map((v: { id: string }) => v.id)).toEqual([IDS[1], IDS[0]]);
  });

  it("plays on the TV one after another: next, back, and no further than the last", async () => {
    fakeYoutube();
    const home = await setUpHome();
    const tv = await pairTv(home);
    const made = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: await science(home), youtube_list: IDS },
    });
    const cast = await call("PUT", "/api/v0/library/cast", {
      token: home.token,
      body: { item_id: made.body.id, minutes: null },
    });
    expect(cast.body.track).toBe(0);
    const seen = await call("GET", "/api/v0/library/cast", { token: tv.token });
    expect(seen.body.showing.playlist).toHaveLength(3);
    // The TV moves on by itself when a video ends.
    const moved = await call("PATCH", `/api/v0/library/cast?tv=${seen.body.tv}`, {
      token: tv.token,
      body: { track: 1 },
    });
    expect(moved.body.track).toBe(1);
    await call("PATCH", "/api/v0/library/cast", { token: home.token, body: { playing: false } });
    const last = await call("PATCH", "/api/v0/library/cast", {
      token: home.token,
      body: { track: 9 },
    });
    expect(last.body.track).toBe(2);
    expect(last.body.playing).toBe(true); // a new video plays
    const back = await call("PATCH", "/api/v0/library/cast", {
      token: home.token,
      body: { track: 1 },
    });
    expect(back.body.track).toBe(1);
  });
});

describe("Guest TVs", () => {
  it("sees nothing of the family, only what it is sent, and its key stops at the time set", async () => {
    fakeYoutube();
    const home = await setUpHome();
    const lounge = await pairTv(home);
    const until = new Date(Date.now() + 3 * 864e5).toISOString();
    const guest = await pairTv(home, until);
    expect(guest.status).toBe(200);
    const hh = await call("GET", "/api/v0/household", { token: guest.token });
    expect(hh.body.guest).toBe(true);
    expect(hh.body.people).toEqual([]);
    expect(hh.body.devices).toEqual([]);
    expect(JSON.stringify(hh.body)).not.toContain("Alex");
    for (const path of ["agenda?days=7", "library", "gifts", "chores"])
      expect((await call("GET", `/api/v0/${path}`, { token: guest.token })).status).toBe(403);
    expect(
      (await call("PUT", "/api/v0/library/cast", { token: guest.token, body: { item_id: "x" } }))
        .status,
    ).toBe(403);
    // The family sees it, with its end time.
    const mine = (await call("GET", "/api/v0/household", { token: home.token })).body;
    const g = mine.devices.find((d: { id: string }) => d.id === guest.id);
    expect(g.guest).toBe(true);
    expect(g.expires_at).toBe(until);

    // Sent to the guest TV only: the home TV doesn't show it, and the other way round.
    const item = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: await science(home), youtube: `https://youtu.be/${IDS[0]}` },
    });
    await call("PUT", "/api/v0/library/cast", {
      token: home.token,
      body: { item_id: item.body.id, tv: guest.id },
    });
    expect(
      (await call("GET", "/api/v0/library/cast", { token: guest.token })).body.showing.id,
    ).toBe(item.body.id);
    expect(
      (await call("GET", "/api/v0/library/cast", { token: lounge.token! })).body.showing,
    ).toBeNull();
    const phone = await call("GET", "/api/v0/library/cast", { token: home.token });
    expect(phone.body.elsewhere).toEqual([
      {
        tv: guest.id,
        tv_name: "Holiday TV",
        title: expect.any(String),
        item_id: item.body.id,
        card_id: expect.any(String),
      },
    ]);
    await call("PUT", "/api/v0/library/cast", {
      token: home.token,
      body: { item_id: item.body.id },
    });
    expect(
      (await call("GET", "/api/v0/library/cast", { token: lounge.token! })).body.showing.id,
    ).toBe(item.body.id);
    expect(
      (await call("GET", "/api/v0/library/cast", { token: guest.token })).body.showing.id,
    ).toBe(item.body.id); // still its own, not the home one
    // The guest TV can stop what it shows, but not the home TVs'.
    expect((await call("DELETE", "/api/v0/library/cast", { token: guest.token })).status).toBe(204);
    expect(
      (await call("GET", "/api/v0/library/cast", { token: guest.token })).body.showing,
    ).toBeNull();
    expect(
      (await call("GET", "/api/v0/library/cast", { token: lounge.token! })).body.showing,
    ).not.toBeNull();

    // Time's up: the key no longer works and the TV is gone from the family's list.
    await testEnv.DB.prepare(
      "UPDATE device SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
    )
      .bind(guest.id)
      .run();
    expect((await call("GET", "/api/v0/library/cast", { token: guest.token })).status).toBe(401);
    const after = (await call("GET", "/api/v0/household", { token: home.token })).body;
    expect(after.devices.some((d: { id: string }) => d.id === guest.id)).toBe(false);
  });

  it("refuses an end time in the past or more than a month away", async () => {
    const home = await setUpHome();
    const past = await pairTv(home, new Date(Date.now() - 60_000).toISOString());
    expect(past.code).toBe("bad_guest_until");
    const far = await pairTv(home, new Date(Date.now() + 40 * 864e5).toISOString());
    expect(far.code).toBe("bad_guest_until");
  });
});

describe("Library: playlists of Library items", () => {
  it("mixes YouTube links with Library items, shows each step on the TV, and loses removed items", async () => {
    fakeYoutube();
    const home = await setUpHome();
    const card = await science(home);
    const pic = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: card, title: "Planets", mime: "image/png" },
    });
    const saved = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: card, youtube: `https://youtu.be/${IDS[1]}` },
    });
    const made = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: {
        card_id: card,
        title: "Morning",
        youtube_list: [
          { item: pic.body.id },
          `https://youtu.be/${IDS[0]}`,
          { item: saved.body.id },
        ],
      },
    });
    expect(made.status).toBe(201);
    expect(made.body.playlist).toEqual([
      { item: pic.body.id, type: "image", title: "Planets" },
      { id: IDS[0], title: "Title a" },
      { item: saved.body.id, type: "youtube", title: "Title b" },
    ]);
    const nested = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: card, youtube_list: [{ item: made.body.id }, IDS[0]] },
    });
    expect(nested.status).toBe(400);
    const cast = await call("PUT", "/api/v0/library/cast", {
      token: home.token,
      body: { item_id: made.body.id },
    });
    expect(cast.body.showing.playlist[0].show.url).toContain("/library/file/");
    expect(cast.body.showing.playlist[2].show.youtube_id).toBe(IDS[1]);
    await call("DELETE", `/api/v0/library/items/${pic.body.id}`, { token: home.token });
    const left = await call("GET", "/api/v0/library", { token: home.token });
    const p = left.body.cards
      .flatMap((c: { items: { id: string }[] }) => c.items)
      .find((i: { id: string }) => i.id === made.body.id);
    expect(p.playlist).toHaveLength(2);
  });
});

describe("Guest TV: its end time can be moved while it's connected", () => {
  it("later or sooner, from a phone, and the TV hears about it", async () => {
    const home = await setUpHome();
    const at = (days: number) => new Date(Date.now() + days * 864e5).toISOString();
    const tv = await pairTv(home, at(2));
    const move = (guest_until: unknown, token = home.token, id = tv.id) =>
      call("PATCH", `/api/v0/devices/${id}`, { token, body: { guest_until } });

    for (const when of [at(20), at(1)]) {
      const res = await move(when);
      expect(res.status).toBe(200);
      expect(res.body.expires_at).toBe(when);
      const cast = await call("GET", "/api/v0/library/cast", { token: tv.token });
      expect(cast.body.guest_until).toBe(when);
    }
    // Renaming leaves the end alone.
    const before = (await move(at(3))).body.expires_at;
    const named = await call("PATCH", `/api/v0/devices/${tv.id}`, {
      token: home.token,
      body: { name: "Cottage TV" },
    });
    expect(named.body.expires_at).toBe(before);

    for (const bad of [at(-1), at(40), null, 5, "soon"])
      expect((await move(bad)).status, String(bad)).toBe(400);
    // The guest TV can't give itself longer, and a home TV has no end to change.
    expect((await move(at(9), tv.token)).status).toBe(403);
    const homeTv = await pairTv(home);
    expect((await move(at(9), homeTv.token)).status).toBe(403);
    expect((await move(at(9), home.token, homeTv.id)).status).toBe(400);
  });

  it("once it has ended it can't be brought back", async () => {
    const home = await setUpHome();
    const tv = await pairTv(home, new Date(Date.now() + 864e5).toISOString());
    await testEnv.DB.prepare(
      "UPDATE device SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?",
    )
      .bind(tv.id)
      .run();
    const res = await call("PATCH", `/api/v0/devices/${tv.id}`, {
      token: home.token,
      body: { guest_until: new Date(Date.now() + 864e5).toISOString() },
    });
    expect(res.status).toBe(404);
    expect((await call("GET", "/api/v0/library/cast", { token: tv.token })).status).toBe(401);
  });
});
