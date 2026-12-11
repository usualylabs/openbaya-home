// Checks that a request really comes from Alexa (#84), as Amazon requires of skill
// endpoints that aren't on AWS Lambda:
// - the certificate URL is on Amazon's own S3 path,
// - the certificate is in date and issued for echo-api.amazon.com,
// - Signature-256 is a valid RSA SHA-256 signature of the exact body by that certificate,
// - the request's timestamp is within 150 seconds.

const MAX_SKEW_MS = 150_000;
const SAN = "echo-api.amazon.com";

export class AlexaVerifyError extends Error {}

/** Valid: https://s3.amazonaws.com(:443)/echo.api/... with no tricks in the path. */
export function isCertUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname.toLowerCase() === "s3.amazonaws.com" &&
    (url.port === "" || url.port === "443") &&
    // URL() resolves "..", so a normalised path must still start with /echo.api/.
    url.pathname.startsWith("/echo.api/")
  );
}

// ---- Minimal DER reader: just enough of X.509 to find the dates, the key and the names ----

interface Node {
  tag: number;
  start: number; // where the contents start
  end: number; // where the contents end
  header: number; // where the tag starts
}

function read(der: Uint8Array, at: number): Node {
  const tag = der[at]!;
  let len = der[at + 1]!;
  let start = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new AlexaVerifyError("bad certificate");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + der[start + i]!;
    start += n;
  }
  if (start + len > der.length) throw new AlexaVerifyError("bad certificate");
  return { tag, start, end: start + len, header: at };
}

function children(der: Uint8Array, node: Node): Node[] {
  const out: Node[] = [];
  for (let at = node.start; at < node.end;) {
    const child = read(der, at);
    out.push(child);
    at = child.end;
  }
  return out;
}

function asTime(der: Uint8Array, node: Node): number {
  const s = new TextDecoder().decode(der.subarray(node.start, node.end));
  // UTCTime YYMMDDHHMMSSZ or GeneralizedTime YYYYMMDDHHMMSSZ
  const full = node.tag === 0x17 ? (Number(s.slice(0, 2)) >= 50 ? "19" : "20") + s : s;
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(full);
  if (!m) throw new AlexaVerifyError("bad certificate date");
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
}

export interface CertInfo {
  notBefore: number;
  notAfter: number;
  spki: Uint8Array<ArrayBuffer>;
  dnsNames: string[];
}

export function parseCert(der: Uint8Array): CertInfo {
  const cert = read(der, 0);
  const tbs = children(der, cert)[0]!;
  const parts = children(der, tbs);
  // Optional [0] version first.
  const off = parts[0]!.tag === 0xa0 ? 1 : 0;
  const validity = children(der, parts[off + 3]!);
  const spkiNode = parts[off + 5]!;
  const dnsNames: string[] = [];
  const ext = parts.find((p) => p.tag === 0xa3);
  if (ext) {
    for (const e of children(der, children(der, ext)[0]!)) {
      const [oid, ...rest] = children(der, e);
      // 2.5.29.17 subjectAltName
      const isSan =
        oid!.end - oid!.start === 3 &&
        der[oid!.start] === 0x55 &&
        der[oid!.start + 1] === 0x1d &&
        der[oid!.start + 2] === 0x11;
      if (!isSan) continue;
      const value = rest[rest.length - 1]!; // OCTET STRING holding GeneralNames
      for (const name of children(der, read(der, value.start)))
        if (name.tag === 0x82)
          dnsNames.push(new TextDecoder().decode(der.subarray(name.start, name.end)));
    }
  }
  return {
    notBefore: asTime(der, validity[0]!),
    notAfter: asTime(der, validity[1]!),
    spki: der.slice(spkiNode.header, spkiNode.end),
    dnsNames,
  };
}

export function pemToDer(pem: string): Uint8Array[] {
  const out: Uint8Array[] = [];
  const re = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g;
  for (let m = re.exec(pem); m; m = re.exec(pem)) {
    const bin = atob(m[1]!.replace(/\s+/g, ""));
    out.push(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }
  return out;
}

// ---- Fetching the certificate (cached per isolate) ----

type CertFetcher = (url: string) => Promise<string>;
let fetchCert: CertFetcher = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new AlexaVerifyError("certificate unavailable");
  return res.text();
};
const cache = new Map<string, { info: CertInfo; key: CryptoKey }>();

/** Tests swap in a local certificate. */
export function setCertFetcher(f: CertFetcher): void {
  fetchCert = f;
  cache.clear();
}

async function keyFor(url: string, now: number): Promise<CryptoKey> {
  let hit = cache.get(url);
  if (!hit) {
    const [leaf] = pemToDer(await fetchCert(url));
    if (!leaf) throw new AlexaVerifyError("no certificate");
    const info = parseCert(leaf);
    const key = await crypto.subtle.importKey(
      "spki",
      info.spki,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    hit = { info, key };
    if (cache.size > 10) cache.clear();
    cache.set(url, hit);
  }
  if (now < hit.info.notBefore || now > hit.info.notAfter)
    throw new AlexaVerifyError("certificate out of date");
  if (!hit.info.dnsNames.includes(SAN)) throw new AlexaVerifyError("certificate not for Alexa");
  return hit.key;
}

/** Throws AlexaVerifyError unless the request is a genuine, fresh Alexa request. */
export async function verifyAlexa(
  headers: Headers,
  body: ArrayBuffer,
  timestamp: unknown,
  now = Date.now(),
): Promise<void> {
  const url = headers.get("SignatureCertChainUrl") ?? "";
  const sig = headers.get("Signature-256") ?? "";
  if (!isCertUrl(url) || !sig) throw new AlexaVerifyError("unsigned");
  const when = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(when) || Math.abs(now - when) > MAX_SKEW_MS)
    throw new AlexaVerifyError("stale request");
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    sigBytes = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0));
  } catch {
    throw new AlexaVerifyError("bad signature");
  }
  const key = await keyFor(url, now);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, body);
  if (!ok) throw new AlexaVerifyError("bad signature");
}
