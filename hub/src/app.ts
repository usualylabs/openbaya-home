import { runMoneyReminders } from "./money/reminders";
import { handleAlexa } from "./alexa/skill";
import { handleApi } from "./api";
import { serveFile } from "./library";
import type { Env } from "./env";
import { json } from "./http";
import { purgeShares, receiveShare } from "./inbox";
import { topUpSeries } from "./series";
import { RULES_CRON, runRules } from "./rules";
import { runCritical } from "./critical";
import { replanAll } from "./routines";
import { SYNC_CRON, syncAll } from "./sources";

/** Sent with every answer from the hub, as well as the page headers in public/_headers. */
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

export async function handle(request: Request, env: Env): Promise<Response> {
  const res = await route(request, env);
  const out = new Response(res.body, res);
  // A Library file keeps its own, stricter policy and may show inside the app's own pages.
  const framed = out.headers.has("x-openbaya-frame");
  const own = out.headers.get("content-security-policy");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (framed && own) {
    out.headers.delete("x-openbaya-frame");
    out.headers.set("content-security-policy", own);
    // frame-ancestors (in its own policy) names the hub; X-Frame-Options can't, as a sandboxed
    // page has no origin to be "same" as, so browsers would refuse it in the app's frame.
    out.headers.delete("x-frame-options");
  }
  return out;
}

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (request.method === "GET" && pathname === "/health") {
    let db = "unbound";
    if (env.DB) {
      try {
        await env.DB.prepare("SELECT 1").first();
        db = "ok";
      } catch {
        db = "error";
      }
    }
    return json({ status: "ok", version: env.HUB_VERSION, db });
  }

  if (pathname.startsWith("/api/v0/")) return handleApi(request, env);

  // A Library file (picture, PDF page, video, sandboxed HTML page): the key in the address is the permission.
  const file = /^\/library\/file\/([A-Za-z0-9-]{1,64})\/([a-f0-9]{36})$/.exec(pathname);
  if (file && (request.method === "GET" || request.method === "HEAD"))
    return serveFile(request, env, file[1]!, file[2]!);

  // The Alexa skill (M8): the speaker token in the path links it to the household.
  const alexa = /^\/alexa\/([A-Za-z0-9_-]{20,200})$/.exec(pathname);
  if (alexa && request.method === "POST") return handleAlexa(request, env, alexa[1]!);

  // The iPhone Share menu, through an Apple Shortcut: the token only allows sending.
  const inbox = /^\/inbox\/([A-Za-z0-9_-]{20,200})$/.exec(pathname);
  if (inbox && request.method === "POST") return receiveShare(request, env, inbox[1]!);

  // Shares are caught by the service worker on the phone. If it isn't running yet,
  // drop the shared content (never store it here) and open the capture screen.
  if (request.method === "POST" && pathname === "/share")
    return new Response(null, { status: 303, headers: { location: "/?capture" } });

  return json({ error: "not_found" }, 404);
}

/** Runs one scheduled job; if it fails, it's logged and the others still run. */
async function job(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`${name} failed`, err instanceof Error ? err.message : err);
  }
}

export async function scheduled(cron: string, env: Env): Promise<void> {
  if (cron === RULES_CRON) {
    const start = Date.now();
    await job("rules", () => runRules(env));
    await job("critical alerts", () => runCritical(env, start));
  }
  if (cron === SYNC_CRON) {
    await job("calendar sync", () => syncAll(env));
    // After the sync: new events can move planned runs, and new weeks get planned.
    await job("routines", () => replanAll(env));
    await job("shares", () => purgeShares(env));
    await job("repeating events", () => topUpSeries(env));
    await job("money reminders", () => runMoneyReminders(env));
  }
}
