import { describe, expect, it } from "vitest";
import { call, setUpHome } from "./helpers";

describe("TV pairing: code on the TV, confirmed on a phone (#23)", () => {
  it("pairs a TV without typing anything on the remote", async () => {
    const home = await setUpHome();
    const start = await call("POST", "/api/v0/pair/tv");
    expect(start.status).toBe(201);
    expect(start.body.code).toMatch(/^\d{6}$/);
    const poll = () =>
      call("POST", "/api/v0/pair/tv/poll", {
        body: { id: start.body.id, secret: start.body.secret },
      });

    expect((await poll()).status).toBe(202);
    const ok = await call("POST", "/api/v0/pair/tv/confirm", {
      token: home.token,
      body: { code: start.body.code, name: "Living room TV", room: "Living room" },
    });
    expect(ok.status).toBe(200);

    const paired = await poll();
    expect(paired.status).toBe(200);
    expect(paired.body.device).toMatchObject({
      kind: "tv",
      platform: "webos",
      name: "Living room TV",
    });
    const brief = await call("GET", "/api/v0/brief/morning", { token: paired.body.token });
    expect(brief.status).toBe(200);
    // Single use: the token is handed out once.
    expect((await poll()).status).toBe(404);
  });

  it("needs the TV's secret to collect the token, and a paired phone to confirm", async () => {
    const home = await setUpHome();
    const start = (await call("POST", "/api/v0/pair/tv")).body;
    expect(
      (await call("POST", "/api/v0/pair/tv/confirm", { body: { code: start.code } })).status,
    ).toBe(401);
    await call("POST", "/api/v0/pair/tv/confirm", {
      token: home.token,
      body: { code: start.code },
    });
    const stolen = await call("POST", "/api/v0/pair/tv/poll", {
      body: { id: start.id, secret: "x".repeat(43) },
    });
    expect(stolen.status).toBe(404);
  });

  it("a wrong code is refused", async () => {
    const home = await setUpHome();
    const start = (await call("POST", "/api/v0/pair/tv")).body;
    const wrong = String((Number(start.code) + 1) % 1_000_000).padStart(6, "0");
    const res = await call("POST", "/api/v0/pair/tv/confirm", {
      token: home.token,
      body: { code: wrong },
    });
    expect(res.status).toBe(400);
  });
});
