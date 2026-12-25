// npm run setup: puts OpenBaya in your own Cloudflare account, start to finish.
//   1. signs in to Cloudflare (a browser opens the first time)
//   2. makes the database and writes its id into wrangler.toml
//   3. creates the tables
//   4. puts the hub online
//   5. makes and stores the keys (setup key, calendar key, notification keys)
//   6. checks the hub answers, and prints what to do on your phone
// Safe to run again: it skips what's already done. Nothing here leaves your computer
// except to your own Cloudflare account.
import { execSync, spawnSync } from "node:child_process";
import { randomBytes, webcrypto } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HUB = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOML = join(HUB, "wrangler.toml");
const KEYS = join(HUB, "..", "openbaya-keys.txt");
const DB = "openbaya";
const isWin = process.platform === "win32";

const step = (n, text) => console.log(`\n\x1b[1m${n}. ${text}\x1b[0m`);
const ok = (text) => console.log(`   \x1b[32m✓\x1b[0m ${text}`);
const fail = (text) => {
  console.error(`\n\x1b[31m✗ ${text}\x1b[0m`);
  process.exit(1);
};

// On Windows the command goes through its shell, so anything with a space needs quotes.
const quoted = (args) => args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");

/** Runs wrangler and returns its output; inherit = let the person see and answer it. */
function wrangler(args, { inherit = false, input } = {}) {
  const options = {
    cwd: HUB,
    encoding: "utf8",
    input,
    shell: isWin,
    env: { ...process.env, CI: inherit ? process.env.CI : "1", WRANGLER_SEND_METRICS: "false" },
    stdio: inherit ? "inherit" : ["pipe", "pipe", "pipe"],
  };
  const r = isWin
    ? spawnSync(`npx ${quoted(["wrangler", ...args])}`, options)
    : spawnSync("npx", ["wrangler", ...args], options);
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

console.log("OpenBaya setup: your own family hub on your own free Cloudflare account.");
const [major] = process.versions.node.split(".").map(Number);
if (major < 20) fail(`Node.js 20 or newer is needed (you have ${process.versions.node}).`);
if (![HUB, join(HUB, "..")].some((d) => existsSync(join(d, "node_modules", "wrangler"))))
  fail("Run npm install first, in the openbaya folder, then npm run setup again.");

// 1. Cloudflare sign-in
step(1, "Cloudflare account");
let who = wrangler(["whoami"]);
if (!/associated with the email|You are logged in/i.test(who.out)) {
  console.log(
    "   A browser will open: sign in to Cloudflare (or make a free account) and allow access.",
  );
  wrangler(["login"], { inherit: true });
  who = wrangler(["whoami"]);
  if (!/associated with the email|You are logged in/i.test(who.out))
    fail("Not signed in to Cloudflare.");
}
ok("Signed in");

// 2. Database
step(2, "Database");
let toml = readFileSync(TOML, "utf8");
if (toml.includes("REPLACE_WITH_YOUR_DATABASE_ID")) {
  let id = null;
  const made = wrangler(["d1", "create", DB]);
  id =
    made.out.match(/database_id\s*=\s*"([0-9a-f-]{36})"/)?.[1] ??
    made.out.match(/"database_id":\s*"([0-9a-f-]{36})"/)?.[1];
  if (!id) {
    // Already there from an earlier run: look it up.
    const list = wrangler(["d1", "list", "--json"]);
    try {
      id = JSON.parse(list.out.slice(list.out.indexOf("["))).find((d) => d.name === DB)?.uuid;
    } catch {
      // fall through
    }
  }
  if (!id) fail(`Couldn't make the database:\n${made.out}`);
  toml = toml.replace(/database_id = "REPLACE_WITH_YOUR_DATABASE_ID".*/, `database_id = "${id}"`);
  writeFileSync(TOML, toml);
  ok(`Made database "${DB}" and saved its id in hub/wrangler.toml`);
} else ok("Already made");

// 3. Tables
step(3, "Tables");
const mig = wrangler(["d1", "migrations", "apply", DB, "--remote"]);
if (mig.code !== 0) fail(`Couldn't create the tables:\n${mig.out}`);
ok("Up to date");

// 4. Online
step(4, "Putting the hub online (a minute)");
try {
  execSync("npm run build:capture && npm run copy:vendor", {
    cwd: HUB,
    stdio: "pipe",
    shell: true,
  });
} catch (e) {
  fail(
    `Couldn't prepare the app's files. Run npm install again, then npm run setup.\n${e.stdout ?? ""}${e.stderr ?? ""}`,
  );
}
let dep = wrangler(["deploy"]);
if (dep.code !== 0 && /register a workers\.dev subdomain|workers\/onboarding/i.test(dep.out)) {
  // A brand-new Cloudflare account has no web address yet: let Cloudflare ask for one.
  console.log(
    "   Your Cloudflare account is new, so it needs a web address. Answer Yes, then type a short\n   name you like. It becomes part of your hub's address, so leave out your surname.",
  );
  wrangler(["deploy"], { inherit: true });
  dep = wrangler(["deploy"]);
}
if (dep.code !== 0 && /verif(y|ied).{0,40}email|email.{0,40}verif/i.test(dep.out))
  fail(
    "Cloudflare wants your email address confirmed first. Open the email it sent you, click the link, then run npm run setup again.",
  );
if (dep.code !== 0) fail(`Couldn't put the hub online:\n${dep.out}`);
const url = dep.out.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0];
if (!url)
  fail(
    "Deployed, but no workers.dev address was printed. In the Cloudflare dashboard, Workers → openbaya-hub → Settings → Domains, turn on workers.dev, then run setup again.",
  );
ok(url);

// 5. Keys
step(5, "Keys");
const existing = wrangler(["secret", "list"]).out;
const have = (name) => existing.includes(`"${name}"`);
const secrets = {};
let setupKey = null;
if (!have("SETUP_KEY")) {
  // Easy to type on a phone: four groups of five letters and digits.
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  setupKey = [...randomBytes(20)]
    .map((b) => abc[b % abc.length])
    .join("")
    .match(/.{5}/g)
    .join("-");
  secrets.SETUP_KEY = setupKey;
}
if (!have("CONFIG_KEY")) secrets.CONFIG_KEY = randomBytes(32).toString("base64url");
if (!have("VAPID_PRIVATE_KEY")) {
  const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  secrets.VAPID_PUBLIC_KEY = Buffer.from(
    await webcrypto.subtle.exportKey("raw", pair.publicKey),
  ).toString("base64url");
  secrets.VAPID_PRIVATE_KEY = (await webcrypto.subtle.exportKey("jwk", pair.privateKey)).d;
}
if (!have("VAPID_SUBJECT")) secrets.VAPID_SUBJECT = url;
if (Object.keys(secrets).length) {
  const file = join(HUB, ".setup-secrets.json");
  writeFileSync(file, JSON.stringify(secrets));
  const put = wrangler(["secret", "bulk", file]);
  unlinkSync(file);
  if (put.code !== 0) fail(`Couldn't store the keys:\n${put.out}`);
  if (secrets.CONFIG_KEY || setupKey) {
    const lines = [
      "OpenBaya keys. Keep this file somewhere safe (a password manager), then delete it.",
      `Hub: ${url}`,
      setupKey ? `SETUP_KEY (first phone only): ${setupKey}` : null,
      secrets.CONFIG_KEY
        ? `CONFIG_KEY (needed to restore calendar links from a backup): ${secrets.CONFIG_KEY}`
        : null,
    ].filter(Boolean);
    writeFileSync(KEYS, `${lines.join("\n")}\n`, { flag: "a" });
  }
  ok(`Stored ${Object.keys(secrets).length} keys in Cloudflare`);
} else ok("Already stored");

// 6. Check
step(6, "Checking");
let healthy = false;
for (let i = 0; i < 10 && !healthy; i++) {
  try {
    const res = await fetch(`${url}/health`);
    healthy = res.ok && (await res.json()).db === "ok";
  } catch {
    // not yet
  }
  if (!healthy) await new Promise((r) => setTimeout(r, 3000));
}
healthy
  ? ok("The hub answers and its database is ready")
  : console.log("   The hub hasn't answered yet; open the address below in a minute.");

console.log(`
\x1b[1mDone. Now on your phone:\x1b[0m
  1. Open ${url}
  2. Add it to the Home Screen (iPhone: Share → Add to Home Screen; Android: menu → Install app)
     and open it from there.
  3. Set up your family${setupKey ? ` with the setup key: \x1b[1m${setupKey}\x1b[0m` : " with your setup key"}
${existsSync(KEYS) ? `\n  Your keys are also in ${KEYS}. Move them somewhere safe and delete that file.\n` : ""}
  TV: open ${url}/tv on the TV's browser.   Alexa: npm run setup:alexa
  Updates later: npm run update
`);
