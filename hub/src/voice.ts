// Voice (M10): what the phones are told, the Echos hear too.
//  - Every notification is kept, so "Alexa, ask family board what did I miss" reads the ones
//    since anyone last asked.
//  - Alexa notifications (Proactive Events): the Echos light up yellow. Needs ALEXA_CLIENT_ID and
//    ALEXA_CLIENT_SECRET, and the skill's notification permission granted in the Alexa app.
//  - Voice Monkey: an Echo says it out loud, twice. Needs VOICEMONKEY_TOKEN and VOICEMONKEY_DEVICE.
//    At most household.voice_daily_limit a day (Family screen); the rest are still kept and
//    light up yellow.
//  - Do not disturb (household.quiet_from to quiet_to, or quiet_days by day): nothing goes to
//    Alexa, neither the announcement nor the yellow light, except critical alerts, which are
//    also not held back by the daily limit. Everything is still kept for "what did I miss".
import type { Env } from "./env";
import { newId } from "./http";
import { localDate, startOfDay } from "./time";
import type { Notice } from "./notify";

type Fetch = typeof fetch;
let doFetch: Fetch = (...a) => fetch(...a);
/** Tests swap the network out. */
export function setVoiceFetch(f: Fetch): void {
  doFetch = f;
}
let now = () => new Date();
/** Tests set the time of day (quiet hours, "today"). */
export function setVoiceClock(f: () => Date): void {
  now = f;
}

const DEFAULT_EVENTS_URL = "https://api.eu.amazonalexa.com/v1/proactiveEvents/stages/development";
const VOICEMONKEY_URL = "https://api-v3.voicemonkey.io/announce";

/** "🎂 Priya's birthday tomorrow" → "Priya's birthday tomorrow". */
export function spoken(n: Pick<Notice, "title" | "body">): string {
  const clean = (s: string) =>
    s
      .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  const title = clean(n.title);
  const body = n.body ? clean(n.body) : "";
  return body ? `${title}. ${body.replace(/ · /g, ", ")}` : title;
}

function localMinutes(now: Date, tz: string): number {
  const [h, m] = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: tz,
  })
    .format(now)
    .split(":")
    .map(Number);
  return h! * 60 + m!;
}

/** Inside the do-not-disturb time? It may run past midnight (21:00 to 07:00). */
export function isQuiet(from: string | null, to: string | null, minutesNow: number): boolean {
  if (!from || !to || from === to) return false;
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const a = mins(from);
  const b = mins(to);
  return a < b ? minutesNow >= a && minutesNow < b : minutesNow >= a || minutesNow < b;
}

export type QuietDays = { mode: "weekend" | "each"; days: ([string, string] | null)[] };

/** The household's quiet_days column, or null when it isn't set or can't be read. */
export function parseQuietDays(raw: string | null | undefined): QuietDays | null {
  if (!raw) return null;
  try {
    const q = JSON.parse(raw) as QuietDays;
    return Array.isArray(q?.days) && q.days.length === 7 ? q : null;
  } catch {
    return null;
  }
}

/**
 * Inside the do-not-disturb time by day? dow is 0 for Monday. A day's time that runs past
 * midnight (Fri 22:00 to 08:00) belongs to the day it starts, so it carries on into the next
 * morning.
 */
export function isQuietOn(days: QuietDays["days"], dow: number, minutesNow: number): boolean {
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const today = days[dow];
  if (today && today[0] !== today[1]) {
    const a = mins(today[0]);
    const b = mins(today[1]);
    if (a < b ? minutesNow >= a && minutesNow < b : minutesNow >= a) return true;
  }
  const before = days[(dow + 6) % 7];
  if (before && mins(before[0]) > mins(before[1]) && minutesNow < mins(before[1])) return true;
  return false;
}

/** Monday = 0, in the household's time zone. */
function localDow(at: Date, tz: string): number {
  const d = new Date(`${localDate(at, tz)}T12:00:00Z`);
  return (d.getUTCDay() + 6) % 7;
}

/** Quiet now for this household, by day when a schedule is set, else the one daily time. */
export function quietFor(
  hh: {
    timezone?: string | null;
    quiet_from: string | null;
    quiet_to: string | null;
    quiet_days?: string | null;
  } | null,
  at: Date,
): boolean {
  const tz = hh?.timezone ?? "Europe/London";
  const minutesNow = localMinutes(at, tz);
  const byDay = parseQuietDays(hh?.quiet_days);
  if (byDay) return isQuietOn(byDay.days, localDow(at, tz), minutesNow);
  return isQuiet(hh?.quiet_from ?? null, hh?.quiet_to ?? null, minutesNow);
}

async function quietNow(env: Env, householdId: string): Promise<boolean> {
  const hh = await env.DB.prepare(
    "SELECT timezone, quiet_from, quiet_to, quiet_days FROM household WHERE id = ?",
  )
    .bind(householdId)
    .first<{
      timezone: string;
      quiet_from: string | null;
      quiet_to: string | null;
      quiet_days: string | null;
    }>();
  return quietFor(hh, now());
}

/**
 * Called for every notification sent to a person. The same notice to several people is one
 * voice notice (same tag, or same words, within the hour).
 */
export async function voiceOut(
  env: Env,
  householdId: string,
  notice: Notice,
  { critical = false }: { critical?: boolean } = {},
): Promise<void> {
  const key = notice.tag || `${notice.title}|${notice.body ?? ""}`;
  const id = newId();
  const r = await env.DB.prepare(
    `INSERT INTO voice_notice (id, household_id, dedupe_key, title, body)
     SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (
       SELECT 1 FROM voice_notice WHERE household_id = ? AND dedupe_key = ?
          AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-60 minutes'))`,
  )
    .bind(id, householdId, key, notice.title, notice.body ?? null, householdId, key)
    .run();
  if (r.meta.changes !== 1) return;
  // Do not disturb: kept for "what did I miss", but nothing reaches the Echos unless critical.
  if (!critical && (await quietNow(env, householdId))) return;
  try {
    await lightUp(env, householdId);
  } catch (err) {
    console.error("alexa notification failed", err);
  }
  try {
    if (await announce(env, householdId, spoken(notice), critical))
      await env.DB.prepare("UPDATE voice_notice SET spoken = 1 WHERE id = ?").bind(id).run();
  } catch (err) {
    console.error("voice monkey failed", err);
  }
}

async function unheard(env: Env, householdId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT count(*) AS n FROM voice_notice v JOIN household h ON h.id = v.household_id
      WHERE v.household_id = ? AND (h.voice_seen_at IS NULL OR v.created_at > h.voice_seen_at)`,
  )
    .bind(householdId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Alexa notifications: the yellow light and chime. Amazon fixes the wording. */
export async function lightUp(env: Env, householdId: string): Promise<boolean> {
  if (!env.ALEXA_CLIENT_ID || !env.ALEXA_CLIENT_SECRET) return false;
  const tokenRes = await doFetch("https://api.amazon.com/auth/o2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: env.ALEXA_CLIENT_ID,
      client_secret: env.ALEXA_CLIENT_SECRET,
      scope: "alexa::proactive_events",
    }),
  });
  if (!tokenRes.ok) throw new Error(`alexa token ${tokenRes.status}`);
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const now = new Date();
  const count = Math.max(1, await unheard(env, householdId));
  // One notification per batch: until someone asks what they missed, each new alert updates
  // the same one ("3 new messages") instead of adding another.
  const seen = await env.DB.prepare("SELECT voice_seen_at FROM household WHERE id = ?")
    .bind(householdId)
    .first<{ voice_seen_at: string | null }>();
  const ref = `openbaya-${householdId}-${(seen?.voice_seen_at ?? "start").replace(/[^0-9A-Za-z]/g, "")}`;
  // To each Alexa account that has used the skill; everyone (Multicast) if none is known yet.
  const { results: users } = await env.DB.prepare(
    "SELECT user_id FROM alexa_user WHERE household_id = ?",
  )
    .bind(householdId)
    .all<{ user_id: string }>();
  const audiences = users.length
    ? users.map((u) => ({ type: "Unicast", payload: { user: u.user_id } }))
    : [{ type: "Multicast", payload: {} }];
  for (const audience of audiences) await sendAlert(env, access_token, now, count, ref, audience);
  return true;
}

async function sendAlert(
  env: Env,
  accessToken: string,
  now: Date,
  count: number,
  referenceId: string,
  relevantAudience: { type: string; payload: Record<string, string> },
): Promise<void> {
  const res = await doFetch(env.ALEXA_EVENTS_URL || DEFAULT_EVENTS_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      timestamp: now.toISOString(),
      referenceId,
      expiryTime: new Date(now.getTime() + 23 * 3600_000).toISOString(),
      event: {
        name: "AMAZON.MessageAlert.Activated",
        payload: {
          state: { status: "UNREAD", freshness: "NEW" },
          messageGroup: {
            creator: { name: "Family board" },
            count,
            urgency: "URGENT",
          },
        },
      },
      relevantAudience,
    }),
  });
  if (!res.ok) throw new Error(`alexa event ${res.status} ${await res.text()}`);
}

/**
 * Voice Monkey: an Echo says it, then says it again. Not in the do-not-disturb time, and up to
 * the day's limit, unless `always`: a critical alert, or Test the Echos (which speaks whenever
 * it's tapped, so a setup problem shows).
 */
export async function announce(
  env: Env,
  householdId: string,
  text: string,
  always = false,
): Promise<boolean> {
  if (!env.VOICEMONKEY_TOKEN || !env.VOICEMONKEY_DEVICE) return false;
  const hh = await env.DB.prepare(
    "SELECT timezone, voice_daily_limit, quiet_from, quiet_to, quiet_days FROM household WHERE id = ?",
  )
    .bind(householdId)
    .first<{
      timezone: string;
      voice_daily_limit: number;
      quiet_from: string | null;
      quiet_to: string | null;
      quiet_days: string | null;
    }>();
  const tz = hh?.timezone ?? "Europe/London";
  if (!always) {
    if (quietFor(hh, now())) return false;
    if ((await spokenToday(env, householdId, tz)) >= (hh?.voice_daily_limit ?? 6)) return false;
  }
  const res = await doFetch(VOICEMONKEY_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: env.VOICEMONKEY_TOKEN,
      device: env.VOICEMONKEY_DEVICE.split(",").map((d) => d.trim()),
      speech: `From family board: ${text}. Again: ${text}.`,
    }),
  });
  if (!res.ok) throw new Error(`voice monkey ${res.status} ${await res.text()}`);
  return true;
}

/** How many announcements the Echos have made today, household time. */
export async function spokenToday(env: Env, householdId: string, tz: string): Promise<number> {
  const from = startOfDay(localDate(now(), tz), tz).toISOString();
  const row = await env.DB.prepare(
    "SELECT count(*) AS n FROM voice_notice WHERE household_id = ? AND spoken = 1 AND created_at >= ?",
  )
    .bind(householdId, from)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** "What did I miss?": everything since anyone last asked, then marks it heard. */
export async function missed(env: Env, householdId: string): Promise<string> {
  const hh = await env.DB.prepare("SELECT voice_seen_at FROM household WHERE id = ?")
    .bind(householdId)
    .first<{ voice_seen_at: string | null }>();
  const since = hh?.voice_seen_at ?? new Date(Date.now() - 24 * 3600_000).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT title, body, created_at FROM voice_notice WHERE household_id = ? AND created_at > ?
      ORDER BY created_at LIMIT 20`,
  )
    .bind(householdId, since)
    .all<{ title: string; body: string | null; created_at: string }>();
  // Heard up to the last one read out: with more than 20 waiting, the rest come next time.
  const last = results.at(-1)?.created_at ?? null;
  await env.DB.prepare(
    "UPDATE household SET voice_seen_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id = ?",
  )
    .bind(last, householdId)
    .run();
  if (!results.length) return "Nothing new since you last asked.";
  const items = results.map((r) => spoken({ title: r.title, body: r.body ?? undefined }));
  const intro = items.length === 1 ? "One thing." : `${items.length} things.`;
  return `${intro} ${items.join(". Next: ")}.`;
}

/**
 * POST /api/v0/voice/test (Family screen): one test notice, and what happened to each part,
 * so a setup mistake shows straight away instead of in the logs.
 */
export async function testVoice(env: Env, householdId: string): Promise<Response> {
  const text = "Test from family board. The Echos are set up.";
  await env.DB.prepare(
    "INSERT INTO voice_notice (id, household_id, dedupe_key, title, body) VALUES (?, ?, ?, ?, NULL)",
  )
    .bind(newId(), householdId, `test|${Date.now()}`, text)
    .run();
  const result = async (f: () => Promise<boolean>, skipped: string) => {
    try {
      return (await f()) ? "ok" : skipped;
    } catch (err) {
      return `failed: ${(err as Error).message}`.slice(0, 300);
    }
  };
  const yellow =
    env.ALEXA_CLIENT_ID && env.ALEXA_CLIENT_SECRET
      ? await result(() => lightUp(env, householdId), "not sent")
      : "not set up";
  const voice =
    env.VOICEMONKEY_TOKEN && env.VOICEMONKEY_DEVICE
      ? await result(() => announce(env, householdId, text, true), "not spoken")
      : "not set up";
  const users = await env.DB.prepare(
    "SELECT count(*) AS n, COALESCE(sum(can_notify), 0) AS ok FROM alexa_user WHERE household_id = ?",
  )
    .bind(householdId)
    .first<{ n: number; ok: number }>();
  const permission = !users?.n
    ? "unknown: ask family board anything, then test again"
    : users.ok
      ? "granted"
      : "not granted: turn on Alexa Notifications for the skill, ask family board anything, then test again";
  return new Response(JSON.stringify({ yellow, voice, permission }), {
    headers: { "content-type": "application/json" },
  });
}
