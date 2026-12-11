// Prints a new VAPID key pair. Store with `wrangler secret put`; never commit.
import { webcrypto } from "node:crypto";
const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
  "verify",
]);
const raw = await webcrypto.subtle.exportKey("raw", pair.publicKey);
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
console.log("VAPID_PUBLIC_KEY ", Buffer.from(raw).toString("base64url"));
console.log("VAPID_PRIVATE_KEY", jwk.d);
