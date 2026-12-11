// npm run update: gets the newest OpenBaya and puts it online. Your data stays as it is.
//   1. git pull (stops if you have local changes, so nothing of yours is lost)
//   2. npm install
//   3. new tables and columns, if any (migrations only ever add)
//   4. deploy
// Then tap ↻ in the app (or 0 on the TV remote) to load the new version.
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HUB = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(HUB, "..");
const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: "inherit", shell: true });

const dirty = execSync("git status --porcelain --untracked-files=no", {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter((l) => l.trim() && !l.endsWith("hub/wrangler.toml"));
if (dirty.length) {
  console.error(
    "You have changes to OpenBaya's files. Commit or stash them first:\n" + dirty.join("\n"),
  );
  process.exit(1);
}
console.log("1. Getting the newest version");
// wrangler.toml holds your database id: keep it across the pull.
run("git stash push hub/wrangler.toml -m openbaya-update || true");
run("git pull --ff-only");
run("git stash pop || true");
console.log("2. Installing");
run("npm install");
console.log("3. Database changes");
run("npx wrangler d1 migrations apply openbaya --remote", HUB);
console.log("4. Putting it online");
run("npm run deploy", HUB);
console.log("\nDone. In the app, tap ↻ (top right) to load the new version.");
