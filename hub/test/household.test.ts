import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, SETUP_KEY, setUpHome } from "./helpers";

describe("setup", () => {
  it("reports whether the hub is set up", async () => {
    expect((await call("GET", "/api/v0/status")).body).toEqual({
      set_up: false,
      setup_enabled: true,
    });
    await setUpHome();
    expect((await call("GET", "/api/v0/status")).body).toEqual({
      set_up: true,
      setup_enabled: true,
    });
  });

  it("rejects a wrong setup key", async () => {
    const res = await call("POST", "/api/v0/setup", {
      body: {
        setup_key: "nope",
        name: "x",
        people: [{ display_name: "A" }],
        device: { kind: "phone", platform: "ios", name: "p" },
      },
    });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("bad_setup_key");
  });

  it("creates the household once and links the first device to its person", async () => {
    const home = await setUpHome();
    const me = await call("GET", "/api/v0/household", { token: home.token });
    expect(me.status).toBe(200);
    expect(me.body.name).toBe("Test home");
    expect(me.body.timezone).toBe("Europe/London");
    expect(me.body.people).toHaveLength(2);
    expect(me.body.people[1].role).toBe("child");
    expect(me.body.devices[0].person_id).toBe(home.me);
    expect(me.body.me.person_id).toBe(home.me);
    expect(JSON.stringify(me.body)).not.toContain("token_hash");

    const again = await call("POST", "/api/v0/setup", {
      body: {
        setup_key: SETUP_KEY,
        name: "Two",
        people: [{ display_name: "A" }],
        device: { kind: "phone", platform: "ios", name: "p" },
      },
    });
    expect(again.status).toBe(409);
  });

  it("validates input", async () => {
    const res = await call("POST", "/api/v0/setup", {
      body: {
        setup_key: SETUP_KEY,
        name: "x",
        timezone: "Mars/Base",
        people: [{ display_name: "A" }],
        device: { kind: "phone", platform: "ios", name: "p" },
      },
    });
    expect(res.body.error).toBe("bad_timezone");
  });
});

describe("auth", () => {
  it("rejects missing and unknown tokens", async () => {
    await setUpHome();
    expect((await call("GET", "/api/v0/household")).status).toBe(401);
    expect((await call("GET", "/api/v0/household", { token: "x".repeat(43) })).status).toBe(401);
  });

  it("returns 404 and 405 for unknown routes and methods", async () => {
    const { token } = await setUpHome();
    expect((await call("GET", "/api/v0/nope", { token })).status).toBe(404);
    expect((await call("PUT", "/api/v0/chores", { token })).status).toBe(405);
  });
});

describe("pairing", () => {
  it("pairs a new device with a single-use code", async () => {
    const home = await setUpHome();
    const code = await call("POST", "/api/v0/pair/code", { token: home.token });
    expect(code.body.code).toMatch(/^\d{6}$/);

    const device = { kind: "phone", platform: "ios", name: "iPhone", person_id: home.kid };
    const paired = await call("POST", "/api/v0/pair", { body: { code: code.body.code, device } });
    expect(paired.status).toBe(200);
    expect(paired.body.device.person_id).toBe(home.kid);

    const view = await call("GET", "/api/v0/household", { token: paired.body.token });
    expect(view.body.me.person_id).toBe(home.kid);
    expect(view.body.devices).toHaveLength(2);

    const reuse = await call("POST", "/api/v0/pair", { body: { code: code.body.code, device } });
    expect(reuse.status).toBe(400);
  });

  it("burns live codes after 10 wrong guesses", async () => {
    const home = await setUpHome();
    const { code } = (await call("POST", "/api/v0/pair/code", { token: home.token })).body;
    const device = { kind: "tv", platform: "webos", name: "TV" };
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 10; i++) {
      expect((await call("POST", "/api/v0/pair", { body: { code: wrong, device } })).status).toBe(
        400,
      );
    }
    expect((await call("POST", "/api/v0/pair", { body: { code, device } })).status).toBe(400);
  });

  it("can unpair a device", async () => {
    const home = await setUpHome();
    const view = await call("GET", "/api/v0/household", { token: home.token });
    expect(
      (await call("DELETE", `/api/v0/devices/${view.body.devices[0].id}`, { token: home.token }))
        .status,
    ).toBe(204);
    expect((await call("GET", "/api/v0/household", { token: home.token })).status).toBe(401);
  });

  it("adds people", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/people", {
      token: home.token,
      body: { display_name: "Gran", colour: "#123456" },
    });
    expect(res.status).toBe(201);
    expect(res.body.colour).toBe("#123456");
    expect(
      (
        await call("POST", "/api/v0/people", {
          token: home.token,
          body: { display_name: "X", colour: "red" },
        })
      ).body.error,
    ).toBe("bad_colour");
  });
});

describe("devices", () => {
  it("lets a paired device say whose it is", async () => {
    const home = await setUpHome();
    const { code } = (await call("POST", "/api/v0/pair/code", { token: home.token })).body;
    const paired = await call("POST", "/api/v0/pair", {
      body: { code, device: { kind: "phone", platform: "ios", name: "iPhone" } },
    });
    expect(paired.body.device.person_id).toBeUndefined();
    const id = paired.body.device.id;
    const updated = await call("PATCH", `/api/v0/devices/${id}`, {
      token: paired.body.token,
      body: { person_id: home.kid, name: "Kid's iPhone" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ person_id: home.kid, name: "Kid's iPhone" });
    const bad = await call("PATCH", `/api/v0/devices/${id}`, {
      token: paired.body.token,
      body: { person_id: "nobody" },
    });
    expect(bad.body.error).toBe("bad_person_id");
  });
});

describe("factory reset", () => {
  it("needs the household's name, then deletes everything and allows setup again", async () => {
    const home = await setUpHome();
    await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Milk", list: "shopping" },
    });
    const wrong = await call("DELETE", "/api/v0/household", {
      token: home.token,
      body: { confirm: "nope" },
    });
    expect(wrong.status).toBe(400);
    const ok = await call("DELETE", "/api/v0/household", {
      token: home.token,
      body: { confirm: " test HOME " },
    });
    expect(ok.status).toBe(204);
    expect((await call("GET", "/api/v0/household", { token: home.token })).status).toBe(401);
    const left = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM household) + (SELECT count(*) FROM chore) + (SELECT count(*) FROM device) AS n",
    ).first<{ n: number }>();
    expect(left!.n).toBe(0);
    await setUpHome();
  });
});
