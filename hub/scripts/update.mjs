// npm run update: gets the newest OpenBaya and puts it online. Your data stays as it is.
//   1. git pull (stops if you have local changes, so nothing of yours is lost)
//   2. npm install
//   3. new tables and columns, if any (migrations only ever add)
//   4. deploy
// Then tap ↻ in the app (or 0 on the TV remote) to load the new version.
import { execSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HUB = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(HUB, "..");
const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: "inherit", shell: true });
/** The same, but a failure ends with what to do next instead of a stack trace. */
const attempt = (cmd, cwd) => {
  try {
    run(cmd, cwd);
  } catch {
    console.error(
      "\nThat step didn't work; the message is above. Your family's data is safe. Put it right, then finish with: npm run setup",
    );
    process.exit(1);
  }
};

const dirty = execSync("git status --porcelain --untracked-files=no", {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  // wrangler.toml holds your database id; npm rewrites package-lock.json by itself.
  .filter((l) => l.trim() && !/ (hub\/wrangler\.toml|package-lock\.json)$/.test(l));
if (dirty.length) {
  console.error(
    "You have changes to OpenBaya's files. Commit or stash them first:\n" + dirty.join("\n"),
  );
  process.exit(1);
}
console.log("1. Getting the newest version");
// Your wrangler.toml (your database id, and anything you changed) is put back after the pull.
const TOML = join(HUB, "wrangler.toml");
const mine = readFileSync(TOML, "utf8");
const shipped = () => execSync("git show HEAD:hub/wrangler.toml", { cwd: ROOT, encoding: "utf8" });
const before = shipped();
run("git checkout -- hub/wrangler.toml package-lock.json");
try {
  run("git pull --ff-only");
} catch {
  writeFileSync(TOML, mine);
  console.error("Couldn't get the newest version. Nothing was changed; check the message above.");
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "openbaya-update-"));
const files = { mine, before, after: shipped() };
for (const [name, text] of Object.entries(files))
  writeFileSync(join(dir, name), text.replace(/\r\n/g, "\n"));
const merged = spawnSync(
  "git",
  ["merge-file", "-p", join(dir, "mine"), join(dir, "before"), join(dir, "after")],
  { encoding: "utf8" },
);
if (merged.status === 0) writeFileSync(TOML, merged.stdout);
else {
  writeFileSync(TOML, mine);
  console.log(
    "   Kept your hub/wrangler.toml as it was: you and the new version changed the same line.",
  );
}
console.log("2. Installing");
attempt("npm install");
console.log("3. Database changes");
attempt("npx wrangler d1 migrations apply openbaya --remote", HUB);
console.log("4. Putting it online");
attempt("npm run deploy", HUB);
console.log("\nDone. In the app, tap ↻ (top right) to load the new version.");
