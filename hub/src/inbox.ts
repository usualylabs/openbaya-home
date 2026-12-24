// The iPhone Share menu (via an Apple Shortcut). Each link belongs to one person, and only
// their phone picks up what it sends. iPhone home screen apps can't be share
// targets, so the Shortcut posts what was shared to /inbox/<token>, and the app takes it
// from here when it next opens, then reads it on the phone like any other capture.
import type { Env } from "./env";
import { json, newId, nowIso } from "./http";
import type { Ctx } from "./household";
import { notifyPerson, vapidFrom } from "./notify";
import { randomToken, sha256Hex } from "./secrets";

const KEEP_MS = 60 * 60 * 1000; // an hour, then it's gone
const CHUNK = 1_000_000;
export const MAX_BYTES = 15_000_000;
export const MAX_TEXT = 20_000;
const MAX_WAITING = 10;

/** POST /api/v0/share-link: a new send-only link for the Shortcut; the old one stops working. */
export async function makeShareLink(request: Request, ctx: Ctx): Promise<Response> {
  if (!ctx.personId)
    return json({ error: "no_person", message: "Say who uses this phone first" }, 400);
  const token = randomToken();
  await ctx.env.DB.prepare(
    `INSERT INTO share_link (person_id, household_id, token_hash, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(person_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`,
  )
    .bind(ctx.personId, ctx.householdId, await sha256Hex(token), nowIso())
    .run();
  return json({ url: `${new URL(request.url).origin}/inbox/${token}` }, 201);
}

/** DELETE /api/v0/share-link */
export async function deleteShareLink(ctx: Ctx): Promise<Response> {
  await ctx.env.DB.prepare("DELETE FROM share_link WHERE person_id = ?").bind(ctx.personId).run();
  return new Response(null, { status: 204 });
}

function reply(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

/**
 * POST /inbox/<token>, from the Shortcut. Takes a form with a `file` (photo, PDF, or text
 * sent as a file) and/or `text`, or a plain body. Replies in words the Shortcut can show.
 */
export async function receiveShare(request: Request, env: Env, token: string): Promise<Response> {
  const link = await env.DB.prepare(
    "SELECT household_id, person_id FROM share_link WHERE token_hash = ?",
  )
    .bind(await sha256Hex(token))
    .first<{ household_id: string; person_id: string }>();
  if (!link) return reply(403, "This OpenBaya link has been replaced. Make a new one in the app.");
  const { household_id: householdId, person_id: personId } = link;
  const waiting = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM share_item WHERE person_id = ? AND expires_at > ?",
  )
    .bind(personId, nowIso())
    .first<{ n: number }>();
  if ((waiting?.n ?? 0) >= MAX_WAITING)
    return reply(429, "OpenBaya has a few things waiting. Open the app first.");

  let text: string | null = null;
  let file: Blob | null = null;
  let name: string | null = null;
  const type = request.headers.get("content-type") ?? "";
  if (/multipart\/form-data|application\/x-www-form-urlencoded/i.test(type)) {
    const form = await request.formData();
    const t = form.get("text");
    if (typeof t === "string" && t.trim()) text = t;
    const f = form.get("file");
    if (f && typeof f !== "string") {
      if (/^text\//.test(f.type) || /\.txt$/i.test(f.name))
        text = (text ? text + "\n" : "") + (await f.text());
      else {
        file = f;
        name = f.name || null;
      }
    } else if (typeof f === "string" && f.trim()) text = (text ? text + "\n" : "") + f;
  } else if (/^text\//i.test(type) || !type) {
    text = await request.text();
  } else {
    file = await request.blob();
  }
  text = text?.trim().slice(0, MAX_TEXT) || null;
  if (file && file.size === 0) file = null;
  if (!text && !file) return reply(400, "Nothing came through. Try sharing again.");
  if (file && file.size > MAX_BYTES)
    return reply(413, "That file is too big for OpenBaya (15 MB at most).");

  const id = newId();
  const now = Date.now();
  const stmts = [
    env.DB.prepare(
      "INSERT INTO share_item (id, household_id, person_id, created_at, expires_at, text, name, mime, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      id,
      householdId,
      personId,
      new Date(now).toISOString(),
      new Date(now + KEEP_MS).toISOString(),
      text,
      name,
      file?.type || null,
      file?.size ?? 0,
    ),
  ];
  if (file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    for (let i = 0, seq = 0; i < bytes.length; i += CHUNK, seq++)
      stmts.push(
        env.DB.prepare("INSERT INTO share_chunk (item_id, seq, data) VALUES (?, ?, ?)").bind(
          id,
          seq,
          bytes.slice(i, i + CHUNK),
        ),
      );
  }
  await env.DB.batch(stmts);
  // A tap on this opens the Home Screen app, which picks the share up straight away.
  // (A Shortcut can only open Safari, where the phone isn't paired.)
  let pinged = false;
  if (vapidFrom(env))
    try {
      pinged =
        (
          await notifyPerson(env, householdId, personId, {
            title: "Shared to OpenBaya",
            body: "Tap to check it and add it",
            url: "/#today",
            tag: "share",
            voice: null, // only the person who shared it needs to know
          })
        ).sent > 0;
    } catch {
      // The share is safe on the hub; the app picks it up when opened.
    }
  return reply(
    201,
    pinged
      ? "Sent ✓ Tap the OpenBaya notification to check it"
      : "Sent ✓ Open OpenBaya from your Home Screen to check it",
  );
}

/**
 * POST /api/v0/inbox/take: the oldest waiting share, removed as it's handed over.
 * Returns { item: null } or { item: { text, name, mime, file } }, file as base64 or null.
 */
export async function takeShare(ctx: Ctx): Promise<Response> {
  const db = ctx.env.DB;
  const item = await db
    .prepare(
      "SELECT id, text, name, mime, size FROM share_item WHERE person_id = ? AND expires_at > ? ORDER BY created_at LIMIT 1",
    )
    .bind(ctx.personId, nowIso())
    .first<{
      id: string;
      text: string | null;
      name: string | null;
      mime: string | null;
      size: number;
    }>();
  if (!item) return json({ item: null, waiting: 0 });
  let file: string | null = null;
  if (item.size > 0) {
    const { results } = await db
      .prepare("SELECT data FROM share_chunk WHERE item_id = ? ORDER BY seq")
      .bind(item.id)
      .all<{ data: ArrayBuffer | number[] }>();
    const parts = results.map((r) => new Uint8Array(r.data as ArrayBuffer));
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    file = toBase64(all);
  }
  await db.batch([
    db.prepare("DELETE FROM share_chunk WHERE item_id = ?").bind(item.id),
    db.prepare("DELETE FROM share_item WHERE id = ?").bind(item.id),
  ]);
  const left = await db
    .prepare("SELECT COUNT(*) AS n FROM share_item WHERE person_id = ? AND expires_at > ?")
    .bind(ctx.personId, nowIso())
    .first<{ n: number }>();
  return json({
    item: { text: item.text, name: item.name, mime: item.mime, file },
    waiting: left?.n ?? 0,
  });
}

/** Drops shares nobody picked up within the hour. Runs from the cron. */
export async function purgeShares(env: Env): Promise<void> {
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM share_chunk WHERE item_id IN (SELECT id FROM share_item WHERE expires_at <= ?)",
    ).bind(now),
    env.DB.prepare("DELETE FROM share_item WHERE expires_at <= ?").bind(now),
  ]);
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
