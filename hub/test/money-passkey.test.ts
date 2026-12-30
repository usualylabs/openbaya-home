import { beforeAll, describe, expect, it } from "vitest";
import {
  b64urlDecode,
  b64urlEncode,
  cborDecode,
  verifyAssertion,
  verifyRegistration,
} from "../src/money/webauthn";

// The Face ID and fingerprint check by itself: a made-up phone signs, and each thing that could be
// wrong is made wrong one at a time. Every one must be refused.

const bytes = (...n: number[]) => new Uint8Array(n);
const utf = (s: string) => new TextEncoder().encode(s);
const sha = async (b: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
const join = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((p) => [...p]));
const site = { challenge: "abc123", origin: "https://hub.test", rpId: "hub.test" };

describe("the small CBOR reader", () => {
  it.each([
    ["a number in the first byte", bytes(0x17), 23],
    ["one byte", bytes(0x18, 0xff), 255],
    ["two bytes", bytes(0x19, 0x01, 0x00), 256],
    ["four bytes", bytes(0x1a, 0, 1, 0, 0), 65536],
    ["eight bytes", bytes(0x1b, 0, 0, 0, 1, 0, 0, 0, 0), 4294967296],
    ["a number below nought", bytes(0x26), -7],
    ["text", bytes(0x62, 0x68, 0x69), "hi"],
    ["a list", bytes(0x83, 0xf4, 0xf5, 0xf6), [false, true, null]],
    ["a map", bytes(0xa1, 0x61, 0x61, 0x01), new Map([["a", 1]])],
  ])("reads %s", (_what, given, value) => expect(cborDecode(given)).toEqual(value));
  it.each([
    ["nothing", bytes()],
    ["a list cut short", bytes(0x82, 0x01)],
    ["a length it doesn't know", bytes(0x1f)],
    ["a decimal", bytes(0xf9, 0, 0)],
    ["a tag", bytes(0xc0, 0x01)],
  ])("refuses %s", (_what, given) => expect(() => cborDecode(given)).toThrow(/cbor/));
  it("every byte survives being written as text and back", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    for (const n of [0, 1, 2, 3, 255, 256])
      expect(b64urlDecode(b64urlEncode(all.slice(0, n)))).toEqual(all.slice(0, n));
    expect(b64urlEncode(all)).not.toMatch(/[+/=]/);
  });
});

let key: CryptoKeyPair;
let jwk: JsonWebKey;
beforeAll(async () => {
  key = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: bytes(1, 0, 1),
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = (await crypto.subtle.exportKey("jwk", key.publicKey)) as JsonWebKey;
});

type Wrong = Partial<{
  type: string;
  challenge: string;
  origin: string;
  rpId: string;
  flags: number;
  count: number;
}>;
const auth = async (w: Wrong, flags: number) =>
  join(await sha(utf(w.rpId ?? site.rpId)), bytes(w.flags ?? flags, 0, 0, 0, w.count ?? 5));
const client = (type: string, w: Wrong) =>
  utf(
    JSON.stringify({
      type: w.type ?? type,
      challenge: w.challenge ?? site.challenge,
      origin: w.origin ?? site.origin,
    }),
  );
async function unlock(w: Wrong = {}, known = 4) {
  const c = client("webauthn.get", w);
  const a = await auth(w, 0x05);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, join(a, await sha(c)));
  const input = {
    clientDataJSON: b64urlEncode(c),
    authenticatorData: b64urlEncode(a),
    signature: b64urlEncode(new Uint8Array(sig)),
  };
  return {
    input,
    check: (i = input) => verifyAssertion(i, { jwk, alg: -257, signCount: known }, site),
  };
}
async function enrol(w: Wrong = {}, cose?: Uint8Array) {
  const n = b64urlDecode(jwk.n!);
  const e = b64urlDecode(jwk.e!);
  const rsa = join(
    bytes(0xa4, 0x01, 0x03, 0x03, 0x39, 0x01, 0x00, 0x20, 0x59, n.length >> 8, n.length & 255),
    n,
    bytes(0x21, 0x40 + e.length),
    e,
  );
  const a = join(await auth(w, 0x45), new Uint8Array(16), bytes(0, 2, 9, 9), cose ?? rsa);
  const att = join(
    bytes(0xa1, 0x68),
    utf("authData"),
    bytes(0x59, a.length >> 8, a.length & 255),
    a,
  );
  return verifyRegistration(
    {
      clientDataJSON: b64urlEncode(client("webauthn.create", w)),
      attestationObject: b64urlEncode(att),
    },
    site,
  );
}
const wrongs: [string, Wrong, RegExp][] = [
  ["another kind of request", { type: "webauthn.other" }, /wrong type/],
  ["an old challenge", { challenge: "used" }, /wrong challenge/],
  ["another website's page", { origin: "https://hub.example" }, /wrong origin/],
  ["a passkey for another site", { rpId: "hub.example" }, /wrong site/],
  ["a phone that didn't check who's there", { flags: 0x41 }, /not verified/],
  ["nobody touching it", { flags: 0x44 }, /not verified/],
];

describe("adding a passkey", () => {
  it("keeps the key of a phone that uses RSA (Windows Hello)", async () => {
    const got = await enrol();
    expect([got.id, got.alg, got.signCount]).toEqual([b64urlEncode(bytes(9, 9)), -257, 5]);
    expect(got.jwk).toMatchObject({ kty: "RSA", n: jwk.n, e: jwk.e });
  });
  it.each(wrongs)("refuses %s", async (_what, w, why) => {
    await expect(enrol(w)).rejects.toThrow(why);
  });
  it("refuses an answer with no key in it, or a kind it can't check", async () => {
    await expect(enrol({ flags: 0x05 })).rejects.toThrow(/no credential/);
    await expect(enrol({}, bytes(0xa2, 0x01, 0x01, 0x03, 0x27))).rejects.toThrow(/key type/);
  });
});

describe("unlocking with one", () => {
  it("lets the right one in and counts on", async () => {
    expect(await (await unlock()).check()).toBe(5);
  });
  it.each(wrongs)("refuses %s", async (_what, w, why) => {
    await expect((await unlock(w)).check()).rejects.toThrow(why);
  });
  it("refuses a signature for something else", async () => {
    const [a, b] = [await unlock(), await unlock({ count: 9 })];
    await expect(a.check({ ...a.input, signature: b.input.signature })).rejects.toThrow(
      /bad signature/,
    );
  });
  it("refuses a copied key, whose count goes back or stands still", async () => {
    await expect((await unlock({}, 5)).check()).rejects.toThrow(/backwards/);
    await expect((await unlock({}, 6)).check()).rejects.toThrow(/backwards/);
  });
  it("accepts a phone that never counts (iPhones send 0)", async () => {
    expect(await (await unlock({ count: 0 }, 0)).check()).toBe(0);
  });
});
