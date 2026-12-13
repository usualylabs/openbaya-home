import { env } from "cloudflare:test";
import { handle } from "../src/app";
import type { Env } from "../src/env";

export const SETUP_KEY = "test-setup-key-0123456789";
export const CONFIG_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"; // 32 bytes, tests only

export const testEnv = { ...env, SETUP_KEY, CONFIG_KEY };

export async function call(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; env?: Env } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await handle(
    new Request(`https://hub.test${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    opts.env ?? testEnv,
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

export interface Home {
  token: string;
  me: string;
  kid: string;
  household: { id: string; timezone: string };
}

export async function setUpHome(): Promise<Home> {
  const res = await call("POST", "/api/v0/setup", {
    body: {
      setup_key: SETUP_KEY,
      name: "Test home",
      people: [{ display_name: "Alex" }, { display_name: "Kid", role: "child" }],
      me: 0,
      device: { kind: "phone", platform: "android", name: "Test phone" },
    },
  });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return {
    token: res.body.token,
    me: res.body.household.people[0].id,
    kid: res.body.household.people[1].id,
    household: res.body.household,
  };
}
