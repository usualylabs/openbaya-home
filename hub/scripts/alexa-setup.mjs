// npm run setup:alexa: makes your family's own private Alexa skill ("family board").
// Needs: the Alexa link from the app (Family → + Add Alexa), and a free Amazon developer
// account signed in with the same Amazon account as your Echos.
//   1. signs in to Amazon with the ASK CLI (a browser opens; answer No to linking AWS)
//   2. creates the skill: English (UK), your hub as its endpoint, notifications allowed
//   3. uploads the voice model and builds it
//   4. turns on testing, so your Echos can use it
//   5. stores the skill id and notification keys on your hub
// The skill stays private: only Echos on your Amazon account can use it.
import { execSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const HUB = join(dirname(fileURLToPath(import.meta.url)), "..");
const MODEL = join(HUB, "..", "alexa", "interactionModels", "custom", "en-GB.json");
const isWin = process.platform === "win32";
const fail = (t) => {
  console.error(`\n\x1b[31m✗ ${t}\x1b[0m`);
  process.exit(1);
};
// On Windows the command goes through its shell, so anything with a space needs quotes.
const quoted = (args) => args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
const ask = (args, inherit = false) => {
  const options = {
    encoding: "utf8",
    shell: isWin,
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  };
  const all = ["-y", "ask-cli", ...args];
  const r = isWin ? spawnSync(`npx ${quoted(all)}`, options) : spawnSync("npx", all, options);
  return { code: r.status, out: `${r.stdout ?? ""}`, err: `${r.stderr ?? ""}` };
};
const json = (r) => {
  try {
    return JSON.parse(r.out.slice(r.out.indexOf("{")));
  } catch {
    return null;
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const rl = createInterface({ input: process.stdin, output: process.stdout });
console.log(
  "Your family's own Alexa skill. In the app: Family → + Add Alexa, and copy the link it shows.",
);
const link = (await rl.question("Paste the Alexa link: ")).trim();
rl.close();
if (!/^https:\/\/[^/]+\/alexa\/[A-Za-z0-9_-]{20,}$/.test(link))
  fail("That doesn't look like the link from Family → + Add Alexa (https://…/alexa/…).");

console.log("\n1. Amazon sign-in");
if (ask(["smapi", "list-skills-for-vendor"]).code !== 0) {
  console.log("   A browser will open. Sign in with the Amazon account your Echos use.");
  console.log("   When asked to link an AWS account, answer No.");
  ask(["configure"], true);
}

console.log("2. Creating the skill");
const manifest = {
  manifest: {
    manifestVersion: "1.0",
    publishingInformation: {
      locales: {
        "en-GB": {
          name: "Family board",
          summary: "Your family's OpenBaya hub",
          description: "Private skill for one family's own OpenBaya hub.",
          examplePhrases: [
            "Alexa, open family board",
            "Alexa, ask family board what's on today",
            "Alexa, tell family board add milk to the shopping",
          ],
          keywords: [],
        },
      },
      isAvailableWorldwide: false,
      distributionCountries: ["GB"],
      testingInstructions: "Private skill.",
      category: "ORGANIZERS_AND_ASSISTANTS",
    },
    apis: { custom: { endpoint: { uri: link, sslCertificateType: "Wildcard" } } },
    permissions: [{ name: "alexa::devices:all:notifications:write" }],
    events: {
      publications: [{ eventName: "AMAZON.MessageAlert.Activated" }],
      endpoint: { uri: link, sslCertificateType: "Wildcard" },
    },
  },
};
const dir = mkdtempSync(join(tmpdir(), "openbaya-alexa-"));
writeFileSync(join(dir, "skill.json"), JSON.stringify(manifest));
const made = json(
  ask(["smapi", "create-skill-for-vendor", "--manifest", `file:${join(dir, "skill.json")}`]),
);
const skillId = made?.skillId;
if (!skillId) fail("Amazon didn't create the skill. Try again, or follow alexa/README.md by hand.");
for (let i = 0; i < 20; i++) {
  const s = json(ask(["smapi", "get-skill-status", "-s", skillId, "--resource", "manifest"]));
  const st = s?.manifest?.lastUpdateRequest?.status;
  if (st === "SUCCEEDED") break;
  if (st === "FAILED")
    fail(`The skill was refused: ${JSON.stringify(s.manifest.lastUpdateRequest.errors)}`);
  await wait(3000);
}
console.log(`   ✓ ${skillId}`);

console.log("3. Voice model (a minute)");
writeFileSync(join(dir, "model.json"), readFileSync(MODEL));
ask([
  "smapi",
  "set-interaction-model",
  "-s",
  skillId,
  "-l",
  "en-GB",
  "--interaction-model",
  `file:${join(dir, "model.json")}`,
]);
for (let i = 0; i < 40; i++) {
  const s = json(
    ask(["smapi", "get-skill-status", "-s", skillId, "--resource", "interactionModel"]),
  );
  const st = s?.interactionModel?.["en-GB"]?.lastUpdateRequest?.status;
  if (st === "SUCCEEDED") break;
  if (st === "FAILED")
    fail(
      "The voice model didn't build. Paste alexa/interactionModels/custom/en-GB.json in the console by hand.",
    );
  await wait(5000);
}
console.log("   ✓ Built");

console.log("4. Testing on");
ask(["smapi", "set-skill-enablement", "-s", skillId, "-g", "development"]);

console.log("5. Keys on your hub");
const creds = json(ask(["smapi", "get-skill-credentials", "-s", skillId]));
const id = creds?.skillMessagingCredentials?.clientId;
const secret = creds?.skillMessagingCredentials?.clientSecret;
const secrets = {
  ALEXA_SKILL_ID: skillId,
  ...(id && secret ? { ALEXA_CLIENT_ID: id, ALEXA_CLIENT_SECRET: secret } : {}),
};
const file = join(dir, "secrets.json");
writeFileSync(file, JSON.stringify(secrets));
execSync(`npx wrangler secret bulk "${file}"`, { cwd: HUB, stdio: "ignore", shell: true });
writeFileSync(file, "{}");

console.log(`
\x1b[1mDone.\x1b[0m Last steps, in the Alexa app on your phone:
  1. More → Skills & Games → Your Skills → Dev → Family board → Enable to use.
  2. Allow notifications when asked (Settings → Manage permissions → Alexa Notifications).
  3. Every Echo: Settings → Language → English (UK).
Then say: "Alexa, ask family board what's on today".
For spoken announcements, set up Voice Monkey: see alexa/README.md.
`);
