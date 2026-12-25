// The Money lock. A passkey uses the device's own unlock (Face ID, fingerprint, Windows Hello or
// the device PIN); a Money PIN is the fallback for devices without one. Either gives an unlocked
// session, which ends after the household's idle minutes, when Money is locked, or when the
// device is removed or changes hands.
import { HttpError, bad, json, newId, nowIso, readJson } from "../http";
import { randomToken, safeEqual, sha256Hex } from "../secrets";
import { SESSION_HEADER, lockMinutes, requireUnlocked, type MoneyCtx } from "./access";
import { b64urlEncode, verifyAssertion, verifyRegistration } from "./webauthn";

const CHALLENGE_MINUTES = 5;
const PIN_MAX_FAILS = 5;
const PIN_LOCK_MINUTES = 15;
const PIN_ITERATIONS = 10_000; // kept low for the free tier's 10 ms; failures lock the PIN

function site(url: URL) {
  return { origin: url.origin, rpId: url.hostname };
}

async function newSession(ctx: MoneyCtx): Promise<Response> {
  const token = randomToken();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM money_session WHERE device_id = ?").bind(ctx.deviceId),
    ctx.env.DB.prepare(
      "INSERT INTO money_session (token_hash, household_id, device_id, person_id, last_used_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(await sha256Hex(token), ctx.householdId, ctx.deviceId, ctx.personId, nowIso()),
  ]);
  return json({ session: token, lock_minutes: await lockMinutes(ctx) });
}

async function isUnlocked(request: Request, ctx: MoneyCtx): Promise<boolean> {
  try {
    await requireUnlocked(request, ctx);
    return true;
  } catch {
    return false;
  }
}

/** GET money/lock: how this device can unlock, and whether it is unlocked now. */
export async function lockStatus(request: Request, ctx: MoneyCtx): Promise<Response> {
  const keys = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM money_passkey WHERE device_id = ? AND person_id = ?",
  )
    .bind(ctx.deviceId, ctx.personId)
    .first<{ n: number }>();
  const pin = await ctx.env.DB.prepare("SELECT 1 FROM money_pin WHERE person_id = ?")
    .bind(ctx.personId)
    .first();
  // Passkeys this person has on their other devices: they can't open Money here.
  const elsewhere = await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM money_passkey WHERE person_id = ? AND device_id <> ?",
  )
    .bind(ctx.personId, ctx.deviceId)
    .first<{ n: number }>();
  return json({
    passkeys: keys?.n ?? 0,
    passkeys_elsewhere: elsewhere?.n ?? 0,
    pin_set: Boolean(pin),
    lock_minutes: await lockMinutes(ctx),
    unlocked: await isUnlocked(request, ctx),
  });
}

/** POST money/lock/options {purpose}: a one-time challenge for a passkey. */
export async function passkeyOptions(request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const body = await readJson(request);
  const purpose = body.purpose === "register" ? "register" : "unlock";
  // Adding another passkey needs Money unlocked, unless this person has no way in yet.
  if (purpose === "register" && (await hasAnyLock(ctx)) && !(await isUnlocked(request, ctx)))
    throw new HttpError(401, "money_locked", "Unlock Money first to add a passkey");
  const challenge = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const id = newId();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM money_challenge WHERE expires_at < ?").bind(nowIso()),
    ctx.env.DB.prepare(
      "INSERT INTO money_challenge (id, device_id, challenge, purpose, expires_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(
      id,
      ctx.deviceId,
      challenge,
      purpose,
      new Date(Date.now() + CHALLENGE_MINUTES * 60_000).toISOString(),
    ),
  ]);
  const { results } = await ctx.env.DB.prepare(
    "SELECT id FROM money_passkey WHERE device_id = ? AND person_id = ?",
  )
    .bind(ctx.deviceId, ctx.personId)
    .all<{ id: string }>();
  const person = await ctx.env.DB.prepare("SELECT display_name FROM person WHERE id = ?")
    .bind(ctx.personId)
    .first<{ display_name: string }>();
  return json({
    challenge_id: id,
    challenge,
    rp_id: site(url).rpId,
    user_id: b64urlEncode(new TextEncoder().encode(ctx.personId)),
    user_name: person?.display_name ?? "Adult",
    credential_ids: results.map((r) => r.id),
  });
}

async function takeChallenge(ctx: MoneyCtx, id: unknown, purpose: string): Promise<string> {
  if (typeof id !== "string") bad("bad_challenge_id");
  const row = await ctx.env.DB.prepare(
    "DELETE FROM money_challenge WHERE id = ? AND device_id = ? AND purpose = ? AND expires_at > ? RETURNING challenge",
  )
    .bind(id, ctx.deviceId, purpose, nowIso())
    .first<{ challenge: string }>();
  if (!row) throw new HttpError(400, "bad_challenge", "That took too long. Try again.");
  return row.challenge;
}

function str(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== "string" || v.length > 4096) bad("bad_" + key);
  return v;
}

async function hasAnyLock(ctx: MoneyCtx): Promise<boolean> {
  const row = await ctx.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM money_passkey WHERE person_id = ?) +
            (SELECT COUNT(*) FROM money_pin WHERE person_id = ?) AS n`,
  )
    .bind(ctx.personId, ctx.personId)
    .first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

/** POST money/lock/register: saves this device's passkey and unlocks. */
export async function passkeyRegister(
  request: Request,
  ctx: MoneyCtx,
  url: URL,
): Promise<Response> {
  const body = await readJson(request, 16 * 1024);
  const challenge = await takeChallenge(ctx, body.challenge_id, "register");
  let key;
  try {
    key = await verifyRegistration(
      {
        clientDataJSON: str(body, "client_data_json"),
        attestationObject: str(body, "attestation_object"),
      },
      { challenge, ...site(url) },
    );
  } catch (e) {
    throw new HttpError(400, "bad_passkey", (e as Error).message);
  }
  await ctx.env.DB.prepare(
    "INSERT INTO money_passkey (id, household_id, device_id, person_id, public_key, alg, sign_count) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      key.id,
      ctx.householdId,
      ctx.deviceId,
      ctx.personId,
      JSON.stringify(key.jwk),
      key.alg,
      key.signCount,
    )
    .run();
  return newSession(ctx);
}

/** POST money/lock/unlock: unlocks with this device's passkey. */
export async function passkeyUnlock(request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  await checkPasskey(await readJson(request, 16 * 1024), ctx, url);
  return newSession(ctx);
}

/**
 * Asked again, though Money is unlocked, before something that can't be undone: the passkey or
 * the PIN, checked the same way as at the lock.
 */
export async function proveAgain(
  body: Record<string, unknown>,
  ctx: MoneyCtx,
  url: URL,
): Promise<void> {
  if (body.credential_id !== undefined) return checkPasskey(body, ctx, url);
  if (body.pin !== undefined) return checkPin(body, ctx);
  throw new HttpError(403, "prove_again", "Confirm it's you with your passkey or Money PIN");
}

async function checkPasskey(body: Record<string, unknown>, ctx: MoneyCtx, url: URL): Promise<void> {
  const challenge = await takeChallenge(ctx, body.challenge_id, "unlock");
  const row = await ctx.env.DB.prepare(
    "SELECT public_key, alg, sign_count FROM money_passkey WHERE id = ? AND device_id = ? AND person_id = ?",
  )
    .bind(str(body, "credential_id"), ctx.deviceId, ctx.personId)
    .first<{ public_key: string; alg: number; sign_count: number }>();
  if (!row) throw new HttpError(403, "unknown_passkey", "This passkey isn't set up for Money here");
  let count;
  try {
    count = await verifyAssertion(
      {
        clientDataJSON: str(body, "client_data_json"),
        authenticatorData: str(body, "authenticator_data"),
        signature: str(body, "signature"),
      },
      { jwk: JSON.parse(row.public_key) as JsonWebKey, alg: row.alg, signCount: row.sign_count },
      { challenge, ...site(url) },
    );
  } catch (e) {
    throw new HttpError(403, "bad_passkey", (e as Error).message);
  }
  await ctx.env.DB.prepare("UPDATE money_passkey SET sign_count = ? WHERE id = ?")
    .bind(count, str(body, "credential_id"))
    .run();
}

async function pinHash(pin: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: new TextEncoder().encode(salt),
      iterations: PIN_ITERATIONS,
    },
    key,
    256,
  );
  return b64urlEncode(new Uint8Array(bits));
}

function readPin(body: Record<string, unknown>, key = "pin"): string {
  const pin = body[key];
  if (typeof pin !== "string" || !/^\d{6,12}$/.test(pin))
    bad("bad_pin", "Use 6 to 12 digits for the Money PIN");
  if (/^(\d)\1+$/.test(pin) || "0123456789012".includes(pin) || "9876543210987".includes(pin))
    bad("weak_pin", "Choose a PIN that isn't all one digit or a run like 123456");
  return pin;
}

/** PUT money/lock/pin {pin}: sets the PIN. Needs Money unlocked if this adult has any lock. */
export async function setPin(request: Request, ctx: MoneyCtx): Promise<Response> {
  if ((await hasAnyLock(ctx)) && !(await isUnlocked(request, ctx)))
    throw new HttpError(401, "money_locked", "Unlock Money first to change the PIN");
  const pin = readPin(await readJson(request));
  const salt = randomToken();
  await ctx.env.DB.prepare(
    `INSERT INTO money_pin (person_id, household_id, salt, hash) VALUES (?, ?, ?, ?)
     ON CONFLICT (person_id) DO UPDATE SET salt = excluded.salt, hash = excluded.hash,
       failures = 0, locked_until = NULL`,
  )
    .bind(ctx.personId, ctx.householdId, salt, await pinHash(pin, salt))
    .run();
  return request.headers.get(SESSION_HEADER) && (await isUnlocked(request, ctx))
    ? json({ ok: true })
    : newSession(ctx);
}

/** POST money/lock/pin {pin}: unlocks with the PIN. Five wrong tries lock it for 15 minutes. */
export async function pinUnlock(request: Request, ctx: MoneyCtx): Promise<Response> {
  await checkPin(await readJson(request), ctx);
  return newSession(ctx);
}

async function checkPin(body: Record<string, unknown>, ctx: MoneyCtx): Promise<void> {
  // The try is counted before the PIN is looked at, in one step, so guesses sent all at once
  // can't slip past the limit. A right PIN clears the count again below.
  const now = nowIso();
  const row = await ctx.env.DB.prepare(
    `UPDATE money_pin SET
        failures = CASE WHEN locked_until IS NULL THEN failures + 1 ELSE 1 END,
        locked_until = CASE WHEN locked_until IS NULL AND failures + 1 >= ?1 THEN ?2 END
      WHERE person_id = ?3 AND (locked_until IS NULL OR locked_until <= ?4)
      RETURNING salt, hash`,
  )
    .bind(
      PIN_MAX_FAILS,
      new Date(Date.now() + PIN_LOCK_MINUTES * 60_000).toISOString(),
      ctx.personId,
      now,
    )
    .first<{ salt: string; hash: string }>();
  if (!row) {
    const set = await ctx.env.DB.prepare("SELECT 1 FROM money_pin WHERE person_id = ?")
      .bind(ctx.personId)
      .first();
    if (!set) throw new HttpError(404, "no_pin", "No Money PIN is set");
    throw new HttpError(429, "pin_locked", "Too many wrong PINs. Try again in 15 minutes.");
  }
  const pin = typeof body.pin === "string" ? body.pin.slice(0, 64) : "";
  if (!(await safeEqual(await pinHash(pin, row.salt), row.hash)))
    throw new HttpError(403, "bad_pin", "That PIN isn't right");
  await ctx.env.DB.prepare(
    "UPDATE money_pin SET failures = 0, locked_until = NULL WHERE person_id = ?",
  )
    .bind(ctx.personId)
    .run();
}

/** POST money/lock/end: locks Money on this device now. */
export async function endSession(_request: Request, ctx: MoneyCtx): Promise<Response> {
  await ctx.env.DB.prepare("DELETE FROM money_session WHERE device_id = ?")
    .bind(ctx.deviceId)
    .run();
  return new Response(null, { status: 204 });
}

/** GET money/lock/passkeys: this adult's passkeys, on every device. */
export async function listPasskeys(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT k.id, k.device_id, d.name AS device_name, k.created_at
       FROM money_passkey k JOIN device d ON d.id = k.device_id
      WHERE k.person_id = ? ORDER BY k.created_at`,
  )
    .bind(ctx.personId)
    .all();
  return json({ passkeys: results });
}

/** DELETE money/lock/passkeys/{id} */
export async function removePasskey(id: string, ctx: MoneyCtx): Promise<Response> {
  const res = await ctx.env.DB.prepare("DELETE FROM money_passkey WHERE id = ? AND person_id = ?")
    .bind(id, ctx.personId)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
}
