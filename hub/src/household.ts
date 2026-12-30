// Household setup, people, devices and pairing (issue #19).
import type { Env } from "./env";
import { parseQuietDays } from "./voice";
import { bad, HttpError, json, newId, nowIso, oneOf, optString, readJson, reqString } from "./http";
import { randomCode, randomToken, safeEqual, sha256Hex } from "./secrets";
import { isTimeZone } from "./time";
import { readGap } from "./critical";
import { readPaySettings } from "./payments";

export interface Ctx {
  env: Env;
  householdId: string;
  deviceId: string;
  personId: string | null;
  tz: string;
  /** The primary device: the only one that can remove other devices. */
  primary?: boolean;
  /** A guest TV: it only shows what a phone sends to it, until expiresAt. */
  guest?: boolean;
  kind?: string;
  expiresAt?: string | null;
}

const KINDS = ["phone", "tv", "speaker"] as const;
const PLATFORMS = ["ios", "android", "webos", "alexa", "other"] as const;
const ROLES = ["adult", "child"] as const;
const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
const PALETTE = ["#ff6a2b", "#4f8cff", "#4fd1a5", "#c77dff", "#ffb347", "#ff5c8a"];

const PAIR_CODE_SECONDS = 30;
const PAIR_MAX_ATTEMPTS = 10;

/** Resolves the bearer token to a device, or null. */
export async function authenticate(request: Request, env: Env): Promise<Ctx | null> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header);
  if (!match) return null;
  const row = await env.DB.prepare(
    `SELECT d.id, d.household_id, d.person_id, d.last_seen_at, d.is_primary, d.kind, d.guest,
            d.expires_at, h.timezone
       FROM device d JOIN household h ON h.id = d.household_id
      WHERE d.token_hash = ?`,
  )
    .bind(await sha256Hex(match[1]!))
    .first<{
      id: string;
      household_id: string;
      person_id: string | null;
      last_seen_at: string | null;
      is_primary: number;
      kind: string;
      guest: number;
      expires_at: string | null;
      timezone: string;
    }>();
  if (!row) return null;
  if (row.expires_at && row.expires_at <= nowIso()) {
    // A guest TV's time is up: its key goes for good.
    await env.DB.prepare("DELETE FROM device WHERE id = ?")
      .bind(row.id)
      .run()
      .catch((err) => console.error("old guest TV not cleared", err));
    return null;
  }
  // Touch at most once a minute to keep writes low. It's only a note of when the device was last
  // here, so a database that can't save just now must not keep the family out.
  if (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > 60_000) {
    await env.DB.prepare("UPDATE device SET last_seen_at = ? WHERE id = ?")
      .bind(nowIso(), row.id)
      .run()
      .catch((err) => console.error("last seen not saved", err));
  }
  return {
    env,
    householdId: row.household_id,
    deviceId: row.id,
    personId: row.person_id,
    tz: row.timezone,
    primary: row.is_primary === 1,
    guest: row.guest === 1,
    kind: row.kind,
    expiresAt: row.expires_at,
  };
}

interface DeviceInput {
  kind: (typeof KINDS)[number];
  platform: (typeof PLATFORMS)[number];
  name: string;
  room?: string;
  person_id?: string;
  guest_until?: string;
}

function parseDevice(value: unknown): DeviceInput {
  if (!value || typeof value !== "object") bad("missing_device");
  const body = value as Record<string, unknown>;
  return {
    kind: oneOf(body.kind, KINDS, "kind"),
    platform: oneOf(body.platform, PLATFORMS, "platform"),
    name: reqString(body, "name", 60),
    room: optString(body, "room", 60),
    person_id: optString(body, "person_id", 64),
  };
}

async function assertPerson(
  env: Env,
  householdId: string,
  personId: string | undefined,
): Promise<void> {
  if (!personId) return;
  const row = await env.DB.prepare("SELECT 1 FROM person WHERE id = ? AND household_id = ?")
    .bind(personId, householdId)
    .first();
  if (!row) bad("bad_person_id", "No such person in this household");
}

async function insertDevice(
  env: Env,
  householdId: string,
  device: DeviceInput,
  primary = false,
  adultOk = false,
) {
  const token = randomToken();
  const id = newId();
  const lastSeen = nowIso();
  await env.DB.prepare(
    "INSERT INTO device (id, household_id, person_id, kind, platform, name, room, token_hash, last_seen_at, is_primary, guest, expires_at, adult_ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      householdId,
      device.person_id ?? null,
      device.kind,
      device.platform,
      device.name,
      device.room ?? null,
      await sha256Hex(token),
      lastSeen,
      primary ? 1 : 0,
      device.guest_until ? 1 : 0,
      device.guest_until ?? null,
      adultOk && device.kind === "phone" ? 1 : 0,
    )
    .run();
  return { token, device: { id, ...device, last_seen_at: lastSeen, is_primary: primary } };
}

/**
 * POST /api/v0/setup: creates the one household this hub serves, its people and the first device.
 * Needs the SETUP_KEY secret and only works while no household exists.
 */
export async function setup(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!env.SETUP_KEY) throw new HttpError(403, "setup_disabled", "Set the SETUP_KEY secret first");
  if (typeof body.setup_key !== "string" || !(await safeEqual(body.setup_key, env.SETUP_KEY))) {
    throw new HttpError(403, "bad_setup_key");
  }
  if (await env.DB.prepare("SELECT 1 FROM household LIMIT 1").first()) {
    throw new HttpError(409, "already_set_up", "Pair new devices with a code instead");
  }

  const name = reqString(body, "name", 60);
  const timezone = optString(body, "timezone", 64) ?? "Europe/London";
  if (!isTimeZone(timezone)) bad("bad_timezone");
  if (!Array.isArray(body.people) || body.people.length < 1 || body.people.length > 12)
    bad("bad_people", "1 to 12 people");
  const people = body.people.map((p, i) => parsePerson(p, i));
  const meIndex = body.me ?? 0;
  if (typeof meIndex !== "number" || !Number.isInteger(meIndex) || !people[meIndex])
    bad("bad_me", "Index into people");
  const device = parseDevice(body.device);

  const householdId = newId();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO household (id, name, timezone) VALUES (?, ?, ?)").bind(
      householdId,
      name,
      timezone,
    ),
    ...people.map((p) =>
      env.DB.prepare(
        "INSERT INTO person (id, household_id, display_name, colour, role) VALUES (?, ?, ?, ?, ?)",
      ).bind(p.id, householdId, p.display_name, p.colour, p.role),
    ),
  ]);
  // The device that sets up the household is its primary device.
  const paired = await insertDevice(
    env,
    householdId,
    { ...device, person_id: people[meIndex]!.id },
    true,
    true,
  );
  return json({ ...paired, household: await householdView(env, householdId) }, 201);
}

const RECOVER_MAX_FAILS = 5;
const RECOVER_LOCK_MINUTES = 60;

/**
 * POST /api/v0/recover {setup_key, device}: the primary phone was lost. With the setup key, this
 * phone joins and becomes the primary device; the old primary entry is removed. Five wrong keys
 * lock recovery for an hour.
 */
export async function recoverPrimary(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!env.SETUP_KEY) throw new HttpError(403, "setup_disabled", "Set the SETUP_KEY secret first");
  // Counted first, in one step, so keys tried all at once can't slip past the limit.
  const now = nowIso();
  const hh = await env.DB.prepare(
    `UPDATE household SET
        recover_fails = CASE WHEN recover_locked_until IS NULL THEN recover_fails + 1 ELSE 1 END,
        recover_locked_until = CASE WHEN recover_locked_until IS NULL AND recover_fails + 1 >= ?1 THEN ?2 END
      WHERE id = (SELECT id FROM household LIMIT 1)
        AND (recover_locked_until IS NULL OR recover_locked_until <= ?3)
      RETURNING id`,
  )
    .bind(
      RECOVER_MAX_FAILS,
      new Date(Date.now() + RECOVER_LOCK_MINUTES * 60_000).toISOString(),
      now,
    )
    .first<{ id: string }>();
  if (!hh) {
    if (await env.DB.prepare("SELECT 1 FROM household LIMIT 1").first())
      throw new HttpError(429, "too_many_requests", "Too many wrong keys. Try again in an hour.");
    throw new HttpError(409, "not_set_up", "Set up the family first");
  }
  if (typeof body.setup_key !== "string" || !(await safeEqual(body.setup_key, env.SETUP_KEY)))
    throw new HttpError(403, "bad_setup_key", "That isn't the setup key");
  // The right key: the count starts again, even if the phone's details turn out wrong below.
  await env.DB.prepare(
    "UPDATE household SET recover_fails = 0, recover_locked_until = NULL WHERE id = ?",
  )
    .bind(hh.id)
    .run();
  const device = parseDevice(body.device);
  if (device.kind !== "phone") bad("not_a_phone", "Only a phone can be the primary device");
  await assertPerson(env, hh.id, device.person_id);
  await env.DB.prepare("DELETE FROM device WHERE household_id = ? AND is_primary = 1")
    .bind(hh.id)
    .run();
  // The setup key is what made the first phone an adult's, so it does for its replacement too;
  // otherwise a family whose only adult phone was lost could never open Money again.
  const adult = (await personRole(env, hh.id, device.person_id)) !== "child";
  const paired = await insertDevice(env, hh.id, device, true, adult);
  return json({ ...paired, household: await householdView(env, hh.id) });
}

function parsePerson(value: unknown, index: number) {
  if (!value || typeof value !== "object") bad("bad_people");
  const body = value as Record<string, unknown>;
  const colour = optString(body, "colour", 7) ?? PALETTE[index % PALETTE.length]!;
  if (!COLOUR_RE.test(colour)) bad("bad_colour");
  return {
    id: newId(),
    display_name: reqString(body, "display_name", 40),
    colour,
    role: body.role === undefined ? "adult" : oneOf(body.role, ROLES, "role"),
  };
}

export async function householdView(env: Env, householdId: string) {
  const household = await env.DB.prepare(
    "SELECT id, name, timezone, clock, tv_theme, voice_daily_limit, alert_repeats, alert_gap, quiet_from, quiet_to, quiet_days, pay_times, pay_from, pay_to, pay_before, pay_snooze FROM household WHERE id = ?",
  )
    .bind(householdId)
    .first<{
      id: string;
      name: string;
      timezone: string;
      clock: string;
      tv_theme: string;
      voice_daily_limit: number;
      alert_repeats: number;
      alert_gap: number;
      quiet_from: string | null;
      quiet_to: string | null;
      quiet_days: string | null;
      pay_times: number;
      pay_from: string;
      pay_to: string;
      pay_before: number;
      pay_snooze: number;
    }>();
  const people = await env.DB.prepare(
    "SELECT id, display_name, colour, role FROM person WHERE household_id = ? ORDER BY rowid",
  )
    .bind(householdId)
    .all();
  // Guest TVs whose time is up go now, even if they were switched off and never asked again.
  await env.DB.prepare("DELETE FROM device WHERE household_id = ? AND expires_at <= ?")
    .bind(householdId, nowIso())
    .run()
    .catch((err) => console.error("old guest TVs not cleared", err));
  const devices = await env.DB.prepare(
    `SELECT id, kind, platform, name, room, person_id, last_seen_at, is_primary, critical_alerts, guest, expires_at,
            EXISTS (SELECT 1 FROM push_subscription s WHERE s.device_id = device.id) AS notifications
       FROM device WHERE household_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY rowid`,
  )
    .bind(householdId, nowIso())
    .all<Record<string, unknown> & { notifications: number }>();
  return {
    ...household,
    quiet_days: parseQuietDays(household?.quiet_days),
    people: people.results,
    devices: devices.results.map((d) => ({
      ...d,
      notifications: Boolean(d.notifications),
      is_primary: Boolean(d.is_primary),
      critical_alerts: Boolean(d.critical_alerts),
      guest: Boolean(d.guest),
    })),
  };
}

export async function getHousehold(ctx: Ctx): Promise<Response> {
  if (ctx.guest) {
    // A guest TV learns only how to show the time: no names, no people, no devices.
    const h = await ctx.env.DB.prepare(
      "SELECT timezone, clock, tv_theme FROM household WHERE id = ?",
    )
      .bind(ctx.householdId)
      .first();
    return json({ ...h, guest: true, expires_at: ctx.expiresAt, people: [], devices: [] });
  }
  return json({
    ...(await householdView(ctx.env, ctx.householdId)),
    me: { device_id: ctx.deviceId, person_id: ctx.personId },
  });
}

/** POST /api/v0/people */
export async function addPerson(request: Request, ctx: Ctx): Promise<Response> {
  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM person WHERE household_id = ?")
    .bind(ctx.householdId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 12) bad("too_many_people");
  const person = parsePerson(await readJson(request), count?.n ?? 0);
  await ctx.env.DB.prepare(
    "INSERT INTO person (id, household_id, display_name, colour, role) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(person.id, ctx.householdId, person.display_name, person.colour, person.role)
    .run();
  return json(person, 201);
}

/**
 * DELETE /api/v0/devices/{id}: unpair a device. Any device can remove itself; only the
 * primary device can remove others. If the primary device leaves, the oldest phone takes over.
 */
export async function removeDevice(id: string, ctx: Ctx): Promise<Response> {
  if (id !== ctx.deviceId && !ctx.primary)
    throw new HttpError(403, "not_primary", "Only the primary device can remove other devices");
  const row = await ctx.env.DB.prepare(
    "SELECT is_primary FROM device WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{ is_primary: number }>();
  if (!row) throw new HttpError(404, "not_found");
  const db = ctx.env.DB;
  await db.batch([
    db.prepare("DELETE FROM device WHERE id = ?").bind(id),
    ...(row.is_primary
      ? [
          db
            .prepare(
              `UPDATE device SET is_primary = 1 WHERE id = (
                 SELECT id FROM device WHERE household_id = ?
                  ORDER BY kind = 'phone' DESC, rowid LIMIT 1)`,
            )
            .bind(ctx.householdId),
        ]
      : []),
  ]);
  return new Response(null, { status: 204 });
}

/** POST /api/v0/devices/{id}/primary: the primary device hands the role to a phone. */
export async function makePrimary(id: string, ctx: Ctx): Promise<Response> {
  if (!ctx.primary)
    throw new HttpError(403, "not_primary", "Only the primary device can choose another");
  const row = await ctx.env.DB.prepare("SELECT kind FROM device WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .first<{ kind: string }>();
  if (!row) throw new HttpError(404, "not_found");
  if (row.kind !== "phone") bad("not_a_phone", "Only a phone can be the primary device");
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("UPDATE device SET is_primary = 0 WHERE household_id = ?").bind(
      ctx.householdId,
    ),
    ctx.env.DB.prepare("UPDATE device SET is_primary = 1 WHERE id = ?").bind(id),
  ]);
  return json(await householdView(ctx.env, ctx.householdId));
}

export const THEMES = [
  "forest",
  "ocean",
  "sunset",
  "blossom",
  "meadow",
  "midnight",
  "money",
  "emerald",
  "graphite",
  "editorial",
  "editorial-night",
] as const;

/** PATCH /api/v0/household {name?, clock?: "12h"|"24h"} */
export async function updateHousehold(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.name !== undefined) {
    sets.push("name = ?");
    values.push(reqString(body, "name", 60));
  }
  if (body.clock !== undefined) {
    sets.push("clock = ?");
    values.push(oneOf(body.clock, ["12h", "24h"] as const, "clock"));
  }
  if (body.tv_theme !== undefined) {
    sets.push("tv_theme = ?");
    values.push(oneOf(body.tv_theme, THEMES, "tv_theme"));
  }
  if (body.voice_daily_limit !== undefined) {
    const n = body.voice_daily_limit;
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 50)
      bad("bad_voice_daily_limit", "A whole number from 0 to 50");
    sets.push("voice_daily_limit = ?");
    values.push(n as number);
  }
  // Do not disturb for the Echos: both times, or both null for off.
  if (body.quiet_from !== undefined || body.quiet_to !== undefined) {
    const time = (v: unknown) =>
      typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
    const off = body.quiet_from === null && body.quiet_to === null;
    const from = time(body.quiet_from);
    const to = time(body.quiet_to);
    if (!off && (!from || !to || from === to))
      bad("bad_quiet_hours", "Two different times, like 21:00 and 07:00");
    sets.push("quiet_from = ?", "quiet_to = ?");
    values.push(off ? null : from!, off ? null : to!);
  }
  // Do not disturb by day: null for the same time every day, or { mode, days: 7 x [from, to] | null }.
  if (body.quiet_days !== undefined) {
    const q = body.quiet_days as { mode?: unknown; days?: unknown } | null;
    const time = (v: unknown) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
    if (q !== null) {
      const ok =
        typeof q === "object" &&
        (q.mode === "weekend" || q.mode === "each") &&
        Array.isArray(q.days) &&
        q.days.length === 7 &&
        q.days.every(
          (d) =>
            d === null ||
            (Array.isArray(d) && d.length === 2 && time(d[0]) && time(d[1]) && d[0] !== d[1]),
        );
      if (!ok)
        bad("bad_quiet_days", "Seven days, each off or two different times like 21:00 and 07:00");
    }
    sets.push("quiet_days = ?");
    values.push(q === null ? null : JSON.stringify({ mode: q.mode, days: q.days }));
  }
  if (body.alert_repeats !== undefined) {
    const n = body.alert_repeats;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 10)
      bad("bad_alert_repeats", "A whole number from 1 to 10");
    sets.push("alert_repeats = ?");
    values.push(n as number);
  }
  if (body.alert_gap !== undefined) {
    sets.push("alert_gap = ?");
    values.push(readGap(body.alert_gap));
  }
  if (Object.keys(body).some((k) => k.startsWith("pay_"))) {
    const now = await ctx.env.DB.prepare("SELECT pay_from, pay_to FROM household WHERE id = ?")
      .bind(ctx.householdId)
      .first<{ pay_from: string; pay_to: string }>();
    for (const [column, value] of readPaySettings(body, now!)) {
      sets.push(`${column} = ?`);
      values.push(value);
    }
  }
  if (sets.length)
    await ctx.env.DB.prepare(`UPDATE household SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...values, ctx.householdId)
      .run();
  return getHousehold(ctx);
}

/** PATCH /api/v0/people/{id} {display_name?, colour?, role?} */
export async function updatePerson(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const row = await ctx.env.DB.prepare(
    "SELECT id, display_name, colour, role FROM person WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{ id: string; display_name: string; colour: string; role: string }>();
  if (!row) throw new HttpError(404, "not_found");
  const next = {
    ...row,
    display_name:
      body.display_name === undefined ? row.display_name : reqString(body, "display_name", 40),
    colour: body.colour === undefined ? row.colour : reqString(body, "colour", 7),
    role: body.role === undefined ? row.role : oneOf(body.role, ROLES, "role"),
  };
  if (next.role !== row.role) {
    if (!(await isAdultDevice(ctx)))
      throw new HttpError(403, "adults_only", "Only an adult's phone can change who is an adult");
    if (next.role === "child") {
      const adults = await ctx.env.DB.prepare(
        "SELECT COUNT(*) AS n FROM person WHERE household_id = ? AND role = 'adult' AND id != ?",
      )
        .bind(ctx.householdId, id)
        .first<{ n: number }>();
      if (!adults?.n) bad("last_adult", "The family needs at least one adult");
    }
  }
  if (!COLOUR_RE.test(next.colour)) bad("bad_colour", "Use a colour like #ff6a2b");
  await ctx.env.DB.prepare("UPDATE person SET display_name = ?, colour = ?, role = ? WHERE id = ?")
    .bind(next.display_name, next.colour, next.role, id)
    .run();
  return json(next);
}

/** PATCH /api/v0/devices/{id}: rename, move room, or set whose device it is. */
export async function updateDevice(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const row = await ctx.env.DB.prepare(
    "SELECT id, kind, platform, name, room, person_id, last_seen_at, critical_alerts, guest, expires_at FROM device WHERE id = ? AND household_id = ? AND (expires_at IS NULL OR expires_at > ?)",
  )
    .bind(id, ctx.householdId, nowIso())
    .first<{
      id: string;
      name: string;
      room: string | null;
      person_id: string | null;
      critical_alerts: number;
      guest: number;
      expires_at: string | null;
    }>();
  if (!row) throw new HttpError(404, "not_found");
  const name = body.name === undefined ? row.name : reqString(body, "name", 60);
  const room = body.room === undefined ? row.room : (optString(body, "room", 60) ?? null);
  const personId =
    body.person_id === undefined ? row.person_id : (optString(body, "person_id", 64) ?? null);
  await assertPerson(ctx.env, ctx.householdId, personId ?? undefined);
  let adultOk: number | null = null;
  if (personId !== row.person_id && personId) {
    const role = await personRole(ctx.env, ctx.householdId, personId);
    if (role === "adult") {
      const self = id === ctx.deviceId;
      const mine = await ctx.env.DB.prepare("SELECT adult_ok FROM device WHERE id = ?")
        .bind(ctx.deviceId)
        .first<{ adult_ok: number }>();
      if (!(await isAdultDevice(ctx)) && !(self && mine?.adult_ok === 1))
        throw new HttpError(
          403,
          "adults_only",
          "Only an adult's phone can give a device to an adult",
        );
      adultOk = 1;
    } else adultOk = 0; // a child's device never becomes an adult's on its own
  }
  if (body.critical_alerts !== undefined && typeof body.critical_alerts !== "boolean")
    bad("bad_critical_alerts", "true or false");
  const critical =
    body.critical_alerts === undefined ? row.critical_alerts : body.critical_alerts ? 1 : 0;
  // A guest TV's end can move either way while it's still connected; after it, the key is dead.
  let expiresAt = row.expires_at;
  if (body.guest_until !== undefined) {
    if (!row.guest) bad("not_a_guest", "Only a guest TV has an end time");
    if (ctx.kind !== "phone")
      throw new HttpError(403, "phones_only", "Change this from a phone or laptop");
    expiresAt = parseGuestUntil(body.guest_until);
  }
  await ctx.env.DB.prepare(
    "UPDATE device SET name = ?, room = ?, person_id = ?, critical_alerts = ?, adult_ok = COALESCE(?, adult_ok), expires_at = ? WHERE id = ?",
  )
    .bind(name, room, personId, critical, adultOk, expiresAt, id)
    .run();
  // A device that changes hands starts again with Money: its unlocked sessions end.
  if (personId !== row.person_id)
    await ctx.env.DB.prepare("DELETE FROM money_session WHERE device_id = ?").bind(id).run();
  return json({
    ...row,
    name,
    room,
    person_id: personId,
    critical_alerts: Boolean(critical),
    guest: Boolean(row.guest),
    expires_at: expiresAt,
  });
}

/** POST /api/v0/pair/code: a paired device asks for a code to add another one. */
export async function createPairCode(ctx: Ctx): Promise<Response> {
  // Not a TV on the wall or a speaker's key: only a phone or laptop can let another device in.
  if (ctx.kind !== "phone")
    throw new HttpError(403, "phones_only", "Add devices from a phone or laptop");
  const code = randomCode();
  const expiresAt = new Date(Date.now() + PAIR_CODE_SECONDS * 1000).toISOString();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM pair_code WHERE expires_at < ?").bind(nowIso()),
    ctx.env.DB.prepare(
      "INSERT INTO pair_code (id, household_id, code_hash, expires_at, by_adult) VALUES (?, ?, ?, ?, ?)",
    ).bind(
      newId(),
      ctx.householdId,
      await sha256Hex(code),
      expiresAt,
      (await isAdultDevice(ctx)) ? 1 : 0,
    ),
  ]);
  return json({ code, expires_at: expiresAt, seconds: PAIR_CODE_SECONDS });
}

/** POST /api/v0/pair: a new device swaps a code for its own token. */
export async function pair(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  const code = body.code;
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) bad("bad_code");
  const device = parseDevice(body.device);
  const now = nowIso();

  // Every try is counted on every live code before it's compared, in one step, so 6 digits can't
  // be brute-forced, not even by sending many guesses at the same instant.
  const { results: live } = await env.DB.prepare(
    `UPDATE pair_code SET attempts = attempts + 1 WHERE expires_at > ? AND attempts < ?
      RETURNING id, household_id, by_adult, code_hash`,
  )
    .bind(now, PAIR_MAX_ATTEMPTS)
    .all<{ id: string; household_id: string; by_adult: number; code_hash: string }>();
  const hash = await sha256Hex(code);
  const row = live.find((c) => c.code_hash === hash);
  if (!row)
    throw new HttpError(400, "bad_code", "Code is wrong or expired. Type the one showing now.");
  await assertPerson(env, row.household_id, device.person_id);
  if (!row.by_adult && (await personRole(env, row.household_id, device.person_id)) === "adult")
    throw new HttpError(
      403,
      "adults_only",
      "Use a code from an adult's phone to add an adult's device",
    );
  // Single use: only the request that deletes the row gets the token.
  const used = await env.DB.prepare("DELETE FROM pair_code WHERE id = ?").bind(row.id).run();
  if (!used.meta.changes) throw new HttpError(400, "bad_code", "Code is wrong or expired");
  // Only a device paired by an adult, and not for a child, may later be given to an adult.
  const forChild = (await personRole(env, row.household_id, device.person_id)) === "child";
  return json(
    await insertDevice(env, row.household_id, device, false, row.by_adult === 1 && !forChild),
  );
}

export { assertPerson };

export async function personRole(
  env: Env,
  householdId: string,
  personId: string | null | undefined,
): Promise<"adult" | "child" | null> {
  if (!personId) return null;
  const p = await env.DB.prepare("SELECT role FROM person WHERE id = ? AND household_id = ?")
    .bind(personId, householdId)
    .first<{ role: "adult" | "child" }>();
  return p?.role ?? null;
}

/** An adult's own phone or tablet: not a TV, speaker or guest, and given to an adult. */
export async function isAdultDevice(ctx: Ctx): Promise<boolean> {
  if (ctx.guest || ctx.kind !== "phone") return false;
  return (await personRole(ctx.env, ctx.householdId, ctx.personId)) === "adult";
}

// ---- TV pairing (#23): the code shows on the TV and is confirmed on a phone ----

const TV_PAIR_MINUTES = 3;
const TV_PAIR_LIVE_MAX = 20;
const GUEST_MAX_DAYS = 31;

/** POST /api/v0/pair/tv (no token): the TV starts a request and shows the code. */
export async function startTvPair(env: Env): Promise<Response> {
  const now = nowIso();
  await env.DB.prepare("DELETE FROM tv_pair WHERE expires_at < ?").bind(now).run();
  const live = await env.DB.prepare("SELECT COUNT(*) AS n FROM tv_pair").first<{ n: number }>();
  if ((live?.n ?? 0) >= TV_PAIR_LIVE_MAX)
    throw new HttpError(429, "too_many_requests", "Try again in a few minutes");
  const id = newId();
  const code = randomCode();
  const secret = randomToken();
  const expiresAt = new Date(Date.now() + TV_PAIR_MINUTES * 60_000).toISOString();
  await env.DB.prepare(
    "INSERT INTO tv_pair (id, code_hash, secret_hash, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(id, await sha256Hex(code), await sha256Hex(secret), expiresAt)
    .run();
  return json({ id, code, secret, expires_at: expiresAt }, 201);
}

/** When a guest TV's key stops: at least a minute from now, at most GUEST_MAX_DAYS away. */
function parseGuestUntil(value: unknown): string {
  const t = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(t) || t <= Date.now() + 60_000 || t > Date.now() + GUEST_MAX_DAYS * 864e5)
    bad("bad_guest_until", `A guest TV can stay from a few minutes up to ${GUEST_MAX_DAYS} days`);
  return new Date(t).toISOString();
}

/** POST /api/v0/pair/tv/confirm {code, name?, room?}: a paired phone accepts the TV's code. */
export async function confirmTvPair(request: Request, ctx: Ctx): Promise<Response> {
  if (ctx.kind !== "phone")
    throw new HttpError(403, "phones_only", "Add a TV from a phone or laptop");
  const body = await readJson(request);
  const code = body.code;
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) bad("bad_code");
  const name = optString(body, "name", 60) ?? "TV";
  const room = optString(body, "room", 60) ?? null;
  const now = nowIso();
  const guestUntil =
    body.guest_until === undefined || body.guest_until === null
      ? null
      : parseGuestUntil(body.guest_until);
  const res = await ctx.env.DB.prepare(
    `UPDATE tv_pair SET household_id = ?, name = ?, room = ?, guest_until = ?
      WHERE code_hash = ? AND expires_at > ? AND attempts < ? AND household_id IS NULL`,
  )
    .bind(ctx.householdId, name, room, guestUntil, await sha256Hex(code), now, PAIR_MAX_ATTEMPTS)
    .run();
  if (!res.meta.changes) {
    // A miss uses up a try on every live request, as with phone codes.
    await ctx.env.DB.prepare("UPDATE tv_pair SET attempts = attempts + 1 WHERE expires_at > ?")
      .bind(now)
      .run();
    throw new HttpError(400, "bad_code", "Code is wrong or expired");
  }
  return json({ confirmed: true });
}

/** POST /api/v0/pair/tv/poll {id, secret} (no token): the TV waits for a phone to confirm. */
export async function pollTvPair(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (typeof body.id !== "string" || typeof body.secret !== "string") bad("bad_request");
  const row = await env.DB.prepare(
    "SELECT id, secret_hash, expires_at, household_id, name, room, guest_until FROM tv_pair WHERE id = ?",
  )
    .bind(body.id)
    .first<{
      id: string;
      secret_hash: string;
      expires_at: string;
      household_id: string | null;
      name: string | null;
      room: string | null;
      guest_until: string | null;
    }>();
  if (!row || !(await safeEqual(row.secret_hash, await sha256Hex(body.secret))))
    throw new HttpError(404, "not_found");
  if (row.expires_at < nowIso()) throw new HttpError(410, "expired", "Show a new code");
  if (!row.household_id) return json({ status: "waiting" }, 202);
  // Single use: only the poll that deletes the request gets the token.
  const used = await env.DB.prepare("DELETE FROM tv_pair WHERE id = ?").bind(row.id).run();
  if (!used.meta.changes) throw new HttpError(404, "not_found");
  return json(
    await insertDevice(env, row.household_id, {
      kind: "tv",
      platform: "webos",
      name: row.name ?? "TV",
      room: row.room ?? undefined,
      guest_until: row.guest_until ?? undefined,
    }),
  );
}

/** POST /api/v0/alexa/link: adds Alexa as a speaker device; its token goes in the skill's endpoint URL. */
export async function linkAlexa(request: Request, ctx: Ctx): Promise<Response> {
  const { token, device } = await insertDevice(ctx.env, ctx.householdId, {
    kind: "speaker",
    platform: "alexa",
    name: "Alexa",
  });
  const origin = new URL(request.url).origin;
  return json({ device, endpoint: `${origin}/alexa/${token}` }, 201);
}

/**
 * DELETE /api/v0/household {confirm: the household's name}: factory reset. Only the primary
 * device can do it. Every row of every table goes (the hub serves one household), so the hub
 * is back to first-run setup. Cloudflare secrets (keys, Alexa, Voice Monkey) are kept.
 */
export async function factoryReset(request: Request, ctx: Ctx): Promise<Response> {
  if (!ctx.primary)
    throw new HttpError(403, "not_primary", "Only the primary phone can reset everything");
  const body = await readJson(request);
  const hh = await ctx.env.DB.prepare("SELECT name FROM household WHERE id = ?")
    .bind(ctx.householdId)
    .first<{ name: string }>();
  const said = typeof body.confirm === "string" ? body.confirm.trim().toLowerCase() : "";
  if (!hh || said !== hh.name.trim().toLowerCase())
    bad("bad_confirm", "Type the household's name to confirm");
  const { results } = await ctx.env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
  ).all<{ name: string }>();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("PRAGMA defer_foreign_keys = true"),
    ...results.map((t) => ctx.env.DB.prepare(`DELETE FROM "${t.name.replace(/"/g, "")}"`)),
  ]);
  return new Response(null, { status: 204 });
}

/**
 * What "Clear family data" deletes. Everything else is setup and stays: the household, people,
 * paired phones, TV and Alexa, push subscriptions, calendar links, reminder settings, shops,
 * home equipment and share links.
 */
export const FAMILY_DATA_TABLES = [
  "money_history",
  "money_receipt",
  "money_receipt_kept",
  "money_waiting_file",
  "money_waiting",
  "money_reconcile",
  "money_import_part",
  "money_import",
  "money_import_format",
  "money_budget",
  "money_goal",
  "money_detect_skip",
  "money_report",
  "money_iou",
  "money_item_pref",
  "money_reminder_pref",
  "money_reminder_sent",
  "money_recurring",
  "money_payee_rule",
  "money_rate",
  "money_word",
  "money_txn_tag",
  "money_split",
  "money_txn",
  "money_payee",
  "money_tag",
  "money_category",
  "money_group_member",
  "money_group",
  "money_account",
  "money_settings",
  "library_cast",
  "library_done",
  "library_chunk",
  "library_item",
  "critical_alert",
  "payment_alert",
  "payment_state",
  "payment_mark",
  "event_source",
  "notification_log",
  "voice_notice",
  "share_chunk",
  "share_item",
  "purchase",
  "stock",
  "chore",
  "routine",
  "meal_ingredient",
  "meal_plan",
  "meal",
  "gift",
  "gift_idea",
  "gift_budget",
  "event",
  "event_series",
];

/**
 * POST /api/v0/household/clear {confirm: the household's name}: deletes the family's data but
 * keeps the setup and every pairing. Primary device only. Calendar links stay and re-import their
 * events at the next sync.
 */
export async function clearFamilyData(request: Request, ctx: Ctx): Promise<Response> {
  if (!ctx.primary)
    throw new HttpError(403, "not_primary", "Only the primary phone can clear the family's data");
  const body = await readJson(request);
  const hh = await ctx.env.DB.prepare("SELECT name FROM household WHERE id = ?")
    .bind(ctx.householdId)
    .first<{ name: string }>();
  const said = typeof body.confirm === "string" ? body.confirm.trim().toLowerCase() : "";
  if (!hh || said !== hh.name.trim().toLowerCase())
    bad("bad_confirm", "Type the household's name to confirm");
  const { results } = await ctx.env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ).all<{ name: string }>();
  const present = new Set(results.map((r) => r.name));
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("PRAGMA defer_foreign_keys = true"),
    ...FAMILY_DATA_TABLES.filter((t) => present.has(t)).map((t) =>
      ctx.env.DB.prepare(`DELETE FROM "${t}"`),
    ),
    ctx.env.DB.prepare(
      "UPDATE calendar_source SET sync_cursor = NULL, last_synced_at = NULL, last_error = NULL",
    ),
    ctx.env.DB.prepare("UPDATE household SET voice_seen_at = NULL"),
  ]);
  return new Response(null, { status: 204 });
}
