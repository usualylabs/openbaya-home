import { afterEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/app";
import type { Env } from "../src/env";
import {
  deriveKeys,
  encryptPayload,
  fromBase64Url,
  isPushEndpoint,
  toBase64Url,
  vapidJwt,
} from "../src/push";
import { setUpHome, testEnv } from "./helpers";

async function vapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { pair, publicKey: toBase64Url(new Uint8Array(raw)), privateKey: jwk.d! };
}

/** A fake browser subscription: an ECDH key pair and auth secret, like PushManager makes. */
async function browserKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, raw, auth, p256dh: toBase64Url(raw), authB64: toBase64Url(auth) };
}

/** Decrypts an aes128gcm push body the way a browser does (RFC 8291). */
async function decrypt(body: Uint8Array, ua: Awaited<ReturnType<typeof browserKeys>>) {
  const salt = body.slice(0, 16);
  const idLen = body[20]!;
  const asPublic = body.slice(21, 21 + idLen);
  const asKey = await crypto.subtle.importKey(
    "raw",
    asPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const secret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, ua.pair.privateKey, 256),
  );
  const { cek, nonce } = await deriveKeys(secret, ua.auth, ua.raw, asPublic, salt);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idLen)),
  );
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return new TextDecoder().decode(plain.slice(0, -1));
}

describe("push crypto", () => {
  it("only accepts known push services", () => {
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("http://web.push.apple.com/abc")).toBe(false);
    expect(isPushEndpoint("https://web.push.apple.com.evil.test/abc")).toBe(false);
    expect(isPushEndpoint("https://localhost/")).toBe(false);
  });

  it("signs a VAPID token that verifies", async () => {
    const v = await vapidKeys();
    const jwt = await vapidJwt("https://web.push.apple.com/abc", {
      publicKey: v.publicKey,
      privateKey: v.privateKey,
      subject: "https://example.com",
    });
    const [head, claims, sig] = jwt.split(".");
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      v.pair.publicKey,
      fromBase64Url(sig!),
      new TextEncoder().encode(`${head}.${claims}`),
    );
    expect(ok).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims!))).aud).toBe(
      "https://web.push.apple.com",
    );
  });

  it("encrypts a payload the browser can decrypt", async () => {
    const ua = await browserKeys();
    const message = JSON.stringify({ title: "Swimming", body: "17:30 today" });
    const body = await encryptPayload(
      { p256dh: ua.p256dh, auth: ua.authB64 },
      new TextEncoder().encode(message),
    );
    expect(new DataView(body.buffer).getUint32(16)).toBe(4096);
    expect(await decrypt(body, ua)).toBe(message);
  });
});

describe("push subscriptions API", () => {
  afterEach(() => vi.restoreAllMocks());

  async function withVapid() {
    const v = await vapidKeys();
    const env: Env = {
      ...testEnv,
      VAPID_PUBLIC_KEY: v.publicKey,
      VAPID_PRIVATE_KEY: v.privateKey,
      VAPID_SUBJECT: "https://hub.test",
    };
    return { env, publicKey: v.publicKey };
  }

  async function call(env: Env, token: string, method: string, path: string, body?: unknown) {
    const res = await handle(
      new Request(`https://hub.test/api/v0/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  const myDevice = async (env: Env, token: string) => {
    const hh = (await call(env, token, "GET", "household")).body;
    return hh.devices.find((d: { id: string }) => d.id === hh.me.device_id);
  };

  it("needs VAPID keys on the hub", async () => {
    const home = await setUpHome();
    // Strip keys a local hub/.dev.vars may provide, so this test doesn't depend on the machine.
    const env: Env = {
      ...testEnv,
      VAPID_PUBLIC_KEY: undefined,
      VAPID_PRIVATE_KEY: undefined,
      VAPID_SUBJECT: undefined,
    };
    const res = await call(env, home.token, "GET", "push/vapid-key");
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("push_not_configured");
  });

  it("subscribes, sends an encrypted test, and unsubscribes", async () => {
    const home = await setUpHome();
    const { env, publicKey } = await withVapid();
    expect((await call(env, home.token, "GET", "push/vapid-key")).body.key).toBe(publicKey);

    const ua = await browserKeys();
    const sub = {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      keys: { p256dh: ua.p256dh, auth: ua.authB64 },
    };
    expect((await call(env, home.token, "POST", "push/subscriptions", sub)).status).toBe(201);
    expect((await myDevice(env, home.token)).notifications).toBe(true);

    let sentBody: Uint8Array | null = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(String(input)).toBe(sub.endpoint);
      const headers = new Headers(init?.headers);
      expect(headers.get("content-encoding")).toBe("aes128gcm");
      expect(headers.get("authorization")).toMatch(/^vapid t=.+, k=/);
      sentBody = init?.body as Uint8Array;
      return new Response(null, { status: 201 });
    });
    const test = await call(env, home.token, "POST", "push/test");
    expect(test.status).toBe(200);
    expect(test.body).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await decrypt(sentBody!, ua)).title).toBe("OpenBaya");

    expect((await call(env, home.token, "DELETE", "push/subscriptions")).status).toBe(204);
    expect((await myDevice(env, home.token)).notifications).toBe(false);
    expect((await call(env, home.token, "POST", "push/test")).status).toBe(409);
  });

  it("keeps one subscription per device", async () => {
    const home = await setUpHome();
    const { env } = await withVapid();
    const ua = await browserKeys();
    const keys = { p256dh: ua.p256dh, auth: ua.authB64 };
    for (const id of ["one", "two"]) {
      const endpoint = `https://web.push.apple.com/${id}`;
      expect(
        (await call(env, home.token, "POST", "push/subscriptions", { endpoint, keys })).status,
      ).toBe(201);
    }
    const { results } = await env.DB.prepare("SELECT endpoint FROM push_subscription").all();
    expect(results).toEqual([{ endpoint: "https://web.push.apple.com/two" }]);
  });

  it("rejects unknown push services and malformed keys", async () => {
    const home = await setUpHome();
    const { env } = await withVapid();
    const ua = await browserKeys();
    const good = { p256dh: ua.p256dh, auth: ua.authB64 };
    const cases: [unknown, string][] = [
      [{ endpoint: "https://evil.test/x", keys: good }, "bad_endpoint"],
      [
        { endpoint: "https://fcm.googleapis.com/x", keys: { ...good, p256dh: "abc" } },
        "bad_p256dh",
      ],
      [{ endpoint: "https://fcm.googleapis.com/x", keys: { ...good, auth: 42 } }, "bad_auth"],
      [{ endpoint: "https://fcm.googleapis.com/x" }, "bad_p256dh"],
    ];
    for (const [body, code] of cases) {
      const res = await call(env, home.token, "POST", "push/subscriptions", body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(code);
    }
  });

  it("drops subscriptions the push service says are gone", async () => {
    const home = await setUpHome();
    const { env } = await withVapid();
    const ua = await browserKeys();
    const subRes = await call(env, home.token, "POST", "push/subscriptions", {
      endpoint: "https://web.push.apple.com/gone",
      keys: { p256dh: ua.p256dh, auth: ua.authB64 },
    });
    expect(subRes.status).toBe(201);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 410 }));
    const res = await call(env, home.token, "POST", "push/test");
    expect(res.body).toEqual({ sent: 0, failed: 0, removed: 1 });
    expect((await myDevice(env, home.token)).notifications).toBe(false);
  });

  it("needs a paired device", async () => {
    const { env } = await withVapid();
    const res = await handle(new Request("https://hub.test/api/v0/push/vapid-key"), env);
    expect(res.status).toBe(401);
  });
});
