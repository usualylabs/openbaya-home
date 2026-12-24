// Passkeys for the Money lock, checked with the Web Crypto API only (no library).
// Registration reads the credential's public key from the authenticator data; unlocking checks
// the challenge, the origin, the site, that the person was verified, and the signature.

export function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A small CBOR reader: enough for attestation objects and COSE keys. */
export function cborDecode(bytes: Uint8Array): unknown {
  let pos = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return bytes[pos++]!;
    if (info === 25) {
      const v = view.getUint16(pos);
      pos += 2;
      return v;
    }
    if (info === 26) {
      const v = view.getUint32(pos);
      pos += 4;
      return v;
    }
    if (info === 27) {
      const v = Number(view.getBigUint64(pos));
      pos += 8;
      return v;
    }
    throw new Error("cbor: unsupported length");
  };
  const item = (): unknown => {
    if (pos >= bytes.length) throw new Error("cbor: truncated");
    const first = bytes[pos++]!;
    const major = first >> 5;
    const info = first & 31;
    switch (major) {
      case 0:
        return len(info);
      case 1:
        return -1 - len(info);
      case 2: {
        const n = len(info);
        const v = bytes.slice(pos, pos + n);
        pos += n;
        return v;
      }
      case 3: {
        const n = len(info);
        const v = new TextDecoder().decode(bytes.slice(pos, pos + n));
        pos += n;
        return v;
      }
      case 4: {
        const n = len(info);
        const arr: unknown[] = [];
        for (let i = 0; i < n; i++) arr.push(item());
        return arr;
      }
      case 5: {
        const n = len(info);
        const map = new Map<unknown, unknown>();
        for (let i = 0; i < n; i++) {
          const k = item();
          map.set(k, item());
        }
        return map;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new Error("cbor: unsupported simple value");
      default:
        throw new Error("cbor: unsupported type");
    }
  };
  return item();
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
}

function readClientData(json: Uint8Array): ClientData {
  const v = JSON.parse(new TextDecoder().decode(json)) as ClientData;
  if (
    typeof v?.type !== "string" ||
    typeof v.challenge !== "string" ||
    typeof v.origin !== "string"
  )
    throw new Error("bad client data");
  return v;
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

async function checkAuthData(auth: Uint8Array, rpId: string): Promise<number> {
  if (auth.length < 37) throw new Error("short authenticator data");
  if (!equalBytes(auth.slice(0, 32), await sha256(new TextEncoder().encode(rpId))))
    throw new Error("wrong site");
  const flags = auth[32]!;
  if (!(flags & FLAG_UP) || !(flags & FLAG_UV)) throw new Error("person not verified");
  return flags;
}

/** Turns a COSE public key into a JWK the Web Crypto API can import. */
function coseToJwk(cose: Map<unknown, unknown>): { jwk: JsonWebKey; alg: number } {
  const kty = cose.get(1);
  const alg = cose.get(3) as number;
  if (kty === 2 && alg === -7) {
    const x = cose.get(-2) as Uint8Array;
    const y = cose.get(-3) as Uint8Array;
    return { jwk: { kty: "EC", crv: "P-256", x: b64urlEncode(x), y: b64urlEncode(y) }, alg };
  }
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1) as Uint8Array;
    const e = cose.get(-2) as Uint8Array;
    return { jwk: { kty: "RSA", n: b64urlEncode(n), e: b64urlEncode(e) }, alg };
  }
  throw new Error("unsupported key type");
}

export interface NewPasskey {
  id: string;
  jwk: JsonWebKey;
  alg: number;
  signCount: number;
}

/** Checks a new passkey and returns its id and public key. */
export async function verifyRegistration(
  input: { clientDataJSON: string; attestationObject: string },
  expected: { challenge: string; origin: string; rpId: string },
): Promise<NewPasskey> {
  const client = readClientData(b64urlDecode(input.clientDataJSON));
  if (client.type !== "webauthn.create") throw new Error("wrong type");
  if (client.challenge !== expected.challenge) throw new Error("wrong challenge");
  if (client.origin !== expected.origin) throw new Error("wrong origin");
  const att = cborDecode(b64urlDecode(input.attestationObject)) as Map<string, unknown>;
  const auth = att.get("authData") as Uint8Array;
  if (!(auth instanceof Uint8Array)) throw new Error("no authenticator data");
  const flags = await checkAuthData(auth, expected.rpId);
  if (!(flags & FLAG_AT)) throw new Error("no credential");
  const view = new DataView(auth.buffer, auth.byteOffset, auth.byteLength);
  const signCount = view.getUint32(33);
  const idLen = view.getUint16(53);
  const credId = auth.slice(55, 55 + idLen);
  const cose = cborDecode(auth.slice(55 + idLen)) as Map<unknown, unknown>;
  const { jwk, alg } = coseToJwk(cose);
  await importKey(jwk, alg); // must be usable
  return { id: b64urlEncode(credId), jwk, alg, signCount };
}

async function importKey(jwk: JsonWebKey, alg: number): Promise<CryptoKey> {
  return alg === -7
    ? crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
    : crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
        "verify",
      ]);
}

/** An ECDSA signature arrives DER-encoded; Web Crypto wants r and s side by side. */
function derToRaw(der: Uint8Array): Uint8Array {
  let pos = 2;
  if (der[0] !== 0x30) throw new Error("bad signature");
  if (der[1]! & 0x80) pos = 2 + (der[1]! & 0x7f);
  const part = (): Uint8Array => {
    if (der[pos++] !== 0x02) throw new Error("bad signature");
    const n = der[pos++]!;
    let v = der.slice(pos, pos + n);
    pos += n;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = part();
  const s = part();
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

/** Checks an unlock. Returns the new signature counter. */
export async function verifyAssertion(
  input: { clientDataJSON: string; authenticatorData: string; signature: string },
  key: { jwk: JsonWebKey; alg: number; signCount: number },
  expected: { challenge: string; origin: string; rpId: string },
): Promise<number> {
  const clientBytes = b64urlDecode(input.clientDataJSON);
  const client = readClientData(clientBytes);
  if (client.type !== "webauthn.get") throw new Error("wrong type");
  if (client.challenge !== expected.challenge) throw new Error("wrong challenge");
  if (client.origin !== expected.origin) throw new Error("wrong origin");
  const auth = b64urlDecode(input.authenticatorData);
  await checkAuthData(auth, expected.rpId);
  const signed = new Uint8Array(auth.length + 32);
  signed.set(auth, 0);
  signed.set(await sha256(clientBytes), auth.length);
  let sig = b64urlDecode(input.signature);
  const pub = await importKey(key.jwk, key.alg);
  if (key.alg === -7) sig = derToRaw(sig);
  const ok = await crypto.subtle.verify(
    key.alg === -7 ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" },
    pub,
    sig as BufferSource,
    signed,
  );
  if (!ok) throw new Error("bad signature");
  const count = new DataView(auth.buffer, auth.byteOffset, auth.byteLength).getUint32(33);
  // A counter that goes backwards means a copied key; 0 means the device doesn't count.
  if (count !== 0 && count <= key.signCount) throw new Error("counter went backwards");
  return count;
}
