import { describe, expect, it } from "vitest";
import { call, setUpHome } from "./helpers";

async function pairPhone(token: string, name: string) {
  const code = await call("POST", "/api/v0/pair/code", { token });
  const res = await call("POST", "/api/v0/pair", {
    body: { code: code.body.code, device: { kind: "phone", platform: "ios", name } },
  });
  return { token: res.body.token as string, id: res.body.device.id as string };
}

describe("household settings, people and the primary device", () => {
  it("uses a 12-hour clock by default, and can switch to 24-hour", async () => {
    const home = await setUpHome();
    expect((await call("GET", "/api/v0/household", { token: home.token })).body.clock).toBe("12h");
    const res = await call("PATCH", "/api/v0/household", {
      token: home.token,
      body: { clock: "24h" },
    });
    expect(res.body.clock).toBe("24h");
    expect(
      (await call("PATCH", "/api/v0/household", { token: home.token, body: { clock: "13h" } }))
        .status,
    ).toBe(400);
  });

  it("renames a person and changes their colour", async () => {
    const home = await setUpHome();
    const res = await call("PATCH", `/api/v0/people/${home.kid}`, {
      token: home.token,
      body: { display_name: "Maya", colour: "#4fd1a5" },
    });
    expect(res.status).toBe(200);
    const view = await call("GET", "/api/v0/household", { token: home.token });
    expect(view.body.people.find((p: { id: string }) => p.id === home.kid)).toMatchObject({
      display_name: "Maya",
      colour: "#4fd1a5",
      role: "child",
    });
    expect(
      (
        await call("PATCH", `/api/v0/people/${home.kid}`, {
          token: home.token,
          body: { colour: "red" },
        })
      ).status,
    ).toBe(400);
  });

  it("lets only the primary device remove other devices", async () => {
    const home = await setUpHome();
    const second = await pairPhone(home.token, "Second phone");
    const third = await pairPhone(home.token, "Third phone");
    const view = await call("GET", "/api/v0/household", { token: home.token });
    const first = view.body.devices.find((d: { is_primary: boolean }) => d.is_primary);
    expect(first.name).toBe("Test phone");

    // Not primary: can't remove others, can remove itself.
    expect(
      (await call("DELETE", `/api/v0/devices/${third.id}`, { token: second.token })).status,
    ).toBe(403);
    expect(
      (await call("DELETE", `/api/v0/devices/${second.id}`, { token: second.token })).status,
    ).toBe(204);
    // Primary: can remove others.
    expect(
      (await call("DELETE", `/api/v0/devices/${third.id}`, { token: home.token })).status,
    ).toBe(204);
  });

  it("hands the primary role to another phone, and passes it on if the primary leaves", async () => {
    const home = await setUpHome();
    const second = await pairPhone(home.token, "Second phone");
    expect(
      (await call("POST", `/api/v0/devices/${second.id}/primary`, { token: second.token })).status,
    ).toBe(403);
    const moved = await call("POST", `/api/v0/devices/${second.id}/primary`, {
      token: home.token,
    });
    expect(moved.status).toBe(200);
    const primaries = moved.body.devices.filter((d: { is_primary: boolean }) => d.is_primary);
    expect(primaries.map((d: { id: string }) => d.id)).toEqual([second.id]);

    // The new primary leaves: the remaining phone becomes primary.
    expect(
      (await call("DELETE", `/api/v0/devices/${second.id}`, { token: second.token })).status,
    ).toBe(204);
    const view = await call("GET", "/api/v0/household", { token: home.token });
    expect(view.body.devices.filter((d: { is_primary: boolean }) => d.is_primary)).toHaveLength(1);
  });
});
