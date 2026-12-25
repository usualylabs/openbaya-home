// The weekly statement: receipts wait here until the bank's lines arrive, then each line, its
// receipt and what the family added in the Excel sheet become one entry.
//   GET    money/waiting               receipts waiting, and entries already here that they fit
//   POST   money/waiting               one more (then its photos: POST money/waiting/{id}/files)
//   POST   money/waiting/{id}/entry    paid in cash, or anything else no statement will show
//   POST   money/waiting/{id}/join     it's an entry that's already here
//   POST   money/statement/check       what each bank line is
//   POST   money/statement/{id}/rows   the lines, between imports.ts's own start and finish
// The other import (imports.ts) is for moving in from other apps, and works as it always has.
import { isDate } from "../time";
import {
  HttpError,
  bad,
  json,
  newId,
  nowIso,
  objects,
  optString,
  readJson,
  reqString,
} from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { allRates, convert, receiptBody } from "./everyday";
import { WEEKLY, finishImport, startImport, visibleAccounts } from "./imports";
import {
  matchHeld,
  matchLike,
  matchReceipts,
  sameShop,
  type Held,
  type Line,
  type Waiting,
} from "./match";
import { createTxnRow } from "./model";
import { hiddenAccounts, touchesHidden, visible } from "./privacy";
import {
  commit,
  effect,
  joinStatements,
  noteStatement,
  onlyIf,
  runBatch,
  type Join,
  type Row,
} from "./store";

const MOST_WAITING = 500;
const MAX_LINES = 1000;
const MAX_ROWS = 300;
const BIG = 2 * 1024 * 1024;

interface WaitingRow {
  id: string;
  person_id: string | null;
  owner_id: string | null;
  refund: number;
  date: string;
  amount_minor: number | null;
  shop: string | null;
  payee_id: string | null;
  category_id: string | null;
  items: string | null;
  note: string | null;
  return_by: string | null;
  state: string;
  created_at: string;
  updated_at: string;
}
const COLS =
  "id, person_id, owner_id, refund, date, amount_minor, shop, payee_id, category_id, items, note, return_by, state, created_at, updated_at";

/** The receipts this adult can see: the family's, and their own private ones. */
async function waitingRows(ctx: MoneyCtx): Promise<WaitingRow[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT ${COLS} FROM money_waiting
      WHERE household_id = ? AND state = 'waiting' AND (owner_id IS NULL OR owner_id = ?)
      ORDER BY date DESC, created_at DESC LIMIT ${MOST_WAITING}`,
  )
    .bind(ctx.householdId, ctx.personId)
    .all<WaitingRow>();
  return results;
}
const asWaiting = (w: WaitingRow): Waiting => ({ ...w, refund: !!w.refund });

async function oneWaiting(ctx: MoneyCtx, id: string, state = "waiting"): Promise<WaitingRow> {
  const w = await ctx.env.DB.prepare(
    `SELECT ${COLS} FROM money_waiting WHERE id = ? AND household_id = ? AND (owner_id IS NULL OR owner_id = ?)`,
  )
    .bind(id, ctx.householdId, ctx.personId)
    .first<WaitingRow>();
  if (!w) throw new HttpError(404, "not_found");
  if (w.state !== state)
    throw new HttpError(
      409,
      "changed_since",
      w.state === "joined"
        ? "That receipt is with its entry already."
        : w.state === "removed"
          ? "That receipt was removed."
          : "That receipt is waiting already.",
    );
  return w;
}

/** Other devices hear that the pile changed; a private receipt's own adult is the only one told. */
const heard = (ctx: MoneyCtx, w: { id: string; owner_id: unknown }, did: Did, what: string) =>
  w.owner_id ? [] : [noteStatement(ctx, "waiting", w.id, did, what)];
type Did = "added" | "changed" | "deleted";
const say = (w: { shop: unknown; date: unknown; amount_minor: unknown }) =>
  [
    w.shop || "a receipt",
    w.amount_minor == null ? null : (Number(w.amount_minor) / 100).toFixed(2),
    `on ${String(w.date)}`,
  ]
    .filter(Boolean)
    .join(" ");

/** GET money/waiting */
export async function listWaiting(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const rows = await waitingRows(ctx);
  if (!rows.length) return json({ waiting: [] });
  const db = ctx.env.DB;
  const ids = JSON.stringify(rows.map((w) => w.id));
  const [files, fits] = await db.batch([
    db
      .prepare(
        `SELECT id, waiting_id, mime, size FROM money_waiting_file
          WHERE waiting_id IN (SELECT value FROM json_each(?)) ORDER BY created_at`,
      )
      .bind(ids),
    // Entries already here for the same amount in the days after, with no receipt of their own.
    db
      .prepare(
        `SELECT w.id AS waiting_id, t.id, t.date, t.payee_id, t.account_id, t.description
           FROM money_waiting w JOIN money_txn t ON t.household_id = w.household_id
             AND t.date BETWEEN date(w.date, '-1 day') AND date(w.date, '+5 days')
             AND t.amount_minor = w.amount_minor AND t.to_finish = 0
             AND t.type = CASE w.refund WHEN 1 THEN 'income' ELSE 'expense' END
           JOIN money_account a ON a.id = t.account_id
          WHERE w.id IN (SELECT value FROM json_each(?1)) AND (a.owner_id IS NULL OR a.owner_id = ?2)
            AND (w.owner_id IS NULL OR a.owner_id = w.owner_id)
            AND NOT EXISTS (SELECT 1 FROM money_receipt r WHERE r.txn_id = t.id)
          ORDER BY t.date LIMIT 300`,
      )
      .bind(ids, ctx.personId),
  ]);
  type Of = Record<string, unknown> & { waiting_id: string };
  const of = (list: unknown[], id: string) =>
    (list as Of[]).filter((x) => x.waiting_id === id).map(({ waiting_id: _, ...x }) => x);
  return json({
    waiting: rows.map((w) => ({
      ...w,
      mine: w.person_id === ctx.personId,
      items: w.items ? (JSON.parse(w.items) as unknown) : [],
      files: of(files!.results, w.id),
      fits: of(fits!.results, w.id).slice(0, 3),
    })),
  });
}

/** Checks what was sent for a receipt and puts it on the row. */
async function waitingFields(ctx: MoneyCtx, body: Record<string, unknown>, r: Row): Promise<void> {
  const text = (k: string, max: number) =>
    body[k] === null ? null : (optString(body, k, max) ?? null);
  if (body.date !== undefined) {
    if (!isDate(body.date)) bad("bad_date");
    r.date = body.date;
  }
  if (body.amount_minor !== undefined) {
    const a = body.amount_minor;
    if (a !== null && (typeof a !== "number" || !Number.isInteger(a) || a <= 0 || a > 1e11))
      bad("bad_amount_minor", "Check the total");
    r.amount_minor = a;
  }
  if (body.refund !== undefined) r.refund = body.refund === true ? 1 : 0;
  if (body.shop !== undefined) r.shop = text("shop", 120);
  if (body.note !== undefined) r.note = text("note", 500);
  if (body.private !== undefined) r.owner_id = body.private === true ? ctx.personId : null;
  if (body.return_by !== undefined) {
    if (body.return_by !== null && !isDate(body.return_by)) bad("bad_return_by");
    r.return_by = body.return_by;
  }
  if (body.items !== undefined) {
    const items = body.items === null ? [] : objects(body.items, "bad_items");
    if (items.length > 100) bad("bad_items");
    r.items = items.length
      ? JSON.stringify(
          items.map((it) => {
            const price = it.price_minor;
            if (typeof price !== "number" || !Number.isInteger(price) || Math.abs(price) > 1e11)
              bad("bad_items");
            return { name: reqString(it, "name", 120), price_minor: price, category_id: null };
          }),
        )
      : null;
  }
  for (const [k, table] of [
    ["payee_id", "money_payee"],
    ["category_id", "money_category"],
  ] as const) {
    if (body[k] === undefined) continue;
    if (body[k] !== null) {
      const there =
        typeof body[k] === "string" &&
        (await ctx.env.DB.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND household_id = ?`)
          .bind(body[k], ctx.householdId)
          .first());
      if (!there) bad(`bad_${k}`);
    }
    r[k] = body[k];
  }
}

const shown = (r: Row) => ({
  ...r,
  items: r.items ? (JSON.parse(String(r.items)) as unknown) : [],
});

/** POST money/waiting */
export async function addWaiting(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const db = ctx.env.DB;
  const now = nowIso();
  const n = await db
    .prepare("SELECT COUNT(*) AS n FROM money_waiting WHERE household_id = ? AND state = 'waiting'")
    .bind(ctx.householdId)
    .first<{ n: number }>();
  if ((n?.n ?? 0) >= MOST_WAITING)
    throw new HttpError(
      413,
      "too_many_waiting",
      `${MOST_WAITING} receipts are waiting. Import a statement, or remove some, first.`,
    );
  const row: Row = {
    id: newId(),
    household_id: ctx.householdId,
    person_id: ctx.personId,
    owner_id: null,
    refund: 0,
    date: todayOf(ctx),
    amount_minor: null,
    shop: null,
    payee_id: null,
    category_id: null,
    items: null,
    note: null,
    return_by: null,
    state: "waiting",
    created_at: now,
    updated_at: now,
  };
  await waitingFields(ctx, body, row);
  const cols = Object.keys(row);
  await db.batch([
    db
      .prepare(
        `INSERT INTO money_waiting (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
      )
      .bind(...cols.map((c) => row[c])),
    // Ones removed over a month ago are past wanting back, and their photos take up room.
    db
      .prepare(
        "DELETE FROM money_waiting WHERE household_id = ? AND state = 'removed' AND updated_at < ?",
      )
      .bind(ctx.householdId, new Date(Date.now() - 31 * 86400000).toISOString()),
    ...heard(ctx, { id: String(row.id), owner_id: row.owner_id }, "added", say(row as never)),
  ]);
  return json({ ...shown(row), files: [], fits: [] }, 201);
}

/** PATCH money/waiting/{id} */
export async function updateWaiting(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const w = await oneWaiting(ctx, id);
  const row: Row = { ...w };
  await waitingFields(ctx, await readJson(request), row);
  // Only the adult who added it can keep it from the other, who may have seen it already.
  if (row.owner_id && !w.owner_id && w.person_id !== ctx.personId)
    throw new HttpError(403, "not_yours", "Only the one who added it can make it private");
  row.updated_at = nowIso();
  row.batch_id = null; // an earlier Undo no longer has a say in it
  const sets = [
    "refund",
    "date",
    "amount_minor",
    "shop",
    "payee_id",
    "category_id",
    "items",
    "note",
    "return_by",
    "owner_id",
    "updated_at",
    "batch_id",
  ];
  const db = ctx.env.DB;
  await runBatch(db, [
    onlyIf(
      db,
      "(SELECT updated_at FROM money_waiting WHERE id = ? AND state = 'waiting') IS ?",
      id,
      w.updated_at,
    ),
    db
      .prepare(`UPDATE money_waiting SET ${sets.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
      .bind(...sets.map((c) => row[c] ?? null), id),
    ...heard(ctx, row as never, "changed", say(row as never)),
    // Kept to one adult from now on: what the family's history said about it goes too.
    ...(row.owner_id && !w.owner_id
      ? [
          db
            .prepare(
              "DELETE FROM money_history WHERE household_id = ? AND entity = 'waiting' AND entity_id = ?",
            )
            .bind(ctx.householdId, id),
        ]
      : []),
  ]);
  return json(shown(row));
}

/** DELETE money/waiting/{id}: set aside for a month, so it can be put back. */
export async function removeWaiting(id: string, ctx: MoneyCtx): Promise<Response> {
  const w = await oneWaiting(ctx, id);
  const db = ctx.env.DB;
  await db.batch([
    db
      .prepare(
        "UPDATE money_waiting SET state = 'removed', batch_id = NULL, updated_at = ? WHERE id = ? AND state = 'waiting'",
      )
      .bind(nowIso(), id),
    ...heard(ctx, w, "deleted", say(w)),
  ]);
  return json({ id });
}

/** POST money/waiting/{id}/restore */
export async function restoreWaiting(id: string, ctx: MoneyCtx): Promise<Response> {
  const w = await oneWaiting(ctx, id, "removed");
  const db = ctx.env.DB;
  await db.batch([
    db
      .prepare(
        "UPDATE money_waiting SET state = 'waiting', updated_at = ? WHERE id = ? AND state = 'removed'",
      )
      .bind(nowIso(), id),
    ...heard(ctx, w, "added", say(w)),
  ]);
  return json({ id });
}

/** POST money/waiting/{id}/files (the record or photo as the body) */
export async function addWaitingFile(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  await oneWaiting(ctx, id);
  const { mime, data } = await receiptBody(request, ctx);
  const fid = newId();
  // Still waiting when it's written: a statement may have taken the receipt while it uploaded.
  const res = await ctx.env.DB.prepare(
    `INSERT INTO money_waiting_file (id, household_id, waiting_id, mime, size, data, created_at)
       SELECT ?1, ?2, id, ?4, ?5, ?6, ?7 FROM money_waiting WHERE id = ?3 AND state = 'waiting'`,
  )
    .bind(fid, ctx.householdId, id, mime, data.byteLength, new Uint8Array(data), nowIso())
    .run();
  if (!res.meta.changes)
    throw new HttpError(409, "changed_since", "That receipt is with its entry already.");
  return json({ id: fid, size: data.byteLength }, 201);
}

/** GET money/waiting-files/{id} */
export async function getWaitingFile(fid: string, ctx: MoneyCtx): Promise<Response> {
  const r = await ctx.env.DB.prepare(
    `SELECT f.mime, f.data FROM money_waiting_file f JOIN money_waiting w ON w.id = f.waiting_id
      WHERE f.id = ? AND f.household_id = ? AND (w.owner_id IS NULL OR w.owner_id = ?)`,
  )
    .bind(fid, ctx.householdId, ctx.personId)
    .first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!r) throw new HttpError(404, "not_found");
  return new Response(new Uint8Array(r.data as ArrayBuffer), {
    headers: {
      "content-type": r.mime,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/** The family's payee of this name (or another name of theirs), or null. */
async function payeeNamed(ctx: MoneyCtx, name: string): Promise<Row | null> {
  return ctx.env.DB.prepare(
    `SELECT id, default_category_id FROM money_payee WHERE household_id = ?1 AND (lower(name) = lower(?2)
        OR EXISTS (SELECT 1 FROM json_each(aliases) WHERE lower(value) = lower(?2))) LIMIT 1`,
  )
    .bind(ctx.householdId, name)
    .first<Row>();
}

/**
 * POST money/waiting/{id}/entry {account_id, category_id?}: an entry of its own, for what no
 * statement will ever show. Undo sends the receipt back to waiting.
 */
export async function waitingEntry(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const w = await oneWaiting(ctx, id);
  if (!w.amount_minor) bad("missing_amount_minor", "Add the total first");
  await keepPrivate(ctx, w, body.account_id);
  const payee = w.payee_id
    ? await ctx.env.DB.prepare("SELECT id, default_category_id FROM money_payee WHERE id = ?")
        .bind(w.payee_id)
        .first<Row>()
    : w.shop
      ? await payeeNamed(ctx, w.shop)
      : null;
  let payeeId = (payee?.id as string) ?? null;
  const batch = newId();
  const s = await createTxnRow(ctx, {
    type: w.refund ? "income" : "expense",
    account_id: body.account_id,
    amount_minor: w.amount_minor,
    date: w.date,
    payee_id: payeeId,
    category_id:
      body.category_id !== undefined
        ? body.category_id
        : (w.category_id ??
          (w.refund ? await refunds(ctx) : ((payee?.default_category_id as string) ?? null))),
    items: w.items ? JSON.parse(w.items) : null,
    note: w.note,
    return_by: w.return_by,
    source: "receipt",
  });
  // The list of shops is the family's, so a private receipt's new shop is only the entry's wording.
  if (!payeeId && w.shop && w.owner_id) s.row.description = w.shop;
  else if (!payeeId && w.shop) {
    // Made on its own, as when a shop is typed on an entry: Undo leaves it for next time.
    payeeId = newId();
    const row: Row = {
      id: payeeId,
      household_id: ctx.householdId,
      name: w.shop,
      kind: "payee",
      aliases: "[]",
      default_category_id: null,
      default_account_id: null,
      hidden: 0,
      updated_at: nowIso(),
    };
    await commit(ctx, [
      { entity: "payee", id: payeeId, before: null, after: { row }, summary: w.shop },
    ]);
    s.row.payee_id = payeeId;
  }
  const txn = String(s.row.id);
  await commit(
    ctx,
    [{ entity: "txn", id: txn, before: null, after: s, summary: `receipt ${say(w)}` }],
    {
      batchId: batch,
      also: joinStatements(
        ctx.env.DB,
        [{ id, txn_id: txn }],
        { batch_id: batch },
        String(s.row.created_at),
      ),
    },
  );
  return json({ id: txn, batch_id: batch }, 201);
}
/** A receipt only one adult sees never lands in an account they share. */
async function keepPrivate(ctx: MoneyCtx, w: WaitingRow, account: unknown): Promise<void> {
  if (!w.owner_id) return;
  const acc = (await visibleAccounts(ctx)).find((a) => a.id === account);
  if (!mayJoin(w, acc?.owner_id ?? null))
    throw new HttpError(
      409,
      "private_receipt",
      "Only you see this receipt, and that account is shared. Choose one of your private accounts, or let the family see it first.",
    );
}
async function refunds(ctx: MoneyCtx): Promise<string | null> {
  const r = await ctx.env.DB.prepare(
    "SELECT id FROM money_category WHERE household_id = ? AND kind = 'income' AND name = 'Refunds' LIMIT 1",
  )
    .bind(ctx.householdId)
    .first<{ id: string }>();
  return r?.id ?? null;
}

/** POST money/waiting/{id}/join {txn_id}: this receipt is that entry's. Fills only what's empty. */
export async function joinWaiting(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const w = await oneWaiting(ctx, id);
  const txn = reqString(body, "txn_id", 64);
  const before = await visible(ctx, "txn", txn);
  await keepPrivate(ctx, w, before.row.account_id);
  const after = { ...before, row: { ...before.row } };
  const payee = w.payee_id ?? (w.shop ? ((await payeeNamed(ctx, w.shop))?.id ?? null) : null);
  Object.assign(
    after.row,
    blanks(before.row, {
      payee_id: payee,
      category_id: before.splits?.length ? null : w.category_id,
      note: w.note,
      items: w.items,
      return_by: w.return_by,
    }),
    { updated_at: nowIso() },
  );
  const batch = newId();
  await commit(
    ctx,
    [{ entity: "txn", id: txn, before, after, summary: `receipt joined: ${say(w)}` }],
    {
      batchId: batch,
      also: joinStatements(
        ctx.env.DB,
        [{ id, txn_id: txn }],
        { batch_id: batch },
        String(after.row.updated_at),
      ),
    },
  );
  return json({ id: txn, batch_id: batch });
}

/** What `more` has that the entry hasn't. Nothing already there is ever replaced. */
function blanks(row: Row, more: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(more))
    if (v !== null && v !== undefined && v !== "" && (row[k] === null || row[k] === undefined))
      if (
        !["transfer", "adjustment"].includes(String(row.type)) ||
        !["payee_id", "category_id"].includes(k)
      )
        out[k] = v;
  return out;
}

// ---------- the statement ----------

type CheckLine = Line & { fingerprint: string };

/** POST money/statement/check {account_id, lines: [{date, amount_minor, text, payee_id, fingerprint}]} */
export async function checkStatement(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, BIG);
  const acc = (await visibleAccounts(ctx)).find((a) => a.id === body.account_id);
  if (!acc) bad("bad_account_id", "Choose the account this statement is for");
  const lines = objects(body.lines, "bad_lines") as unknown as CheckLine[];
  if (lines.length > MAX_LINES)
    bad("bad_lines", `Up to ${MAX_LINES} lines at once: use Import for a longer history`);
  for (const l of lines)
    if (
      !isDate(l.date) ||
      !Number.isInteger(l.amount_minor) ||
      typeof l.fingerprint !== "string" ||
      typeof l.text !== "string" ||
      l.text.length > 1000
    )
      bad("bad_lines");
  const at = nowIso(); // anything added from now on hasn't been compared: the save is refused
  if (!lines.length) return json({ at, results: [] });
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const hidden = await hiddenAccounts(ctx);
  const dates = lines.map((l) => l.date).sort();
  const shift = (d: string, n: number) =>
    new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
  const [keyed, held, due] = await db.batch([
    db
      .prepare(
        `SELECT id, import_key AS k FROM money_txn WHERE household_id = ?1 AND account_id = ?2
            AND import_key IN (SELECT json_extract(value, '$.fingerprint') FROM json_each(?3))
          ORDER BY created_at, id`,
      )
      .bind(hh, acc.id, JSON.stringify(lines.map((l) => ({ fingerprint: l.fingerprint })))),
    db
      .prepare(
        `SELECT id, date, payee_id, type = 'transfer' AS transfer, received_minor IS NOT NULL AS approx,
                import_key IS NOT NULL AS keyed, COALESCE(description, '') AS text,
                CASE WHEN type IN ('income','adjustment') THEN amount_minor ELSE -amount_minor END AS amount_minor
           FROM money_txn WHERE household_id = ?1 AND account_id = ?2 AND date BETWEEN ?3 AND ?4
         UNION ALL
         SELECT id, date, NULL, 1, received_minor IS NOT NULL, 0, '', COALESCE(received_minor, amount_minor)
           FROM money_txn WHERE household_id = ?1 AND transfer_account_id = ?2
            AND type = 'transfer' AND date BETWEEN ?3 AND ?4`,
      )
      .bind(hh, acc.id, shift(dates[0]!, -6), shift(dates.at(-1)!, 4)),
    db
      .prepare(
        "SELECT id, template, next_date FROM money_recurring WHERE household_id = ? AND active = 1",
      )
      .bind(hh),
  ]);
  type Status = "new" | "imported" | "entered" | "bill";
  interface Result {
    status: Status;
    txn_id: string | null;
    recurring_id: string | null;
    /** The due bill's own details, for what the line doesn't say. */
    bill?: Row;
    /** An entry imported before, that this may be under other wording. */
    like?: Row;
  }
  const results: Result[] = lines.map(() => ({ status: "new", txn_id: null, recurring_id: null }));

  // Imported before: two alike in the file and one in Money is one new.
  const byKey = new Map<string, string[]>();
  for (const k of keyed!.results as { id: string; k: string }[])
    byKey.set(k.k, [...(byKey.get(k.k) ?? []), k.id]);
  const known = new Set((keyed!.results as { id: string }[]).map((k) => k.id));
  lines.forEach((l, i) => {
    const id = byKey.get(l.fingerprint)?.shift();
    if (id) results[i] = { status: "imported", txn_id: id, recurring_id: null };
  });

  // Entered another way, or the other side of a transfer already here.
  const open = () => lines.map((l, i) => (results[i]!.status === "new" ? l : null));
  const rowsHeld = (
    held!.results as (Omit<Held, "transfer" | "approx"> & {
      transfer: number;
      approx: number;
      keyed: number;
      text: string;
    })[]
  ).filter((e) => !known.has(e.id));
  matchHeld(
    open(),
    rowsHeld
      .filter((e) => !e.keyed || e.transfer)
      .map((e) => ({ ...e, transfer: !!e.transfer, approx: !!e.approx })),
  ).forEach((id, i) => {
    if (id) results[i] = { status: "entered", txn_id: id, recurring_id: null };
  });

  // Imported before from another kind of file, or reworded by the bank since.
  const pool = rowsHeld.filter((e) => e.keyed && !e.transfer);
  matchLike(open(), pool).forEach((id, i) => {
    const e = id && pool.find((x) => x.id === id);
    if (e) results[i]!.like = { id: e.id, date: e.date, text: e.text };
  });

  // A bill that's due, for about this much.
  const bills = (due!.results as { id: string; template: string; next_date: string }[])
    .map((b) => ({ ...b, t: JSON.parse(b.template) as Row, used: false }))
    .filter((b) => !touchesHidden(b.t, hidden));
  lines.forEach((l, i) => {
    if (results[i]!.status !== "new" || results[i]!.like) return;
    const b = bills.find((x) => {
      const amount = Number(x.t.amount_minor);
      return (
        !x.used &&
        x.t.account_id === acc.id &&
        Math.abs(Date.parse(x.next_date) - Date.parse(l.date)) <= 7 * 86400000 &&
        Math.sign(l.amount_minor) === (x.t.type === "income" ? 1 : -1) &&
        Math.abs(Math.abs(l.amount_minor) - amount) <= Math.max(100, amount * 0.1)
      );
    });
    if (b) {
      b.used = true;
      const { type, payee_id, category_id, transfer_account_id } = b.t;
      const bill = {
        type,
        payee_id: payee_id ?? null,
        category_id: category_id ?? null,
        transfer_account_id: transfer_account_id ?? null,
      };
      results[i] = { status: "bill", txn_id: null, recurring_id: b.id, bill };
    }
  });

  // What those entries have already, and whether a receipt is wanted.
  const here = results.map((r) => r.txn_id).filter((x): x is string => !!x);
  const { results: txns } = here.length
    ? await db
        .prepare(
          `SELECT t.id, t.type, t.date, t.payee_id, t.category_id, t.note, t.account_id, t.transfer_account_id,
                  t.amount_minor, t.received_minor, t.import_key IS NOT NULL AS keyed,
                  (SELECT json_group_array(tag_id) FROM money_txn_tag g WHERE g.txn_id = t.id) AS tags,
                  EXISTS (SELECT 1 FROM money_split s WHERE s.txn_id = t.id) AS split,
                  EXISTS (SELECT 1 FROM money_receipt r WHERE r.txn_id = t.id) AS receipt
             FROM money_txn t WHERE t.id IN (SELECT value FROM json_each(?))`,
        )
        .bind(JSON.stringify(here))
        .all<Row>()
    : { results: [] as Row[] };
  // The other side is the other adult's own account: it's here already, and that's all that's said.
  const unseen = new Set(txns.filter((t) => touchesHidden(t, hidden)).map((t) => String(t.id)));
  const blind = results.map((r) => !!r.txn_id && unseen.has(r.txn_id));
  results.forEach((_, i) => {
    if (blind[i]) results[i] = { status: "imported", txn_id: null, recurring_id: null };
  });
  const entry = new Map(
    txns.map((t) => [
      String(t.id),
      {
        ...t,
        tags: JSON.parse(String(t.tags)) as string[],
        split: !!t.split,
        receipt: !!t.receipt,
        keyed: !!t.keyed,
        pending: t.status === "pending",
        // This account's side of it, which may have been worked out from a rate.
        amount_minor:
          t.account_id === acc.id ? t.amount_minor : (t.received_minor ?? t.amount_minor),
      },
    ]),
  );

  const waiting = (await waitingRows(ctx)).filter((w) => mayJoin(w, acc.owner_id)).map(asWaiting);
  const wanting = lines.map((l, i) => {
    const e = results[i]!.txn_id ? (entry.get(results[i]!.txn_id!) as Row | undefined) : null;
    return blind[i] || (e && (e.receipt || e.type === "transfer")) ? null : l;
  });
  const receipts = matchReceipts(wanting, waiting);
  // A receipt's total has no currency of its own, so on an account in another one it's only offered.
  if (acc.currency !== (await baseCurrency(ctx)))
    for (const m of receipts)
      if (m.sure) {
        m.maybe = [m.sure, ...m.maybe];
        m.sure = null;
      }
  return json({
    at,
    results: results.map((r, i) => {
      const m = receipts[i]!;
      const w = m.sure ? waiting.find((x) => x.id === m.sure)! : null;
      return {
        ...r,
        entry: r.txn_id ? (entry.get(r.txn_id) ?? null) : null,
        receipt: m.sure,
        // The amount and days fit, but the names don't look alike.
        named: w ? !w.shop || sameShop(lines[i]!, w) : true,
        maybe: m.maybe,
      };
    }),
  });
}

async function baseCurrency(ctx: MoneyCtx): Promise<string> {
  const s = await ctx.env.DB.prepare(
    "SELECT base_currency FROM money_settings WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ base_currency: string }>();
  return s?.base_currency ?? "GBP";
}

/** A private receipt joins only its adult's private accounts: a shared one would show it. */
const mayJoin = (w: { owner_id: string | null }, accountOwner: string | null) =>
  !w.owner_id || w.owner_id === accountOwner;

/** POST money/statement {file_name, account_id, names}: matches or makes the shops and tags it names. */
export async function startStatement(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, BIG);
  const names = (body.names ?? {}) as Record<string, unknown>;
  // Known from the start, so even one given up half-way never shows the other adult its name.
  const acc = (await visibleAccounts(ctx)).find((a) => a.id === body.account_id);
  if (!acc) bad("bad_account_id", "Choose the account this statement is for");
  return startImport(
    new Request("https://hub/", {
      method: "POST",
      body: JSON.stringify({
        file_name: body.file_name,
        source: WEEKLY,
        names: { payees: names.payees, tags: names.tags },
      }),
    }),
    ctx,
    !!acc.owner_id,
  );
}

/** What an entry looked like before the statement filled it in. */
export interface Merged {
  id: string;
  before: Row;
  tagged: string[];
  stamp: string;
  /** What it did to the accounts, when a transfer between currencies took the bank's figure. */
  moved?: Record<string, number>;
}

/**
 * POST money/statement/{id}/rows {already, at, rows}: each line as a new entry, or filled into the one
 * that's there (`merge`), with its receipt. `already` is how many this import has added, so the
 * same rows sent twice (a lost answer) aren't added twice. `at` is when they were checked: if the
 * account has had the same amount from anyone else since, the statement is checked again first.
 */
export async function addStatementRows(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const imp = await db
    .prepare(
      "SELECT state, source, person_id, merged FROM money_import WHERE id = ? AND household_id = ?",
    )
    .bind(id, hh)
    .first<{ state: string; source: string; person_id: string; merged: string | null }>();
  if (!imp || imp.source !== WEEKLY || imp.person_id !== ctx.personId)
    throw new HttpError(404, "not_found");
  if (imp.state !== "open") throw new HttpError(409, "import_closed", "That import is finished");
  const body = await readJson(request, BIG);
  const rows = objects(body.rows, "bad_rows");
  if (!rows.length || rows.length > MAX_ROWS) bad("bad_rows", `1 to ${MAX_ROWS} rows at once`);
  const at = reqString(body, "at", 40);
  const accs = new Map((await visibleAccounts(ctx)).map((a) => [a.id, a]));
  const rates = rows.some((r) => r.type === "transfer") ? await allRates(ctx) : [];
  const waiting = new Map((await waitingRows(ctx)).map((w) => [w.id, w]));
  const mergeIds = rows.map((r) => r.merge).filter((x): x is string => typeof x === "string");
  if (new Set(mergeIds).size !== mergeIds.length) bad("bad_rows", "One entry can't be two lines");
  const { results: there } = mergeIds.length
    ? await db
        .prepare(
          `SELECT t.*, EXISTS (SELECT 1 FROM money_split s WHERE s.txn_id = t.id) AS split,
                  EXISTS (SELECT 1 FROM money_txn_tag g WHERE g.txn_id = t.id) AS tagged
             FROM money_txn t WHERE t.household_id = ? AND t.id IN (SELECT value FROM json_each(?))`,
        )
        .bind(hh, JSON.stringify(mergeIds))
        .all<Row>()
    : { results: [] as Row[] };
  const hidden = await hiddenAccounts(ctx);
  const have = new Map(there.map((t) => [String(t.id), t]));

  const now = nowIso();
  const added: Row[] = [];
  const filled: Row[] = [];
  const merged: Merged[] = [];
  const tagRows: { txn_id: string; tag_id: string }[] = [];
  const joins: Join[] = [];
  const shifts: Record<string, number>[] = [];
  const touched = new Set<string>();
  rows.forEach((r, i) => {
    const fail = (why: string): never => bad("bad_rows", `Line ${i + 1}: ${why}`);
    const acc = accs.get(String(r.account_id)) ?? fail("account");
    const w = r.receipt ? waiting.get(String(r.receipt)) : undefined;
    if (r.receipt && (!w || !mayJoin(w, acc.owner_id)))
      throw new HttpError(
        409,
        "changed_since",
        "One of the receipts isn't waiting any more. Check the statement again.",
      );
    if (r.receipt && joins.some((j) => j.id === r.receipt)) fail("receipt used twice");
    const tags = Array.isArray(r.tag_ids)
      ? [...new Set(r.tag_ids.filter((t): t is string => typeof t === "string"))].slice(0, 20)
      : [];
    const note = optString(r, "note", 500) ?? w?.note ?? null;
    const description = cut(r.description, 500);
    const key = reqString(r, "fingerprint", 40);
    touched.add(acc.id);
    if (r.merge) {
      const t = have.get(String(r.merge));
      if (!t || touchesHidden(t, hidden) || ![t.account_id, t.transfer_account_id].includes(acc.id))
        throw new HttpError(
          409,
          "changed_since",
          "An entry it adds to has changed or gone. Check the statement again.",
        );
      const more = blanks(t, {
        payee_id: r.payee_id ?? null,
        category_id: t.split ? null : (r.category_id ?? null),
        note,
        description,
        items: w?.items ?? null,
        return_by: w?.return_by ?? null,
        // From now on it's known as this line, and a later statement passes over it.
        import_key: t.type === "transfer" && t.account_id !== acc.id ? null : key,
      });
      if (t.status === "pending") more.status = "cleared";
      // Between two currencies, the bank's own figure replaces the one worked out from a rate.
      const side = t.account_id === acc.id ? "amount_minor" : "received_minor";
      const real = Number(r.amount_minor);
      let shift: Record<string, number> | undefined;
      if (
        t.type === "transfer" &&
        t.received_minor !== null &&
        Number.isInteger(real) &&
        real > 0 &&
        real !== t[side] &&
        Math.abs(real - Number(t[side])) <= real * 0.05
      ) {
        more[side] = real;
        const was = effect(t);
        shift = Object.fromEntries(
          [...effect({ ...t, [side]: real })].map(([a, n]) => [a, n - (was.get(a) ?? 0)]),
        );
        shifts.push(shift);
      }
      const tagged = t.tagged ? [] : tags;
      for (const tag_id of tagged) tagRows.push({ txn_id: String(t.id), tag_id });
      merged.push({
        id: String(t.id),
        before: {
          ...Object.fromEntries(Object.keys(more).map((k) => [k, t[k] ?? null])),
          updated_at: t.updated_at,
        },
        tagged,
        stamp: now,
        ...(shift ? { moved: shift } : {}),
      });
      filled.push({
        id: t.id,
        ...Object.fromEntries(FILL.map((k) => [k, more[k] ?? t[k] ?? null])),
      });
      if (w) joins.push({ id: w.id, txn_id: String(t.id) });
      return;
    }
    const type = String(r.type);
    if (!["expense", "income", "transfer"].includes(type)) fail("type");
    const amount = r.amount_minor;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0 || amount > 1e11)
      return fail("amount");
    if (!isDate(r.date)) fail("date");
    const other = type === "transfer" ? accs.get(String(r.transfer_account_id)) : undefined;
    if (type === "transfer" && (!other || other.id === acc.id)) fail("choose the other account");
    let received: number | null = null;
    let sent = amount;
    if (other) {
      touched.add(other.id);
      if (other.currency !== acc.currency) {
        // The line says what this account saw; the other side is worked out from the rate.
        const far = convert(amount, acc.currency, other.currency, rates, String(r.date));
        if (!far)
          return fail(
            `a transfer between ${acc.currency} and ${other.currency} needs an exchange rate (Money, Settings, Currencies)`,
          );
        [sent, received] = r.incoming ? [far, amount] : [amount, far];
      }
    }
    const txn = newId();
    const [from, to] = other ? (r.incoming ? [other.id, acc.id] : [acc.id, other.id]) : [acc.id];
    for (const tag_id of tags) tagRows.push({ txn_id: txn, tag_id });
    if (w && type === "transfer") fail("a transfer has no receipt");
    if (w) joins.push({ id: w.id, txn_id: txn });
    added.push({
      id: txn,
      type,
      account_id: from,
      transfer_account_id: to ?? null,
      amount_minor: sent,
      received_minor: received,
      date: r.date,
      payee_id: type === "transfer" ? null : (r.payee_id ?? null),
      category_id: type === "transfer" ? null : (r.category_id ?? null),
      note,
      description,
      items: w?.items ?? null,
      return_by: w?.return_by ?? null,
      // Kept against the account the line is from; the other side finds it as a transfer.
      import_key: r.incoming && other ? null : key,
    });
  });

  const own = (table: string, col: string) =>
    `CASE WHEN json_extract(value, '$.${col}') IN (SELECT id FROM ${table} WHERE household_id = ?1) THEN json_extract(value, '$.${col}') END`;
  const moved = new Map<string, number>();
  for (const [a, n] of [...added.flatMap((t) => [...effect(t)]), ...shifts.flatMap(Object.entries)])
    moved.set(a, (moved.get(a) ?? 0) + Number(n));
  const isPrivate = [...touched].some((a) => accs.get(a)?.owner_id);
  const stmts: D1PreparedStatement[] = [
    onlyIf(
      db,
      `(SELECT COUNT(*) FROM money_txn WHERE import_id = ?1)
         + json_array_length(COALESCE((SELECT merged FROM money_import WHERE id = ?1), '[]')) = ?2`,
      id,
      Number(body.already ?? 0),
    ),
  ];
  if (added.length) {
    const days = added.map((t) => String(t.date)).sort();
    stmts.push(
      onlyIf(
        db,
        `NOT EXISTS (SELECT 1 FROM money_txn t WHERE t.household_id = ?1
             AND t.date BETWEEN date(?2, '-6 days') AND date(?3, '+6 days')
             AND (t.created_at >= ?4 OR t.updated_at >= ?4) AND t.import_id IS NOT ?5
             AND t.id NOT IN (SELECT json_extract(value, '$.id') FROM money_import i, json_each(COALESCE(i.merged, '[]')) WHERE i.id = ?5)
             AND t.id NOT IN (SELECT json_extract(value, '$.id') FROM json_each(?6))
             AND (t.account_id = ?7 OR t.transfer_account_id = ?7)
             AND (t.amount_minor IN (SELECT value FROM json_each(?8)) OR t.received_minor IN (SELECT value FROM json_each(?8))))`,
        hh,
        days[0]!,
        days.at(-1)!,
        at,
        id,
        JSON.stringify(merged),
        String(rows[0]!.account_id),
        JSON.stringify([
          ...new Set(rows.filter((r) => !r.merge).map((r) => Number(r.amount_minor))),
        ]),
      ),
    );
  }
  if (added.length)
    stmts.push(
      db
        .prepare(
          `INSERT INTO money_txn (id, household_id, type, account_id, transfer_account_id, amount_minor, received_minor,
              date, payee_id, category_id, note, description, items, return_by, import_key,
              person_id, status, source, import_id, created_at, updated_at)
           SELECT json_extract(value, '$.id'), ?1, ${[
             "type",
             "account_id",
             "transfer_account_id",
             "amount_minor",
             "received_minor",
             "date",
           ]
             .map((c) => `json_extract(value, '$.${c}')`)
             .join(
               ", ",
             )}, ${own("money_payee", "payee_id")}, ${own("money_category", "category_id")},
                  ${["note", "description", "items", "return_by", "import_key"]
                    .map((c) => `json_extract(value, '$.${c}')`)
                    .join(", ")},
                  NULL, 'cleared', 'import', ?2, ?3, ?3
             FROM json_each(?4)`,
        )
        .bind(hh, id, now, JSON.stringify(added)),
    );
  if (moved.size)
    stmts.push(
      db
        .prepare(
          `UPDATE money_account SET moved_minor = moved_minor +
              (SELECT json_extract(value, '$.n') FROM json_each(?2) WHERE json_extract(value, '$.id') = money_account.id)
            WHERE household_id = ?1 AND id IN (SELECT json_extract(value, '$.id') FROM json_each(?2))`,
        )
        .bind(hh, JSON.stringify([...moved].map(([a, n]) => ({ id: a, n })))),
    );
  if (filled.length)
    stmts.push(
      // Changed by the other adult since it was read a moment ago: nothing is written.
      onlyIf(
        db,
        `NOT EXISTS (SELECT 1 FROM json_each(?1) j LEFT JOIN money_txn t ON t.id = json_extract(j.value, '$.id')
                      WHERE t.updated_at IS NOT json_extract(j.value, '$.before.updated_at'))`,
        JSON.stringify(merged),
      ),
      db
        .prepare(
          `UPDATE money_txn SET ${FILL.map((k) =>
            k === "payee_id" || k === "category_id"
              ? `${k} = ${own(k === "payee_id" ? "money_payee" : "money_category", k)}`
              : `${k} = json_extract(value, '$.${k}')`,
          ).join(", ")}, updated_at = ?3
            FROM json_each(?2)
            WHERE money_txn.household_id = ?1 AND money_txn.id = json_extract(value, '$.id')`,
        )
        .bind(hh, JSON.stringify(filled), now),
      db
        .prepare(
          `UPDATE money_import SET merged = (SELECT json_group_array(json(value)) FROM
              (SELECT value FROM json_each(COALESCE(merged, '[]')) UNION ALL SELECT value FROM json_each(?1)))
            WHERE id = ?2`,
        )
        .bind(JSON.stringify(merged), id),
    );
  if (tagRows.length)
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO money_txn_tag (txn_id, tag_id)
             SELECT json_extract(value, '$.txn_id'), json_extract(value, '$.tag_id') FROM json_each(?2)
              WHERE json_extract(value, '$.tag_id') IN (SELECT id FROM money_tag WHERE household_id = ?1)`,
        )
        .bind(hh, JSON.stringify(tagRows)),
    );
  stmts.push(...joinStatements(db, joins, { import_id: id }, now));
  // On the entries it filled in, so their history says why they changed. Not a private one's.
  const told = merged.filter((m) => {
    const t = have.get(m.id)!;
    return ![t.account_id, t.transfer_account_id].some((a) => a && accs.get(String(a))?.owner_id);
  });
  if (told.length)
    stmts.push(
      db
        .prepare(
          `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
             device_id, device_name, person_id, person_name, at)
           SELECT ?1, ?2, 'txn', value, 'changed', 'Matched on a bank statement', ?3,
                  (SELECT name FROM device WHERE id = ?3), ?4, (SELECT display_name FROM person WHERE id = ?4), ?5
             FROM json_each(?6)`,
        )
        .bind(hh, newId(), ctx.deviceId, ctx.personId, now, JSON.stringify(told.map((m) => m.id))),
    );
  stmts.push(
    db
      .prepare(
        `UPDATE money_import SET created = json_set(COALESCE(created, '{}'), '$.private',
            MAX(COALESCE(json_extract(created, '$.private'), 0), ?)) WHERE id = ?`,
      )
      .bind(isPrivate ? 1 : 0, id),
  );
  try {
    await runBatch(db, stmts);
  } catch (e) {
    if (e instanceof HttpError && e.code === "changed_since")
      throw new HttpError(
        409,
        "changed_since",
        "Something here was added or changed since this was checked. It's been checked again: look it over, then save.",
      );
    throw e;
  }
  return json({ added: added.length, filled: filled.length, joined: joins.length });
}
const FILL = [
  "payee_id",
  "category_id",
  "note",
  "description",
  "items",
  "return_by",
  "import_key",
  "status",
  "amount_minor",
  "received_minor",
];
const cut = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

/** POST money/statement/{id}/finish {bills} */
export async function finishStatement(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const n = await ctx.env.DB.prepare(
    `SELECT json_array_length(COALESCE(merged, '[]')) AS filled,
            (SELECT COUNT(*) FROM money_waiting w WHERE w.import_id = money_import.id) AS joined
       FROM money_import WHERE id = ? AND household_id = ? AND source = ?`,
  )
    .bind(id, ctx.householdId, WEEKLY)
    .first<{ filled: number; joined: number }>();
  if (!n) throw new HttpError(404, "not_found");
  const many = (k: number, one: string, more: string) => `${k} ${k === 1 ? one : more}`;
  return finishImport(id, request, ctx, {
    counts: { ...n },
    summary: (added, file) =>
      [
        `Weekly statement: ${many(added, "entry", "entries")} added`,
        n.joined ? `${many(n.joined, "receipt", "receipts")} joined` : null,
        n.filled ? `${n.filled} matched with what was there` : null,
      ]
        .filter(Boolean)
        .join(", ") + ` (${file})`,
  });
}
