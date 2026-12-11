import { fromBase64Url, toBase64Url } from "./push";

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 256-bit random token, base64url. */
export function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Uniform 6-digit code. */
export function randomCode(): string {
  const limit = 4_294_000_000; // largest multiple of 1e6 below 2^32, avoids modulo bias
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0]!;
    if (n < limit) return String(n % 1_000_000).padStart(6, "0");
  }
}

/** Compares two strings without leaking where they differ. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

async function configKey(raw: string | undefined): Promise<CryptoKey> {
  if (!raw) throw new Error("CONFIG_KEY is not set");
  const bytes = fromBase64Url(raw);
  if (bytes.length !== 32) throw new Error("CONFIG_KEY must be 32 bytes, base64url");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** AES-256-GCM. Format: v1.<iv>.<ciphertext>, both base64url. */
export async function encryptJson(value: unknown, rawKey: string | undefined): Promise<string> {
  const key = await configKey(rawKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`;
}

export async function decryptJson<T>(sealed: string, rawKey: string | undefined): Promise<T> {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data) throw new Error("Unknown config format");
  const key = await configKey(rawKey);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(iv) },
    key,
    fromBase64Url(data),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}
