// Library (M10): cards of things to show on the TV or open on a phone. Learning for the
// children (pictures, GIFs, PDFs, short videos, HTML quizzes, saved YouTube videos), adults'
// daily practice, and Plans: the originals of menus, diet plans and term calendars.
//
// Files are kept in the database in pieces of up to 1.5 MB (library_chunk). They are shown
// from /library/file/{id}/{view_key}: the key is unguessable, so a picture, a video or an HTML
// page can load in an <img>, <video> or <iframe> (on an old TV browser too) without the
// device's key. HTML pages are served sandboxed: their own origin, no network, no access to
// OpenBaya; what they keep in localStorage is saved on the hub through the page showing them.
import type { Env } from "./env";
import type { Ctx } from "./household";
import { bad, HttpError, json, newId, nowIso, readJson } from "./http";
import { addDays, localDate, isDate } from "./time";

export const CHUNK_BYTES = 1_500_000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_LIBRARY_BYTES = 150 * 1024 * 1024;
const MAX_PAGES = 60;
const MAX_STATE = 256 * 1024;

const AUDIENCES = ["children", "adults", "everyone", "person"] as const;
type Audience = (typeof AUDIENCES)[number];
const TYPES = ["image", "pdf", "video", "html", "youtube", "playlist"] as const;
const MAX_PLAYLIST = 50;
type ItemType = (typeof TYPES)[number];
const MIMES: Record<string, ItemType> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "application/pdf": "pdf",
  "video/mp4": "video",
  "video/webm": "video",
  "text/html": "html",
};
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** The cards a new Library starts with; rename, reorder or remove any (but Plans). */
const DEFAULT_CARDS: [string, string, Audience, string | null][] = [
  ["Maths", "➗", "children", null],
  ["Science", "🔬", "children", null],
  ["Geography", "🌍", "children", null],
  ["General knowledge", "💡", "children", null],
  ["Quizzes", "❓", "children", null],
  ["Stories", "📖", "children", null],
  ["Practice", "🏋️", "adults", null],
  ["Plans", "🗂️", "everyone", "plans"],
];

interface CardRow {
  id: string;
  name: string;
  emoji: string | null;
  audience: Audience;
  person_id: string | null;
  system: string | null;
  position: number;
}
interface ItemRow {
  id: string;
  card_id: string;
  title: string;
  type: ItemType;
  mime: string | null;
  size: number;
  pages: number;
  youtube_id: string | null;
  playlist: string | null;
  note: string | null;
  days: string | null;
  for_ids: string;
  view_key: string;
  thumb: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

type Who = { role: "adult" | "child" | null; personId: string | null };

async function who(ctx: Ctx): Promise<Who> {
  if (!ctx.personId) return { role: null, personId: null };
  const p = await ctx.env.DB.prepare("SELECT role FROM person WHERE id = ? AND household_id = ?")
    .bind(ctx.personId, ctx.householdId)
    .first<{ role: "adult" | "child" }>();
  return { role: p?.role ?? null, personId: ctx.personId };
}

/** Adults add, change and remove; children and the TV only look (and tick their practice). */
async function adultOnly(ctx: Ctx): Promise<void> {
  if ((await who(ctx)).role !== "adult")
    throw new HttpError(403, "adults_only", "Only an adult's phone can change the Library");
}

/** Who sees a card: adults see every card; a child their own and the children's; the TV the children's and everyone's. */
function sees(card: CardRow, w: Who): boolean {
  if (w.role === "adult") return true;
  if (card.audience === "everyone" || card.audience === "children") return true;
  if (card.audience === "person") return card.person_id !== null && card.person_id === w.personId;
  return false;
}

async function ensureCards(ctx: Ctx): Promise<void> {
  const any = await ctx.env.DB.prepare("SELECT 1 FROM library_card WHERE household_id = ? LIMIT 1")
    .bind(ctx.householdId)
    .first();
  if (any) return;
  const now = nowIso();
  await ctx.env.DB.batch(
    DEFAULT_CARDS.map(([name, emoji, audience, system], i) =>
      ctx.env.DB.prepare(
        `INSERT INTO library_card (id, household_id, name, emoji, audience, system, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(newId(), ctx.householdId, name, emoji, audience, system, i, now),
    ),
  );
}

export const fileUrl = (i: { id: string; view_key: string }, part = 0) =>
  `/library/file/${i.id}/${i.view_key}${part ? `?part=${part}` : ""}`;

function itemView(i: ItemRow) {
  return {
    id: i.id,
    card_id: i.card_id,
    title: i.title,
    type: i.type,
    mime: i.mime,
    size: i.size,
    pages: i.pages,
    youtube_id: i.youtube_id,
    playlist: i.playlist ? (JSON.parse(i.playlist) as { id: string; title: string }[]) : null,
    note: i.note,
    days: i.days ? (JSON.parse(i.days) as string[]) : null,
    for_ids: JSON.parse(i.for_ids) as string[],
    thumb:
      i.thumb ?? (i.youtube_id ? `https://i.ytimg.com/vi/${i.youtube_id}/hqdefault.jpg` : null),
    url: i.type === "youtube" || i.type === "playlist" ? null : fileUrl(i),
    page_urls: Array.from({ length: i.pages }, (_, n) => fileUrl(i, n + 1)),
    created_at: i.created_at,
    updated_at: i.updated_at,
  };
}

async function usedBytes(ctx: Ctx): Promise<number> {
  const r = await ctx.env.DB.prepare(
    `SELECT COALESCE(SUM(LENGTH(c.data)), 0) AS n FROM library_chunk c
       JOIN library_item i ON i.id = c.item_id WHERE i.household_id = ?`,
  )
    .bind(ctx.householdId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** GET /api/v0/library: the cards this device may see, each with its items (no file data). */
export async function listLibrary(ctx: Ctx): Promise<Response> {
  await ensureCards(ctx);
  const w = await who(ctx);
  const db = ctx.env.DB;
  const cards = (
    await db
      .prepare("SELECT * FROM library_card WHERE household_id = ? ORDER BY position, created_at")
      .bind(ctx.householdId)
      .all<CardRow>()
  ).results.filter((c) => sees(c, w));
  const items = (
    await db
      .prepare(
        `SELECT id, card_id, title, type, mime, size, pages, youtube_id, playlist, note, days, for_ids, view_key,
                thumb, position, created_at, updated_at
           FROM library_item WHERE household_id = ? ORDER BY position, created_at`,
      )
      .bind(ctx.householdId)
      .all<ItemRow>()
  ).results;
  return json({
    can_edit: w.role === "adult",
    used_bytes: await usedBytes(ctx),
    limit_bytes: MAX_LIBRARY_BYTES,
    file_limit_bytes: MAX_FILE_BYTES,
    cards: cards.map((c) => ({
      id: c.id,
      name: c.name,
      emoji: c.emoji,
      audience: c.audience,
      person_id: c.person_id,
      system: c.system,
      items: items.filter((i) => i.card_id === c.id).map(itemView),
    })),
  });
}

const text = (v: unknown, max: number, code: string): string => {
  if (typeof v !== "string" || !v.trim()) bad(code);
  return v.trim().slice(0, max);
};
const optText = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

async function cardFields(ctx: Ctx, body: Record<string, unknown>, base?: CardRow) {
  const audience =
    body.audience === undefined
      ? (base?.audience ?? "everyone")
      : (AUDIENCES as readonly unknown[]).includes(body.audience)
        ? (body.audience as Audience)
        : bad("bad_audience");
  let personId = body.person_id === undefined ? (base?.person_id ?? null) : body.person_id;
  if (audience !== "person") personId = null;
  else if (typeof personId !== "string") bad("bad_person");
  else {
    const p = await ctx.env.DB.prepare("SELECT 1 FROM person WHERE id = ? AND household_id = ?")
      .bind(personId, ctx.householdId)
      .first();
    if (!p) bad("bad_person");
  }
  return {
    name: body.name === undefined && base ? base.name : text(body.name, 40, "bad_name"),
    emoji: body.emoji === undefined ? (base?.emoji ?? null) : optText(body.emoji, 8),
    audience,
    person_id: personId as string | null,
  };
}

async function loadCard(ctx: Ctx, id: string): Promise<CardRow> {
  const c = await ctx.env.DB.prepare("SELECT * FROM library_card WHERE id = ? AND household_id = ?")
    .bind(id, ctx.householdId)
    .first<CardRow>();
  if (!c) throw new HttpError(404, "not_found");
  return c;
}

export async function createCard(request: Request, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  await ensureCards(ctx);
  const f = await cardFields(ctx, await readJson(request));
  const id = newId();
  const max = await ctx.env.DB.prepare(
    "SELECT COALESCE(MAX(position), 0) AS n FROM library_card WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ n: number }>();
  await ctx.env.DB.prepare(
    `INSERT INTO library_card (id, household_id, name, emoji, audience, person_id, position, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      ctx.householdId,
      f.name,
      f.emoji,
      f.audience,
      f.person_id,
      (max?.n ?? 0) + 1,
      nowIso(),
    )
    .run();
  return json({ id, ...f, system: null, items: [] }, 201);
}

export async function updateCard(id: string, request: Request, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  const base = await loadCard(ctx, id);
  const body = await readJson(request);
  const f = await cardFields(ctx, body, base);
  await ctx.env.DB.prepare(
    "UPDATE library_card SET name = ?, emoji = ?, audience = ?, person_id = ?, position = ? WHERE id = ?",
  )
    .bind(
      f.name,
      f.emoji,
      f.audience,
      f.person_id,
      typeof body.position === "number" ? Math.round(body.position) : base.position,
      id,
    )
    .run();
  return json({ id, ...f, system: base.system });
}

export async function deleteCard(id: string, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  const c = await loadCard(ctx, id);
  if (c.system) bad("card_kept", "Plans stays; remove the files in it instead");
  await ctx.env.DB.prepare("DELETE FROM library_card WHERE id = ?").bind(id).run();
  return new Response(null, { status: 204 });
}

/** The 11-character video id from any usual YouTube link (watch, youtu.be, shorts, embed, live). */
export function youtubeId(link: string): string | null {
  const s = link.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = u.searchParams.get("v");
    const m = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(u.pathname);
    if (!id && m) id = m[1]!;
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

/** Asks YouTube whether the video exists and may be shown inside another site; its title if so. */
async function checkYoutube(id: string): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
    );
  } catch {
    return null; // YouTube unreachable: keep the link, it's checked when played
  }
  if (res.status === 401 || res.status === 403)
    bad("youtube_not_embeddable", "This video can't be shown outside YouTube");
  if (res.status === 404 || res.status === 400) bad("youtube_not_found", "No such video");
  if (!res.ok) return null;
  try {
    const t = ((await res.json()) as { title?: unknown }).title;
    return typeof t === "string" ? t.slice(0, 120) : null;
  } catch {
    return null;
  }
}

/** One step of a playlist: a YouTube video, or something else in the Library. */
type Entry = { id?: string; item?: string; type?: string; title: string };

/**
 * A playlist: 2 to 50 steps in the order to play them. A step is a YouTube link (checked with
 * YouTube) or {item} for something already in the Library. Videos YouTube won't let out (or
 * that don't exist) are named, all at once; with skip_blocked the playlist is kept without them.
 */
async function playlistField(ctx: Ctx, v: unknown, skipBlocked = false): Promise<Entry[]> {
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_PLAYLIST)
    bad("bad_playlist", `A playlist has 2 to ${MAX_PLAYLIST} videos or items`);
  const checked = await Promise.all(
    v.map(async (x, n): Promise<Entry | null> => {
      if (x && typeof x === "object" && typeof (x as { item?: unknown }).item === "string") {
        const it = await loadItem(ctx, (x as { item: string }).item);
        if (it.type === "playlist") bad("bad_playlist", "A playlist can't hold another playlist");
        return { item: it.id, type: it.type, title: it.title };
      }
      const id = youtubeId(String(x ?? "").trim());
      if (!id) bad("bad_youtube", `Line ${n + 1} isn't a YouTube video link`);
      try {
        return { id, title: (await checkYoutube(id)) ?? `Video ${n + 1}` };
      } catch (e) {
        if (e instanceof HttpError) return null;
        throw e;
      }
    }),
  );
  const blocked = checked.flatMap((c, n) => (c ? [] : [n + 1]));
  const ok = checked.filter((c): c is Entry => c !== null);
  if (blocked.length && !skipBlocked) {
    const which =
      blocked.length === 1
        ? `Video ${blocked[0]}`
        : `Videos ${blocked.slice(0, -1).join(", ")} and ${blocked.at(-1)}`;
    throw new HttpError(
      400,
      "playlist_blocked",
      `${which} can't be played outside YouTube: the uploader doesn't allow it, or it's gone.`,
    );
  }
  if (!ok.length) bad("bad_playlist", "None of these videos can be played outside YouTube");
  return ok;
}

/** The YouTube video or picture a playlist's tile shows: its first step's. */
async function playlistCover(
  ctx: Ctx,
  list: Entry[],
): Promise<{ yt: string | null; thumb: string | null }> {
  const first = list[0]!;
  if (first.id) return { yt: first.id, thumb: null };
  const it = await loadItem(ctx, first.item!);
  return { yt: it.youtube_id, thumb: it.thumb };
}

function daysField(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (!Array.isArray(v)) bad("bad_days");
  const days = [...new Set(v)].filter((d): d is (typeof WEEKDAYS)[number] =>
    (WEEKDAYS as readonly unknown[]).includes(d),
  );
  if (days.length !== v.length) bad("bad_days");
  return days.length ? JSON.stringify(WEEKDAYS.filter((d) => days.includes(d))) : null;
}

async function forIdsField(ctx: Ctx, v: unknown): Promise<string> {
  if (v === undefined || v === null) return "[]";
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) bad("bad_for_ids");
  const ids = [...new Set(v as string[])];
  if (ids.length) {
    const { results } = await ctx.env.DB.prepare(
      `SELECT id FROM person WHERE household_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
    )
      .bind(ctx.householdId, ...ids)
      .all<{ id: string }>();
    if (results.length !== ids.length) bad("bad_for_ids");
  }
  return JSON.stringify(ids);
}

function thumbField(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (
    typeof v !== "string" ||
    !/^data:image\/(jpeg|png|webp);base64,/.test(v) ||
    v.length > 120_000
  )
    bad("bad_thumb");
  return v;
}

const randomKey = () =>
  [...crypto.getRandomValues(new Uint8Array(18))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

async function loadItem(ctx: Ctx, id: string): Promise<ItemRow> {
  const i = await ctx.env.DB.prepare(
    `SELECT id, card_id, title, type, mime, size, pages, youtube_id, playlist, note, days, for_ids, view_key,
            thumb, position, created_at, updated_at
       FROM library_item WHERE id = ? AND household_id = ?`,
  )
    .bind(id, ctx.householdId)
    .first<ItemRow>();
  if (!i) throw new HttpError(404, "not_found");
  return i;
}

/**
 * POST /api/v0/library/items {card_id, title, mime | youtube, note?, days?, for_ids?, thumb?}.
 * A file's bytes follow with PUT .../parts/{part}/{seq}; a YouTube link is checked now.
 */
export async function createItem(request: Request, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  const body = await readJson(request, 256 * 1024);
  const card = await loadCard(ctx, text(body.card_id, 64, "bad_card"));
  let type: ItemType;
  let mime: string | null = null;
  let ytId: string | null = null;
  let title = optText(body.title, 120);
  let playlist: string | null = null;
  if (body.youtube_list !== undefined) {
    const list = await playlistField(ctx, body.youtube_list, body.skip_blocked === true);
    playlist = JSON.stringify(list);
    const cover = await playlistCover(ctx, list);
    ytId = cover.yt;
    if (body.thumb === undefined && cover.thumb) body.thumb = cover.thumb;
    title = title ?? "Playlist";
    type = "playlist";
  } else if (body.youtube !== undefined) {
    ytId = youtubeId(String(body.youtube));
    if (!ytId) bad("bad_youtube", "That isn't a YouTube video link");
    const found = await checkYoutube(ytId);
    title = title ?? found ?? "YouTube video";
    type = "youtube";
  } else {
    mime = String(body.mime ?? "").toLowerCase();
    type =
      (Object.hasOwn(MIMES, mime) && MIMES[mime]) ||
      bad("bad_type", "Pictures, GIFs, PDFs, MP4 or WebM videos and HTML files");
    if (!title) bad("bad_title");
  }
  const id = newId();
  const now = nowIso();
  await ctx.env.DB.prepare(
    `INSERT INTO library_item (id, household_id, card_id, title, type, mime, youtube_id, playlist, note, days,
                               for_ids, view_key, thumb, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      ctx.householdId,
      card.id,
      title,
      type,
      mime,
      ytId,
      playlist,
      optText(body.note, 2000),
      daysField(body.days),
      await forIdsField(ctx, body.for_ids),
      randomKey(),
      thumbField(body.thumb),
      Date.now() % 1e9,
      now,
      now,
    )
    .run();
  return json(itemView(await loadItem(ctx, id)), 201);
}

/** PATCH /api/v0/library/items/{id}: title, note, card, daily days, who, picture. */
export async function updateItem(id: string, request: Request, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  const base = await loadItem(ctx, id);
  const body = await readJson(request, 256 * 1024);
  const card =
    body.card_id === undefined ? base.card_id : (await loadCard(ctx, String(body.card_id))).id;
  let playlist = base.playlist;
  let ytId = base.youtube_id;
  if (body.youtube_list !== undefined) {
    if (base.type !== "playlist") bad("not_a_playlist");
    const list = await playlistField(ctx, body.youtube_list, body.skip_blocked === true);
    playlist = JSON.stringify(list);
    const cover = await playlistCover(ctx, list);
    ytId = cover.yt;
    if (body.thumb === undefined) body.thumb = cover.thumb;
  }
  await ctx.env.DB.prepare(
    `UPDATE library_item SET card_id = ?, title = ?, note = ?, days = ?, for_ids = ?, thumb = ?,
            playlist = ?, youtube_id = ?, updated_at = ?
      WHERE id = ?`,
  )
    .bind(
      card,
      body.title === undefined ? base.title : text(body.title, 120, "bad_title"),
      body.note === undefined ? base.note : optText(body.note, 2000),
      body.days === undefined ? base.days : daysField(body.days),
      body.for_ids === undefined ? base.for_ids : await forIdsField(ctx, body.for_ids),
      body.thumb === undefined ? base.thumb : thumbField(body.thumb),
      playlist,
      ytId,
      nowIso(),
      id,
    )
    .run();
  return json(itemView(await loadItem(ctx, id)));
}

export async function deleteItem(id: string, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  await loadItem(ctx, id);
  await ctx.env.DB.prepare("DELETE FROM library_item WHERE id = ?").bind(id).run();
  // Take it out of any playlist it was in.
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, playlist FROM library_item WHERE household_id = ? AND playlist LIKE ?",
  )
    .bind(ctx.householdId, `%"item":"${id}"%`)
    .all<{ id: string; playlist: string }>();
  for (const p of results) {
    const left = (JSON.parse(p.playlist) as Entry[]).filter((e) => e.item !== id);
    // A playlist with nothing left in it goes too; otherwise its tile shows its new first step.
    if (!left.length) {
      await ctx.env.DB.prepare("DELETE FROM library_item WHERE id = ?").bind(p.id).run();
      continue;
    }
    const cover = await playlistCover(ctx, left);
    await ctx.env.DB.prepare(
      "UPDATE library_item SET playlist = ?, youtube_id = ?, thumb = ? WHERE id = ?",
    )
      .bind(JSON.stringify(left), cover.yt, cover.thumb, p.id)
      .run();
  }
  return new Response(null, { status: 204 });
}

/**
 * PUT /api/v0/library/items/{id}/parts/{part}/{seq}: one piece (up to 1.5 MB) of the file
 * (part 0) or of a PDF page's picture (part 1..). Sizes are checked as the pieces arrive.
 */
export async function putPart(
  id: string,
  part: number,
  seq: number,
  request: Request,
  ctx: Ctx,
): Promise<Response> {
  await adultOnly(ctx);
  const item = await loadItem(ctx, id);
  if (item.type === "youtube" || item.type === "playlist") bad("bad_part");
  if (part < 0 || part > MAX_PAGES || seq < 0 || seq > 7) bad("bad_part");
  if (part > 0 && item.type !== "pdf") bad("bad_part");
  const data = new Uint8Array(await request.arrayBuffer());
  if (!data.length || data.length > CHUNK_BYTES) bad("bad_part", "Pieces of up to 1.5 MB");
  const db = ctx.env.DB;
  const sizes = await db
    .prepare(
      `SELECT COALESCE(SUM(LENGTH(data)), 0) AS file FROM library_chunk
        WHERE item_id = ? AND part = ? AND seq != ?`,
    )
    .bind(id, part, seq)
    .first<{ file: number }>();
  if ((sizes?.file ?? 0) + data.length > MAX_FILE_BYTES)
    throw new HttpError(413, "file_too_large", "Files of up to 10 MB");
  if ((await usedBytes(ctx)) + data.length > MAX_LIBRARY_BYTES)
    throw new HttpError(
      413,
      "library_full",
      "The Library is full (150 MB); remove something first",
    );
  await db.batch([
    db
      .prepare(
        "INSERT OR REPLACE INTO library_chunk (item_id, part, seq, data) VALUES (?, ?, ?, ?)",
      )
      .bind(id, part, seq, data),
    db
      .prepare(
        `UPDATE library_item SET
           size = (SELECT COALESCE(SUM(LENGTH(data)), 0) FROM library_chunk WHERE item_id = ?1 AND part = 0),
           pages = (SELECT COALESCE(MAX(part), 0) FROM library_chunk WHERE item_id = ?1),
           updated_at = ?2
         WHERE id = ?1`,
      )
      .bind(id, nowIso()),
  ]);
  return new Response(null, { status: 204 });
}

/** PUT /api/v0/library/items/{id}/state {state}: what an HTML page keeps (its localStorage). */
export async function putState(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const item = await loadItem(ctx, id);
  if (item.type !== "html") bad("not_html");
  const body = await readJson(request, MAX_STATE + 1024);
  if (typeof body.state !== "string" || body.state.length > MAX_STATE) bad("bad_state");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.state);
  } catch {
    bad("bad_state");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) bad("bad_state");
  await ctx.env.DB.prepare("UPDATE library_item SET state = ? WHERE id = ?")
    .bind(body.state, id)
    .run();
  return new Response(null, { status: 204 });
}

/**
 * Given before the page's own scripts: localStorage and sessionStorage kept in memory and saved
 * on the hub through the page showing it; and the phone remote's scroll and Space commands.
 */
function storageShim(state: string | null): string {
  const initial = (state ?? "{}").replace(/</g, "\\u003c");
  return `<script>(function(){var S=${initial};var T=null;
function save(){clearTimeout(T);T=setTimeout(function(){try{parent.postMessage({openbaya:"state",state:JSON.stringify(S)},"*")}catch(e){}},400)}
function store(keep){var d=keep?S:{};return{get length(){return Object.keys(d).length},key:function(i){return Object.keys(d)[i]||null},
getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},
setItem:function(k,v){d[String(k)]=String(v);if(keep)save()},removeItem:function(k){delete d[String(k)];if(keep)save()},
clear:function(){for(var k in d)delete d[k];if(keep)save()}}}
try{Object.defineProperty(window,"localStorage",{value:store(true),configurable:true})}catch(e){}
try{Object.defineProperty(window,"sessionStorage",{value:store(false),configurable:true})}catch(e){}
addEventListener("message",function(e){var c=e.data&&e.data.openbaya_cmd;if(!c)return;
if(c==="scroll-down")scrollBy(0,innerHeight*0.8);else if(c==="scroll-up")scrollBy(0,-innerHeight*0.8);
else if(c==="space"){var t=document.body;t.dispatchEvent(new KeyboardEvent("keydown",{key:" ",code:"Space",keyCode:32,bubbles:true}))}});
if(location.hash.indexOf("ob-tv")>=0){var Q={},N=0,SP=false;
function fire(u,n){try{var ev=new Event(n);if(typeof u["on"+n]==="function")u["on"+n](ev)}catch(x){}}
addEventListener("message",function(e){var m=e.data&&e.data.openbaya_speech;if(!m)return;var u=Q[e.data.id];if(!u)return;
if(m==="start"){SP=true;fire(u,"start")}else{SP=false;delete Q[e.data.id];fire(u,m==="error"?"error":"end")}});
var syn={get speaking(){return SP},get pending(){return false},get paused(){return false},getVoices:function(){return[]},
speak:function(u){var id=++N;Q[id]=u;parent.postMessage({openbaya:"speak",id:id,text:String(u.text||""),lang:u.lang||"",rate:u.rate||1,pitch:u.pitch||1,volume:u.volume==null?1:u.volume},"*")},
cancel:function(){Q={};SP=false;parent.postMessage({openbaya:"speak-cancel"},"*")},pause:function(){},resume:function(){},
addEventListener:function(){},removeEventListener:function(){},onvoiceschanged:null};
try{Object.defineProperty(window,"speechSynthesis",{value:syn,configurable:true})}catch(x){}
if(!window.SpeechSynthesisUtterance)window.SpeechSynthesisUtterance=function(t){this.text=t||"";this.lang="";this.rate=1;this.pitch=1;this.volume=1}}
})();</script>`;
}

const HTML_CSP =
  "sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:";

/**
 * GET /library/file/{id}/{key}[?part=n][&download=1]: the file, a PDF page's picture, or an HTML
 * page (sandboxed, with the storage shim). Videos answer byte ranges, which iPhones need.
 */
export async function serveFile(
  request: Request,
  env: Env,
  id: string,
  key: string,
): Promise<Response> {
  const url = new URL(request.url);
  const part = Number(url.searchParams.get("part") ?? "0");
  if (!Number.isInteger(part) || part < 0 || part > MAX_PAGES) return notFound();
  const item = await env.DB.prepare(
    "SELECT id, title, type, mime, view_key, state FROM library_item WHERE id = ?",
  )
    .bind(id)
    .first<{
      id: string;
      title: string;
      type: ItemType;
      mime: string | null;
      view_key: string;
      state: string | null;
    }>();
  if (!item || !sameKey(item.view_key, key) || item.type === "youtube" || item.type === "playlist")
    return notFound();
  const { results } = await env.DB.prepare(
    "SELECT data FROM library_chunk WHERE item_id = ? AND part = ? ORDER BY seq",
  )
    .bind(id, part)
    .all<{ data: ArrayBuffer | number[] }>();
  if (!results.length) return notFound();
  const pieces = results.map((r) => new Uint8Array(r.data as ArrayBuffer));
  const total = pieces.reduce((n, p) => n + p.length, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of pieces) {
    bytes.set(p, at);
    at += p.length;
  }
  const headers = new Headers({
    "x-openbaya-frame": "1",
    "cache-control": "private, max-age=3600",
  });
  if (part === 0 && item.type === "html") {
    let html = new TextDecoder().decode(bytes);
    const shim = storageShim(item.state);
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + shim) : shim + html;
    headers.set("content-type", "text/html; charset=utf-8");
    // A sandboxed page has no origin of its own, so 'self' would match nothing: name the hub.
    headers.set("content-security-policy", `${HTML_CSP}; frame-ancestors ${url.origin}`);
    headers.set("cache-control", "no-store");
    return new Response(html, { headers });
  }
  headers.set("content-type", part > 0 ? "image/jpeg" : (item.mime ?? "application/octet-stream"));
  headers.set(
    "content-security-policy",
    `default-src 'none'; frame-ancestors ${url.origin}; sandbox`,
  );
  headers.set("accept-ranges", "bytes");
  if (url.searchParams.get("download"))
    headers.set(
      "content-disposition",
      `attachment; filename="${item.title.replace(/[^\w .-]+/g, "_").slice(0, 80)}${extension(item.mime)}"`,
    );
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : total - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : total - 1;
    start = Math.max(0, start);
    end = Math.min(total - 1, end);
    if (start > end) return new Response(null, { status: 416, headers });
    headers.set("content-range", `bytes ${start}-${end}/${total}`);
    return new Response(bytes.slice(start, end + 1), { status: 206, headers });
  }
  return new Response(bytes, { headers });
}

const extension = (mime: string | null) =>
  ({
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "text/html": ".html",
  })[mime ?? ""] ?? "";

function sameKey(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const notFound = () =>
  new Response(JSON.stringify({ error: "not_found" }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });

// ---------- Daily practice ----------

const weekday = (date: string) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;

/** Days in a row it was done, counting only its own days; today counts once it's ticked. */
export function streak(days: string[], done: Set<string>, today: string): number {
  let n = 0;
  let d = done.has(today) ? today : addDays(today, -1);
  for (let i = 0; i < 400; i++, d = addDays(d, -1)) {
    if (!days.includes(weekday(d))) continue;
    if (!done.has(d)) break;
    n++;
  }
  return n;
}

/**
 * GET /api/v0/library/daily: this person's practice for today (items with days that include
 * today, for them), with whether it's done and the streak.
 */
export async function listDaily(ctx: Ctx): Promise<Response> {
  const w = await who(ctx);
  if (!w.personId) return json({ items: [] });
  const today = localDate(new Date(), ctx.tz);
  const db = ctx.env.DB;
  const rows = (
    await db
      .prepare(
        `SELECT i.id, i.card_id, i.title, i.type, i.mime, i.size, i.pages, i.youtube_id, i.note, i.days, i.for_ids,
                i.view_key, i.thumb, i.position, i.created_at, i.updated_at,
                c.audience, c.person_id AS card_person
           FROM library_item i JOIN library_card c ON c.id = i.card_id
          WHERE i.household_id = ? AND i.days IS NOT NULL`,
      )
      .bind(ctx.householdId)
      .all<ItemRow & { audience: Audience; card_person: string | null }>()
  ).results;
  const mine = rows.filter((r) => {
    if (!(JSON.parse(r.days!) as string[]).includes(weekday(today))) return false;
    const ids = JSON.parse(r.for_ids) as string[];
    if (ids.length) return ids.includes(w.personId!);
    if (r.audience === "person") return r.card_person === w.personId;
    if (r.audience === "children") return w.role === "child";
    if (r.audience === "adults") return w.role === "adult";
    return true;
  });
  const out = [];
  for (const r of mine) {
    const { results } = await db
      .prepare("SELECT date FROM library_done WHERE item_id = ? AND person_id = ? AND date > ?")
      .bind(r.id, w.personId, addDays(today, -400))
      .all<{ date: string }>();
    const done = new Set(results.map((x) => x.date));
    out.push({
      ...itemView(r),
      done: done.has(today),
      streak: streak(JSON.parse(r.days!) as string[], done, today),
    });
  }
  return json({ date: today, items: out });
}

/** POST /api/v0/library/items/{id}/done {done: true|false, date?}: tick today's practice. */
export async function setDone(id: string, request: Request, ctx: Ctx): Promise<Response> {
  const w = await who(ctx);
  if (!w.personId) throw new HttpError(403, "phones_only", "Tick it on your phone");
  const item = await loadItem(ctx, id);
  if (!item.days) bad("not_daily");
  const body = await readJson(request);
  const today = localDate(new Date(), ctx.tz);
  const date = typeof body.date === "string" ? body.date : today;
  if (!isDate(date) || date > today || date < addDays(today, -7)) bad("bad_date");
  await ctx.env.DB.prepare(
    body.done === false
      ? "DELETE FROM library_done WHERE item_id = ? AND person_id = ? AND date = ?"
      : "INSERT OR IGNORE INTO library_done (item_id, person_id, date) VALUES (?, ?, ?)",
  )
    .bind(id, w.personId, date)
    .run();
  const { results } = await ctx.env.DB.prepare(
    "SELECT date FROM library_done WHERE item_id = ? AND person_id = ?",
  )
    .bind(id, w.personId)
    .all<{ date: string }>();
  const done = new Set(results.map((x) => x.date));
  return json({
    done: done.has(date),
    streak: streak(JSON.parse(item.days) as string[], done, today),
  });
}

// ---------- Show on TV ----------
// Each TV shows the household's cast (target '') unless a phone sent something to that TV on
// its own (target = its device id). A guest TV only ever has its own.

interface CastRow {
  target: string;
  item_id: string | null;
  page: number;
  track: number;
  playing: number;
  command: string | null;
  seq: number;
  until: string | null;
  updated_at: string;
}

const live = (c: CastRow | null): c is CastRow =>
  Boolean(c?.item_id && (!c.until || c.until >= nowIso()));

async function castRow(ctx: Ctx, target: string): Promise<CastRow | null> {
  return ctx.env.DB.prepare("SELECT * FROM library_cast WHERE household_id = ? AND target = ?")
    .bind(ctx.householdId, target)
    .first<CastRow>();
}

/** Which TV a request is about: a TV itself, or the tv a phone names ('' = every home TV). */
async function castTarget(ctx: Ctx, asked: unknown): Promise<string> {
  if (ctx.guest) return ctx.deviceId;
  if (ctx.kind === "tv" && (asked === undefined || asked === null)) {
    return live(await castRow(ctx, ctx.deviceId)) ? ctx.deviceId : "";
  }
  if (asked === undefined || asked === null || asked === "") return "";
  const tv = await ctx.env.DB.prepare(
    "SELECT id FROM device WHERE id = ? AND household_id = ? AND kind = 'tv'",
  )
    .bind(String(asked), ctx.householdId)
    .first<{ id: string }>();
  if (!tv) bad("bad_tv", "That TV isn't paired any more");
  return tv.id;
}

async function castView(ctx: Ctx, target: string): Promise<Response> {
  const c = await castRow(ctx, target);
  const elsewhere = ctx.guest || ctx.kind === "tv" ? undefined : await otherCasts(ctx, target);
  // A guest TV hears here when its end time is changed on a phone.
  const guest_until = ctx.guest ? ctx.expiresAt : undefined;
  if (!live(c)) return json({ showing: null, tv: target, elsewhere, guest_until });
  const item = await ctx.env.DB.prepare(
    `SELECT id, card_id, title, type, mime, size, pages, youtube_id, playlist, note, days, for_ids, view_key,
            thumb, position, created_at, updated_at FROM library_item WHERE id = ?`,
  )
    .bind(c.item_id)
    .first<ItemRow>();
  if (!item) return json({ showing: null, tv: target, elsewhere, guest_until });
  return json({
    showing: await withSteps(ctx, item),
    tv: target,
    page: c.page,
    track: c.track,
    playing: c.playing === 1,
    command: c.command,
    seq: c.seq,
    until: c.until,
    elsewhere,
    guest_until,
  });
}

/** A playlist as the TV needs it: each Library step with what it takes to show it. */
async function withSteps(ctx: Ctx, item: ItemRow) {
  const view = itemView(item);
  if (!item.playlist) return view;
  const steps = JSON.parse(item.playlist) as Entry[];
  const ids = steps.flatMap((e) => (e.item ? [e.item] : []));
  const rows = new Map<string, ItemRow>();
  if (ids.length) {
    const { results } = await ctx.env.DB.prepare(
      `SELECT id, card_id, title, type, mime, size, pages, youtube_id, playlist, note, days, for_ids, view_key,
              thumb, position, created_at, updated_at FROM library_item
        WHERE household_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
    )
      .bind(ctx.householdId, ...ids)
      .all<ItemRow>();
    for (const r of results) rows.set(r.id, r);
  }
  return {
    ...view,
    playlist: steps.map((e) => {
      const r = e.item ? rows.get(e.item) : undefined;
      return r ? { ...e, title: r.title, show: itemView(r) } : e;
    }),
  };
}

/** For a phone: what single TVs are showing, so it can find their remotes. */
async function otherCasts(ctx: Ctx, except: string) {
  const { results } = await ctx.env.DB.prepare(
    `SELECT c.target, d.name AS tv_name, i.title, i.id AS item_id, i.card_id FROM library_cast c
       JOIN device d ON d.id = c.target JOIN library_item i ON i.id = c.item_id
      WHERE c.household_id = ? AND c.target != '' AND c.target != ?
        AND (c.until IS NULL OR c.until >= ?) AND (d.expires_at IS NULL OR d.expires_at > ?)`,
  )
    .bind(ctx.householdId, except, nowIso(), nowIso())
    .all<{ target: string; tv_name: string; title: string; item_id: string; card_id: string }>();
  return results.map((r) => ({
    tv: r.target,
    tv_name: r.tv_name,
    title: r.title,
    item_id: r.item_id,
    card_id: r.card_id,
  }));
}

/** GET /api/v0/library/cast[?tv=]: what the TV should show now (the TV asks every few seconds). */
export async function getCast(ctx: Ctx, url: URL): Promise<Response> {
  return castView(ctx, await castTarget(ctx, url.searchParams.get("tv")));
}

/** PUT /api/v0/library/cast {item_id, minutes?, tv?}: show this on the TV, for up to so many minutes. */
export async function startCast(request: Request, ctx: Ctx): Promise<Response> {
  const body = await readJson(request);
  const target = await castTarget(ctx, body.tv ?? "");
  const item = await loadItem(ctx, text(body.item_id, 64, "bad_item"));
  const card = await loadCard(ctx, item.card_id);
  if (!sees(card, await who(ctx))) throw new HttpError(404, "not_found");
  const minutes = body.minutes === null || body.minutes === 0 ? null : Number(body.minutes ?? 30);
  if (minutes !== null && (!Number.isFinite(minutes) || minutes < 1 || minutes > 240))
    bad("bad_minutes");
  const until = minutes === null ? null : new Date(Date.now() + minutes * 60_000).toISOString();
  await ctx.env.DB.prepare(
    `INSERT INTO library_cast (household_id, target, item_id, page, track, playing, command, seq, until, updated_at)
     VALUES (?, ?, ?, 1, 0, 1, NULL, 1, ?, ?)
     ON CONFLICT (household_id, target) DO UPDATE SET item_id = excluded.item_id, page = 1, track = 0,
       playing = 1, command = NULL, seq = library_cast.seq + 1, until = excluded.until,
       updated_at = excluded.updated_at`,
  )
    .bind(ctx.householdId, target, item.id, until, nowIso())
    .run();
  if (target === "") {
    // Every home TV: take back anything a single home TV was sent, so they all show this.
    await ctx.env.DB.prepare(
      `UPDATE library_cast SET item_id = NULL, seq = seq + 1, updated_at = ?
        WHERE household_id = ? AND target IN (SELECT id FROM device WHERE household_id = ? AND guest = 0)`,
    )
      .bind(nowIso(), ctx.householdId, ctx.householdId)
      .run();
  }
  return castView(ctx, target);
}

/** PATCH /api/v0/library/cast[?tv=] {page?, track?, playing?, command?}: the phone as the TV's remote. */
export async function updateCast(request: Request, ctx: Ctx, url: URL): Promise<Response> {
  const body = await readJson(request);
  const target = await castTarget(ctx, url.searchParams.get("tv") ?? body.tv);
  const c = await castRow(ctx, target);
  if (!live(c)) throw new HttpError(409, "not_showing", "Nothing is on the TV");
  const item = await loadItem(ctx, c.item_id!);
  let page = c.page;
  if (body.page !== undefined) {
    page = Math.round(Number(body.page));
    if (!Number.isFinite(page)) bad("bad_page");
    let pages = item.pages;
    if (item.playlist) {
      const step = (JSON.parse(item.playlist) as Entry[])[c.track];
      pages = step?.item ? ((await loadItem(ctx, step.item).catch(() => null))?.pages ?? 0) : 0;
    }
    page = Math.min(Math.max(1, page), Math.max(1, pages));
  }
  let track = c.track;
  if (body.track !== undefined) {
    const tracks = item.playlist ? (JSON.parse(item.playlist) as unknown[]).length : 1;
    track = Math.round(Number(body.track));
    if (!Number.isFinite(track)) bad("bad_track");
    track = Math.min(Math.max(0, track), tracks - 1);
  }
  const command =
    body.command === undefined
      ? null
      : ["scroll-up", "scroll-down", "space", "restart"].includes(String(body.command))
        ? String(body.command)
        : bad("bad_command");
  await ctx.env.DB.prepare(
    "UPDATE library_cast SET page = ?, track = ?, playing = ?, command = ?, seq = seq + 1, updated_at = ? WHERE household_id = ? AND target = ?",
  )
    .bind(
      track !== c.track ? 1 : page,
      track,
      body.track !== undefined && track !== c.track
        ? 1
        : body.playing === undefined
          ? c.playing
          : body.playing
            ? 1
            : 0,
      command,
      nowIso(),
      ctx.householdId,
      target,
    )
    .run();
  return castView(ctx, target);
}

/** DELETE /api/v0/library/cast[?tv=]: the TV goes back to the calendar (a guest TV to waiting). */
export async function stopCast(ctx: Ctx, url: URL): Promise<Response> {
  const target = await castTarget(ctx, url.searchParams.get("tv"));
  await ctx.env.DB.prepare(
    "UPDATE library_cast SET item_id = NULL, seq = seq + 1, updated_at = ? WHERE household_id = ? AND target = ?",
  )
    .bind(nowIso(), ctx.householdId, target)
    .run();
  return new Response(null, { status: 204 });
}

/** POST /api/v0/library/plans {title, mime, thumb?}: keep an original (a menu, a term calendar) in Plans. */
export async function createPlan(request: Request, ctx: Ctx): Promise<Response> {
  await adultOnly(ctx);
  await ensureCards(ctx);
  const plans = await ctx.env.DB.prepare(
    "SELECT id FROM library_card WHERE household_id = ? AND system = 'plans'",
  )
    .bind(ctx.householdId)
    .first<{ id: string }>();
  if (!plans) bad("no_plans_card");
  const body = await readJson(request, 256 * 1024);
  const inner = new Request(request.url, {
    method: "POST",
    body: JSON.stringify({ ...body, card_id: plans.id }),
  });
  return createItem(inner, ctx);
}
