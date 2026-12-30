// The hub as installed from openbaya.zip (package/installer.js), with no computer. It gets itself
// ready, then answers as the usual hub. Its files are served by Cloudflare before it's asked.
import { handle, scheduled } from "../app";
import type { Env } from "../env";
import { error } from "../http";
import { changedPage, failedPage, startPage, todoPage, workingPage } from "./page";
import { migrate, missing, PasswordChanged, readKeys, withKeys } from "./ready";
import type { Keys, Migration } from "./ready";

export function packaged(migrations: Migration[]) {
  // Kept while Cloudflare keeps this copy running, so ordinary requests skip the checks.
  let ready: { db: D1Database; password: string; keys: Keys } | null = null;

  /** The hub's keys once its tables are up to date, or how many steps are left. */
  async function getReady(env: Env, origin: string): Promise<Keys | number> {
    if (ready?.db !== env.DB || ready.password !== env.SETUP_KEY) {
      const left = await migrate(env.DB, migrations);
      if (left) return left;
      ready = { db: env.DB, password: env.SETUP_KEY!, keys: await readKeys(env, origin) };
    }
    return ready.keys;
  }

  return {
    async fetch(request: Request, raw: Env): Promise<Response> {
      const url = new URL(request.url);
      const page = url.pathname === "/start";
      const todo = missing(raw);
      if (todo.length)
        return page ? todoPage() : error(503, "not_ready", "Run the OpenBaya installer again");
      let keys: Keys | number;
      try {
        keys = await getReady(raw, `https://${url.host}`);
      } catch (err) {
        if (err instanceof PasswordChanged)
          return page ? changedPage() : error(503, "not_ready", "The setup password has changed");
        console.error("getting ready failed", err instanceof Error ? err.message : err);
        return page ? failedPage() : error(503, "not_ready", "The database didn't answer");
      }
      if (typeof keys === "number")
        return page ? workingPage(keys) : error(503, "getting_ready", "Getting ready, try again");
      if (page) {
        const home = await raw.DB.prepare("SELECT 1 FROM household LIMIT 1").first();
        return startPage(Boolean(home));
      }
      return handle(request, withKeys(raw, keys));
    },

    async scheduled(controller: { cron: string }, raw: Env, ctx: ExecutionContext): Promise<void> {
      if (missing(raw).length) return;
      // The first visit makes the keys, as only that knows the address: wait for it.
      const made = ready ?? (await setUpBefore(raw.DB));
      if (!made) return;
      const keys = await getReady(raw, "");
      if (typeof keys !== "number") ctx.waitUntil(scheduled(controller.cron, withKeys(raw, keys)));
    },
  };
}

async function setUpBefore(db: D1Database): Promise<boolean> {
  try {
    return Boolean(await db.prepare("SELECT 1 FROM hub_setup WHERE name = 'keys'").first());
  } catch {
    return false; // no tables yet
  }
}
