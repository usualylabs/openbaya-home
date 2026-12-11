// Calendar sources and sync (issues #10, #13). ICS feeds and iCloud (CalDAV, #9); Google plugs in here later.
import { dedupeKey, today } from "./events";
import type { Env } from "./env";
import { assertPerson, type Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, optString, readJson, reqString } from "./http";
import { CaldavError, discoverCalendars, fetchCalendarIcs, isIcloudUrl } from "./caldav";
import { expandIcs } from "./ics";
import { decryptJson, encryptJson } from "./secrets";
import { addDays, startOfDay } from "./time";

const MAX_SOURCES = 20;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
/** Sync keeps this much history and looks this far ahead. */
export const PAST_DAYS = 7;
export const FUTURE_DAYS = 90;

interface SourceRow {
  id: string;
  household_id: string;
  person_id: string | null;
  kind: "google" | "caldav" | "ics";
  name: string;
  config_enc: string;
  is_write_target: number;
  last_synced_at: string | null;
  last_error: string | null;
}

interface IcsConfig {
  url: string;
}

/** iCloud: the Apple ID, an app-specific password and one calendar's address. */
interface CaldavConfig {
  user: string;
  pass: string;
  calendar_url: string;
}

function appleLogin(body: Record<string, unknown>) {
  const user = reqString(body, "apple_id", 200).trim();
  // App-specific passwords look like abcd-efgh-ijkl-mnop; spaces from copying are dropped.
  const pass = reqString(body, "password", 100).replace(/\s+/g, "");
  if (!/^\S+@\S+$/.test(user)) bad("bad_apple_id", "Use the email address of your Apple ID");
  return { user, pass };
}

/** POST /api/v0/sources/icloud/calendars {apple_id, password}: the calendars to choose from. */
export async function listIcloudCalendars(request: Request, ctx: Ctx): Promise<Response> {
  const auth = appleLogin(await readJson(request));
  try {
    return json(await discoverCalendars(auth));
  } catch (err) {
    if (err instanceof CaldavError)
      throw new HttpError(
        err.status === 401 || err.status === 403 ? 400 : 502,
        "icloud",
        err.message,
      );
    throw err;
  }
}

const PUBLIC_COLUMNS = "id, kind, name, person_id, is_write_target, last_synced_at, last_error";

/** https only (webcal:// is rewritten); no credentials or private hosts in the URL. */
export function normaliseFeedUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.replace(/^webcals?:\/\//i, "https://"));
  } catch {
    bad("bad_url");
  }
  if (url.protocol !== "https:") bad("bad_url", "Use an https:// or webcal:// link");
  if (url.username || url.password)
    bad("bad_url", "Links with a username or password aren't supported");
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^[\d.]+$/.test(host) ||
    host.includes(":")
  ) {
    bad("bad_url", "Use a public calendar link");
  }
  return url.toString();
}

export async function listSources(ctx: Ctx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${PUBLIC_COLUMNS} FROM calendar_source WHERE household_id = ? ORDER BY rowid`,
  )
    .bind(ctx.householdId)
    .all();
  return json(results);
}

/**
 * POST /api/v0/sources  {kind:"ics", name, url, person_id?}
 * or {kind:"caldav", name, apple_id, password, calendar_url, person_id?}. Syncs straight away.
 */
export async function createSource(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  if (body.kind !== "ics" && body.kind !== "caldav")
    bad("bad_kind", "Use an ICS link or an iCloud calendar");
  if (!ctx.env.CONFIG_KEY)
    throw new HttpError(503, "config_key_missing", "Set the CONFIG_KEY secret first");
  const kind = body.kind;
  const name = reqString(body, "name", 60);
  let config: IcsConfig | CaldavConfig;
  if (kind === "ics") config = { url: normaliseFeedUrl(reqString(body, "url", 2000)) };
  else {
    const calendarUrl = reqString(body, "calendar_url", 500);
    if (!isIcloudUrl(calendarUrl)) bad("bad_url", "That isn't an iCloud calendar address");
    config = { ...appleLogin(body), calendar_url: calendarUrl };
  }
  const personId = optString(body, "person_id", 64) ?? null;
  await assertPerson(ctx.env, ctx.householdId, personId ?? undefined);
  const count = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM calendar_source WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SOURCES) bad("too_many_sources");

  const id = newId();
  await ctx.env.DB.prepare(
    "INSERT INTO calendar_source (id, household_id, person_id, kind, name, config_enc) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, ctx.householdId, personId, kind, name, await encryptJson(config, ctx.env.CONFIG_KEY))
    .run();
  await syncSource(ctx.env, id, ctx.tz);
  return json(await publicSource(ctx, id), 201);
}

async function publicSource(ctx: Ctx, id: string) {
  const row = await ctx.env.DB.prepare(
    `SELECT ${PUBLIC_COLUMNS} FROM calendar_source WHERE id = ? AND household_id = ?`,
  )
    .bind(id, ctx.householdId)
    .first();
  if (!row) throw new HttpError(404, "not_found");
  return row;
}

export async function deleteSource(id: string, ctx: Ctx): Promise<Response> {
  await publicSource(ctx, id);
  // Events go too (ON DELETE CASCADE, but D1 needs foreign keys on, so be explicit).
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM event WHERE source_id = ?").bind(id),
    ctx.env.DB.prepare("DELETE FROM calendar_source WHERE id = ? AND household_id = ?").bind(
      id,
      ctx.householdId,
    ),
  ]);
  return new Response(null, { status: 204 });
}

export async function syncSourceNow(id: string, ctx: Ctx): Promise<Response> {
  await publicSource(ctx, id);
  await syncSource(ctx.env, id, ctx.tz);
  return json(await publicSource(ctx, id));
}

/** Fetches one source and replaces its events in the sync window. Never throws; errors go to last_error. */
export async function syncSource(
  env: Env,
  id: string,
  tz: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const source = await env.DB.prepare("SELECT * FROM calendar_source WHERE id = ?")
    .bind(id)
    .first<SourceRow>();
  if (!source) return false;
  try {
    const day = today({ tz } as Ctx);
    const window = {
      from: startOfDay(addDays(day, -PAST_DAYS), tz),
      to: startOfDay(addDays(day, FUTURE_DAYS), tz),
    };
    let text: string;
    if (source.kind === "ics") {
      const config = await decryptJson<IcsConfig>(source.config_enc, env.CONFIG_KEY);
      const res = await fetcher(config.url, {
        headers: { accept: "text/calendar, text/plain;q=0.5", "user-agent": "OpenBaya-hub" },
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Feed returned HTTP ${res.status}`);
      text = await readCapped(res, MAX_FEED_BYTES);
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("That link isn't an iCalendar feed");
    } else if (source.kind === "caldav") {
      const config = await decryptJson<CaldavConfig>(source.config_enc, env.CONFIG_KEY);
      text = await fetchCalendarIcs(config, config.calendar_url, window);
    } else throw new Error(`${source.kind} sync isn't built yet`);
    const occurrences = expandIcs(text, window, tz);
    const now = nowIso();
    const statements = [
      env.DB.prepare("DELETE FROM event WHERE source_id = ?").bind(id),
      // All rows in one statement: D1's free plan allows ~50 queries per invocation and 100 bound values per query.
      env.DB.prepare(
        `INSERT INTO event (id, household_id, source_id, external_id, owner_id, title, location, starts_at, ends_at, all_day, dedupe_key, updated_at)
         SELECT json_extract(value, '$.id'), ?1, ?2, json_extract(value, '$.external_id'), NULL,
                json_extract(value, '$.title'), json_extract(value, '$.location'), json_extract(value, '$.starts_at'),
                json_extract(value, '$.ends_at'), json_extract(value, '$.all_day'), json_extract(value, '$.dedupe_key'), ?3
           FROM json_each(?4)`,
      ).bind(
        source.household_id,
        id,
        now,
        JSON.stringify(
          occurrences.map((o) => ({
            ...o,
            id: newId(),
            all_day: o.all_day ? 1 : 0,
            dedupe_key: dedupeKey(o.title, o.starts_at),
          })),
        ),
      ),
      env.DB.prepare(
        "UPDATE calendar_source SET last_synced_at = ?, last_error = NULL WHERE id = ?",
      ).bind(now, id),
    ];
    await env.DB.batch(statements); // one transaction: the old events stay if anything fails
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("sync failed", id, message);
    await env.DB.prepare("UPDATE calendar_source SET last_error = ? WHERE id = ?")
      .bind(message.slice(0, 300), id)
      .run();
    return false;
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > max) throw new Error("Feed is larger than 2 MB");
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error("Feed is larger than 2 MB");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export const SYNC_CRON = "*/15 * * * *";

/** Cron: sync the 10 stalest sources (keeps each run under the free plan's query and fetch limits). */
export async function syncAll(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT s.id, h.timezone FROM calendar_source s JOIN household h ON h.id = s.household_id ORDER BY s.last_synced_at IS NOT NULL, s.last_synced_at LIMIT 10",
  ).all<{ id: string; timezone: string }>();
  for (const row of results) await syncSource(env, row.id, row.timezone);
}
