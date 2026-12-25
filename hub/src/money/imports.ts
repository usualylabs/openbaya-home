// M13 Money: importing statements and other apps' histories, saved formats, and export.
// Files are read on the device; the hub only receives rows that are already entries:
//   1. POST money/imports/check   which rows are new, already imported, entered by hand, or a bill
//   2. POST money/imports         start: names (accounts, categories, payees, tags) matched or made
//   3. POST money/imports/{id}/rows  the entries, a few hundred at a time
//   4. POST money/imports/{id}/finish  bills moved on, totals rebuilt, one history entry
// The whole import can then be undone in one step.
import { isDate } from "../time";
import { HttpError, bad, json, newId, nowIso, objects, readJson } from "../http";
import type { MoneyCtx } from "./access";
import { allRates, convert } from "./everyday";
import { nextDate, repeatDay, repeatKind } from "./model";
import { hiddenAccounts, hiddenPayees, touchesHidden } from "./privacy";
import {
  effect,
  hiddenImports,
  joinStatements,
  onlyIf,
  rebuildStatement,
  runBatch,
  unjoinStatements,
  type Join,
  type Row,
} from "./store";
import {
  broughtSomething,
  columnsOf,
  dropUnused,
  importNote,
  keepRows,
  kept,
  letGo,
  nothingBefore,
  nothingLater,
  putBackRows,
  type KeptTable,
} from "./parts";
import { SETUP, redoSetup, undoSetup } from "./setup-data";

const TYPES = new Set(["expense", "income", "transfer", "adjustment"]);
const ACCOUNT_TYPES = new Set([
  "current",
  "savings",
  "cash",
  "wallet",
  "credit_card",
  "loan",
  "mortgage",
]);
const MAX_CHECK = 3000;
const MAX_ROWS = 400;
/** What those rows, or a big file's names, can come to: the usual 64 KB holds under 200 entries. */
const BIG = 2 * 1024 * 1024;

type Acc = { id: string; name: string; currency: string; owner_id: string | null };

/** The source of an import made by the weekly statement (weekly.ts), which also joins receipts. */
export const WEEKLY = "Weekly statement";

export async function visibleAccounts(ctx: MoneyCtx): Promise<Acc[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, name, currency, owner_id FROM money_account
      WHERE household_id = ? AND (owner_id IS NULL OR owner_id = ?)`,
  )
    .bind(ctx.householdId, ctx.personId)
    .all<Acc>();
  return results;
}

const str = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string") bad("bad_rows");
  return (v as string).slice(0, max);
};
const int = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || Math.abs(v) > 1e12) bad("bad_rows");
  return v as number;
};
const lower = (s: string) => s.trim().toLowerCase();
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

// ---------- 1. check ----------

type CheckRow = { account_id: string; date: string; amount_minor: number; fingerprint: string };
export type CheckResult =
  | { status: "new" }
  | { status: "skip"; reason: "imported" }
  | { status: "skip"; reason: "entered"; txn_id: string }
  | { status: "bill"; recurring_id: string };

/** POST money/imports/check */
export async function checkRows(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, BIG);
  const rows = body.rows as CheckRow[];
  if (!Array.isArray(rows) || rows.length > MAX_CHECK)
    bad("bad_rows", `Up to ${MAX_CHECK} rows at once`);
  const visible = new Set((await visibleAccounts(ctx)).map((a) => a.id));
  objects(rows, "bad_rows");
  for (const r of rows) {
    if (!visible.has(r.account_id) || !isDate(r.date) || typeof r.fingerprint !== "string")
      bad("bad_rows");
    int(r.amount_minor);
  }
  const results: CheckResult[] = rows.map(() => ({ status: "new" }));
  if (!rows.length) return json({ results });
  const db = ctx.env.DB;
  const accounts = [...new Set(rows.map((r) => r.account_id))];
  const dates = rows.map((r) => r.date).sort();
  const from = new Date(Date.parse(dates[0]!) - 86400000).toISOString().slice(0, 10);
  const to = new Date(Date.parse(dates[dates.length - 1]!) + 86400000).toISOString().slice(0, 10);

  // Already imported: k rows in the file with one fingerprint, m in Money → the first m skip.
  const { results: keyed } = await db
    .prepare(
      `SELECT account_id, import_key, COUNT(*) AS n FROM money_txn
        WHERE household_id = ?1 AND import_key IN (SELECT DISTINCT json_extract(value, '$.fingerprint') FROM json_each(?2))
        GROUP BY account_id, import_key`,
    )
    .bind(ctx.householdId, JSON.stringify(rows))
    .all<{ account_id: string; import_key: string; n: number }>();
  const left = new Map(keyed.map((k) => [`${k.account_id}|${k.import_key}`, k.n]));
  const keyedHere = new Set(left.keys());
  rows.forEach((r, i) => {
    const k = `${r.account_id}|${r.fingerprint}`;
    const n = left.get(k) ?? 0;
    if (n > 0) {
      results[i] = { status: "skip", reason: "imported" };
      left.set(k, n - 1);
    }
  });

  // Entered another way (typed, spoken, a receipt), or the other side of a transfer that came from
  // the other account's statement: same account and amount, within a day.
  const { results: typed } = await db
    .prepare(
      `SELECT id, account_id AS acc, account_id || '|' || import_key AS k, date,
              CASE WHEN type IN ('income','adjustment') THEN amount_minor ELSE -amount_minor END AS eff
         FROM money_txn
        WHERE household_id = ?1 AND (import_key IS NULL OR type = 'transfer') AND to_finish = 0 AND date BETWEEN ?3 AND ?4
          AND account_id IN (SELECT value FROM json_each(?2))
       UNION ALL
       SELECT id, transfer_account_id, account_id || '|' || import_key, date, COALESCE(received_minor, amount_minor)
         FROM money_txn
        WHERE household_id = ?1 AND type = 'transfer' AND to_finish = 0 AND date BETWEEN ?3 AND ?4
          AND transfer_account_id IN (SELECT value FROM json_each(?2))`,
    )
    .bind(ctx.householdId, JSON.stringify(accounts), from, to)
    .all<{ id: string; acc: string; k: string | null; date: string; eff: number }>();
  const pool = new Map<string, { id: string; date: string }[]>();
  for (const t of typed) {
    if (t.k && keyedHere.has(t.k)) continue; // matched above, by its line in this file
    pool.set(`${t.acc}|${t.eff}`, [...(pool.get(`${t.acc}|${t.eff}`) ?? []), t]);
  }
  rows.forEach((r, i) => {
    if (results[i]!.status !== "new") return;
    const list = pool.get(`${r.account_id}|${r.amount_minor}`);
    const k = list?.findIndex((t) => days(t.date, r.date) <= 1) ?? -1;
    if (list && k >= 0) {
      results[i] = { status: "skip", reason: "entered", txn_id: list[k]!.id };
      list.splice(k, 1);
    }
  });

  // An expected bill: a repeat due within a week for about this amount clears instead of doubling.
  const { results: due } = await db
    .prepare(
      "SELECT id, template, next_date FROM money_recurring WHERE household_id = ? AND active = 1",
    )
    .bind(ctx.householdId)
    .all<{ id: string; template: string; next_date: string }>();
  const bills = due.map((b) => ({
    ...b,
    t: JSON.parse(b.template) as Record<string, unknown>,
    used: false,
  }));
  rows.forEach((r, i) => {
    if (results[i]!.status !== "new") return;
    const b = bills.find((x) => {
      if (x.used || days(x.next_date, r.date) > 7) return false;
      const amount = Number(x.t.amount_minor);
      const sign = x.t.type === "income" ? 1 : -1;
      if (x.t.account_id !== r.account_id || Math.sign(r.amount_minor) !== sign) return false;
      return Math.abs(Math.abs(r.amount_minor) - amount) <= Math.max(100, amount * 0.1);
    });
    if (b) {
      b.used = true;
      results[i] = { status: "bill", recurring_id: b.id };
    }
  });
  return json({ results });
}

// ---------- 2. start: names matched or made ----------

type Names = {
  accounts?: {
    name: string;
    type?: string;
    currency?: string;
    opening_minor?: number;
    opening_date?: string;
    archived?: boolean;
    in_totals?: boolean;
  }[];
  categories?: { path: string; kind?: string; icon?: string; hidden?: boolean }[];
  payees?: { name: string; aliases?: string[]; category?: string; kind?: string }[];
  tags?: string[];
};
type Extras = {
  rules?: { contains: string; payee?: string; category?: string }[];
  recurring?: {
    every: string;
    next_date: string;
    active?: boolean;
    template: Record<string, unknown>;
  }[];
  rates?: { currency: string; quote: string; date: string; rate: number }[];
};

/** POST money/imports */
export async function startImport(
  request: Request,
  ctx: MoneyCtx,
  isPrivate = false,
): Promise<Response> {
  const body = await readJson(request, BIG);
  const fileName = str(body.file_name, 200) ?? "file";
  const source = str(body.source, 60) ?? "CSV";
  const names = (body.names ?? {}) as Names;
  const extras = (body.extras ?? {}) as Extras;
  for (const k of ["accounts", "categories", "payees", "tags"] as const)
    if (names[k] !== undefined) {
      if (k !== "tags") objects(names[k], "bad_names");
      else if (!Array.isArray(names[k])) bad("bad_names");
    }
  if (
    (names.accounts?.length ?? 0) > 100 ||
    (names.categories?.length ?? 0) > 1000 ||
    (names.payees?.length ?? 0) > 5000 ||
    (names.tags?.length ?? 0) > 500
  )
    bad("too_many", "Too many names in one import");
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const now = nowIso();
  const settings = await db
    .prepare("SELECT base_currency FROM money_settings WHERE household_id = ?")
    .bind(hh)
    .first<{ base_currency: string }>();
  const base = settings?.base_currency ?? "GBP";

  const created = {
    accounts: [] as string[],
    categories: [] as string[],
    payees: [] as string[],
    tags: [] as string[],
    rules: [] as string[],
    recurring: [] as string[],
    rates: [] as string[],
  };
  const maps = {
    accounts: {} as Record<string, string>,
    categories: {} as Record<string, string>,
    payees: {} as Record<string, string>,
    tags: {} as Record<string, string>,
  };

  // Accounts
  const accs = await visibleAccounts(ctx);
  const accByName = new Map(accs.map((a) => [lower(a.name), a.id]));
  const newAccounts: Record<string, unknown>[] = [];
  let sort = Number(
    (
      await db
        .prepare("SELECT COALESCE(MAX(sort), 0) AS s FROM money_account WHERE household_id = ?")
        .bind(hh)
        .first<{ s: number }>()
    )?.s ?? 0,
  );
  for (const a of names.accounts ?? []) {
    const name = str(a.name, 80);
    if (!name) continue;
    let id = accByName.get(lower(name));
    if (!id) {
      id = newId();
      accByName.set(lower(name), id);
      created.accounts.push(id);
      const cur =
        typeof a.currency === "string" && /^[A-Z]{3}$/.test(a.currency) ? a.currency : base;
      newAccounts.push({
        id,
        name,
        type: ACCOUNT_TYPES.has(String(a.type)) ? a.type : "current",
        currency: cur,
        opening_minor: Number.isInteger(a.opening_minor) ? a.opening_minor : 0,
        opening_date: isDate(a.opening_date) ? a.opening_date : now.slice(0, 10),
        archived: a.archived ? 1 : 0,
        in_totals: a.in_totals === false ? 0 : 1,
        sort: ++sort,
      });
    }
    maps.accounts[lower(name)] = id;
  }

  // Categories, as "Parent › Child"
  const { results: cats } = await db
    .prepare("SELECT id, kind, parent_id, name FROM money_category WHERE household_id = ?")
    .bind(hh)
    .all<{ id: string; kind: string; parent_id: string | null; name: string }>();
  const catKey = (kind: string, parent: string | null, name: string) =>
    `${kind}|${parent ?? ""}|${lower(name)}`;
  const catIds = new Map(cats.map((c) => [catKey(c.kind, c.parent_id, c.name), c.id]));
  const anyKind = new Map(cats.map((c) => [`${c.parent_id ?? ""}|${lower(c.name)}`, c]));
  const newCats: Record<string, unknown>[] = [];
  const catFor = (
    path: string,
    kindIn?: string,
    icon?: string,
    hidden?: boolean,
  ): string | null => {
    const parts = path
      .split(/\s*›\s*/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (!parts.length) return null;
    const top = parts[0]!.slice(0, 80);
    const child = parts.slice(1).join(" › ").slice(0, 80);
    // A known name decides the kind when none is given.
    const kind =
      kindIn === "income" || kindIn === "expense"
        ? kindIn
        : (anyKind.get(`|${lower(top)}`)?.kind ?? "expense");
    let parent = catIds.get(catKey(kind, null, top));
    if (!parent) {
      parent = newId();
      catIds.set(catKey(kind, null, top), parent);
      created.categories.push(parent);
      newCats.push({
        id: parent,
        kind,
        parent_id: null,
        name: top,
        icon: child ? null : (icon ?? null),
        hidden: !child && hidden ? 1 : 0,
      });
    }
    if (!child) return parent;
    let id = catIds.get(catKey(kind, parent, child));
    if (!id) {
      id = newId();
      catIds.set(catKey(kind, parent, child), id);
      created.categories.push(id);
      newCats.push({
        id,
        kind,
        parent_id: parent,
        name: child,
        icon: icon ?? null,
        hidden: hidden ? 1 : 0,
      });
    }
    return id;
  };
  for (const c of names.categories ?? []) {
    const path = str(c.path, 170);
    if (!path) continue;
    const id = catFor(path, c.kind, str(c.icon, 8) ?? undefined, c.hidden);
    if (id)
      maps.categories[`${c.kind === "income" ? "income" : "expense"}|${path}`] = maps.categories[
        path
      ] = id;
  }

  // Payees, matched by name or another name
  const { results: pays } = await db
    .prepare("SELECT id, name, aliases FROM money_payee WHERE household_id = ?")
    .bind(hh)
    .all<{ id: string; name: string; aliases: string }>();
  const payByName = new Map<string, string>();
  for (const p of pays) {
    payByName.set(lower(p.name), p.id);
    for (const a of JSON.parse(p.aliases || "[]") as string[])
      if (!payByName.has(lower(a))) payByName.set(lower(a), p.id);
  }
  const newPayees: Record<string, unknown>[] = [];
  for (const p of names.payees ?? []) {
    const name = str(p.name, 120);
    if (!name) continue;
    let id = payByName.get(lower(name));
    if (!id) {
      id = newId();
      created.payees.push(id);
      const aliases = (Array.isArray(p.aliases) ? p.aliases : [])
        .filter((a) => typeof a === "string" && a.trim())
        .slice(0, 20)
        .map((a) => a.slice(0, 120));
      newPayees.push({
        id,
        name,
        kind: ["payee", "payer", "both"].includes(String(p.kind)) ? p.kind : "both",
        aliases: JSON.stringify(aliases),
        default_category_id: p.category ? catFor(String(p.category).slice(0, 170)) : null,
      });
      payByName.set(lower(name), id);
      for (const a of aliases) if (!payByName.has(lower(a))) payByName.set(lower(a), id);
    }
    maps.payees[lower(name)] = id;
  }

  // Tags
  const { results: tags } = await db
    .prepare("SELECT id, name FROM money_tag WHERE household_id = ?")
    .bind(hh)
    .all<{ id: string; name: string }>();
  const tagByName = new Map(tags.map((t) => [lower(t.name), t.id]));
  const newTags: Record<string, unknown>[] = [];
  for (const raw of names.tags ?? []) {
    const name = str(raw, 40);
    if (!name) continue;
    let id = tagByName.get(lower(name));
    if (!id) {
      id = newId();
      created.tags.push(id);
      tagByName.set(lower(name), id);
      newTags.push({ id, name });
    }
    maps.tags[lower(name)] = id;
  }

  // Rules, repeats and rates from a whole-history file
  const { results: oldRules } = await db
    .prepare("SELECT contains FROM money_payee_rule WHERE household_id = ?")
    .bind(hh)
    .all<{ contains: string }>();
  const haveRule = new Set(oldRules.map((r) => lower(r.contains)));
  const newRules: Record<string, unknown>[] = [];
  for (const r of (extras.rules ?? []).slice(0, 1000)) {
    const contains = str(r.contains, 80);
    if (!contains || contains.length < 2 || haveRule.has(lower(contains))) continue;
    haveRule.add(lower(contains));
    const id = newId();
    created.rules.push(id);
    newRules.push({
      id,
      contains,
      payee_id: r.payee ? (payByName.get(lower(r.payee)) ?? null) : null,
      category_id: r.category ? catFor(String(r.category).slice(0, 170)) : null,
    });
  }
  const newRecurring: Record<string, unknown>[] = [];
  for (const r of (extras.recurring ?? []).slice(0, 500)) {
    const t = r.template ?? {};
    const account = accByName.get(lower(String(t.account ?? "")));
    const amount = Number(t.amount_minor);
    if (
      !account ||
      !["week", "fortnight", "month", "quarter", "year", "last_working_day"].includes(r.every) ||
      !isDate(r.next_date) ||
      !Number.isInteger(amount) ||
      amount <= 0
    )
      continue;
    const type = TYPES.has(String(t.type)) && t.type !== "adjustment" ? String(t.type) : "expense";
    const id = newId();
    created.recurring.push(id);
    newRecurring.push({
      id,
      every: r.every,
      day: repeatDay(r.next_date, r.every),
      kind: repeatKind(type),
      next_date: r.next_date,
      active: r.active === false ? 0 : 1,
      template: JSON.stringify({
        type,
        account_id: account,
        amount_minor: amount,
        transfer_account_id:
          type === "transfer"
            ? (accByName.get(lower(String(t.transfer_account ?? ""))) ?? null)
            : null,
        payee_id: t.payee ? (payByName.get(lower(String(t.payee))) ?? null) : null,
        category_id: t.category
          ? catFor(String(t.category).slice(0, 170), type === "income" ? "income" : "expense")
          : null,
        note: str(t.note, 200),
      }),
    });
  }
  const newRates = (extras.rates ?? [])
    .slice(0, 5000)
    .filter(
      (r) =>
        /^[A-Z]{3}$/.test(r.currency) &&
        /^[A-Z]{3}$/.test(r.quote) &&
        r.currency !== r.quote &&
        isDate(r.date) &&
        Number(r.rate) > 0,
    );
  created.rates = newRates.map((r) => `${r.currency}|${r.quote}|${r.date}`);

  const id = newId();
  const ins = (table: string, cols: string[], rows: Record<string, unknown>[], extra = "") =>
    db
      .prepare(
        `INSERT ${extra} INTO ${table} (household_id, updated_at, ${cols.join(", ")})
           SELECT ?1, ?2, ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?3)`,
      )
      .bind(hh, now, JSON.stringify(rows));
  const stmts: D1PreparedStatement[] = [];
  if (newAccounts.length)
    stmts.push(
      ins(
        "money_account",
        [
          "id",
          "name",
          "type",
          "currency",
          "opening_minor",
          "opening_date",
          "archived",
          "in_totals",
          "sort",
        ],
        newAccounts,
      ),
    );
  // Parents first: a child's parent is earlier in the list.
  if (newCats.length)
    stmts.push(
      ins(
        "money_category",
        ["id", "kind", "parent_id", "name", "icon", "hidden"],
        newCats.filter((c) => !c.parent_id),
      ),
      ins(
        "money_category",
        ["id", "kind", "parent_id", "name", "icon", "hidden"],
        newCats.filter((c) => c.parent_id),
      ),
    );
  if (newPayees.length)
    stmts.push(
      ins("money_payee", ["id", "name", "kind", "aliases", "default_category_id"], newPayees),
    );
  if (newTags.length) stmts.push(ins("money_tag", ["id", "name"], newTags));
  if (newRules.length)
    stmts.push(ins("money_payee_rule", ["id", "contains", "payee_id", "category_id"], newRules));
  if (newRecurring.length)
    stmts.push(
      ins(
        "money_recurring",
        ["id", "template", "every", "day", "kind", "next_date", "active"],
        newRecurring,
      ),
    );
  if (newRates.length)
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO money_rate (household_id, currency, quote, date, rate, source)
             SELECT ?1, json_extract(value, '$.currency'), json_extract(value, '$.quote'), json_extract(value, '$.date'),
                    json_extract(value, '$.rate'), 'csv' FROM json_each(?2)`,
        )
        .bind(hh, JSON.stringify(newRates)),
    );
  stmts.push(
    db
      .prepare(
        `INSERT INTO money_import (id, household_id, file_name, source, state, created, person_id, created_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?, ?)`,
      )
      .bind(
        id,
        hh,
        fileName,
        source,
        JSON.stringify(isPrivate ? { ...created, private: 1 } : created),
        ctx.personId,
        now,
      ),
  );
  await db.batch(stmts);
  return json(
    {
      id,
      ...maps,
      made: {
        accounts: created.accounts.length,
        categories: created.categories.length,
        payees: created.payees.length,
        tags: created.tags.length,
        rules: created.rules.length,
        recurring: created.recurring.length,
        rates: created.rates.length,
      },
    },
    201,
  );
}

// ---------- 3. rows ----------

async function openImport(ctx: MoneyCtx, id: string) {
  const imp = await ctx.env.DB.prepare(
    "SELECT * FROM money_import WHERE id = ? AND household_id = ?",
  )
    .bind(id, ctx.householdId)
    .first<{
      id: string;
      state: string;
      created: string | null;
      bills: string | null;
      batch_id: string | null;
      file_name: string;
      source: string;
      merged: string | null;
      created_at: string;
      finished_at: string | null;
      counts: string | null;
    }>();
  if (!imp || (await hiddenImports(ctx, await hiddenAccounts(ctx), id)).has(id))
    throw new HttpError(404, "not_found");
  return imp;
}

/** POST money/imports/{id}/rows */
export async function addRows(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const imp = await openImport(ctx, id);
  if (imp.state !== "open") throw new HttpError(409, "import_closed", "That import is finished");
  const body = await readJson(request, BIG);
  const rows = body.rows as Record<string, unknown>[];
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS)
    bad("bad_rows", `1 to ${MAX_ROWS} rows at once`);
  objects(rows, "bad_rows");
  const accs = await visibleAccounts(ctx);
  const visible = new Set(accs.map((a) => a.id));
  const owned = new Set(accs.filter((a) => a.owner_id).map((a) => a.id));
  const currency = new Map(accs.map((a) => [a.id, a.currency]));
  const rates = rows.some((r) => r.type === "transfer") ? await allRates(ctx) : [];
  const now = nowIso();
  const txns: Record<string, unknown>[] = [];
  const splits: Record<string, unknown>[] = [];
  const tagRows: Record<string, unknown>[] = [];
  rows.forEach((r, i) => {
    const fail = (why: string) => bad("bad_rows", `Row ${i + 1}: ${why}`);
    const type = String(r.type);
    if (!TYPES.has(type)) fail("type");
    if (!visible.has(String(r.account_id))) fail("account");
    const transfer = type === "transfer" ? String(r.transfer_account_id) : null;
    if (transfer !== null && (!visible.has(transfer) || transfer === r.account_id))
      fail("transfer account");
    const amount = int(r.amount_minor);
    if (type === "adjustment" ? amount === 0 : amount <= 0) fail("amount");
    let received =
      r.received_minor === undefined || r.received_minor === null ? null : int(r.received_minor);
    if (transfer !== null && received === null) {
      const [from, to] = [currency.get(String(r.account_id))!, currency.get(transfer)!];
      if (from !== to) {
        received = convert(amount, from, to, rates, String(r.date));
        if (received === null)
          fail(`a transfer from ${from} to ${to} needs the amount received, or an exchange rate`);
      }
    }
    if (received !== null && (received <= 0 || type !== "transfer")) fail("received amount");
    if (!isDate(r.date)) fail("date");
    const status = r.status === undefined || r.status === null ? "cleared" : String(r.status);
    if (!["pending", "cleared", "reconciled"].includes(status)) fail("status");
    const txnId = newId();
    const sp = Array.isArray(r.splits) ? (r.splits as Record<string, unknown>[]) : [];
    if (sp.length > 50 || (sp.length && (type === "transfer" || type === "adjustment")))
      fail("parts");
    if (sp.length) {
      let sum = 0;
      sp.forEach((s, k) => {
        const a = int(s.amount_minor);
        if (a <= 0) fail("part amount");
        sum += a;
        splits.push({
          id: newId(),
          txn_id: txnId,
          category_id: s.category_id ?? null,
          amount_minor: a,
          sort: k,
        });
      });
      if (sum !== amount) fail("the parts don't add up");
    }
    const tags = Array.isArray(r.tag_ids) ? [...new Set(r.tag_ids as string[])].slice(0, 20) : [];
    for (const t of tags) tagRows.push({ txn_id: txnId, tag_id: t });
    txns.push({
      id: txnId,
      type,
      account_id: r.account_id,
      transfer_account_id: transfer,
      amount_minor: amount,
      received_minor: received,
      date: r.date,
      payee_id: type === "transfer" ? null : (r.payee_id ?? null),
      category_id:
        sp.length || type === "transfer" || type === "adjustment" ? null : (r.category_id ?? null),
      note: str(r.note, 500),
      description: str(r.description, 500),
      status,
      import_key: str(r.fingerprint, 40),
    });
  });
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const own = (table: string, col: string) =>
    `CASE WHEN json_extract(value, '$.${col}') IN (SELECT id FROM ${table} WHERE household_id = ?1) THEN json_extract(value, '$.${col}') END`;
  const stmts = [
    db
      .prepare(
        `INSERT INTO money_txn (id, household_id, type, account_id, transfer_account_id, amount_minor, received_minor,
            date, payee_id, category_id, note, description, status, source, import_id, import_key, created_at, updated_at)
         SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.type'), json_extract(value, '$.account_id'),
                json_extract(value, '$.transfer_account_id'), json_extract(value, '$.amount_minor'),
                json_extract(value, '$.received_minor'), json_extract(value, '$.date'),
                ${own("money_payee", "payee_id")}, ${own("money_category", "category_id")},
                json_extract(value, '$.note'), json_extract(value, '$.description'), json_extract(value, '$.status'),
                'import', ?2, json_extract(value, '$.import_key'), ?3, ?3
           FROM json_each(?4)`,
      )
      .bind(hh, id, now, JSON.stringify(txns)),
  ];
  if (splits.length)
    stmts.push(
      db
        .prepare(
          `INSERT INTO money_split (id, txn_id, category_id, amount_minor, sort)
           SELECT json_extract(value, '$.id'), json_extract(value, '$.txn_id'), ${own("money_category", "category_id")},
                  json_extract(value, '$.amount_minor'), json_extract(value, '$.sort') FROM json_each(?2)`,
        )
        .bind(hh, JSON.stringify(splits)),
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
  // The balances move with each part, so an import left half-way still adds up.
  const moved = new Map<string, number>();
  for (const t of txns) for (const [a, n] of effect(t)) moved.set(a, (moved.get(a) ?? 0) + n);
  stmts.push(
    db
      .prepare(
        `UPDATE money_account SET moved_minor = moved_minor +
            (SELECT json_extract(value, '$.n') FROM json_each(?2) WHERE json_extract(value, '$.id') = money_account.id)
          WHERE household_id = ?1 AND id IN (SELECT json_extract(value, '$.id') FROM json_each(?2))`,
      )
      .bind(hh, JSON.stringify([...moved].map(([id, n]) => ({ id, n })))),
    // Noted now, while there are entries to tell by: an undone import into a private account
    // stays unseen by the other adults.
    db
      .prepare(
        `UPDATE money_import SET created = json_set(COALESCE(created, '{}'), '$.private',
            MAX(COALESCE(json_extract(created, '$.private'), 0), ?)) WHERE id = ?`,
      )
      .bind([...moved.keys()].some((a) => owned.has(a)) ? 1 : 0, id),
  );
  await db.batch(stmts);
  return json({ added: txns.length });
}

/** Notes on an import whether any of its entries is in a private account. */
function notePrivate(db: D1Database, id: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE money_import SET created = json_set(COALESCE(created, '{}'), '$.private',
          MAX(COALESCE(json_extract(created, '$.private'), 0),
              EXISTS (SELECT 1 FROM money_txn t JOIN money_account a ON a.id IN (t.account_id, t.transfer_account_id)
                       WHERE t.import_id = money_import.id AND a.owner_id IS NOT NULL)))
        WHERE id = ?`,
    )
    .bind(id);
}

// ---------- 4. finish ----------

type Bill = { id: string; every: string; day: number | null; next_date: string; template: string };

/** POST money/imports/{id}/finish (the weekly statement adds its own figures and wording) */
export async function finishImport(
  id: string,
  request: Request,
  ctx: MoneyCtx,
  own?: { counts: Record<string, number>; summary: (added: number, file: string) => string },
): Promise<Response> {
  const imp = await openImport(ctx, id);
  if (imp.state !== "open") throw new HttpError(409, "import_closed", "That import is finished");
  const body = await readJson(request, BIG);
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const billIds = Array.isArray(body.bills)
    ? (body.bills as unknown[]).filter((b) => typeof b === "string").slice(0, 500)
    : [];
  const { results: bills } = billIds.length
    ? await db
        .prepare(
          "SELECT id, every, day, next_date, template FROM money_recurring WHERE household_id = ? AND id IN (SELECT value FROM json_each(?))",
        )
        .bind(hh, JSON.stringify(billIds))
        .all<Bill>()
    : { results: [] as Bill[] };
  const hidden = await hiddenAccounts(ctx);
  const mine = bills.filter((b) => !touchesHidden(JSON.parse(b.template), hidden));
  const moved = mine.map((b) => ({
    id: b.id,
    next_date: b.next_date,
    to: nextDate(b.next_date, b.every, b.day),
  }));
  const n = await db
    .prepare("SELECT COUNT(*) AS n FROM money_txn WHERE import_id = ? AND household_id = ?")
    .bind(id, hh)
    .first<{ n: number }>();
  const counts = {
    ...(typeof body.counts === "object" && body.counts
      ? (body.counts as Record<string, unknown>)
      : {}),
    ...own?.counts,
    added: n?.n ?? 0,
  };
  const summary = own
    ? own.summary(counts.added, imp.file_name)
    : `Imported ${counts.added} ${counts.added === 1 ? "entry" : "entries"} from ${imp.file_name}`;
  const batchId = newId();
  const now = nowIso();
  const who = await db
    .prepare(
      `SELECT d.name AS device_name, p.display_name AS person_name FROM device d LEFT JOIN person p ON p.id = ?
        WHERE d.id = ?`,
    )
    .bind(ctx.personId, ctx.deviceId)
    .first<{ device_name: string | null; person_name: string | null }>();
  await db.batch([
    ...(moved.length || (await broughtSomething(db, id)) ? await letGo(ctx) : []),
    db
      .prepare(
        `UPDATE money_recurring SET next_date = (SELECT json_extract(value, '$.to') FROM json_each(?1) WHERE json_extract(value, '$.id') = money_recurring.id), updated_at = ?2
          WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`,
      )
      .bind(JSON.stringify(moved), now),
    db
      .prepare(
        "UPDATE money_import SET state = 'done', counts = ?, bills = ?, batch_id = ?, finished_at = ? WHERE id = ?",
      )
      .bind(JSON.stringify(counts), JSON.stringify(moved), batchId, now, id),
    rebuildStatement(db, hh),
    db
      .prepare(
        `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary, before_json, after_json,
           device_id, device_name, person_id, person_name, at)
         VALUES (?, ?, 'import', ?, 'added', ?, ?, NULL, ?, ?, ?, ?, ?)`,
      )
      .bind(
        hh,
        batchId,
        id,
        summary,
        JSON.stringify({ import_id: id }),
        ctx.deviceId,
        who?.device_name ?? null,
        ctx.personId,
        who?.person_name ?? null,
        now,
      ),
  ]);
  return json({ batch_id: batchId, counts });
}

// ---------- undo ----------

/**
 * Undoes an import: its entries go, and anything it made that's unused. What goes is kept, so it
 * can be put back until something new is imported. Newest first (see parts.ts). When some of its
 * entries were changed since, `anyway` takes those out too, with their changes.
 */
export async function undoImport(ctx: MoneyCtx, id: string, anyway = false): Promise<string> {
  const imp = await openImport(ctx, id);
  if (imp.state === "undone") throw new HttpError(409, "already_undone", "That was undone already");
  // One that stopped half-way is only cleaned up: there's nothing whole to put back.
  const whole = imp.state === "done";
  if (whole) await nothingLater(ctx, id);
  if (imp.source === SETUP) return undoSetup(ctx, imp, anyway);
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  if (!anyway) {
    const changed = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM money_txn t WHERE import_id = ? AND household_id = ?
          AND (updated_at != created_at OR EXISTS (SELECT 1 FROM money_receipt r WHERE r.txn_id = t.id
                -- a receipt it joined itself goes back to waiting
                AND r.id NOT IN (SELECT j.value FROM money_waiting w, json_each(COALESCE(w.files, '[]')) j
                                  WHERE w.import_id = t.import_id)))`,
      )
      .bind(id, hh)
      .first<{ n: number }>();
    if (changed?.n)
      throw new HttpError(
        409,
        "changed_since",
        `${changed.n === 1 ? "One of its entries was" : `${changed.n} of its entries were`} changed since. To undo it with those changes, use Money, Data.`,
        { changed: changed.n },
      );
  }
  const weekly = imp.source === WEEKLY ? await undoWeekly(ctx, id, imp.merged, anyway) : [];
  const created = JSON.parse(imp.created ?? "{}") as Record<string, string[]>;
  const bills = JSON.parse(imp.bills ?? "[]") as { id: string; next_date: string; to?: string }[];
  const ids = (k: string) => JSON.stringify(created[k] ?? []);
  const now = nowIso();
  const batchId = newId();
  const mine = "SELECT id FROM money_txn WHERE import_id = ?1 AND household_id = ?2";
  await runBatch(db, [
    onlyIf(db, "(SELECT state FROM money_import WHERE id = ?1) = ?2", id, imp.state),
    notePrivate(db, id),
    ...(whole ? keepImport(db, hh, id, created, imp.source === WEEKLY) : []),
    ...weekly,
    // Photos added to its entries by hand wait with them.
    db
      .prepare(
        `INSERT OR REPLACE INTO money_receipt_kept (id, household_id, txn_id, mime, size, data, created_at)
           SELECT id, household_id, txn_id, mime, size, data, created_at FROM money_receipt
            WHERE txn_id IN (${mine})`,
      )
      .bind(id, hh),
    db.prepare(`DELETE FROM money_txn_tag WHERE txn_id IN (${mine})`).bind(id, hh),
    db.prepare(`DELETE FROM money_split WHERE txn_id IN (${mine})`).bind(id, hh),
    db.prepare("DELETE FROM money_txn WHERE import_id = ?1 AND household_id = ?2").bind(id, hh),
    db
      .prepare(
        `UPDATE money_recurring SET next_date = (SELECT json_extract(value, '$.next_date') FROM json_each(?1) WHERE json_extract(value, '$.id') = money_recurring.id), updated_at = ?2
          WHERE household_id = ?3
            -- Only a bill still where the import left it: one paid or moved on since stays put.
            AND EXISTS (SELECT 1 FROM json_each(?1) WHERE json_extract(value, '$.id') = money_recurring.id
                 AND COALESCE(json_extract(value, '$.to') = money_recurring.next_date, money_recurring.updated_at = ?4))`,
      )
      .bind(JSON.stringify(bills), now, hh, imp.finished_at),
    db
      .prepare(
        `DELETE FROM money_rate WHERE household_id = ? AND (currency || '|' || quote || '|' || date) IN (SELECT value FROM json_each(?)) AND source = 'csv'`,
      )
      .bind(hh, ids("rates")),
    ...dropUnused(db, hh, created),
    rebuildStatement(db, hh),
    db.prepare("UPDATE money_import SET state = 'undone' WHERE id = ?").bind(id),
    importNote(ctx, batchId, id, "undone", `Undid the import of ${imp.file_name}`, now),
    ...(imp.batch_id
      ? [
          db
            .prepare(
              "UPDATE money_history SET undone_by = ? WHERE batch_id = ? AND household_id = ?",
            )
            .bind(batchId, imp.batch_id, hh),
        ]
      : []),
  ]);
  return batchId;
}

/** Copies everything an Undo is about to take away or change, so Redo can put it back. */
function keepImport(
  db: D1Database,
  hh: string,
  id: string,
  created: Record<string, string[]>,
  weekly: boolean,
): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [
    db.prepare("DELETE FROM money_import_part WHERE import_id = ?").bind(id),
  ];
  const listed = (table: KeptTable, key: string, column = "id") => {
    const list = created[key] ?? [];
    if (list.length)
      out.push(
        keepRows(
          db,
          hh,
          id,
          table,
          `t.${column} IN (SELECT value FROM json_each(?4)) AND ?1 = ?1`,
          [JSON.stringify(list)],
        ),
      );
  };
  listed("money_account", "accounts");
  listed("money_category", "categories");
  listed("money_payee", "payees");
  listed("money_tag", "tags");
  listed("money_payee_rule", "rules");
  listed("money_recurring", "recurring");
  listed("money_group_member", "accounts", "account_id");
  listed("money_reconcile", "accounts", "account_id");
  listed("money_import_format", "accounts", "account_id");
  listed("money_item_pref", "payees", "payee_id");
  if (created.rates?.length)
    out.push(
      keepRows(
        db,
        hh,
        id,
        "money_rate",
        "t.household_id = ?1 AND t.source = 'csv' AND t.currency || '|' || t.quote || '|' || t.date IN (SELECT value FROM json_each(?4))",
        [JSON.stringify(created.rates)],
      ),
    );
  const mine = "SELECT id FROM money_txn WHERE import_id = ?2 AND household_id = ?1";
  out.push(
    // Always there, even with no entries: it's what says the import can be put back.
    db
      .prepare(
        `INSERT INTO money_import_part (household_id, import_id, kind, n, data)
           SELECT ?1, ?2, 'redo:joins', 0, COALESCE((SELECT json_group_array(json_object('id', w.id, 'txn_id', w.txn_id))
             FROM money_waiting w WHERE w.import_id = ?2 AND w.household_id = ?1 AND w.state = 'joined'), '[]')`,
      )
      .bind(hh, id),
    keepRows(db, hh, id, "money_txn", "t.import_id = ?2 AND t.household_id = ?1"),
    keepRows(db, hh, id, "money_split", `t.txn_id IN (${mine})`),
    keepRows(db, hh, id, "money_txn_tag", `t.txn_id IN (${mine})`),
    db
      .prepare(
        `INSERT INTO money_import_part (household_id, import_id, kind, n, data)
           SELECT ?1, ?2, 'redo:owed', 0, json_group_array(json_object('id', i.id, 'txn_id', i.txn_id))
             FROM money_iou i WHERE i.txn_id IN (${mine}) HAVING COUNT(*) > 0`,
      )
      .bind(hh, id),
  );
  if (weekly)
    out.push(
      keepRows(
        db,
        hh,
        id,
        "money_txn",
        `t.household_id = ?1 AND EXISTS (SELECT 1 FROM money_import i, json_each(COALESCE(i.merged, '[]')) m
            WHERE i.id = ?2 AND json_extract(m.value, '$.id') = t.id AND json_extract(m.value, '$.stamp') = t.updated_at)`,
        [],
        "redo:merged",
      ),
    );
  return out;
}

/** POST money/imports/{id}/redo: puts an undone import back, as it was. */
export async function redoImport(id: string, ctx: MoneyCtx): Promise<Response> {
  const imp = await openImport(ctx, id);
  if (imp.state !== "undone")
    throw new HttpError(409, "not_undone", "That import is in Money already");
  await nothingBefore(ctx, id);
  if (imp.source === SETUP) return redoSetup(ctx, imp);
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const now = nowIso();
  const batchId = newId();
  const part = (kind: string) =>
    db
      .prepare("SELECT data FROM money_import_part WHERE import_id = ? AND kind = ? ORDER BY n")
      .bind(id, kind);
  const [joinPart, lostAccount, stale] = await db.batch([
    part("redo:joins"),
    db
      .prepare(
        `SELECT 1 FROM money_import_part p, json_each(p.data) j
          WHERE p.import_id = ?1 AND p.kind = 'redo:money_txn' AND EXISTS (
            SELECT 1 FROM json_each(json_array(${kept("money_txn", "account_id")}, ${kept("money_txn", "transfer_account_id")})) a
             WHERE a.value IS NOT NULL AND NOT EXISTS (SELECT 1 FROM money_account WHERE id = a.value)
               AND NOT EXISTS (SELECT 1 FROM money_import_part q, json_each(q.data) k
                                WHERE q.import_id = ?1 AND q.kind = 'redo:money_account'
                                  AND ${kept("money_account", "id", "k.value")} = a.value)) LIMIT 1`,
      )
      .bind(id),
    // Entries it had filled in, changed or removed since the Undo: they stay as they are now.
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM money_import i, json_each(COALESCE(i.merged, '[]')) m
          WHERE i.id = ?1 AND NOT EXISTS (SELECT 1 FROM money_txn t WHERE t.id = json_extract(m.value, '$.id')
            AND t.updated_at = COALESCE(json_extract(m.value, '$.before.updated_at'), t.updated_at))`,
      )
      .bind(id),
  ]);
  if (lostAccount!.results.length)
    throw new HttpError(
      409,
      "account_gone",
      "An account its entries were in has been removed since, so it can't be put back.",
    );
  const joins = JSON.parse(
    (joinPart!.results[0] as { data: string } | undefined)?.data ?? "[]",
  ) as Join[];
  const { results: now_ } = joins.length
    ? await db
        .prepare(
          "SELECT id, state FROM money_waiting WHERE household_id = ? AND id IN (SELECT value FROM json_each(?))",
        )
        .bind(hh, JSON.stringify(joins.map((j) => j.id)))
        .all<{ id: string; state: string }>()
    : { results: [] };
  if (now_.some((w) => w.state === "joined"))
    throw new HttpError(
      409,
      "changed_since",
      "One of its receipts has gone to another entry since, so putting it back would count that twice.",
    );
  const waiting = new Set(now_.filter((w) => w.state === "waiting").map((w) => w.id));
  const bills = JSON.parse(imp.bills ?? "[]") as { id: string; next_date: string; to?: string }[];
  const cols = columnsOf("money_txn").filter(
    (c) => !["id", "household_id", "created_at", "import_id"].includes(c),
  );
  const merged = "p.import_id = ?1 AND p.kind = 'redo:merged'";
  // The state each filled-in entry was left in by the Undo.
  const left = `EXISTS (SELECT 1 FROM money_import i, json_each(COALESCE(i.merged, '[]')) m
                 WHERE i.id = ?1 AND json_extract(m.value, '$.id') = money_txn.id
                   AND json_extract(m.value, '$.before.updated_at') = money_txn.updated_at)`;
  await runBatch(db, [
    db.prepare("PRAGMA defer_foreign_keys = true"),
    onlyIf(db, "(SELECT state FROM money_import WHERE id = ?1) = 'undone'", id),
    putBackRows(db, id, "money_account"),
    putBackRows(db, id, "money_category", "{parent_id} IS NULL"),
    putBackRows(db, id, "money_category", "{parent_id} IS NOT NULL"),
    putBackRows(db, id, "money_payee"),
    putBackRows(db, id, "money_tag"),
    putBackRows(db, id, "money_payee_rule"),
    putBackRows(db, id, "money_recurring"),
    putBackRows(db, id, "money_rate"),
    putBackRows(db, id, "money_group_member"),
    putBackRows(db, id, "money_reconcile"),
    putBackRows(db, id, "money_import_format"),
    putBackRows(db, id, "money_item_pref"),
    putBackRows(db, id, "money_txn"),
    putBackRows(db, id, "money_split"),
    putBackRows(db, id, "money_txn_tag"),
    // Tags first: `left` looks at the entry as the Undo left it.
    db
      .prepare(
        `INSERT OR IGNORE INTO money_txn_tag (txn_id, tag_id)
           SELECT money_txn.id, g.value FROM money_import i, json_each(COALESCE(i.merged, '[]')) m, json_each(m.value, '$.tagged') g
             JOIN money_txn ON money_txn.id = json_extract(m.value, '$.id')
            WHERE i.id = ?1 AND json_extract(m.value, '$.before.updated_at') = money_txn.updated_at
              AND EXISTS (SELECT 1 FROM money_tag WHERE id = g.value)`,
      )
      .bind(id),
    db
      .prepare(
        `UPDATE money_txn SET ${cols
          .map((c) => {
            const v = kept("money_txn", c);
            const table =
              c === "payee_id" ? "money_payee" : c === "category_id" ? "money_category" : null;
            return `${c} = ${table ? `(SELECT id FROM ${table} WHERE id = ${v})` : v}`;
          })
          .join(", ")}
          FROM money_import_part p, json_each(p.data) j
          WHERE ${merged} AND money_txn.household_id = ?2 AND money_txn.id = ${kept("money_txn", "id")} AND ${left}`,
      )
      .bind(id, hh),
    db
      .prepare(
        `INSERT OR IGNORE INTO money_receipt (id, household_id, txn_id, mime, size, data, created_at)
           SELECT id, household_id, txn_id, mime, size, data, created_at FROM money_receipt_kept
            WHERE txn_id IN (SELECT id FROM money_txn WHERE import_id = ?1)`,
      )
      .bind(id),
    db
      .prepare(
        "DELETE FROM money_receipt_kept WHERE txn_id IN (SELECT id FROM money_txn WHERE import_id = ?1)",
      )
      .bind(id),
    ...joinStatements(
      db,
      joins.filter((j) => waiting.has(j.id)),
      { import_id: id },
      now,
    ),
    db
      .prepare(
        `UPDATE money_iou SET txn_id = (SELECT json_extract(j.value, '$.txn_id') FROM money_import_part p, json_each(p.data) j
              WHERE p.import_id = ?1 AND p.kind = 'redo:owed' AND json_extract(j.value, '$.id') = money_iou.id)
          WHERE txn_id IS NULL AND household_id = ?2 AND id IN (SELECT json_extract(j.value, '$.id')
              FROM money_import_part p, json_each(p.data) j WHERE p.import_id = ?1 AND p.kind = 'redo:owed')`,
      )
      .bind(id, hh),
    db
      .prepare(
        `UPDATE money_recurring SET next_date = (SELECT json_extract(value, '$.to') FROM json_each(?1) WHERE json_extract(value, '$.id') = money_recurring.id), updated_at = ?2
          WHERE household_id = ?3 AND EXISTS (SELECT 1 FROM json_each(?1) WHERE json_extract(value, '$.id') = money_recurring.id
                 AND json_extract(value, '$.to') IS NOT NULL AND json_extract(value, '$.next_date') = money_recurring.next_date)`,
      )
      .bind(JSON.stringify(bills), now, hh),
    db.prepare("DELETE FROM money_import_part WHERE import_id = ?").bind(id),
    rebuildStatement(db, hh),
    db
      .prepare("UPDATE money_import SET state = 'done', batch_id = ? WHERE id = ?")
      .bind(batchId, id),
    importNote(ctx, batchId, id, "added", `Put back the import of ${imp.file_name}`, now),
  ]);
  return json({ batch_id: batchId, left: (stale!.results[0] as { n: number }).n });
}

/** What undoing a weekly statement also does: entries it filled in are emptied again, and its receipts wait. */
async function undoWeekly(
  ctx: MoneyCtx,
  id: string,
  json: string | null,
  anyway = false,
): Promise<D1PreparedStatement[]> {
  const db = ctx.env.DB;
  const merged = JSON.parse(json ?? "[]") as {
    id: string;
    before: Row;
    tagged: string[];
    stamp: string;
    moved?: Record<string, number>;
  }[];
  const list = JSON.stringify(merged);
  const [later, waiting] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM json_each(?1) j LEFT JOIN money_txn t ON t.id = json_extract(j.value, '$.id')
          WHERE t.updated_at IS NOT json_extract(j.value, '$.stamp')`,
      )
      .bind(list),
    db
      .prepare("SELECT id FROM money_waiting WHERE import_id = ? AND household_id = ?")
      .bind(id, ctx.householdId),
  ]);
  const since = (later!.results[0] as { n: number }).n;
  if (since && !anyway)
    throw new HttpError(
      409,
      "changed_since",
      `${since === 1 ? "One of the entries it matched was" : `${since} of the entries it matched were`} changed since. To undo it all the same, and leave ${since === 1 ? "that one" : "those"} as now, use Money, Data.`,
      { matched: since },
    );
  const cols = ["payee_id", "category_id", "note", "description", "items", "return_by"];
  cols.push("import_key", "status", "amount_minor", "received_minor", "updated_at");
  return [
    ...unjoinStatements(
      db,
      (waiting!.results as { id: string }[]).map((w) => w.id),
      null,
      nowIso(),
    ),
    ...(merged.length
      ? [
          db
            .prepare(
              `DELETE FROM money_txn_tag WHERE txn_id || '|' || tag_id IN
                 (SELECT json_extract(j.value, '$.id') || '|' || g.value FROM json_each(?1) j, json_each(j.value, '$.tagged') g
                    JOIN money_txn t ON t.id = json_extract(j.value, '$.id')
                   WHERE t.updated_at = json_extract(j.value, '$.stamp'))`,
            )
            .bind(list),
          db
            .prepare(
              // Only what was filled in is in `before`; a null there empties it again.
              `UPDATE money_txn SET ${cols
                .map(
                  (c) =>
                    `${c} = CASE WHEN json_type(j.value, '$.before.${c}') IS NULL THEN money_txn.${c}
                              ELSE json_extract(j.value, '$.before.${c}') END`,
                )
                .join(", ")}
                FROM json_each(?1) j
                WHERE money_txn.household_id = ?2 AND money_txn.id = json_extract(j.value, '$.id')
                  -- One changed since keeps the change.
                  AND money_txn.updated_at = json_extract(j.value, '$.stamp')`,
            )
            .bind(list, ctx.householdId),
        ]
      : []),
  ];
}

/** DELETE money/imports/{id}: undo a whole import (also one left unfinished). */
export async function deleteImport(id: string, ctx: MoneyCtx, url: URL): Promise<Response> {
  return json({ batch_id: await undoImport(ctx, id, url.searchParams.get("anyway") === "1") });
}

/** GET money/imports */
export async function listImports(ctx: MoneyCtx): Promise<Response> {
  const hidden = await hiddenImports(ctx, await hiddenAccounts(ctx));
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, file_name, source, state, counts, batch_id, created_at, finished_at,
            (SELECT COUNT(*) FROM money_txn t WHERE t.import_id = money_import.id) AS entries,
            (SELECT display_name FROM person p WHERE p.id = money_import.person_id) AS person_name,
            state = 'undone' AND EXISTS (SELECT 1 FROM money_import_part p
              WHERE p.import_id = money_import.id AND p.kind LIKE 'redo:%') AS can_redo
       FROM money_import WHERE household_id = ?
      ORDER BY COALESCE(finished_at, created_at) DESC, created_at DESC, id DESC LIMIT 500`,
  )
    .bind(ctx.householdId)
    .all<Record<string, unknown>>();
  return json({
    imports: results
      .filter((r) => !hidden.has(String(r.id)))
      .map((r) => ({ ...r, counts: JSON.parse(String(r.counts ?? "{}")) })),
  });
}

// ---------- saved formats ----------

/** GET money/import-formats */
export async function listFormats(ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, account_id, name, header_sig, mapping, updated_at FROM money_import_format WHERE household_id = ? ORDER BY updated_at DESC",
  )
    .bind(ctx.householdId)
    .all<Record<string, unknown>>();
  const hidden = await hiddenAccounts(ctx);
  return json({
    formats: results
      .filter((f) => !hidden.has(String(f.account_id)))
      .map((f) => ({ ...f, mapping: JSON.parse(String(f.mapping)) })),
  });
}

/** PUT money/import-formats: saved by header pattern and account (the same pair replaces). */
export async function saveFormat(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const name = str(body.name, 80) ?? "Bank format";
  const sig = str(body.header_sig, 2000);
  if (!sig) bad("missing_header_sig");
  const mapping = body.mapping;
  if (!mapping || typeof mapping !== "object" || JSON.stringify(mapping).length > 2000)
    bad("bad_mapping");
  const account = typeof body.account_id === "string" && body.account_id ? body.account_id : null;
  if (account && !(await visibleAccounts(ctx)).some((a) => a.id === account)) bad("bad_account");
  const db = ctx.env.DB;
  const old = await db
    .prepare(
      "SELECT id FROM money_import_format WHERE household_id = ? AND header_sig = ? AND account_id IS ?",
    )
    .bind(ctx.householdId, sig, account)
    .first<{ id: string }>();
  const id = old?.id ?? newId();
  await db
    .prepare(
      `INSERT INTO money_import_format (id, household_id, account_id, name, header_sig, mapping, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, mapping = excluded.mapping, updated_at = excluded.updated_at`,
    )
    .bind(id, ctx.householdId, account, name, sig, JSON.stringify(mapping), nowIso())
    .run();
  return json({ id }, old ? 200 : 201);
}

/** DELETE money/import-formats/{id} */
export async function deleteFormat(id: string, ctx: MoneyCtx): Promise<Response> {
  await ctx.env.DB.prepare(
    `DELETE FROM money_import_format WHERE id = ? AND household_id = ?
        AND (account_id IS NULL OR account_id NOT IN (SELECT value FROM json_each(?)))`,
  )
    .bind(id, ctx.householdId, JSON.stringify([...(await hiddenAccounts(ctx))]))
    .run();
  return new Response(null, { status: 204 });
}

// ---------- export ----------

/** GET money/export: everything but the entries (those come in pages). Private accounts of others are left out. */
export async function exportAll(ctx: MoneyCtx): Promise<Response> {
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const all = <T>(sql: string, ...args: unknown[]) =>
    db
      .prepare(sql)
      .bind(...args)
      .all<T>()
      .then((r) => r.results);
  const [settings, accounts, categories, payees, tags, rules, recurring, rates] = await Promise.all(
    [
      db
        .prepare("SELECT base_currency FROM money_settings WHERE household_id = ?")
        .bind(hh)
        .first<{ base_currency: string }>(),
      all(
        `SELECT id, name, type, currency, opening_minor, opening_date, archived, in_totals FROM money_account
        WHERE household_id = ? AND (owner_id IS NULL OR owner_id = ?) ORDER BY sort`,
        hh,
        ctx.personId,
      ),
      all(
        "SELECT id, kind, parent_id, name, icon, hidden FROM money_category WHERE household_id = ? ORDER BY sort, name",
        hh,
      ),
      all(
        "SELECT id, name, kind, aliases, default_category_id FROM money_payee WHERE household_id = ? ORDER BY name",
        hh,
      ),
      all("SELECT id, name FROM money_tag WHERE household_id = ? ORDER BY name", hh),
      all(
        "SELECT contains, payee_id, category_id FROM money_payee_rule WHERE household_id = ? ORDER BY sort",
        hh,
      ),
      all(
        `SELECT template, every, next_date, active FROM money_recurring r WHERE household_id = ?1
         AND json_extract(template, '$.account_id') IN (SELECT id FROM money_account WHERE household_id = ?2 AND (owner_id IS NULL OR owner_id = ?3))
         AND (json_extract(template, '$.transfer_account_id') IS NULL
           OR json_extract(template, '$.transfer_account_id') IN (SELECT id FROM money_account WHERE household_id = ?2 AND (owner_id IS NULL OR owner_id = ?3)))`,
        hh,
        hh,
        ctx.personId,
      ),
      all(
        "SELECT currency, quote, date, rate, source FROM money_rate WHERE household_id = ? ORDER BY date",
        hh,
      ),
    ],
  );
  const shops = await hiddenPayees(ctx, await hiddenAccounts(ctx));
  return json({
    base_currency: settings?.base_currency ?? "GBP",
    accounts,
    categories,
    payees: payees.filter((p) => !shops.has((p as { id: string }).id)),
    tags,
    rules: rules.filter((r) => !shops.has((r as { payee_id: string }).payee_id)),
    recurring,
    rates,
  });
}

/** GET money/export/txns?after=&limit= : entries in pages (with their parts and tags), oldest first. */
export async function exportTxns(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Number(q.get("limit") ?? 2000) || 2000, 1), 5000);
  const after = q.get("after") ?? "";
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.id, t.type, t.account_id, t.transfer_account_id, t.amount_minor, t.received_minor, t.date, t.payee_id,
            t.category_id, t.note, t.description, t.status,
            (SELECT json_group_array(json_object('category_id', s.category_id, 'amount_minor', s.amount_minor))
               FROM (SELECT * FROM money_split WHERE txn_id = t.id ORDER BY sort) s) AS splits,
            (SELECT json_group_array(tag_id) FROM money_txn_tag WHERE txn_id = t.id) AS tags
       FROM money_txn t JOIN money_account a ON a.id = t.account_id
       LEFT JOIN money_account b ON b.id = t.transfer_account_id
      WHERE t.household_id = ?1 AND t.to_finish = 0 AND (a.owner_id IS NULL OR a.owner_id = ?2)
        AND (b.id IS NULL OR b.owner_id IS NULL OR b.owner_id = ?2) AND t.id > ?3
      ORDER BY t.id LIMIT ?4`,
  )
    .bind(ctx.householdId, ctx.personId, after, limit)
    .all<{ id: string }>();
  return json({
    txns: results,
    next: results.length === limit ? results[results.length - 1]!.id : null,
  });
}
