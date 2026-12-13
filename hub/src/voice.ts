// Voice (M10): what the phones are told, the Echos hear too.
//  - Every notification is kept, so "Alexa, ask family board what did I miss" reads the ones
//    since anyone last asked.
//  - Alexa notifications (Proactive Events): the Echos light up yellow. Needs ALEXA_CLIENT_ID and
//    ALEXA_CLIENT_SECRET, and the skill's notification permission granted in the Alexa app.
//  - Voice Monkey: an Echo says it out loud, twice. Needs VOICEMONKEY_TOKEN and VOICEMONKEY_DEVICE.
//    Quiet from 9 pm to 7 am, and at most household.voice_daily_limit a day (Family screen);
//    the rest are still kept and light up yellow.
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

const QUIET_FROM = 21;
const QUIET_TO = 7;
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

function localHour(now: Date, tz: string): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(
      now,
    ),
  );
}

/**
 * Called for every notification sent to a person. The same notice to several people is one
 * voice notice (same tag, or same words, within the hour).
 */
export async function voiceOut(env: Env, householdId: string, notice: Notice): Promise<void> {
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
  try {
    await lightUp(env, householdId);
  } catch (err) {
    console.error("alexa notification failed", err);
  }
  try {
    if (await announce(env, householdId, spoken(notice)))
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
 * Voice Monkey: an Echo says it, then says it again. Quiet overnight, and up to the day's limit,
 * unless `always` (Test the Echos speaks whenever it's tapped, so a setup problem shows).
 */
export async function announce(
  env: Env,
  householdId: string,
  text: string,
  always = false,
): Promise<boolean> {
  if (!env.VOICEMONKEY_TOKEN || !env.VOICEMONKEY_DEVICE) return false;
  const hh = await env.DB.prepare("SELECT timezone, voice_daily_limit FROM household WHERE id = ?")
    .bind(householdId)
    .first<{ timezone: string; voice_daily_limit: number }>();
  const tz = hh?.timezone ?? "Europe/London";
  if (!always) {
    const hour = localHour(now(), tz);
    if (hour >= QUIET_FROM || hour < QUIET_TO) return false;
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
    `SELECT title, body FROM voice_notice WHERE household_id = ? AND created_at > ?
      ORDER BY created_at LIMIT 20`,
  )
    .bind(householdId, since)
    .all<{ title: string; body: string | null }>();
  await env.DB.prepare(
    "UPDATE household SET voice_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
  )
    .bind(householdId)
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
