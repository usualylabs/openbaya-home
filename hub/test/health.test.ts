import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import type { Env } from "../src/env";

const env = { HUB_VERSION: "test" } as unknown as Env;

describe("hub", () => {
  it("reports health without a database", async () => {
    const res = await handle(new Request("https://hub.test/health"), env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "test", db: "unbound" });
  });

  it("requires a device token for API routes", async () => {
    const res = await handle(new Request("https://hub.test/api/v0/agenda"), env);
    expect(res.status).toBe(401);
  });

  it("sends a share that missed the service worker to the capture screen", async () => {
    const body = new FormData();
    body.set("text", "Party on Saturday");
    const res = await handle(new Request("https://hub.test/share", { method: "POST", body }), env);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/?capture");
  });

  it("returns 404 for unknown paths", async () => {
    const res = await handle(new Request("https://hub.test/nope"), env);
    expect(res.status).toBe(404);
  });
});

describe("worker entry", () => {
  it("exports only the default handler (workerd rejects other named exports)", async () => {
    const entry = await import("../src/index");
    expect(Object.keys(entry)).toEqual(["default"]);
  });
});
