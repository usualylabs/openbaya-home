// Strategic guard tests: the things that must never break, whatever feature changes.
// Who can get in, who can destroy, what a removed device can still do, and that bad input
// gets a clear refusal (4xx), never a crash (500).
import { describe, expect, it } from "vitest";
import { routes } from "../src/api";
import { handle } from "../src/app";
import { call, setUpHome, testEnv, type Home } from "./helpers";

const FAKE_ID = "00000000-0000-4000-8000-000000000000";

/** A concrete path for a route pattern: each ID group becomes a made-up id. */
function samplePath(pattern: RegExp): string {
  return pattern.source
    .replace(/^\^/, "")
    .replace(/\$$/, "")
    .replace(/\(\[A-Za-z0-9-\]\{1,64\}\)/g, FAKE_ID)
    .replace(/\(\[A-Za-z0-9_-\]\{1,512\}\)/g, "passkey-id")
    .replace(/\(\[a-z\]\+\)/g, "morning")
    .replace(/\(\\d\{1,\d\}\)/g, "1")
    .replace(/\\\//g, "/");
}

/** Pairs a second phone with a fresh code and returns its token and device id. */
async function pairPhone(home: Home, name = "Second phone") {
  const code = (await call("POST", "/api/v0/pair/code", { token: home.token })).body.code;
  const res = await call("POST", "/api/v0/pair", {
    body: { code, device: { kind: "phone", platform: "ios", name } },
  });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, id: res.body.device.id as string };
}

describe("guards: no key, no entry", () => {
  it("every signed-in route refuses a request without a device key", async () => {
    await setUpHome();
    const checked: string[] = [];
    for (const [method, pattern] of routes) {
      const path = samplePath(pattern);
      expect(pattern.test(path), `sample path for ${pattern}`).toBe(true);
      const res = await call(method, `/api/v0/${path}`, method === "GET" ? {} : { body: {} });
      expect(res.status, `${method} ${path}`).toBe(401);
      checked.push(`${method} ${path}`);
    }
    expect(checked.length).toBeGreaterThan(80);
  });

  it("a made-up or malformed key is refused the same way", async () => {
    await setUpHome();
    for (const token of ["x".repeat(43), "short", "a b c", "../../etc/passwd"])
      expect((await call("GET", "/api/v0/household", { token })).status).toBe(401);
  });

  it("a removed phone is locked out at once", async () => {
    const home = await setUpHome();
    const second = await pairPhone(home);
    expect((await call("GET", "/api/v0/household", { token: second.token })).status).toBe(200);
    expect(
      (await call("DELETE", `/api/v0/devices/${second.id}`, { token: home.token })).status,
    ).toBe(204);
    expect((await call("GET", "/api/v0/household", { token: second.token })).status).toBe(401);
    expect((await call("GET", "/api/v0/agenda", { token: second.token })).status).toBe(401);
  });
});

describe("guards: pairing codes", () => {
  it("a code works once, and not after its 30 seconds", async () => {
    const home = await setUpHome();
    const code = (await call("POST", "/api/v0/pair/code", { token: home.token })).body.code;
    const device = { kind: "phone", platform: "ios", name: "New" };
    expect((await call("POST", "/api/v0/pair", { body: { code, device } })).status).toBe(200);
    expect((await call("POST", "/api/v0/pair", { body: { code, device } })).status).toBe(400);

    const late = await call("POST", "/api/v0/pair/code", { token: home.token });
    const left = Date.parse(late.body.expires_at) - Date.now();
    expect(left).toBeGreaterThan(20_000);
    expect(left).toBeLessThanOrEqual(30_000);
    await testEnv.DB.prepare("UPDATE pair_code SET expires_at = '2000-01-01T00:00:00Z'").run();
    expect(
      (await call("POST", "/api/v0/pair", { body: { code: late.body.code, device } })).status,
    ).toBe(400);
  });

  it("a crowd of guesses sent at once still only gets ten tries", async () => {
    const home = await setUpHome();
    const code = (await call("POST", "/api/v0/pair/code", { token: home.token })).body.code;
    const device = { kind: "phone", platform: "ios", name: "Stranger" };
    const wrong = (i: number) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, "0");
    const tries = Array.from({ length: 40 }, (_, i) => (i === 39 ? code : wrong(i)));
    const got = await Promise.all(
      tries.map((c) => call("POST", "/api/v0/pair", { body: { code: c, device } })),
    );
    const row = await testEnv.DB.prepare("SELECT attempts FROM pair_code").first<{
      attempts: number;
    }>();
    expect(row?.attempts).toBe(10);
    expect(got.every((r) => r.status === 400)).toBe(true);
  });

  it("nobody outside the family can ask for a code, nor can a TV, a guest TV or a speaker", async () => {
    const home = await setUpHome();
    expect((await call("POST", "/api/v0/pair/code")).status).toBe(401);
    expect((await call("POST", "/api/v0/pair/code", { token: "x".repeat(43) })).status).toBe(401);
    const link = await call("POST", "/api/v0/alexa/link", { token: home.token });
    const speaker = link.body.endpoint.split("/").pop();
    const tv = async (guest_until?: string) => {
      const s = (await call("POST", "/api/v0/pair/tv")).body;
      await call("POST", "/api/v0/pair/tv/confirm", {
        token: home.token,
        body: { code: s.code, guest_until },
      });
      return (await call("POST", "/api/v0/pair/tv/poll", { body: { id: s.id, secret: s.secret } }))
        .body.token;
    };
    const week = new Date(Date.now() + 7 * 864e5).toISOString();
    for (const token of [speaker, await tv(), await tv(week)]) {
      expect((await call("POST", "/api/v0/pair/code", { token })).status).toBe(403);
      const s = (await call("POST", "/api/v0/pair/tv")).body;
      expect(
        (await call("POST", "/api/v0/pair/tv/confirm", { token, body: { code: s.code } })).status,
      ).toBe(403);
    }
  });

  it("a TV code lasts 3 minutes", async () => {
    await setUpHome();
    const tv = await call("POST", "/api/v0/pair/tv");
    expect(tv.status).toBe(201);
    const left = Date.parse(tv.body.expires_at) - Date.now();
    expect(left).toBeGreaterThan(2.5 * 60_000);
    expect(left).toBeLessThanOrEqual(3 * 60_000);
  });
});

describe("guards: only the primary phone can wipe", () => {
  it("another phone can't factory reset or clear the family's data", async () => {
    const home = await setUpHome();
    const second = await pairPhone(home);
    const confirm = { confirm: "Test home" };
    for (const [method, path] of [
      ["DELETE", "household"],
      ["POST", "household/clear"],
    ] as const) {
      const res = await call(method, `/api/v0/${path}`, { token: second.token, body: confirm });
      expect(res.status, path).toBe(403);
    }
    // Still all there.
    expect((await call("GET", "/api/v0/household", { token: home.token })).status).toBe(200);
  });

  it("the primary phone must type the family's name", async () => {
    const home = await setUpHome();
    for (const confirm of ["", "Other home", undefined]) {
      const res = await call("POST", "/api/v0/household/clear", {
        token: home.token,
        body: { confirm },
      });
      expect(res.status).toBe(400);
    }
    const ok = await call("POST", "/api/v0/household/clear", {
      token: home.token,
      body: { confirm: "  test HOME " },
    });
    expect(ok.status).toBe(204);
  });
});

describe("guards: bad input gets a clear no, never a crash", () => {
  it("broken JSON, arrays, huge bodies and wrong types", async () => {
    const home = await setUpHome();
    const raw = async (method: string, path: string, body: string) => {
      const res = await handle(
        new Request(`https://hub.test/api/v0/${path}`, {
          method,
          headers: { authorization: `Bearer ${home.token}`, "content-type": "application/json" },
          body,
        }),
        testEnv,
      );
      return res.status;
    };
    expect(await raw("POST", "events", "{not json")).toBe(400);
    expect(await raw("POST", "events", "[1,2]")).toBe(400);
    expect(await raw("POST", "events", JSON.stringify({ title: "x".repeat(70_000) }))).toBe(400);
    expect(await raw("POST", "chores", JSON.stringify({ title: 42 }))).toBe(400);
    expect(await raw("PATCH", "household", JSON.stringify({ alert_repeats: "ten" }))).toBe(400);
    expect(await raw("POST", "routines", JSON.stringify({ ready_by_days: "tue" }))).toBe(400);
  });

  it("unknown ids are 404, not 500", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    for (const [method, path, body] of [
      ["PATCH", `events/${FAKE_ID}`, { title: "x" }],
      ["DELETE", `events/${FAKE_ID}`, undefined],
      ["PATCH", `devices/${FAKE_ID}`, { name: "x" }],
      ["POST", `devices/${FAKE_ID}/test`, undefined],
      ["POST", `people/${FAKE_ID}/test`, undefined],
      ["PATCH", `routines/${FAKE_ID}`, { name: "x" }],
      ["POST", `chores/${FAKE_ID}/complete`, undefined],
      ["GET", `events/${FAKE_ID}/source`, undefined],
    ] as const) {
      const res = await call(method, `/api/v0/${path}`, { ...t, body });
      // 503: a hub without push keys (like CI) says notifications aren't set up first.
      expect([404, 409, 503], `${method} ${path}`).toContain(res.status);
      expect(res.status, `${method} ${path}`).not.toBe(500);
    }
  });

  it("a device name must be 1 to 60 characters", async () => {
    const home = await setUpHome();
    const hh = (await call("GET", "/api/v0/household", { token: home.token })).body;
    const me = hh.devices[0].id as string;
    for (const name of ["", "   ", "x".repeat(61), 5])
      expect(
        (await call("PATCH", `/api/v0/devices/${me}`, { token: home.token, body: { name } }))
          .status,
      ).toBe(400);
    const ok = await call("PATCH", `/api/v0/devices/${me}`, {
      token: home.token,
      body: { name: "Kitchen phone" },
    });
    expect(ok.status).toBe(200);
  });

  it("text that looks like code is kept exactly as text", async () => {
    const home = await setUpHome();
    const title = `<script>alert("x")</script><img src=x onerror=alert(1)>`;
    const ev = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title, starts_at: "2026-12-20T10:00:00Z" },
    });
    expect(ev.status).toBe(201);
    expect(ev.body.title).toBe(title);
    // A source picture must be a real image, never a script address.
    for (const image of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4="]) {
      const res = await call("PUT", `/api/v0/events/${ev.body.id}/source`, {
        token: home.token,
        body: { text: "hi", image },
      });
      expect(res.status, image).toBe(400);
    }
  });

  it("a colour must be a real colour", async () => {
    const home = await setUpHome();
    for (const colour of ["red;background:url(x)", "#12345", "javascript:x"])
      expect(
        (
          await call("PATCH", `/api/v0/people/${home.me}`, {
            token: home.token,
            body: { colour },
          })
        ).status,
      ).toBe(400);
  });
});

describe("guards: private stays private", () => {
  it("a Just me to-do never reaches another phone", async () => {
    const home = await setUpHome();
    const second = await pairPhone(home);
    const mine = await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Secret present", list: "carpark", visibility: "private" },
    });
    expect(mine.status).toBe(201);
    for (const list of ["carpark", "chores"]) {
      const theirs = await call("GET", `/api/v0/chores?list=${list}`, { token: second.token });
      expect(JSON.stringify(theirs.body)).not.toContain("Secret present");
    }
    expect(
      (await call("DELETE", `/api/v0/chores/${mine.body.id}`, { token: second.token })).status,
    ).toBe(404);
  });
});

describe("guards: what the privacy notice promises", () => {
  it("deleting an event deletes the text and picture it was read from", async () => {
    const home = await setUpHome();
    const ev = await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Dentist", starts_at: "2026-12-20T10:00:00Z" },
    });
    const put = await call("PUT", `/api/v0/events/${ev.body.id}/source`, {
      token: home.token,
      body: { text: "Dentist Sat 10am", image: "data:image/png;base64,iVBORw0KGgo=" },
    });
    expect(put.status).toBeLessThan(300);
    const count = () =>
      testEnv.DB.prepare("SELECT COUNT(*) AS n FROM event_source WHERE event_id = ?")
        .bind(ev.body.id)
        .first<{ n: number }>();
    expect((await count())!.n).toBe(1);
    expect(
      (await call("DELETE", `/api/v0/events/${ev.body.id}`, { token: home.token })).status,
    ).toBe(204);
    expect((await count())!.n).toBe(0);
  });
});
