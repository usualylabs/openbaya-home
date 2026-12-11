// Prints a new CONFIG_KEY (32 random bytes, base64url). Store with `wrangler secret put CONFIG_KEY`; never commit.
import { randomBytes } from "node:crypto";
console.log(randomBytes(32).toString("base64url"));
