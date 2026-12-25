// The setup data as one workbook: accounts, categories, sub-categories, payees, tags, rules,
// currencies and rates go out together, are changed in Excel, and come back as one step that can
// be undone and put back like any import. The file is read and compared on the device, which sends
// only what's different; everything is checked again here.
import { HttpError, bad, json, newId, nowIso, readJson } from "../http";
import { isDate } from "../time";
import { todayOf, type MoneyCtx } from "./access";
import { ACCOUNT_TYPES, readSettings } from "./model";
import { columnsOf, dropUnused, importNote, letGo, type KeptTable } from "./parts";
import { hiddenAccounts, hiddenPayees } from "./privacy";
import { onlyIf, runBatch, type Row } from "./store";

export const SETUP = "Setup workbook";
const MAX_CHANGES = 3000;
const BIG = 4 * 1024 * 1024;

type Kind = "account" | "category" | "payee" | "tag" | "rule" | "rate";
const TABLE: Record<Kind, KeptTable> = {
  account: "money_account",
  category: "money_category",
  payee: "money_payee",
  tag: "money_tag",
  rule: "money_payee_rule",
  rate: "money_rate",
};
const KINDS = Object.keys(TABLE) as Kind[];
const WORD: Record<Kind, string> = {
  account: "Account",
  category: "Category",
  payee: "Payee",
  tag: "Tag",
  rule: "Payee rule",
  rate: "Rate",
};
const RATE_KEY = "currency || '|' || quote || '|' || date";

/** SQL: whether a row is used, so it can be hidden or closed but not removed. */
const inRepeat = (t: string) =>
  `EXISTS (SELECT 1 FROM money_recurring r WHERE r.household_id = ${t}.household_id AND instr(r.template, ${t}.id) > 0)`;
const USED: Partial<Record<Kind, string>> = {
  account: `EXISTS (SELECT 1 FROM money_txn WHERE account_id = money_account.id)
    OR EXISTS (SELECT 1 FROM money_txn WHERE transfer_account_id = money_account.id)
    OR EXISTS (SELECT 1 FROM money_iou WHERE holding_id = money_account.id)
    OR EXISTS (SELECT 1 FROM money_goal WHERE account_id = money_account.id)
    OR ${inRepeat("money_account")}`,
  category: `EXISTS (SELECT 1 FROM money_txn WHERE household_id = money_category.household_id AND category_id = money_category.id)
    OR EXISTS (SELECT 1 FROM money_split WHERE category_id = money_category.id)
    OR EXISTS (SELECT 1 FROM money_budget WHERE household_id = money_category.household_id AND target_type = 'category' AND target_id = money_category.id)
    OR EXISTS (SELECT 1 FROM money_waiting WHERE household_id = money_category.household_id AND category_id = money_category.id AND state = 'waiting')
    OR ${inRepeat("money_category")}`,
  payee: `EXISTS (SELECT 1 FROM money_txn WHERE household_id = money_payee.household_id AND payee_id = money_payee.id)
    OR EXISTS (SELECT 1 FROM money_waiting WHERE household_id = money_payee.household_id AND payee_id = money_payee.id AND state = 'waiting')
    OR ${inRepeat("money_payee")}`,
  tag: `EXISTS (SELECT 1 FROM money_txn_tag WHERE tag_id = money_tag.id)
    OR EXISTS (SELECT 1 FROM money_budget WHERE household_id = money_tag.household_id AND target_type = 'tag' AND target_id = money_tag.id)
    OR ${inRepeat("money_tag")}`,
};

const VISIBLE_ACCOUNT = "(owner_id IS NULL OR owner_id = ?2)";
/** The pots that hold what's lent, claimed or borrowed look after themselves. */
const NOT_HOLDING = "json_extract(COALESCE(meta, '{}'), '$.holding') IS NULL";

/** Everything the workbook holds, as it is now. Another adult's private things aren't in it. */
async function current(ctx: MoneyCtx) {
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const q = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(hh, ...args);
  const [accounts, categories, payees, tags, rules, rates] = (
    await db.batch<Row>([
      q(
        `SELECT *, (${USED.account}) AS used FROM money_account
          WHERE household_id = ?1 AND ${VISIBLE_ACCOUNT} AND ${NOT_HOLDING} ORDER BY sort, name`,
        ctx.personId,
      ),
      q(
        `SELECT *, (${USED.category}) AS used FROM money_category WHERE household_id = ?1 ORDER BY kind, sort, name`,
      ),
      q(
        `SELECT *, (${USED.payee}) AS used FROM money_payee WHERE household_id = ?1 ORDER BY name COLLATE NOCASE`,
      ),
      q(
        `SELECT *, (${USED.tag}) AS used FROM money_tag WHERE household_id = ?1 ORDER BY name COLLATE NOCASE`,
      ),
      q("SELECT * FROM money_payee_rule WHERE household_id = ?1 ORDER BY sort, contains"),
      q(
        `SELECT *, ${RATE_KEY} AS id FROM money_rate WHERE household_id = ?1 ORDER BY currency, quote, date DESC`,
      ),
    ])
  ).map((r) => r.results);
  const hidden = await hiddenAccounts(ctx);
  const shops = await hiddenPayees(ctx, hidden);
  return {
    account: accounts!,
    category: categories!,
    // Another adult's private account as a shop's usual one isn't told either.
    payee: payees!
      .filter((p) => !shops.has(String(p.id)))
      .map((p) => (hidden.has(String(p.default_account_id)) ? { ...p, other_account: 1 } : p)),
    tag: tags!,
    rule: rules!.filter((r) => !shops.has(String(r.payee_id))),
    rate: rates!,
  };
}

/** GET money/setup-data */
export async function getSetupData(ctx: MoneyCtx): Promise<Response> {
  const [now, settings] = await Promise.all([current(ctx), readSettings(ctx)]);
  return json({
    base_currency: settings.base_currency,
    currencies: settings.currencies,
    accounts: now.account.map(({ household_id, moved_minor, meta, owner_id, ...a }) => ({
      ...a,
      private: owner_id ? 1 : 0,
    })),
    categories: now.category.map(({ household_id, ...c }) => c),
    payees: now.payee.map(({ household_id, receipt_hint, aliases, other_account, ...p }) => ({
      ...p,
      default_account_id: other_account ? null : p.default_account_id,
      aliases: JSON.parse(String(aliases || "[]")),
    })),
    tags: now.tag.map(({ household_id, ...t }) => t),
    rules: now.rule.map(({ household_id, ...r }) => r),
    rates: now.rate.map(({ household_id, ...r }) => r),
  });
}

// ---------- taking changes in ----------

interface Sent {
  t: Kind;
  /** The row's id in Money; or, for something new, a name other rows can point at ("+1"). */
  id: string;
  add?: boolean;
  remove?: boolean;
  /** The row's updated_at (a rate's value) when it was compared. */
  was?: unknown;
  set?: Row;
  /** What to call it in an error: "Payees, row 12". */
  at?: string;
}
interface Change {
  t: Kind;
  id: string;
  before: Row | null;
  after: Row | null;
  /** The groups a removed account was in. */
  groups?: string[];
}

const lower = (s: unknown) =>
  String(s ?? "")
    .trim()
    .toLowerCase();

/** One row's fields, checked. Everything the device sent is looked at again. */
function fields(c: Sent, row: Row, ctx: MoneyCtx, ref: (t: Kind, v: unknown) => string) {
  const s = c.set ?? {};
  const fail = (what: string): never =>
    bad("bad_change", `${c.at ? `${c.at}: ` : `${WORD[c.t]}: `}${what}`);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(s, k);
  const name = (k: string, max: number, min = 1) => {
    if (!has(k)) return;
    const v = typeof s[k] === "string" ? (s[k] as string).trim() : "";
    if (v.length < min) fail(min > 1 ? `needs at least ${min} letters` : "has no name");
    if (v.length > max) fail(`"${v.slice(0, 20)}…" is longer than ${max} letters`);
    row[k] = v;
  };
  const flag = (k: string, to = k) => {
    if (!has(k)) return;
    if (typeof s[k] !== "boolean") fail(`${k} is yes or no`);
    row[to] = s[k] ? 1 : 0;
  };
  const oneOf = (k: string, list: readonly string[]) => {
    if (!has(k)) return;
    if (!list.includes(String(s[k]))) fail(`"${String(s[k]).slice(0, 30)}" isn't one Money knows`);
    row[k] = s[k];
  };
  const link = (k: string, t: Kind) => {
    if (has(k)) row[k] = s[k] === null || s[k] === "" ? null : ref(t, s[k]);
  };
  const code = (k: string) => {
    if (!has(k)) return;
    if (!/^[A-Z]{3}$/.test(String(s[k]))) fail("currencies are three letters, like EUR");
    row[k] = s[k];
  };
  const day = (k: string) => {
    if (!has(k)) return;
    if (!isDate(s[k])) fail("that date isn't a real day");
    row[k] = s[k];
  };
  switch (c.t) {
    case "account":
      name("name", 80);
      oneOf("type", ACCOUNT_TYPES);
      code("currency");
      if (has("opening_minor")) {
        const n = s.opening_minor;
        if (typeof n !== "number" || !Number.isInteger(n) || Math.abs(n) > 1e13)
          fail("the opening balance isn't an amount");
        row.opening_minor = n;
      }
      day("opening_date");
      if (has("private")) row.owner_id = s.private === true ? ctx.personId : null;
      flag("in_totals");
      flag("round_ups");
      flag("archived");
      break;
    case "category":
      name("name", 80);
      oneOf("kind", ["expense", "income"]);
      link("parent_id", "category");
      if (has("icon")) row.icon = s.icon ? String(s.icon).trim().slice(0, 8) : null;
      flag("fixed");
      flag("hidden");
      break;
    case "payee":
      name("name", 120);
      oneOf("kind", ["payee", "payer", "both"]);
      if (has("aliases")) {
        const a = s.aliases;
        if (
          !Array.isArray(a) ||
          a.length > 50 ||
          a.some((x) => typeof x !== "string" || x.length > 120)
        )
          fail("up to 50 other names, each up to 120 letters");
        row.aliases = JSON.stringify([
          ...new Set((a as string[]).map((x) => x.trim()).filter(Boolean)),
        ]);
      }
      link("default_category_id", "category");
      link("default_account_id", "account");
      flag("hidden");
      break;
    case "tag":
      name("name", 40);
      flag("hidden");
      break;
    case "rule":
      name("contains", 80, 2);
      link("payee_id", "payee");
      link("category_id", "category");
      if (!row.payee_id && !row.category_id) fail("needs a payee or a category");
      break;
    case "rate": {
      code("currency");
      code("quote");
      day("date");
      if (row.currency === row.quote) fail("a rate is between two different currencies");
      const r = has("rate") ? s.rate : row.rate;
      if (typeof r !== "number" || !Number.isFinite(r) || r <= 0 || r > 1e7)
        fail("the rate isn't a number above zero");
      row.rate = r;
      row.source = "csv";
    }
  }
}

/** Sets whole rows: a new one is added, one that's there takes every column. */
function put(db: D1Database, t: Kind, rows: Row[]): D1PreparedStatement[] {
  if (!rows.length) return [];
  const table = TABLE[t];
  const cols = columnsOf(table);
  const at = (c: string) => `json_extract(value, '$.${c}')`;
  // Something it points at may have gone meanwhile; then it's left empty.
  const pick = (c: string) => {
    const to: Record<string, string> = {
      parent_id: "money_category",
      default_category_id: "money_category",
      category_id: "money_category",
      payee_id: "money_payee",
      default_account_id: "money_account",
    };
    return to[c] ? `(SELECT id FROM ${to[c]} WHERE id = ${at(c)})` : at(c);
  };
  const key = t === "rate" ? ["household_id", "currency", "quote", "date"] : ["id"];
  return [
    db
      .prepare(
        `INSERT INTO ${table} (${cols.join(", ")}) SELECT ${cols.map(pick).join(", ")} FROM json_each(?1) WHERE true
          ON CONFLICT (${key.join(", ")}) DO UPDATE SET ${cols
            .filter((c) => !key.includes(c))
            .map((c) => `${c} = excluded.${c}`)
            .join(", ")}`,
      )
      .bind(JSON.stringify(rows)),
  ];
}
/** In an order that has what's pointed at there first. */
function putAll(db: D1Database, rows: { t: Kind; row: Row }[]): D1PreparedStatement[] {
  const of = (t: Kind, f: (r: Row) => boolean = () => true) =>
    put(
      db,
      t,
      rows.filter((x) => x.t === t && f(x.row)).map((x) => x.row),
    );
  return [
    ...of("account"),
    ...of("category", (r) => !r.parent_id),
    ...of("category", (r) => !!r.parent_id),
    ...of("payee"),
    ...of("tag"),
    ...of("rule"),
    ...of("rate"),
  ];
}
function takeOut(
  db: D1Database,
  hh: string,
  gone: { t: Kind; id: string }[],
): D1PreparedStatement[] {
  const of = (t: Kind) => gone.filter((x) => x.t === t).map((x) => x.id);
  const rates = of("rate");
  return [
    ...dropUnused(db, hh, {
      rules: of("rule"),
      tags: of("tag"),
      payees: of("payee"),
      categories: of("category"),
      accounts: of("account"),
    }),
    ...(rates.length
      ? [
          db
            .prepare(
              `DELETE FROM money_rate WHERE household_id = ? AND ${RATE_KEY} IN (SELECT value FROM json_each(?))`,
            )
            .bind(hh, JSON.stringify(rates)),
        ]
      : []),
  ];
}

/** Keeps a list in the import's parts, in pieces D1 can hold. */
function keepList(
  db: D1Database,
  hh: string,
  id: string,
  kind: string,
  list: unknown[],
): D1PreparedStatement[] {
  const pieces: unknown[][] = [[]];
  let size = 0;
  for (const x of list) {
    const n = JSON.stringify(x).length;
    if (size + n > 400_000 && pieces.at(-1)!.length) {
      pieces.push([]);
      size = 0;
    }
    pieces.at(-1)!.push(x);
    size += n;
  }
  return pieces.map((p, n) =>
    db
      .prepare(
        "INSERT INTO money_import_part (import_id, household_id, kind, n, data) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(id, hh, kind, n, JSON.stringify(p)),
  );
}
async function readList<T>(db: D1Database, id: string, kind: string): Promise<T[]> {
  const { results } = await db
    .prepare("SELECT data FROM money_import_part WHERE import_id = ? AND kind = ? ORDER BY n")
    .bind(id, kind)
    .all<{ data: string }>();
  return results.flatMap((r) => JSON.parse(r.data) as T[]);
}

/** Two of the same name in one place would be told apart by nobody. */
function noTwins(now: Record<Kind, Row[]>, changes: Change[]) {
  for (const t of KINDS) {
    const mine = changes.filter((c) => c.t === t);
    if (!mine.length || t === "rate") continue;
    const rows = new Map(now[t].map((r) => [String(r.id), r]));
    for (const c of mine) {
      if (c.after) rows.set(c.id, c.after);
      else rows.delete(c.id);
    }
    const key = (r: Row) =>
      t === "category"
        ? `${r.kind}|${r.parent_id ?? ""}|${lower(r.name)}`
        : t === "rule"
          ? lower(r.contains)
          : lower(r.name);
    const n = new Map<string, number>();
    for (const r of rows.values()) n.set(key(r), (n.get(key(r)) ?? 0) + 1);
    for (const c of mine) {
      if (!c.after || (n.get(key(c.after)) ?? 0) < 2) continue;
      // Twins there were already, and this change didn't make, are left alone.
      if (c.before && key(c.before) === key(c.after)) continue;
      bad(
        "same_name",
        `${WORD[t]}: there would be two called "${String(c.after.name ?? c.after.contains)}"`,
      );
    }
  }
}

/** POST money/setup-data {file_name, changes, currencies?}: takes the workbook's changes in. */
export async function applySetupData(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, BIG);
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const sent = (body.changes ?? []) as Sent[];
  if (
    !Array.isArray(sent) ||
    sent.some((c) => !c || typeof c !== "object" || !TABLE[c.t] || typeof c.id !== "string")
  )
    bad("bad_changes");
  if (sent.length > MAX_CHANGES)
    bad(
      "too_many",
      `That's more than ${MAX_CHANGES} changes in one go. Tick fewer of them, then bring the file in again for the rest.`,
    );
  const settings = await readSettings(ctx);
  const money = (body.settings ?? null) as { base_currency?: unknown; currencies?: unknown } | null;
  const setTo = readCurrencies(money, settings);
  if (!sent.length && !setTo) bad("nothing", "There's nothing to change");

  const now = await current(ctx);
  const have = Object.fromEntries(
    KINDS.map((t) => [t, new Map(now[t].map((r) => [String(r.id), r]))]),
  ) as Record<Kind, Map<string, Row>>;
  const stamp = nowIso();
  const today = todayOf(ctx);
  const news = new Map<string, string>();
  for (const c of sent) if (c.add && c.t !== "rate") news.set(`${c.t} ${c.id}`, newId());
  const ref = (t: Kind, v: unknown): string => {
    const id = news.get(`${t} ${String(v)}`) ?? String(v);
    if (id !== String(v) || have[t].has(id)) return id;
    return bad("bad_change", `${WORD[t]} not found: bring the file in again.`);
  };
  const groups = new Map<string, string[]>();
  if (sent.some((c) => c.t === "account" && c.remove)) {
    const { results } = await db
      .prepare(
        "SELECT m.account_id, m.group_id FROM money_group_member m JOIN money_group g ON g.id = m.group_id WHERE g.household_id = ?",
      )
      .bind(hh)
      .all<{ account_id: string; group_id: string }>();
    for (const m of results)
      groups.set(m.account_id, [...(groups.get(m.account_id) ?? []), m.group_id]);
  }
  let sort = Math.max(0, ...now.account.map((a) => Number(a.sort) || 0));
  const changes: Change[] = [];
  const seen = new Set<string>();
  for (const c of sent) {
    if (c.add) {
      const id = c.t === "rate" ? "" : news.get(`${c.t} ${c.id}`)!;
      const blank: Record<Kind, Row> = {
        account: {
          type: "current",
          currency: settings.base_currency,
          opening_minor: 0,
          opening_date: today,
          owner_id: null,
          round_ups: 0,
          in_totals: 1,
          archived: 0,
          sort: c.t === "account" ? ++sort : 0,
          meta: null,
        },
        category: {
          kind: "expense",
          parent_id: null,
          icon: null,
          colour: null,
          hidden: 0,
          sort: 999,
          fixed: 0,
        },
        payee: {
          kind: "both",
          aliases: "[]",
          default_category_id: null,
          default_account_id: null,
          hidden: 0,
          receipt_hint: null,
        },
        tag: { colour: null, starter: 0, hidden: 0 },
        rule: { payee_id: null, category_id: null, sort: 999 },
        rate: {},
      };
      const row: Row = { household_id: hh, ...blank[c.t] };
      if (c.t !== "rate") Object.assign(row, { id, updated_at: stamp });
      const need = { rule: ["contains"], rate: ["currency", "quote", "date", "rate"] } as Partial<
        Record<Kind, string[]>
      >;
      for (const k of need[c.t] ?? ["name"])
        if (c.set?.[k] === undefined) bad("bad_change", `${WORD[c.t]}: ${k} is missing`);
      fields(c, row, ctx, ref);
      const key = c.t === "rate" ? `${row.currency}|${row.quote}|${row.date}` : id;
      if (c.t === "rate" && have.rate.has(key)) throw new HttpError(409, "changed_since", STALE);
      changes.push({ t: c.t, id: key, before: null, after: row });
      continue;
    }
    if (seen.has(`${c.t} ${c.id}`)) bad("bad_changes");
    seen.add(`${c.t} ${c.id}`);
    const full = have[c.t].get(c.id);
    if (!full || (c.t === "rate" ? full.rate : full.updated_at) !== c.was)
      throw new HttpError(409, "changed_since", STALE);
    const { used, moved_minor, other_account, ...before } = full;
    if (c.t === "rate") delete before.id;
    if (c.remove) {
      if (used)
        bad("in_use", `${WORD[c.t]} "${String(before.name)}" is in use, so it can't be removed.`);
      changes.push({
        t: c.t,
        id: c.id,
        before,
        after: null,
        ...(c.t === "account" ? { groups: groups.get(c.id) ?? [] } : {}),
      });
      continue;
    }
    if (c.t === "category" && c.set?.kind !== undefined && used && c.set.kind !== before.kind)
      bad(
        "bad_change",
        `Category: "${String(before.name)}" has entries, so it stays as ${before.kind === "income" ? "income" : "spending"}.`,
      );
    const row: Row = { ...before };
    if (c.t !== "rate") row.updated_at = stamp;
    if (
      c.t === "account" &&
      c.set?.currency !== undefined &&
      used &&
      c.set.currency !== before.currency
    )
      bad("bad_change", `${String(before.name)}: an account with entries keeps its currency`);
    fields(c, row, ctx, ref);
    if (c.t === "rate" && `${row.currency}|${row.quote}|${row.date}` !== c.id) bad("bad_changes");
    changes.push({ t: c.t, id: c.id, before, after: row });
  }
  checkTree(have.category, changes);
  stillPointed(have, changes);
  noTwins(now, changes);

  const id = newId();
  const batchId = newId();
  const file = typeof body.file_name === "string" ? body.file_name.trim().slice(0, 200) : "";
  const fileName = file || "Setup workbook";
  const counts = {
    added: changes.filter((c) => !c.before).length,
    changed: changes.filter((c) => c.before && c.after).length + (setTo ? 1 : 0),
    removed: changes.filter((c) => !c.after).length,
  };
  // One that touches this adult's own private accounts is theirs to see, and undo.
  const mine = new Set(
    [
      ...now.account,
      ...changes.filter((c) => c.t === "account").flatMap((c) => [c.before, c.after]),
    ]
      .filter((a) => a?.owner_id)
      .map((a) => String(a!.id)),
  );
  const isPrivate = changes.some(
    (c) =>
      (c.t === "account" && mine.has(c.id)) ||
      (c.t === "payee" &&
        [c.before, c.after].some((r) => r && mine.has(String(r.default_account_id)))),
  );
  const said = [
    counts.added ? `${counts.added} added` : "",
    counts.changed ? `${counts.changed} changed` : "",
    counts.removed ? `${counts.removed} removed` : "",
  ].filter(Boolean);
  await runBatch(db, [
    db.prepare("PRAGMA defer_foreign_keys = true"),
    ...unchanged(db, hh, changes),
    ...(await letGo(ctx)),
    db
      .prepare(
        `INSERT INTO money_import (id, household_id, file_name, source, state, counts, created, bills, batch_id, person_id, created_at, finished_at)
         VALUES (?, ?, ?, ?, 'done', ?, ?, '[]', ?, ?, ?, ?)`,
      )
      .bind(
        id,
        hh,
        fileName,
        SETUP,
        JSON.stringify(counts),
        JSON.stringify({ private: isPrivate ? 1 : 0 }),
        batchId,
        ctx.personId,
        stamp,
        stamp,
      ),
    ...keepList(db, hh, id, "change", changes),
    ...(setTo
      ? [
          ...keepList(db, hh, id, "currencies", [
            {
              before: { base_currency: settings.base_currency, currencies: settings.currencies },
              after: setTo,
            },
          ]),
          setCurrencies(db, hh, setTo, stamp),
        ]
      : []),
    ...putAll(
      db,
      changes.filter((c) => c.after).map((c) => ({ t: c.t, row: c.after! })),
    ),
    ...takeOut(
      db,
      hh,
      changes.filter((c) => !c.after),
    ),
    ...allGone(db, hh, changes),
    importNote(ctx, batchId, id, "added", `Setup data from ${fileName}: ${said.join(", ")}`, stamp),
  ]);
  return json({ id, batch_id: batchId, counts }, 201);
}

const STALE =
  "Something in the setup data changed since this file was compared. Choose the file again to see it against the latest.";

/** Everything must still be as it was compared, at the moment it's written. */
function unchanged(db: D1Database, hh: string, changes: Change[]): D1PreparedStatement[] {
  return KINDS.flatMap((t) => {
    const list = changes
      .filter((c) => c.t === t && c.before)
      .map((c) => ({ id: c.id, was: t === "rate" ? c.before!.rate : c.before!.updated_at }));
    if (!list.length) return [];
    return [
      onlyIf(
        db,
        `(SELECT COUNT(*) FROM ${TABLE[t]} x JOIN json_each(?1) j ON json_extract(j.value, '$.id') = ${t === "rate" ? RATE_KEY : "x.id"}
            WHERE x.household_id = ?2 AND x.${t === "rate" ? "rate" : "updated_at"} = json_extract(j.value, '$.was')) = ?3`,
        JSON.stringify(list),
        hh,
        list.length,
      ),
    ];
  });
}

/** What's removed can't be what a payee, or a rule, that stays still points at. */
function stillPointed(have: Record<Kind, Map<string, Row>>, changes: Change[]) {
  const gone = new Map(
    changes.filter((c) => !c.after).map((c) => [`${c.t} ${c.id}`, String(c.before!.name ?? "")]),
  );
  if (!gone.size) return;
  const after = (t: Kind) => {
    const all = new Map(have[t]);
    for (const c of changes)
      if (c.t === t) {
        if (c.after) all.set(c.id, c.after);
        else all.delete(c.id);
      }
    return [...all.values()];
  };
  const check = (t: Kind, id: unknown, who: string) => {
    const name = gone.get(`${t} ${String(id)}`);
    if (name !== undefined)
      bad("in_use", `${WORD[t]} "${name}" can't be removed: ${who} still uses it.`);
  };
  for (const p of after("payee")) {
    check("category", p.default_category_id, `the payee ${String(p.name)}`);
    check("account", p.default_account_id, `the payee ${String(p.name)}`);
  }
  for (const r of after("rule")) {
    check("category", r.category_id, `the rule for "${String(r.contains)}"`);
    check("payee", r.payee_id, `the rule for "${String(r.contains)}"`);
  }
}
/** And at the moment of writing, everything to be removed really went, or nothing is written. */
function allGone(db: D1Database, hh: string, changes: Change[]): D1PreparedStatement[] {
  return KINDS.flatMap((t) => {
    const ids = changes.filter((c) => c.t === t && !c.after).map((c) => c.id);
    return ids.length
      ? [
          onlyIf(
            db,
            `NOT EXISTS (SELECT 1 FROM ${TABLE[t]} WHERE household_id = ?2 AND ${t === "rate" ? RATE_KEY : "id"} IN (SELECT value FROM json_each(?1)))`,
            JSON.stringify(ids),
            hh,
          ),
        ]
      : [];
  });
}

function readCurrencies(
  money: { base_currency?: unknown; currencies?: unknown } | null,
  settings: Row,
): { base_currency: string; currencies: string[] } | null {
  if (!money) return null;
  const code = (v: unknown): string => {
    if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v))
      bad("bad_currency", "Currencies are three letters, like EUR");
    return v;
  };
  const base =
    money.base_currency === undefined ? String(settings.base_currency) : code(money.base_currency);
  const list =
    money.currencies === undefined ? (settings.currencies as string[]) : money.currencies;
  if (!Array.isArray(list) || list.length > 30) bad("bad_currency", "Up to 30 currencies");
  const currencies = [...new Set(list.map(code))].filter((c) => c !== base);
  return base === settings.base_currency &&
    JSON.stringify(currencies) === JSON.stringify(settings.currencies)
    ? null
    : { base_currency: base, currencies };
}
const setCurrencies = (
  db: D1Database,
  hh: string,
  to: { base_currency: string; currencies: string[] },
  now: string,
) =>
  db
    .prepare(
      "UPDATE money_settings SET base_currency = ?, currencies = ?, updated_at = ? WHERE household_id = ?",
    )
    .bind(to.base_currency, JSON.stringify(to.currencies), now, hh);

/** Categories go two levels deep, and a sub-category is of its parent's kind. */
function checkTree(have: Map<string, Row>, changes: Change[]) {
  const mine = changes.filter((c) => c.t === "category");
  if (!mine.length) return;
  const all = new Map(have);
  for (const c of mine) {
    if (c.after) all.set(c.id, c.after);
    else all.delete(c.id);
  }
  for (const c of all.values()) {
    if (!c.parent_id) continue;
    const up = all.get(String(c.parent_id));
    if (!up)
      bad("bad_change", `Category: "${String(c.name)}" is inside one that would be removed.`);
    if (up.parent_id)
      bad(
        "bad_change",
        `Category: "${String(c.name)}" is inside a sub-category. Two levels is the most.`,
      );
    if (up.kind !== c.kind)
      bad(
        "bad_change",
        `Category: "${String(c.name)}" and "${String(up.name)}" are one for spending and one for income.`,
      );
  }
}

// ---------- undo and redo ----------

interface Imp {
  id: string;
  file_name: string;
  batch_id: string | null;
}

/** The rows these changes are about, as they are now. */
async function rowsNow(db: D1Database, hh: string, changes: Change[]) {
  const out = new Map<string, Row>();
  const kinds = KINDS.filter((t) => changes.some((c) => c.t === t));
  if (!kinds.length) return out;
  const found = await db.batch<Row>(
    kinds.map((t) =>
      db
        .prepare(
          `SELECT ${columnsOf(TABLE[t]).join(", ")}, ${t === "rate" ? RATE_KEY : "id"} AS _id FROM ${TABLE[t]}
            WHERE household_id = ? AND ${t === "rate" ? RATE_KEY : "id"} IN (SELECT value FROM json_each(?))`,
        )
        .bind(hh, JSON.stringify(changes.filter((c) => c.t === t).map((c) => c.id))),
    ),
  );
  kinds.forEach((t, i) => {
    for (const { _id, ...r } of found[i]!.results) out.set(`${t} ${String(_id)}`, r);
  });
  return out;
}
const stampOf = (t: Kind, r: Row | null | undefined) => (t === "rate" ? r?.rate : r?.updated_at);

/** Puts the setup data back as it was. Something changed since is left as it is now. */
export async function undoSetup(ctx: MoneyCtx, imp: Imp, anyway: boolean): Promise<string> {
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const changes = await readList<Change>(db, imp.id, "change");
  const [money] = await readList<{
    before: { base_currency: string; currencies: string[] };
    after: { base_currency: string; currencies: string[] };
  }>(db, imp.id, "currencies");
  const rows = await rowsNow(db, hh, changes);
  const same = (c: Change) =>
    c.after
      ? stampOf(c.t, rows.get(`${c.t} ${c.id}`)) === stampOf(c.t, c.after)
      : !rows.has(`${c.t} ${c.id}`);
  const since = changes.filter((c) => !same(c));
  if (since.length && !anyway)
    throw new HttpError(
      409,
      "changed_since",
      `${since.length === 1 ? "One of the things it set up was" : `${since.length} of the things it set up were`} changed since. To undo the rest, use Money, Data.`,
      {
        changed: since.filter((c) => !c.before).length,
        matched: since.filter((c) => c.before).length,
      },
    );
  // What it added goes even if it was changed since, unless it's in use; a change made since to
  // something that was there before stays.
  const undo = changes.filter((c) => same(c) || !c.before);
  const settings = await readSettings(ctx);
  const back =
    money &&
    settings.base_currency === money.after.base_currency &&
    JSON.stringify(settings.currencies) === JSON.stringify(money.after.currencies);
  const now = nowIso();
  const batchId = newId();
  await runBatch(db, [
    db.prepare("PRAGMA defer_foreign_keys = true"),
    onlyIf(db, "(SELECT state FROM money_import WHERE id = ?1) = 'done'", imp.id),
    db
      .prepare("DELETE FROM money_import_part WHERE import_id = ? AND kind LIKE 'redo:%'")
      .bind(imp.id),
    ...keepList(
      db,
      hh,
      imp.id,
      "redo:setup",
      undo.map((c) => ({ t: c.t, id: c.id, row: rows.get(`${c.t} ${c.id}`) ?? null })),
    ),
    ...putAll(
      db,
      undo.filter((c) => c.before).map((c) => ({ t: c.t, row: c.before! })),
    ),
    ...takeOut(
      db,
      hh,
      undo.filter((c) => !c.before),
    ),
    db
      .prepare(
        `INSERT OR IGNORE INTO money_group_member (group_id, account_id)
           SELECT g.id, a.id FROM json_each(?1) j
             JOIN money_group g ON g.id = json_extract(j.value, '$[0]') AND g.household_id = ?2
             JOIN money_account a ON a.id = json_extract(j.value, '$[1]') AND a.household_id = ?2`,
      )
      .bind(JSON.stringify(undo.flatMap((c) => (c.groups ?? []).map((g) => [g, c.id]))), hh),
    ...(back ? [setCurrencies(db, hh, money.before, now)] : []),
    db.prepare("UPDATE money_import SET state = 'undone' WHERE id = ?").bind(imp.id),
    importNote(ctx, batchId, imp.id, "undone", `Undid the setup data from ${imp.file_name}`, now),
    db
      .prepare("UPDATE money_history SET undone_by = ? WHERE batch_id = ? AND household_id = ?")
      .bind(batchId, imp.batch_id, hh),
  ]);
  return batchId;
}

/** And takes the workbook's changes in again, except where something was changed since the Undo. */
export async function redoSetup(ctx: MoneyCtx, imp: Imp): Promise<Response> {
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const changes = new Map(
    (await readList<Change>(db, imp.id, "change")).map((c) => [`${c.t} ${c.id}`, c]),
  );
  const list = await readList<{ t: Kind; id: string; row: Row | null }>(db, imp.id, "redo:setup");
  const rows = await rowsNow(db, hh, [...changes.values()]);
  const [money] = await readList<{
    before: { base_currency: string; currencies: string[] };
    after: { base_currency: string; currencies: string[] };
  }>(db, imp.id, "currencies");
  const go = list.filter((x) => {
    const is = rows.get(`${x.t} ${x.id}`);
    const c = changes.get(`${x.t} ${x.id}`);
    // Added by it: gone now, or kept because it was in use. Otherwise as the Undo left it.
    return c?.before ? !!is && stampOf(x.t, is) === stampOf(x.t, c.before) : !is;
  });
  const settings = await readSettings(ctx);
  const again =
    money &&
    settings.base_currency === money.before.base_currency &&
    JSON.stringify(settings.currencies) === JSON.stringify(money.before.currencies);
  const now = nowIso();
  const batchId = newId();
  await runBatch(db, [
    db.prepare("PRAGMA defer_foreign_keys = true"),
    onlyIf(db, "(SELECT state FROM money_import WHERE id = ?1) = 'undone'", imp.id),
    ...putAll(
      db,
      go.filter((x) => x.row).map((x) => ({ t: x.t, row: x.row! })),
    ),
    ...takeOut(
      db,
      hh,
      go.filter((x) => !x.row),
    ),
    ...(again ? [setCurrencies(db, hh, money.after, now)] : []),
    db
      .prepare("DELETE FROM money_import_part WHERE import_id = ? AND kind LIKE 'redo:%'")
      .bind(imp.id),
    db
      .prepare("UPDATE money_import SET state = 'done', batch_id = ? WHERE id = ?")
      .bind(batchId, imp.id),
    importNote(ctx, batchId, imp.id, "added", `Put back the setup data from ${imp.file_name}`, now),
  ]);
  const left = list.filter((x) => changes.get(`${x.t} ${x.id}`)?.before && !go.includes(x)).length;
  return json({ batch_id: batchId, left });
}
