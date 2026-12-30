// What npm run setup does on a computer, done by the hub itself: its tables and its keys.
import type { Env } from "../env";
import { toBase64Url } from "../push";
import { decryptJson, encryptJson, randomToken } from "../secrets";

export type Migration = { name: string; queries: string[] };
export type Keys = {
  config: string;
  vapidPublic: string;
  vapidPrivate: string;
  subject: string;
};
export const MIN_PASSWORD = 12;
/** Database steps per request: a free Cloudflare account limits what one request may do. */
const STEPS = 40;

/** What the installer should have connected but isn't there. */
export function missing(env: Env): ("database" | "password" | "short")[] {
  const out: ("database" | "password" | "short")[] = [];
  if (!env.DB) out.push("database");
  if (!env.SETUP_KEY) out.push("password");
  else if (env.SETUP_KEY.trim().length < MIN_PASSWORD) out.push("short");
  return out;
}

/**
 * Makes the next few tables, in the same record of what's done as wrangler keeps. Returns how many
 * migrations are left. Each one goes in whole or not at all, and only once if two phones ask.
 */
export async function migrate(db: D1Database, all: Migration[]): Promise<number> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`,
    ),
    db.prepare("CREATE TABLE IF NOT EXISTS hub_setup (name TEXT PRIMARY KEY, value TEXT NOT NULL)"),
  ]);
  const done = async () => {
    const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
    return new Set(results.map((r) => r.name));
  };
  const have = await done();
  const left = all.filter((m) => !have.has(m.name));
  let steps = 0;
  while (left.length && (steps === 0 || steps + left[0]!.queries.length <= STEPS)) {
    const m = left[0]!;
    try {
      await db.batch([
        db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(m.name),
        ...m.queries.map((q) => db.prepare(q)),
      ]);
    } catch (err) {
      // Another phone's request did this one first.
      if (!(await done()).has(m.name)) throw err;
    }
    steps += m.queries.length + 1;
    left.shift();
  }
  return left.length;
}

/** The key the others are kept under: made from the setup password, so it's never in the database. */
async function sealingKey(password: string): Promise<string> {
  const raw = new TextEncoder().encode(password.trim());
  const key = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode("openbaya"),
      info: new TextEncoder().encode("hub keys v1"),
    },
    key,
    256,
  );
  return toBase64Url(new Uint8Array(bits));
}

async function newKeys(origin: string): Promise<Keys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const point = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return {
    config: randomToken(),
    vapidPublic: toBase64Url(new Uint8Array(point)),
    vapidPrivate: jwk.d!,
    subject: origin,
  };
}

/** The setup password isn't the one the keys were made with. */
export class PasswordChanged extends Error {}

/** The hub's own keys: made the first time, sealed with the setup password, then read back. */
export async function readKeys(env: Env, origin: string): Promise<Keys> {
  const seal = await sealingKey(env.SETUP_KEY!);
  const read = () =>
    env.DB.prepare("SELECT value FROM hub_setup WHERE name = 'keys'").first<string>("value");
  let value = await read();
  if (!value) {
    await env.DB.prepare("INSERT OR IGNORE INTO hub_setup (name, value) VALUES ('keys', ?)")
      .bind(await encryptJson(await newKeys(origin), seal))
      .run();
    value = await read();
  }
  try {
    return await decryptJson<Keys>(value!, seal);
  } catch {
    throw new PasswordChanged();
  }
}

export const withKeys = (env: Env, k: Keys): Env => ({
  ...env,
  HUB_VERSION: env.HUB_VERSION ?? "package",
  SETUP_KEY: env.SETUP_KEY!.trim(),
  CONFIG_KEY: env.CONFIG_KEY ?? k.config,
  VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY ?? k.vapidPublic,
  VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY ?? k.vapidPrivate,
  VAPID_SUBJECT: env.VAPID_SUBJECT ?? k.subject,
});
