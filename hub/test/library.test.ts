import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { streak, youtubeId } from "../src/library";
import { call, setUpHome, testEnv, type Home } from "./helpers";

async function pair(home: Home, kind: "phone" | "tv", person?: string) {
  const code = (await call("POST", "/api/v0/pair/code", { token: home.token })).body.code;
  const res = await call("POST", "/api/v0/pair", {
    body: { code, device: { kind, platform: kind === "tv" ? "webos" : "android", name: kind } },
  });
  const token = res.body.token as string;
  await testEnv.DB.prepare("UPDATE device SET person_id = ? WHERE id = ?")
    .bind(person ?? null, res.body.device.id)
    .run();
  return token;
}

/** Sends raw bytes, as the app does for each piece of a file. */
async function putBytes(token: string, path: string, bytes: Uint8Array) {
  const res = await handle(
    new Request(`https://hub.test${path}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
      body: bytes as unknown as BodyInit,
    }),
    testEnv,
  );
  return res.status;
}

const get = (path: string, headers: Record<string, string> = {}) =>
  handle(new Request(`https://hub.test${path}`, { headers }), testEnv);

async function card(home: Home, name: string) {
  const lib = await call("GET", "/api/v0/library", { token: home.token });
  return lib.body.cards.find((c: { name: string }) => c.name === name);
}

describe("Library", () => {
  it("starts with learning cards for the children, Practice for adults, and Plans", async () => {
    const home = await setUpHome();
    const lib = await call("GET", "/api/v0/library", { token: home.token });
    expect(lib.status).toBe(200);
    expect(lib.body.can_edit).toBe(true);
    expect(lib.body.cards.map((c: { name: string }) => c.name)).toEqual([
      "Maths",
      "Science",
      "Geography",
      "General knowledge",
      "Quizzes",
      "Stories",
      "Practice",
      "Plans",
    ]);
    const plans = lib.body.cards.find((c: { system: string }) => c.system === "plans");
    expect(
      (await call("DELETE", `/api/v0/library/cards/${plans.id}`, { token: home.token })).status,
    ).toBe(400);
  });

  it("keeps a picture in pieces and shows it from its own address, not without the key", async () => {
    const home = await setUpHome();
    const maths = await card(home, "Maths");
    const item = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: maths.id, title: "Times tables", mime: "image/png" },
    });
    expect(item.status).toBe(201);
    const a = new Uint8Array(1_500_000).fill(1);
    const b = new Uint8Array(10).fill(2);
    expect(await putBytes(home.token, `/api/v0/library/items/${item.body.id}/parts/0/0`, a)).toBe(
      204,
    );
    expect(await putBytes(home.token, `/api/v0/library/items/${item.body.id}/parts/0/1`, b)).toBe(
      204,
    );
    const res = await get(item.body.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain(
      "frame-ancestors https://hub.test",
    );
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(1_500_010);
    expect(bytes[1_500_005]).toBe(2);
    // A range, as iPhones ask for videos.
    const part = await get(item.body.url, { range: "bytes=1499999-1500001" });
    expect(part.status).toBe(206);
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([1, 2, 2]);
    // A wrong key, or no piece too big.
    expect((await get(item.body.url.replace(/[a-f0-9]{36}$/, "0".repeat(36)))).status).toBe(404);
    expect(
      await putBytes(
        home.token,
        `/api/v0/library/items/${item.body.id}/parts/0/2`,
        new Uint8Array(1_500_001),
      ),
    ).toBe(400);
    const lib = await call("GET", "/api/v0/library", { token: home.token });
    expect(lib.body.used_bytes).toBe(1_500_010);
  });

  it("serves an HTML page sandboxed, with its storage kept on the hub", async () => {
    const home = await setUpHome();
    const practice = await card(home, "Practice");
    const item = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: practice.id, title: "Workout", mime: "text/html", days: ["mon", "wed"] },
    });
    const page = new TextEncoder().encode(
      "<!DOCTYPE html><html><head><title>W</title></head><body>Hi</body></html>",
    );
    await putBytes(home.token, `/api/v0/library/items/${item.body.id}/parts/0/0`, page);
    expect(
      (
        await call("PUT", `/api/v0/library/items/${item.body.id}/state`, {
          token: home.token,
          body: { state: JSON.stringify({ log: "</script><b>x" }) },
        })
      ).status,
    ).toBe(204);
    const res = await get(item.body.url);
    const html = await res.text();
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("default-src 'none'");
    expect(html).toMatch(/<head><script>\(function\(\)\{var S=/);
    expect(html).not.toContain("</script><b>x"); // stored text can't close the script
    expect(html).toContain("Hi</body>");
  });

  it("on the TV, a page's read-aloud goes to the TV page, which tells it when each line ends", async () => {
    const home = await setUpHome();
    const practice = await card(home, "Practice");
    const item = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: practice.id, title: "Spelling", mime: "text/html" },
    });
    await putBytes(
      home.token,
      `/api/v0/library/items/${item.body.id}/parts/0/0`,
      new TextEncoder().encode("<html><head></head><body>Hi</body></html>"),
    );
    const html = await (await get(item.body.url)).text();
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];

    // Run the page's first script with a stand-in window, as it runs inside the TV's frame.
    const run = (hash: string) => {
      const sent: any[] = [];
      const listeners: ((e: { data: unknown }) => void)[] = [];
      const win: any = {
        location: { hash },
        speechSynthesis: { speak: () => sent.push("real") },
        parent: { postMessage: (m: unknown) => sent.push(m) },
        addEventListener: (_: string, fn: (e: { data: unknown }) => void) => listeners.push(fn),
        innerHeight: 800,
        scrollBy: () => {},
        document: { body: { dispatchEvent: () => {} } },
        KeyboardEvent: class {},
        Event: class {
          constructor(public type: string) {}
        },
      };
      win.window = win;
      new Function(
        "window",
        "location",
        "parent",
        "addEventListener",
        "document",
        "Event",
        "KeyboardEvent",
        "with (window) {" + script + "}",
      )(
        win,
        win.location,
        win.parent,
        win.addEventListener,
        win.document,
        win.Event,
        win.KeyboardEvent,
      );
      const tell = (data: unknown) => listeners.forEach((fn) => fn({ data }));
      return { win, sent, tell };
    };

    const tv = run("#ob-tv");
    const u = new tv.win.SpeechSynthesisUtterance("Spell cat");
    u.lang = "en-GB";
    let ended = 0;
    u.onend = () => ended++;
    tv.win.speechSynthesis.speak(u);
    expect(tv.sent).toEqual([
      expect.objectContaining({ openbaya: "speak", id: 1, text: "Spell cat", lang: "en-GB" }),
    ]);
    tv.tell({ openbaya_speech: "start", id: 1 });
    expect(tv.win.speechSynthesis.speaking).toBe(true);
    tv.tell({ openbaya_speech: "end", id: 1 });
    expect(ended).toBe(1);
    expect(tv.win.speechSynthesis.speaking).toBe(false);
    tv.win.speechSynthesis.cancel();
    expect(tv.sent.at(-1)).toEqual({ openbaya: "speak-cancel" });

    // On the phone (no #ob-tv) the page keeps the browser's own speech.
    const phone = run("");
    phone.win.speechSynthesis.speak({ text: "x" });
    expect(phone.sent).toEqual(["real"]);
  });

  it("saves a YouTube link when YouTube allows it to be shown elsewhere", async () => {
    expect(youtubeId("https://youtu.be/dQw4w9WgXcQ?t=3")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://vimeo.com/123")).toBeNull();
    expect(youtubeId("https://www.youtube.com/watch?v=short")).toBeNull();
    const home = await setUpHome();
    const science = await card(home, "Science");
    const bad = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: science.id, youtube: "https://example.com/watch?v=dQw4w9WgXcQ" },
    });
    expect(bad.status).toBe(400);
  });

  it("children see their cards only and can't change anything; the TV sees the children's", async () => {
    const home = await setUpHome();
    const kid = await pair(home, "phone", home.kid);
    const tv = await pair(home, "tv");
    await call("GET", "/api/v0/library", { token: home.token });
    const mine = await call("POST", "/api/v0/library/cards", {
      token: home.token,
      body: { name: "Kid's reading", audience: "person", person_id: home.kid },
    });
    const forMe = await call("POST", "/api/v0/library/cards", {
      token: home.token,
      body: { name: "Alex only", audience: "person", person_id: home.me },
    });
    expect(forMe.status).toBe(201);
    const kids = (await call("GET", "/api/v0/library", { token: kid })).body;
    const names = kids.cards.map((c: { name: string }) => c.name);
    expect(kids.can_edit).toBe(false);
    expect(names).toContain("Maths");
    expect(names).toContain("Kid's reading");
    expect(names).toContain("Plans");
    expect(names).not.toContain("Practice");
    expect(names).not.toContain("Alex only");
    const tvNames = (await call("GET", "/api/v0/library", { token: tv })).body.cards.map(
      (c: { name: string }) => c.name,
    );
    expect(tvNames).not.toContain("Practice");
    expect(tvNames).not.toContain("Kid's reading");
    const denied = await call("POST", "/api/v0/library/items", {
      token: kid,
      body: { card_id: mine.body.id, title: "x", mime: "image/png" },
    });
    expect(denied.status).toBe(403);
  });

  it("shows an item on the TV, works as its remote, stops, and ends after the time given", async () => {
    const home = await setUpHome();
    const tv = await pair(home, "tv");
    const stories = await card(home, "Stories");
    const item = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: stories.id, title: "The fox", mime: "application/pdf" },
    });
    for (const part of [0, 1, 2, 3])
      await putBytes(
        home.token,
        `/api/v0/library/items/${item.body.id}/parts/${part}/0`,
        new Uint8Array([part + 1]),
      );
    expect((await call("GET", "/api/v0/library/cast", { token: tv })).body.showing).toBeNull();
    const cast = await call("PUT", "/api/v0/library/cast", {
      token: home.token,
      body: { item_id: item.body.id, minutes: 30 },
    });
    expect(cast.body.showing.title).toBe("The fox");
    expect(cast.body.showing.page_urls).toHaveLength(3);
    const seen = await call("GET", "/api/v0/library/cast", { token: tv });
    expect(seen.body.page).toBe(1);
    const next = await call("PATCH", "/api/v0/library/cast", {
      token: home.token,
      body: { page: 9 },
    });
    expect(next.body.page).toBe(3); // no further than the last page
    expect(next.body.seq).toBeGreaterThan(seen.body.seq);
    const cmd = await call("PATCH", "/api/v0/library/cast", {
      token: home.token,
      body: { command: "space", playing: false },
    });
    expect(cmd.body.command).toBe("space");
    expect(cmd.body.playing).toBe(false);
    expect((await call("DELETE", "/api/v0/library/cast", { token: home.token })).status).toBe(204);
    expect((await call("GET", "/api/v0/library/cast", { token: tv })).body.showing).toBeNull();
    // A time limit that has passed: back to the calendar.
    await call("PUT", "/api/v0/library/cast", {
      token: home.token,
      body: { item_id: item.body.id },
    });
    await testEnv.DB.prepare("UPDATE library_cast SET until = '2000-01-01T00:00:00.000Z'").run();
    expect((await call("GET", "/api/v0/library/cast", { token: tv })).body.showing).toBeNull();
  });

  it("daily practice shows for its person on its days, ticks, and counts the streak", async () => {
    expect(
      streak(
        ["mon", "wed", "fri"],
        new Set(["2027-01-04", "2027-01-06", "2027-01-08"]),
        "2027-01-09",
      ),
    ).toBe(3);
    expect(streak(["mon", "wed", "fri"], new Set(["2027-01-04", "2027-01-08"]), "2027-01-09")).toBe(
      1,
    );
    expect(streak(["sat"], new Set(), "2027-01-09")).toBe(0);
    const home = await setUpHome();
    const kid = await pair(home, "phone", home.kid);
    const practice = await card(home, "Practice");
    const all = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    const item = await call("POST", "/api/v0/library/items", {
      token: home.token,
      body: { card_id: practice.id, title: "Articulation", mime: "text/html", days: all },
    });
    const daily = await call("GET", "/api/v0/library/daily", { token: home.token });
    expect(daily.body.items.map((i: { title: string }) => i.title)).toEqual(["Articulation"]);
    expect(daily.body.items[0].done).toBe(false);
    expect((await call("GET", "/api/v0/library/daily", { token: kid })).body.items).toEqual([]);
    const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    await call("POST", `/api/v0/library/items/${item.body.id}/done`, {
      token: home.token,
      body: { date: yesterday },
    });
    const tick = await call("POST", `/api/v0/library/items/${item.body.id}/done`, {
      token: home.token,
      body: {},
    });
    expect(tick.body.done).toBe(true);
    expect(tick.body.streak).toBeGreaterThanOrEqual(1);
    const undo = await call("POST", `/api/v0/library/items/${item.body.id}/done`, {
      token: home.token,
      body: { done: false },
    });
    expect(undo.body.done).toBe(false);
  });

  it("keeps an original in Plans, and removing an item removes its file", async () => {
    const home = await setUpHome();
    const plan = await call("POST", "/api/v0/library/plans", {
      token: home.token,
      body: { title: "Lunch menu", mime: "application/pdf" },
    });
    expect(plan.status).toBe(201);
    const plans = await card(home, "Plans");
    expect(plan.body.card_id).toBe(plans.id);
    await putBytes(
      home.token,
      `/api/v0/library/items/${plan.body.id}/parts/0/0`,
      new Uint8Array([1, 2]),
    );
    expect(
      (await get(`${plan.body.url}&download=1`.replace("&", "?"))).headers.get(
        "content-disposition",
      ),
    ).toContain("Lunch menu.pdf");
    expect(
      (await call("DELETE", `/api/v0/library/items/${plan.body.id}`, { token: home.token })).status,
    ).toBe(204);
    expect((await get(plan.body.url)).status).toBe(404);
    const left = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM library_chunk").first<{
      n: number;
    }>();
    expect(left!.n).toBe(0);
  });
});
