import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error: plain JavaScript, opened by the browser
import * as installer from "../package/installer.js";
// @ts-expect-error: plain JavaScript, pasted into Cloudflare
import paste from "../package/paste.js";
import { packaged } from "../src/package/app";
import { migrate } from "../src/package/ready";

// OpenBaya installed from a phone: the installer sends it, then it makes its own tables and keys.
type Any = any;
const { cloudflare, deploy, look, manifestOf, newPassword, TOKEN_LINK, typeOf } = installer as Any;
const PASSWORD = "a long enough password";
const HUB = "https://openbaya.family.workers.dev";
const all = env.TEST_MIGRATIONS;
const setUp = (over: object = {}) => ({ DB: env.EMPTY, SETUP_KEY: PASSWORD, ...over }) as Any;

function open(e = setUp(), app = packaged(all)) {
  const waits: Promise<unknown>[] = [];
  const go = async (path: string, init: Any = {}) => {
    const body = init.body && JSON.stringify(init.body);
    const res = await app.fetch(
      new Request(HUB + path, { method: body ? "POST" : "GET", ...init, body }),
      e,
    );
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, json: () => JSON.parse(text) };
  };
  const wake = (cron: string) =>
    app.scheduled({ cron }, e, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as Any);
  return { go, wake, waits };
}
async function ready(e = setUp()) {
  const o = open(e);
  for (let i = 0; i < 30 && (await o.go("/start")).status === 503; i++);
  return o;
}
afterEach(() => vi.unstubAllGlobals());

describe("The package setting itself up", () => {
  it("says so when the installer didn't finish", async () => {
    for (const over of [{ DB: undefined }, { SETUP_KEY: undefined }, { SETUP_KEY: " short " }]) {
      const o = open(setUp(over));
      expect((await o.go("/start")).text).toContain("isn't fully installed");
      expect((await o.go("/api/v0/status")).json().error).toBe("not_ready");
      await o.wake("* * * * *");
      expect(o.waits).toHaveLength(0);
    }
  });
  it("makes every table a few at a time, as wrangler records them", async () => {
    const o = open();
    expect((await o.go("/start")).text).toContain('http-equiv="refresh"');
    expect((await open().go("/api/v0/status")).json().error).toBe("getting_ready");
    await ready();
    const { results } = await env.EMPTY.prepare("SELECT name FROM d1_migrations ORDER BY id").all();
    expect(results.map((r) => r.name)).toEqual(all.map((m) => m.name));
    const tables = async (db: D1Database) =>
      (
        await db
          .prepare(
            "SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT IN ('d1_migrations','hub_setup') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf%' ORDER BY name",
          )
          .all()
      ).results;
    expect(await tables(env.EMPTY)).toEqual(await tables(env.DB));
  });
  it("two phones opening it at once don't trip over each other", async () => {
    const left = await Promise.all([migrate(env.EMPTY, all), migrate(env.EMPTY, all)]);
    expect(left.every((n) => n < all.length)).toBe(true);
    expect((await (await ready()).go("/start")).status).toBe(200);
  });
  it("an update adds only its new tables and keeps the family", async () => {
    const old = open(setUp(), packaged(all.slice(0, -1)));
    for (let i = 0; i < 30 && (await old.go("/start")).status === 503; i++);
    await env.EMPTY.prepare(
      "INSERT INTO household (id, name, timezone) VALUES ('h','Home','UTC')",
    ).run();
    const o = await ready();
    expect((await o.go("/api/v0/status")).json()).toEqual({ set_up: true, setup_enabled: true });
    expect((await o.go("/start")).text).toContain("as you left it");
  });
  it("sets up a family, with notifications and calendar links working", async () => {
    const o = await ready();
    expect((await o.go("/start")).text).toContain("Set up your family");
    const made = await o.go("/api/v0/setup", {
      headers: { "content-type": "application/json" },
      body: {
        setup_key: PASSWORD,
        name: "Test home",
        people: [{ display_name: "Alex" }],
        me: 0,
        device: { kind: "phone", platform: "android", name: "Phone" },
      },
    });
    expect(made.status).toBe(201);
    const auth = { headers: { authorization: `Bearer ${made.json().token}` } };
    const key = (await o.go("/api/v0/push/vapid-key", auth)).json().key;
    expect(key).toMatch(/^[\w-]{87}$/);
    // Another copy of the hub, as after an update: the same keys.
    expect((await (await ready()).go("/api/v0/push/vapid-key", auth)).json().key).toBe(key);
  });
  it("wakes for reminders once it's been opened, and not before", async () => {
    const before = open();
    await before.wake("* * * * *");
    expect(before.waits).toHaveLength(0);
    await ready();
    const after = open(); // a fresh copy, woken by the clock and not by a visit
    for (const cron of ["* * * * *", "*/15 * * * *"]) await after.wake(cron);
    expect(after.waits).toHaveLength(2);
    await Promise.all(after.waits);
  });
  it("keeps its keys sealed, and says so if the password changes", async () => {
    await ready();
    const value = await env.EMPTY.prepare("SELECT value FROM hub_setup").first<string>("value");
    expect(value).not.toContain("vapid");
    expect(value).not.toContain(PASSWORD);
    const page = await open(setUp({ SETUP_KEY: "another long password" })).go("/start");
    expect(page.text).toContain("password has changed");
    expect((await open().go("/start")).status).toBe(200);
  });
  it("a database that fails shows a page, not a crash", async () => {
    const DB = { batch: async () => Promise.reject(new Error("no")), prepare: () => ({}) };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await open(setUp({ DB })).go("/start")).text).toContain("couldn't start");
  });
});

const bytes = (s: string) => new TextEncoder().encode(s);
const zip = () =>
  new Map<string, Uint8Array>([
    ["_headers", bytes("/*\n  X-Test: 1\n")],
    ["_installer.js", bytes("export {}")],
    ["_worker.js", bytes("export default {}")],
    ["app.js", bytes("app")],
    ["icon.png", new Uint8Array([0, 255, 128])],
    ["index.html", bytes("<h1>")],
  ]);

/** A stand-in for Cloudflare that remembers what it was asked. */
function account(over: Record<string, Any> = {}) {
  const asked: Any[] = [];
  const cf = async (method: string, path: string, body?: Any, auth?: string) => {
    const what = `${method} ${path.replace("/accounts/acc", "")}`;
    asked.push({ what, body, auth });
    if (what in over) return typeof over[what] === "function" ? over[what](body) : over[what];
    if (what.startsWith("GET /d1/database?")) return [];
    if (what === "POST /d1/database") return { uuid: "db-1" };
    if (what.endsWith("/assets-upload-session")) {
      const h = Object.values(body.manifest).map((f: Any) => f.hash);
      return { jwt: "session", buckets: [h.slice(0, 2), h.slice(2)] };
    }
    if (what.startsWith("POST /workers/assets/upload"))
      return asked.filter((a) => a.what === what).length === 2 ? { jwt: "complete" } : {};
    if (what === "GET /workers/subdomain") return { subdomain: "family" };
    return {};
  };
  return { asked, cf };
}
const run = (cf: Any, over: object = {}) =>
  deploy({
    cf,
    files: zip(),
    account: "acc",
    name: "openbaya",
    password: PASSWORD,
    say: () => {},
    ...over,
  });
const sent = (asked: Any[]) => asked.find((a) => a.what === "PUT /workers/scripts/openbaya").body;

describe("The installer", () => {
  it("makes the database, sends every file, then starts it with reminders on", async () => {
    const { asked, cf } = account();
    expect(await run(cf)).toEqual({ address: HUB, kept: false });
    expect(asked.map((a) => a.what)).toEqual([
      "GET /d1/database?name=openbaya-data",
      "POST /d1/database",
      "POST /workers/scripts/openbaya/assets-upload-session",
      "POST /workers/assets/upload?base64=true",
      "POST /workers/assets/upload?base64=true",
      "PUT /workers/scripts/openbaya",
      "PUT /workers/scripts/openbaya/schedules",
      "POST /workers/scripts/openbaya/subdomain",
      "GET /workers/subdomain",
    ]);
    // Files go with the session's own pass, each under its hash and with its type.
    expect(asked[3].auth).toBe("session");
    const { byHash } = await manifestOf(zip());
    const got = [asked[3], asked[4]].flatMap((a) => [...a.body.entries()]) as [string, File][];
    expect(got.map(([hash]) => byHash.get(hash)).sort()).toEqual([
      "app.js",
      "icon.png",
      "index.html",
    ]);
    const png = got.find(([hash]) => byHash.get(hash) === "icon.png")![1];
    expect([png.type, await png.text()]).toEqual(["image/png", "AP+A"]);
    const form = sent(asked);
    expect(await (form.get("worker.js") as File).text()).toBe("export default {}");
    const meta = JSON.parse(form.get("metadata"));
    expect(meta.bindings).toEqual([
      { type: "d1", name: "DB", id: "db-1" },
      { type: "assets", name: "ASSETS" },
      { type: "plain_text", name: "OPENBAYA_PACKAGE", text: "1" },
      { type: "secret_text", name: "SETUP_KEY", text: PASSWORD },
    ]);
    expect(meta.assets).toEqual({ jwt: "complete", config: { _headers: "/*\n  X-Test: 1\n" } });
    expect(asked[6].body).toEqual([{ cron: "* * * * *" }, { cron: "*/15 * * * *" }]);
  });
  it("an update keeps the database and the setup password", async () => {
    const { asked, cf } = account();
    await run(cf, { password: undefined, database: "old-db" });
    expect(asked.some((a) => a.what.includes("d1"))).toBe(false);
    const meta = JSON.parse(sent(asked).get("metadata"));
    expect(meta.keep_bindings).toEqual(["secret_text"]);
    expect(meta.bindings[0].id).toBe("old-db");
    expect(JSON.stringify(meta)).not.toContain("SETUP_KEY");
  });
  it("carries on after an install that stopped half way", async () => {
    const { asked, cf } = account({
      "GET /d1/database?name=openbaya-data": [
        { name: "openbaya-data-2", uuid: "no" },
        { name: "openbaya-data", uuid: "first" },
      ],
      "POST /workers/scripts/openbaya/assets-upload-session": { jwt: "all there", buckets: [] },
    });
    expect((await run(cf)).kept).toBe(true);
    expect(asked.some((a) => a.what === "POST /d1/database")).toBe(false);
    const meta = JSON.parse(sent(asked).get("metadata"));
    expect([meta.bindings[0].id, meta.assets.jwt]).toEqual(["first", "all there"]);
  });
  it("starts nothing if the files didn't all arrive", async () => {
    const { asked, cf } = account({ "POST /workers/assets/upload?base64=true": {} });
    await expect(run(cf)).rejects.toThrow("didn't confirm the files");
    expect(asked.some((a) => a.what.startsWith("PUT"))).toBe(false);
  });
  it("only ever updates an OpenBaya it installed", async () => {
    const at = (bindings: object[] | null) =>
      look(
        account({
          "GET /workers/scripts": bindings ? [{ id: "openbaya" }] : [{ id: "other" }],
          "GET /workers/scripts/openbaya/settings": { bindings },
        }).cf,
        "acc",
        "openbaya",
      );
    const db = { type: "d1", name: "DB", id: "db-1" };
    expect(await at(null)).toEqual({ state: "new" });
    expect(await at([])).toEqual({ state: "taken" });
    expect(await at([db])).toEqual({ state: "taken" }); // set up from a computer
    expect(await at([db, { type: "plain_text", name: "OPENBAYA_PACKAGE" }])).toEqual({
      state: "ours",
      database: "db-1",
    });
  });
  it("tries again when Cloudflare is busy, and passes on what it says when it refuses", async () => {
    const answers = [
      () => Promise.reject(new Error("offline")),
      () => new Response("busy", { status: 503 }),
      () => Response.json({ success: true, result: [1] }),
      () =>
        Response.json(
          { success: false, errors: [{ message: "Invalid token", code: 9109 }] },
          { status: 403 },
        ),
    ];
    const asked: Any[] = [];
    const cf = cloudflare(
      "code",
      async (url: string, init: Any) => (asked.push([url, init]), answers.shift()!()),
      async () => {},
    );
    expect(await cf("GET", "/accounts")).toEqual([1]);
    expect(asked).toHaveLength(3);
    expect(asked[0][0]).toBe("/cf/accounts");
    expect(asked[0][1].headers).toEqual({ authorization: "Bearer code", "x-openbaya": "1" });
    await expect(cf("GET", "/accounts")).rejects.toThrow("Cloudflare said: Invalid token");
  });
  it("asks for the permissions it needs, and suggests a strong password", async () => {
    const link = decodeURIComponent(TOKEN_LINK);
    for (const k of ["workers_scripts", "d1"])
      expect(link).toContain(`{"key":"${k}","type":"edit"}`);
    for (let i = 0; i < 50; i++)
      expect(newPassword()).toMatch(/^([a-hjkmnp-z2-9]{5}-){3}[a-hjkmnp-z2-9]{5}$/);
    expect(newPassword()).not.toBe(newPassword());
    expect(typeOf("fonts/a.WOFF2")).toBe("font/woff2");
  });
});

describe("The code people paste", () => {
  const ask = (path: string, init: Any = {}) =>
    paste.fetch(new Request(`https://i.dev${path}`, init)) as Promise<Response>;
  it("shows its page with only its own script allowed", async () => {
    const res = await ask("/");
    const nonce = /nonce="([^"]+)"/.exec(await res.text())![1];
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain(`script-src 'nonce-${nonce}' blob:;`);
    expect(csp).toContain("connect-src 'self'");
    expect((await ask("/other")).status).toBe(404);
  });
  it("passes on only this page's requests, and only to Cloudflare", async () => {
    const asked: Any[] = [];
    vi.stubGlobal(
      "fetch",
      async (url: string, init: Any) => (asked.push([url, init]), new Response("ok")),
    );
    expect((await ask("/cf/accounts", { headers: { authorization: "Bearer x" } })).status).toBe(
      403,
    );
    expect(asked).toHaveLength(0);
    const headers = { authorization: "Bearer x", "x-openbaya": "1", cookie: "a=b" };
    await ask("/cf/accounts?page=2", { headers });
    expect(asked[0][0]).toBe("https://api.cloudflare.com/client/v4/accounts?page=2");
    expect(asked[0][1].headers).toEqual({ authorization: "Bearer x" });
  });
});
