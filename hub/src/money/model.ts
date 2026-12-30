import { isDate } from "../time";
import { readTerms } from "./planning";
import * as P from "./plan";
import { EVERY, nextOn, type Every } from "./plan";
// Money's records: settings, accounts, groups, categories, tags, payees and transactions.
// Every change goes through commit() in store.ts, so it is recorded with who made it and can be
// undone. Amounts are whole minor units (pence, cents).
import type { Ctx } from "../household";
import { HttpError, bad, json, newId, nowIso, optString, readJson, reqString } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { allRates, convert } from "./everyday";
import { mergeEdit } from "./merge";
import { hiddenAccounts, hiddenPayees } from "./privacy";
import { repeatChange } from "./repeat";
import {
  alignBudgets,
  commit,
  hiddenImports,
  historyHidden,
  inUse,
  linksOf,
  rebuildStatement,
  snapshot,
  type Change,
  type Entity,
  type Snapshot,
} from "./store";

const CURRENCY_RE = /^[A-Z]{3}$/;
const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
export const ACCOUNT_TYPES = [
  "current",
  "savings",
  "cash",
  "wallet",
  "credit_card",
  "loan",
  "mortgage",
];
const TXN_TYPES = ["expense", "income", "transfer", "adjustment"];
const STATUSES = ["pending", "cleared", "reconciled"];
const SOURCES = ["manual", "voice", "receipt", "import", "recurring", "roundup"];
const MAX_MINOR = 1e13; // a trillion pounds is plenty

// ---- small readers ----

function currency(v: unknown, key = "currency"): string {
  if (typeof v !== "string" || !CURRENCY_RE.test(v)) bad("bad_" + key, "Use a code like GBP");
  return v;
}
function date(v: unknown, key = "date"): string {
  if (!isDate(v)) bad("bad_" + key, "Use a date like 2026-12-20");
  return v;
}
function minor(v: unknown, key: string, opts: { signed?: boolean; zero?: boolean } = {}): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || Math.abs(v) > MAX_MINOR)
    bad("bad_" + key, "Whole pence or cents");
  if (!opts.signed && v < 0) bad("bad_" + key, "Can't be negative");
  if (!opts.zero && v === 0) bad("bad_" + key, "Can't be zero");
  return v;
}
function bool(v: unknown, key: string): number {
  if (typeof v !== "boolean") bad("bad_" + key, "true or false");
  return v ? 1 : 0;
}
function colour(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || !COLOUR_RE.test(v)) bad("bad_colour", "Use a colour like #2f7d55");
  return v;
}
function pick<T extends string>(v: unknown, allowed: readonly string[], key: string): T {
  if (typeof v !== "string" || !allowed.includes(v)) bad("bad_" + key);
  return v as T;
}
function int(v: unknown, key: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max)
    bad("bad_" + key, `A whole number from ${min} to ${max}`);
  return v;
}

async function exists(
  ctx: MoneyCtx,
  table: string,
  id: unknown,
  key: string,
  extra = "",
  extraArgs: unknown[] = [],
): Promise<string> {
  if (typeof id !== "string") bad("bad_" + key);
  const row = await ctx.env.DB.prepare(
    `SELECT 1 FROM ${table} WHERE id = ? AND household_id = ? ${extra}`,
  )
    .bind(id, ctx.householdId, ...extraArgs)
    .first();
  if (!row) bad("bad_" + key, "Not found in this household");
  return id;
}

/** An account this adult may see and use: shared, or private to them. */
async function usableAccount(ctx: MoneyCtx, id: unknown, key = "account_id"): Promise<string> {
  return exists(ctx, "money_account", id, key, "AND (owner_id IS NULL OR owner_id = ?)", [
    ctx.personId,
  ]);
}

async function load(ctx: MoneyCtx, entity: Entity, id: string): Promise<Snapshot> {
  const snap = await snapshot(ctx.env.DB, entity, id, ctx.householdId);
  if (!snap) throw new HttpError(404, "not_found");
  if (entity === "account" && snap.row.owner_id && snap.row.owner_id !== ctx.personId)
    throw new HttpError(404, "not_found");
  if (entity === "txn") await guardTxnAccounts(ctx, snap.row);
  return snap;
}

async function guardTxnAccounts(ctx: MoneyCtx, row: Record<string, unknown>): Promise<void> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT owner_id FROM money_account WHERE id IN (?, ?)",
  )
    .bind(row.account_id, row.transfer_account_id ?? row.account_id)
    .all<{ owner_id: string | null }>();
  if (results.some((a) => a.owner_id && a.owner_id !== ctx.personId))
    throw new HttpError(404, "not_found");
}

function clone(s: Snapshot): Snapshot {
  return JSON.parse(JSON.stringify(s)) as Snapshot;
}

async function respond(
  ctx: MoneyCtx,
  entity: Entity,
  id: string,
  batch: string | null,
  status = 200,
) {
  const snap = await snapshot(ctx.env.DB, entity, id, ctx.householdId);
  return json({ ...(snap ? { ...snap.row, ...extras(snap) } : { id }), batch_id: batch }, status);
}
function extras(s: Snapshot) {
  const out: Record<string, unknown> = {};
  if (s.splits) out.splits = s.splits;
  if (s.tags) out.tags = s.tags;
  if (s.members) out.members = s.members;
  return out;
}

// ---- settings ----

const SETTINGS_DEFAULT = {
  base_currency: "GBP",
  currencies: "[]",
  pay_day: null,
  lock_minutes: 5,
  tv_spent: 0,
  alexa_money: 0,
  alexa_balances: 0,
  receipt_cap_mb: 150,
  setup_done: 0,
  rates_online: 0,
  budget_kind: "month",
  zero_based: 0,
  pot_account_id: null,
  low_balance_minor: 0,
  no_spend_goal: null,
  plan_dates: null,
};

export async function readSettings(ctx: Ctx): Promise<Record<string, unknown>> {
  const row = await ctx.env.DB.prepare("SELECT * FROM money_settings WHERE household_id = ?")
    .bind(ctx.householdId)
    .first<Record<string, unknown>>();
  const s = { household_id: ctx.householdId, ...SETTINGS_DEFAULT, ...(row ?? {}) };
  return {
    ...s,
    currencies: JSON.parse(String(s.currencies)) as string[],
    plan_dates: P.calendarOf(s).own,
  };
}

function applySettings(row: Record<string, unknown>, body: Record<string, unknown>) {
  if (body.base_currency !== undefined)
    row.base_currency = currency(body.base_currency, "base_currency");
  if (body.currencies !== undefined) {
    if (!Array.isArray(body.currencies) || body.currencies.length > 20) bad("bad_currencies");
    row.currencies = JSON.stringify([
      ...new Set(body.currencies.map((c) => currency(c, "currencies"))),
    ]);
  }
  if (body.pay_day !== undefined)
    row.pay_day = body.pay_day === null ? null : int(body.pay_day, "pay_day", 1, 31);
  if (body.lock_minutes !== undefined)
    row.lock_minutes = int(body.lock_minutes, "lock_minutes", 1, 60);
  if (body.tv_spent !== undefined) row.tv_spent = bool(body.tv_spent, "tv_spent");
  if (body.alexa_money !== undefined) row.alexa_money = bool(body.alexa_money, "alexa_money");
  if (body.rates_online !== undefined) row.rates_online = bool(body.rates_online, "rates_online");
  // M14 planning
  if (body.budget_kind !== undefined) {
    if (!["month", "quarter", "year"].includes(String(body.budget_kind))) bad("bad_budget_kind");
    row.budget_kind = body.budget_kind;
  }
  if (body.zero_based !== undefined) row.zero_based = bool(body.zero_based, "zero_based");
  if (body.pot_account_id !== undefined) {
    if (
      body.pot_account_id !== null &&
      (typeof body.pot_account_id !== "string" || body.pot_account_id.length > 64)
    )
      bad("bad_pot_account_id");
    row.pot_account_id = body.pot_account_id;
  }
  if (body.low_balance_minor !== undefined)
    row.low_balance_minor = int(body.low_balance_minor, "low_balance_minor", -1e12, 1e12);
  if (body.no_spend_goal !== undefined)
    row.no_spend_goal =
      body.no_spend_goal === null ? null : int(body.no_spend_goal, "no_spend_goal", 1, 31);
  if (body.alexa_balances !== undefined)
    row.alexa_balances = bool(body.alexa_balances, "alexa_balances");
  if (body.receipt_cap_mb !== undefined)
    row.receipt_cap_mb = int(body.receipt_cap_mb, "receipt_cap_mb", 10, 200);
}

/** PATCH money/settings */
export async function updateSettings(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await snapshot(ctx.env.DB, "settings", ctx.householdId, ctx.householdId);
  const row: Record<string, unknown> = before
    ? { ...before.row }
    : { household_id: ctx.householdId, ...SETTINGS_DEFAULT };
  applySettings(row, body);
  row.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "settings", id: ctx.householdId, before, after: { row }, summary: "Money settings" },
  ]);
  await alignBudgets(ctx.env.DB, ctx.householdId, before?.row ?? {}, row);
  return json({ ...(await readSettings(ctx)), batch_id: batch });
}

/** How many periods may have dates of their own (five years of them). */
const MOST_OWN = 60;

/**
 * PUT money/budget/dates {date, start, end} or {date, reset: true}: the period `date` is in runs
 * from `start` to `end` instead of from pay day to pay day, or goes back to pay day. Its plan
 * goes with it.
 */
export async function setPlanDates(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const day = date(body.date, "date");
  const before = await snapshot(ctx.env.DB, "settings", ctx.householdId, ctx.householdId);
  if (!before) throw new HttpError(409, "not_set_up");
  if ((before.row.budget_kind ?? "month") !== "month") bad("bad_budget_kind");
  const cal = P.calendarOf(before.row);
  const period = P.periodOf(day, "month", cal);
  const mine = cal.own.find((o) => o.start === period.start);
  const own = cal.own.filter((o) => o !== mine);
  if (body.reset !== true) {
    const start = date(body.start, "start");
    const end = date(body.end, "end");
    if (end < start) bad("bad_dates", "The last day is before the first");
    if (P.daysBetween(start, end) > 366) bad("bad_dates", "A period can be a year at most");
    const hit = own.find((o) => o.start <= end && o.end >= start);
    if (hit)
      throw new HttpError(
        409,
        "dates_overlap",
        `Those dates run into another period you chose (${hit.start} to ${hit.end}). Change that one first.`,
      );
    if (own.length >= MOST_OWN) bad("too_many", "Too many periods have dates of their own");
    if (mine || start !== period.start || end !== period.end)
      own.push({ id: mine?.id ?? newId(), start, end, was: mine?.was ?? period.start });
  }
  own.sort((a, b) => a.start.localeCompare(b.start));
  const row: Record<string, unknown> = {
    ...before.row,
    plan_dates: own.length ? JSON.stringify(own) : null,
    updated_at: nowIso(),
  };
  const batch =
    row.plan_dates === (before.row.plan_dates ?? null)
      ? null
      : await commit(ctx, [
          {
            entity: "settings",
            id: ctx.householdId,
            before,
            after: { row },
            summary: body.reset === true ? "Plan back to pay-day dates" : "Plan dates changed",
          },
        ]);
  if (batch) await alignBudgets(ctx.env.DB, ctx.householdId, before.row, row);
  const at = body.reset === true ? (mine?.was ?? day) : String(body.start);
  return json({ period: P.periodOf(at, "month", P.calendarOf(row)), batch_id: batch });
}

// ---- the starter set and setup ----

const STARTER_EXPENSES: [string, string, string[]][] = [
  ["Housing", "🏠", ["Rent or mortgage", "Council tax", "Repairs", "Furniture"]],
  ["Utilities", "💡", ["Energy", "Water", "Phone and internet", "TV licence"]],
  ["Food", "🛒", ["Groceries", "Eating out", "Takeaway"]],
  ["Transport", "🚗", ["Fuel", "Public transport", "Parking", "Car costs"]],
  ["Household", "🧺", ["Cleaning", "Garden", "Pets"]],
  ["Health", "🩺", ["Pharmacy", "Dentist", "Opticians"]],
  ["Children", "🧒", ["School", "Clubs", "Childcare", "Pocket money"]],
  ["Shopping", "🛍️", ["Clothes", "Electronics", "Gifts"]],
  ["Leisure", "🎡", ["Holidays", "Subscriptions", "Hobbies"]],
  ["Personal", "💇", ["Hair and beauty", "Fitness"]],
  ["Insurance", "🛡️", []],
  ["Fees and charges", "🏦", ["Bank fees", "Interest"]],
  ["Giving", "🤝", []],
];
const STARTER_INCOME: [string, string][] = [
  ["Salary", "💼"],
  ["Benefits", "🏛️"],
  ["Interest", "📈"],
  ["Refunds", "↩️"],
  ["Gifts received", "🎁"],
  ["Other income", "➕"],
];
export const STARTER_TAGS = [
  "Holiday",
  "Travel",
  "Gift",
  "Family event",
  "Moving house",
  "Education",
  "Health",
  "Work claim",
  "Refund",
  "Reward",
  "One-off",
  "Overseas",
  "Debt repayment",
  "Savings",
  "Investment",
  "Adjustment",
];
const STARTER_GROUPS = ["Everyday", "Savings", "Credit", "Loans", "Joint"];
const GROUP_FOR: Record<string, string> = {
  current: "Everyday",
  cash: "Everyday",
  wallet: "Everyday",
  savings: "Savings",
  credit_card: "Credit",
  loan: "Loans",
  mortgage: "Loans",
};

/** GET money/starters: the starter categories and tags the setup journey offers. */
export async function getStarters(): Promise<Response> {
  return json({
    expense: STARTER_EXPENSES.map(([name, icon, subs]) => ({ name, icon, subs })),
    income: STARTER_INCOME.map(([name, icon]) => ({ name, icon })),
    tags: STARTER_TAGS,
    groups: STARTER_GROUPS,
  });
}

interface AccountInput {
  name: string;
  type: string;
  currency: string;
  opening_minor: number;
  opening_date: string;
}

function readAccount(v: unknown, base: string, today: string): AccountInput {
  if (!v || typeof v !== "object") bad("bad_accounts");
  const a = v as Record<string, unknown>;
  return {
    name: reqString(a, "name", 80),
    type: pick(a.type, ACCOUNT_TYPES, "type"),
    currency: a.currency === undefined ? base : currency(a.currency),
    opening_minor:
      a.opening_minor === undefined
        ? 0
        : minor(a.opening_minor, "opening_minor", { signed: true, zero: true }),
    opening_date: a.opening_date === undefined ? today : date(a.opening_date, "opening_date"),
  };
}

/**
 * POST money/setup {base_currency, currencies?, pay_day?, accounts: [...], hide_categories?: [names],
 * hide_tags?: [names]}: the setup journey. Seeds the starter set once, in a handful of statements
 * (JSON rows, so the free tier's query limits are respected).
 */
export async function setupMoney(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, 32 * 1024);
  const settings = await readSettings(ctx);
  if (settings.setup_done) throw new HttpError(409, "already_set_up", "Money is set up already");
  const row: Record<string, unknown> = {
    ...settings,
    currencies: JSON.stringify(settings.currencies),
  };
  applySettings(row, body);
  const base = String(row.base_currency);
  if (!Array.isArray(body.accounts) || body.accounts.length > 30) bad("bad_accounts");
  const accounts = body.accounts.map((a) => readAccount(a, base, todayOf(ctx)));
  const hideCats = new Set(Array.isArray(body.hide_categories) ? body.hide_categories : []);
  const hideTags = new Set(Array.isArray(body.hide_tags) ? body.hide_tags : []);
  const now = nowIso();
  const hh = ctx.householdId;

  const cats: Record<string, unknown>[] = [];
  STARTER_EXPENSES.forEach(([name, icon, subs], i) => {
    const id = newId();
    cats.push({
      id,
      kind: "expense",
      parent_id: null,
      name,
      icon,
      hidden: hideCats.has(name) ? 1 : 0,
      sort: i,
    });
    subs.forEach((sub, j) =>
      cats.push({
        id: newId(),
        kind: "expense",
        parent_id: id,
        name: sub,
        icon: null,
        hidden: hideCats.has(name) || hideCats.has(`${name} › ${sub}`) ? 1 : 0,
        sort: j,
      }),
    );
  });
  STARTER_INCOME.forEach(([name, icon], i) =>
    cats.push({
      id: newId(),
      kind: "income",
      parent_id: null,
      name,
      icon,
      hidden: hideCats.has(name) ? 1 : 0,
      sort: i,
    }),
  );
  const tags = STARTER_TAGS.map((name) => ({
    id: newId(),
    name,
    hidden: hideTags.has(name) ? 1 : 0,
  }));
  // After a reset, what another adult's private account still uses is here already: not twice.
  const there = await Promise.all([
    ctx.env.DB.prepare(
      "SELECT id, kind, parent_id, name FROM money_category WHERE household_id = ?",
    )
      .bind(hh)
      .all<{ id: string; kind: string; parent_id: string | null; name: string }>(),
    ctx.env.DB.prepare("SELECT name FROM money_tag WHERE household_id = ?")
      .bind(hh)
      .all<{ name: string }>(),
  ]);
  const catKey = (c: Record<string, unknown>) =>
    `${String(c.kind)}|${String(c.parent_id ?? "")}|${String(c.name).toLowerCase()}`;
  const had = new Map(there[0].results.map((c) => [catKey(c), c.id]));
  if (had.size)
    for (const c of [...cats]) {
      const id = had.get(catKey(c));
      if (!id) continue;
      cats.splice(cats.indexOf(c), 1);
      for (const s of cats) if (s.parent_id === c.id) s.parent_id = id;
    }
  const hadTags = new Set(there[1].results.map((t) => t.name.toLowerCase()));
  for (const t of [...tags]) if (hadTags.has(t.name.toLowerCase())) tags.splice(tags.indexOf(t), 1);
  const groups = STARTER_GROUPS.map((name, i) => ({ id: newId(), name, sort: i }));
  const accts = accounts.map((a, i) => ({ id: newId(), ...a, round_ups: 0, sort: i }));
  const members = accts.map((a) => ({
    group_id: groups.find((g) => g.name === GROUP_FOR[a.type])!.id,
    account_id: a.id,
  }));

  const db = ctx.env.DB;
  const j = (v: unknown) => JSON.stringify(v);
  row.setup_done = 1;
  row.updated_at = now;
  await db.batch([
    db
      .prepare(
        `INSERT INTO money_settings (household_id, base_currency, currencies, pay_day, lock_minutes,
         tv_spent, alexa_money, alexa_balances, receipt_cap_mb, setup_done, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT (household_id) DO UPDATE SET base_currency = excluded.base_currency,
         currencies = excluded.currencies, pay_day = excluded.pay_day, setup_done = 1,
         updated_at = excluded.updated_at`,
      )
      .bind(
        hh,
        row.base_currency,
        row.currencies,
        row.pay_day ?? null,
        row.lock_minutes,
        row.tv_spent,
        row.alexa_money,
        row.alexa_balances,
        row.receipt_cap_mb,
        now,
      ),
    db
      .prepare(
        `INSERT INTO money_category (id, household_id, kind, parent_id, name, icon, hidden, sort, updated_at)
       SELECT json_extract(value,'$.id'), ?, json_extract(value,'$.kind'), json_extract(value,'$.parent_id'),
              json_extract(value,'$.name'), json_extract(value,'$.icon'), json_extract(value,'$.hidden'),
              json_extract(value,'$.sort'), ? FROM json_each(?)`,
      )
      .bind(hh, now, j(cats)),
    db
      .prepare(
        `INSERT INTO money_tag (id, household_id, name, starter, hidden, updated_at)
       SELECT json_extract(value,'$.id'), ?, json_extract(value,'$.name'), 1, json_extract(value,'$.hidden'), ?
         FROM json_each(?)`,
      )
      .bind(hh, now, j(tags)),
    db
      .prepare(
        `INSERT INTO money_group (id, household_id, name, sort, updated_at)
       SELECT json_extract(value,'$.id'), ?, json_extract(value,'$.name'), json_extract(value,'$.sort'), ?
         FROM json_each(?)`,
      )
      .bind(hh, now, j(groups)),
    db
      .prepare(
        `INSERT INTO money_account (id, household_id, name, type, currency, opening_minor, opening_date,
         round_ups, sort, updated_at)
       SELECT json_extract(value,'$.id'), ?, json_extract(value,'$.name'), json_extract(value,'$.type'),
              json_extract(value,'$.currency'), json_extract(value,'$.opening_minor'),
              json_extract(value,'$.opening_date'), json_extract(value,'$.round_ups'),
              json_extract(value,'$.sort'), ? FROM json_each(?)`,
      )
      .bind(hh, now, j(accts)),
    db
      .prepare(
        `INSERT INTO money_group_member (group_id, account_id)
       SELECT json_extract(value,'$.group_id'), json_extract(value,'$.account_id') FROM json_each(?)`,
      )
      .bind(j(members)),
    db
      .prepare(
        `INSERT INTO money_history (household_id, batch_id, entity, entity_id, action, summary,
         device_id, device_name, person_id, person_name)
       VALUES (?, ?, 'settings', ?, 'added', 'Set up Money', ?,
         (SELECT name FROM device WHERE id = ?), ?, (SELECT display_name FROM person WHERE id = ?))`,
      )
      .bind(hh, newId(), hh, ctx.deviceId, ctx.deviceId, ctx.personId, ctx.personId),
  ]);
  return getOverview(request, ctx);
}

// ---- reading ----

/**
 * The number of the last change to Money, so a page can tell when another device changed something.
 * It says nothing else: not what changed, nor whose it was.
 */
async function latestChange(ctx: MoneyCtx): Promise<number> {
  const r = await ctx.env.DB.prepare(
    "SELECT MAX(id) AS n FROM money_history WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ n: number | null }>();
  return r?.n ?? 0;
}

/** GET money/latest: cheap enough to ask every few seconds while Money is on screen. */
export async function getLatest(ctx: MoneyCtx): Promise<Response> {
  return json({ latest: await latestChange(ctx) });
}

/** GET money/overview: everything Money's screens need to start. */
export async function getOverview(_request: Request, ctx: MoneyCtx): Promise<Response> {
  const db = ctx.env.DB;
  const hh = ctx.householdId;
  const latest = await latestChange(ctx); // read first: a change after this shows as new
  const [accounts, groups, members, categories, tags, payees, people] = await db.batch([
    db
      .prepare(
        `SELECT id, name, type, currency, opening_minor, opening_date, owner_id, round_ups, in_totals,
                archived, sort, meta, opening_minor + moved_minor AS balance_minor, updated_at
           FROM money_account WHERE household_id = ? AND (owner_id IS NULL OR owner_id = ?)
          ORDER BY sort, name`,
      )
      .bind(hh, ctx.personId),
    db
      .prepare("SELECT id, name, sort FROM money_group WHERE household_id = ? ORDER BY sort, name")
      .bind(hh),
    db
      .prepare(
        `SELECT m.group_id, m.account_id FROM money_group_member m
           JOIN money_group g ON g.id = m.group_id WHERE g.household_id = ?`,
      )
      .bind(hh),
    db
      .prepare(
        `SELECT id, kind, parent_id, name, icon, colour, hidden, sort FROM money_category
          WHERE household_id = ? ORDER BY kind, sort, name`,
      )
      .bind(hh),
    db
      .prepare(
        "SELECT id, name, colour, starter, hidden FROM money_tag WHERE household_id = ? ORDER BY name",
      )
      .bind(hh),
    db
      .prepare(
        `SELECT id, name, kind, aliases, default_category_id, default_account_id, hidden, receipt_hint FROM money_payee
          WHERE household_id = ? ORDER BY name`,
      )
      .bind(hh),
    db
      .prepare(
        "SELECT id, display_name, colour, role FROM person WHERE household_id = ? ORDER BY rowid",
      )
      .bind(hh),
  ]);
  const settings = await readSettings(ctx);
  const accts = accounts!.results as Record<string, unknown>[];
  const memberRows = members!.results as { group_id: string; account_id: string }[];
  const visible = new Set(accts.map((a) => a.id));
  // Net worth in the main currency; accounts in other currencies are listed, never guessed
  // (exchange rates arrive in M12).
  let net = 0;
  const unconverted: string[] = [];
  const rates = await allRates(ctx);
  const today = todayOf(ctx);
  for (const a of accts) {
    if (a.archived || !a.in_totals) continue;
    const v = convert(
      Number(a.balance_minor),
      String(a.currency),
      String(settings.base_currency),
      rates,
      today,
    );
    if (v === null) unconverted.push(String(a.id));
    else {
      net += v;
      if (a.currency !== settings.base_currency) a.base_minor = v;
    }
  }
  const { results: due } = await ctx.env.DB.prepare(
    "SELECT id, template, every, next_date FROM money_recurring WHERE household_id = ? AND active = 1 AND next_date <= ? ORDER BY next_date",
  )
    .bind(ctx.householdId, today)
    .all<Record<string, unknown>>();
  const toFinish = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM money_txn WHERE household_id = ? AND to_finish = 1
        AND account_id IN (SELECT value FROM json_each(?))`,
  )
    .bind(ctx.householdId, JSON.stringify([...visible]))
    .first<{ n: number }>();
  const waiting = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(CASE refund WHEN 1 THEN -amount_minor ELSE amount_minor END), 0) AS minor
       FROM money_waiting WHERE household_id = ? AND state = 'waiting' AND (owner_id IS NULL OR owner_id = ?)`,
  )
    .bind(ctx.householdId, ctx.personId)
    .first<{ n: number; minor: number }>();
  const { results: catUse } = await ctx.env.DB.prepare(
    `SELECT category_id AS id, COUNT(*) AS n FROM money_txn
      WHERE household_id = ? AND category_id IS NOT NULL AND date >= ?
        AND account_id IN (SELECT value FROM json_each(?)) GROUP BY category_id`,
  )
    .bind(
      ctx.householdId,
      new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10),
      JSON.stringify([...visible]),
    )
    .all<{ id: string; n: number }>();
  const shops = await hiddenPayees(ctx, await hiddenAccounts(ctx));
  return json({
    latest,
    category_use: Object.fromEntries(catUse.map((c) => [c.id, c.n])),
    settings,
    accounts: accts,
    groups: (groups!.results as Record<string, unknown>[]).map((g) => ({
      ...g,
      members: memberRows
        .filter((m) => m.group_id === g.id && visible.has(m.account_id))
        .map((m) => m.account_id),
    })),
    categories: categories!.results,
    tags: tags!.results,
    payees: (payees!.results as Record<string, unknown>[])
      .filter((p) => !shops.has(String(p.id)))
      .map((p) => ({
        ...p,
        default_account_id: visible.has(p.default_account_id) ? p.default_account_id : null,
        aliases: JSON.parse(String(p.aliases)) as string[],
      })),
    people: people!.results,
    net_worth: { currency: settings.base_currency, minor: net, unconverted },
    due: due
      .map((r) => ({ ...r, template: JSON.parse(String(r.template)) as Record<string, unknown> }))
      .filter(
        (r) =>
          visible.has(r.template.account_id) &&
          (!r.template.transfer_account_id || visible.has(r.template.transfer_account_id)),
      ),
    to_finish: toFinish?.n ?? 0,
    waiting, // receipts for the next bank statement: in no total
  });
}

/** GET money/txns?account_id&from&to&before&limit: newest first. */
export async function listTxns(_request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const q = url.searchParams;
  const where = ["t.household_id = ?", "(a.owner_id IS NULL OR a.owner_id = ?)"];
  const args: unknown[] = [ctx.householdId, ctx.personId];
  const acc = q.get("account_id");
  if (acc) {
    where.push("(t.account_id = ? OR t.transfer_account_id = ?)");
    args.push(acc, acc);
  }
  if (q.get("from")) {
    where.push("t.date >= ?");
    args.push(date(q.get("from"), "from"));
  }
  if (q.get("to")) {
    where.push("t.date <= ?");
    args.push(date(q.get("to"), "to"));
  }
  const text = q.get("q")?.trim();
  if (text) {
    const amount = /^-?\d+(\.\d{1,2})?$/.test(text) ? Math.round(Math.abs(Number(text)) * 100) : -1;
    // instr, not LIKE: D1 refuses a LIKE pattern longer than 50 letters.
    where.push(
      `(instr(lower(t.note), lower(?)) > 0 OR instr(lower(t.description), lower(?)) > 0
        OR t.amount_minor = ?
        OR t.payee_id IN (SELECT id FROM money_payee WHERE household_id = ? AND (instr(lower(name), lower(?)) > 0 OR instr(lower(aliases), lower(?)) > 0))
        OR t.category_id IN (SELECT id FROM money_category WHERE household_id = ? AND instr(lower(name), lower(?)) > 0)
        OR t.id IN (SELECT s.txn_id FROM money_category c JOIN money_split s ON s.category_id = c.id
                     WHERE c.household_id = ? AND instr(lower(c.name), lower(?)) > 0)
        OR t.id IN (SELECT x.txn_id FROM money_tag g JOIN money_txn_tag x ON x.tag_id = g.id
                     WHERE g.household_id = ? AND instr(lower(g.name), lower(?)) > 0))`,
    );
    // The household is given, not looked up from each entry: each list is then made once, not
    // again for every entry (ten years of entries read a million rows a search).
    const hh = ctx.householdId;
    args.push(text, text, amount, hh, text, text, hh, text, hh, text, hh, text);
  }
  for (const [param, col] of [
    ["payee_id", "t.payee_id"],
    ["person_id", "t.person_id"],
    ["status", "t.status"],
    ["source", "t.source"],
    ["type", "t.type"],
  ] as const) {
    const v = q.get(param);
    if (v) {
      where.push(`${col} = ?`);
      args.push(v);
    }
  }
  // A category means its sub-categories too, and entries split across it.
  const cat = q.get("category_id");
  if (cat) {
    where.push(
      `(t.category_id IN (SELECT id FROM money_category WHERE id = ? OR parent_id = ?)
        OR t.id IN (SELECT s.txn_id FROM money_category c JOIN money_split s ON s.category_id = c.id
                     WHERE c.id = ? OR c.parent_id = ?))`,
    );
    args.push(cat, cat, cat, cat);
  }
  if (q.get("tag_id")) {
    where.push("t.id IN (SELECT txn_id FROM money_txn_tag WHERE tag_id = ?)");
    args.push(q.get("tag_id"));
  }
  if (q.get("to_finish") === "1") where.push("t.to_finish = 1");
  const before = q.get("before"); // "date|id" for the next page
  if (before) {
    const [d, id] = before.split("|");
    where.push("(t.date < ? OR (t.date = ? AND t.id < ?))");
    args.push(date(d, "before"), d, id ?? "");
  }
  const limit = Math.min(Number(q.get("limit") ?? 100) || 100, 200);
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.*, (SELECT json_group_array(tag_id) FROM money_txn_tag WHERE txn_id = t.id) AS tag_ids,
            (SELECT json_group_array(json_object('category_id', category_id, 'amount_minor', amount_minor, 'note', note))
               FROM money_split WHERE txn_id = t.id) AS split_json
       FROM money_txn t JOIN money_account a ON a.id = t.account_id
       LEFT JOIN money_account b ON b.id = t.transfer_account_id
      WHERE ${where.join(" AND ")} AND (b.id IS NULL OR b.owner_id IS NULL OR b.owner_id = ?)
      ORDER BY t.date DESC, t.id DESC LIMIT ?`,
  )
    .bind(...args, ctx.personId, limit)
    .all<Record<string, unknown>>();
  const txns: Record<string, unknown>[] = results.map(({ tag_ids, split_json, ...t }) => ({
    ...t,
    tags: JSON.parse(String(tag_ids)) as string[],
    splits: JSON.parse(String(split_json)) as unknown[],
  }));
  const last = txns.at(-1);
  return json({
    txns,
    next: txns.length === limit && last ? `${String(last.date)}|${String(last.id)}` : null,
  });
}

// ---- accounts ----

/** POST money/accounts */
export async function createAccount(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const settings = await readSettings(ctx);
  const a = readAccount(body, String(settings.base_currency), todayOf(ctx));
  const id = newId();
  const terms = body.meta === undefined ? null : readTerms(a.type, body.meta);
  const row: Record<string, unknown> = {
    id,
    household_id: ctx.householdId,
    ...a,
    owner_id: body.private === true ? ctx.personId : null,
    round_ups: body.round_ups === undefined ? 0 : bool(body.round_ups, "round_ups"),
    in_totals: body.in_totals === undefined ? 1 : bool(body.in_totals, "in_totals"),
    archived: 0,
    sort: body.sort === undefined ? 999 : int(body.sort, "sort", 0, 9999),
    meta: terms ? JSON.stringify(terms) : null,
    updated_at: nowIso(),
  };
  const batch = await commit(ctx, [
    { entity: "account", id, before: null, after: { row }, summary: a.name },
  ]);
  return respond(ctx, "account", id, batch, 201);
}

/** PATCH money/accounts/{id} */
export async function updateAccount(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const sent = await readJson(request);
  const before = await load(ctx, "account", id);
  const body = await mergeEdit(ctx, "account", id, sent, before);
  if (sent.base && !Object.keys(body).length) return respond(ctx, "account", id, null);
  const after = clone(before);
  const r = after.row;
  if (body.name !== undefined) r.name = reqString(body, "name", 80);
  if (body.type !== undefined) r.type = pick(body.type, ACCOUNT_TYPES, "type");
  if (body.currency !== undefined) {
    if ((await inUse(ctx.env.DB, "account", id)) && body.currency !== r.currency)
      bad("in_use", "An account with entries keeps its currency");
    r.currency = currency(body.currency);
  }
  if (body.opening_minor !== undefined)
    r.opening_minor = minor(body.opening_minor, "opening_minor", { signed: true, zero: true });
  if (body.opening_date !== undefined) r.opening_date = date(body.opening_date, "opening_date");
  if (body.private !== undefined) r.owner_id = bool(body.private, "private") ? ctx.personId : null;
  for (const k of ["round_ups", "in_totals", "archived"] as const)
    if (body[k] !== undefined) r[k] = bool(body[k], k);
  // Card and loan terms (statement and due day, limit, rate, schedule).
  if (body.meta !== undefined) {
    const m = readTerms(String(r.type), body.meta);
    r.meta = m ? JSON.stringify(m) : null;
  }
  if (body.sort !== undefined) r.sort = int(body.sort, "sort", 0, 9999);
  r.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "account", id, before, after, summary: String(r.name) },
  ]);
  return respond(ctx, "account", id, batch);
}

/** DELETE money/accounts/{id}: only an account with no entries; otherwise close it. */
export async function deleteAccount(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await load(ctx, "account", id);
  if (await inUse(ctx.env.DB, "account", id))
    bad("in_use", "This account has entries or repeats. Close it instead: its history stays.");
  before.links = await linksOf(ctx.env.DB, "account", id);
  const batch = await commit(ctx, [
    { entity: "account", id, before, after: null, summary: String(before.row.name) },
  ]);
  return json({ id, batch_id: batch });
}

// ---- groups ----

async function readMembers(ctx: MoneyCtx, v: unknown): Promise<string[]> {
  if (!Array.isArray(v) || v.length > 100) bad("bad_members");
  const ids = [...new Set(v)];
  for (const a of ids) await usableAccount(ctx, a, "members");
  return (ids as string[]).sort();
}

export async function createGroup(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const id = newId();
  const after: Snapshot = {
    row: {
      id,
      household_id: ctx.householdId,
      name: reqString(body, "name", 40),
      sort: body.sort === undefined ? 999 : int(body.sort, "sort", 0, 9999),
      updated_at: nowIso(),
    },
    members: body.members === undefined ? [] : await readMembers(ctx, body.members),
  };
  const batch = await commit(ctx, [
    { entity: "group", id, before: null, after, summary: String(after.row.name) },
  ]);
  return respond(ctx, "group", id, batch, 201);
}

export async function updateGroup(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const sent = await readJson(request);
  const before = await load(ctx, "group", id);
  const hidden = await hiddenAccounts(ctx);
  const body = await mergeEdit(ctx, "group", id, sent, before, {
    ...before.row,
    members: (before.members ?? []).filter((a) => !hidden.has(a)),
  });
  if (sent.base && !Object.keys(body).length) return respond(ctx, "group", id, null);
  const after = clone(before);
  if (body.name !== undefined) after.row.name = reqString(body, "name", 40);
  if (body.sort !== undefined) after.row.sort = int(body.sort, "sort", 0, 9999);
  if (body.members !== undefined) {
    // Keep other adults' private accounts in the group: this adult can't see them to choose.
    const { results } = await ctx.env.DB.prepare(
      `SELECT m.account_id FROM money_group_member m JOIN money_account a ON a.id = m.account_id
        WHERE m.group_id = ? AND a.owner_id IS NOT NULL AND a.owner_id != ?`,
    )
      .bind(id, ctx.personId)
      .all<{ account_id: string }>();
    after.members = [
      ...new Set([...(await readMembers(ctx, body.members)), ...results.map((r) => r.account_id)]),
    ].sort();
  }
  after.row.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "group", id, before, after, summary: String(after.row.name) },
  ]);
  return respond(ctx, "group", id, batch);
}

export async function deleteGroup(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await load(ctx, "group", id);
  const batch = await commit(ctx, [
    { entity: "group", id, before, after: null, summary: String(before.row.name) },
  ]);
  return json({ id, batch_id: batch });
}

// ---- categories, tags, payees ----

export async function createCategory(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const kind = pick(body.kind, ["expense", "income"], "kind");
  let parent: string | null = null;
  if (body.parent_id !== undefined && body.parent_id !== null) {
    parent = await exists(
      ctx,
      "money_category",
      body.parent_id,
      "parent_id",
      "AND parent_id IS NULL AND kind = ?",
      [kind],
    );
  }
  const id = newId();
  const row = {
    id,
    household_id: ctx.householdId,
    kind,
    parent_id: parent,
    name: reqString(body, "name", 80),
    icon: optString(body, "icon", 8) ?? null,
    colour: colour(body.colour),
    hidden: 0,
    sort: body.sort === undefined ? 999 : int(body.sort, "sort", 0, 9999),
    updated_at: nowIso(),
  };
  const batch = await commit(ctx, [
    { entity: "category", id, before: null, after: { row }, summary: row.name },
  ]);
  return respond(ctx, "category", id, batch, 201);
}

export async function updateCategory(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const sent = await readJson(request);
  const before = await load(ctx, "category", id);
  const body = await mergeEdit(ctx, "category", id, sent, before);
  if (sent.base && !Object.keys(body).length) return respond(ctx, "category", id, null);
  const after = clone(before);
  const r = after.row;
  if (body.name !== undefined) r.name = reqString(body, "name", 80);
  if (body.icon !== undefined) r.icon = optString(body, "icon", 8) ?? null;
  if (body.colour !== undefined) r.colour = colour(body.colour);
  if (body.hidden !== undefined) r.hidden = bool(body.hidden, "hidden");
  if (body.fixed !== undefined) r.fixed = bool(body.fixed, "fixed");
  if (body.sort !== undefined) r.sort = int(body.sort, "sort", 0, 9999);
  if (body.parent_id !== undefined) {
    if (body.parent_id === null) r.parent_id = null;
    else {
      if (body.parent_id === id) bad("bad_parent_id");
      const kids = await ctx.env.DB.prepare(
        "SELECT 1 FROM money_category WHERE parent_id = ? LIMIT 1",
      )
        .bind(id)
        .first();
      if (kids)
        bad("bad_parent_id", "Categories go two levels deep: move its sub-categories first");
      r.parent_id = await exists(
        ctx,
        "money_category",
        body.parent_id,
        "parent_id",
        "AND parent_id IS NULL AND kind = ?",
        [r.kind],
      );
    }
  }
  r.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "category", id, before, after, summary: String(r.name) },
  ]);
  return respond(ctx, "category", id, batch);
}

async function deleteSimple(entity: Entity, id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await load(ctx, entity, id);
  if (await inUse(ctx.env.DB, entity, id))
    bad("in_use", "It's used by entries, repeats, rules or a budget. Merge it or hide it instead.");
  before.links = await linksOf(ctx.env.DB, entity, id);
  const batch = await commit(ctx, [
    { entity, id, before, after: null, summary: String(before.row.name) },
  ]);
  return json({ id, batch_id: batch });
}
export const deleteCategory = (id: string, ctx: MoneyCtx) => deleteSimple("category", id, ctx);
export const deleteTag = (id: string, ctx: MoneyCtx) => deleteSimple("tag", id, ctx);
export const deletePayee = (id: string, ctx: MoneyCtx) => deleteSimple("payee", id, ctx);

export async function createTag(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const id = newId();
  const row = {
    id,
    household_id: ctx.householdId,
    name: reqString(body, "name", 40),
    colour: colour(body.colour),
    starter: 0,
    hidden: 0,
    updated_at: nowIso(),
  };
  const batch = await commit(ctx, [
    { entity: "tag", id, before: null, after: { row }, summary: row.name },
  ]);
  return respond(ctx, "tag", id, batch, 201);
}

export async function updateTag(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const sent = await readJson(request);
  const before = await load(ctx, "tag", id);
  const body = await mergeEdit(ctx, "tag", id, sent, before);
  if (sent.base && !Object.keys(body).length) return respond(ctx, "tag", id, null);
  const after = clone(before);
  if (body.name !== undefined) after.row.name = reqString(body, "name", 40);
  if (body.colour !== undefined) after.row.colour = colour(body.colour);
  if (body.hidden !== undefined) after.row.hidden = bool(body.hidden, "hidden");
  after.row.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "tag", id, before, after, summary: String(after.row.name) },
  ]);
  return respond(ctx, "tag", id, batch);
}

async function payeeFields(
  ctx: MoneyCtx,
  body: Record<string, unknown>,
  r: Record<string, unknown>,
) {
  if (body.name !== undefined) r.name = reqString(body, "name", 120);
  if (body.kind !== undefined) r.kind = pick(body.kind, ["payee", "payer", "both"], "kind");
  if (body.aliases !== undefined) {
    if (!Array.isArray(body.aliases) || body.aliases.length > 50) bad("bad_aliases");
    r.aliases = JSON.stringify([
      ...new Set(
        body.aliases.map((a) => {
          if (typeof a !== "string" || !a.trim() || a.length > 80) bad("bad_aliases");
          return a.trim();
        }),
      ),
    ]);
  }
  if (body.default_category_id !== undefined)
    r.default_category_id =
      body.default_category_id === null
        ? null
        : await exists(ctx, "money_category", body.default_category_id, "default_category_id");
  if (body.default_account_id !== undefined)
    r.default_account_id =
      body.default_account_id === null
        ? null
        : await usableAccount(ctx, body.default_account_id, "default_account_id");
  if (body.hidden !== undefined) r.hidden = bool(body.hidden, "hidden");
}

export async function createPayee(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const id = newId();
  const row: Record<string, unknown> = {
    id,
    household_id: ctx.householdId,
    name: "",
    kind: "both",
    aliases: "[]",
    default_category_id: null,
    default_account_id: null,
    hidden: 0,
    updated_at: nowIso(),
  };
  if (body.name === undefined) bad("missing_name");
  await payeeFields(ctx, body, row);
  const batch = await commit(ctx, [
    { entity: "payee", id, before: null, after: { row }, summary: String(row.name) },
  ]);
  return respond(ctx, "payee", id, batch, 201);
}

export async function updatePayee(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const sent = await readJson(request);
  const before = await load(ctx, "payee", id);
  const body = await mergeEdit(ctx, "payee", id, sent, before);
  if (sent.base && !Object.keys(body).length) return respond(ctx, "payee", id, null);
  const after = clone(before);
  await payeeFields(ctx, body, after.row);
  after.row.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "payee", id, before, after, summary: String(after.row.name) },
  ]);
  return respond(ctx, "payee", id, batch);
}

// ---- transactions ----

async function txnFields(ctx: MoneyCtx, body: Record<string, unknown>, s: Snapshot): Promise<void> {
  const r = s.row;
  if (body.type !== undefined) r.type = pick(body.type, TXN_TYPES, "type");
  if (body.account_id !== undefined) r.account_id = await usableAccount(ctx, body.account_id);
  if (body.amount_minor !== undefined)
    r.amount_minor = minor(body.amount_minor, "amount_minor", {
      signed: r.type === "adjustment",
      zero: true, // only for an entry to finish later, checked once it's whole
    });
  if (body.date !== undefined) r.date = date(body.date);
  if (body.payee_id !== undefined)
    r.payee_id =
      body.payee_id === null ? null : await exists(ctx, "money_payee", body.payee_id, "payee_id");
  if (body.category_id !== undefined)
    r.category_id =
      body.category_id === null
        ? null
        : await exists(ctx, "money_category", body.category_id, "category_id");
  if (body.person_id !== undefined)
    r.person_id =
      body.person_id === null ? null : await exists(ctx, "person", body.person_id, "person_id");
  if (body.note !== undefined) r.note = optString(body, "note", 500) ?? null;
  if (body.status !== undefined) r.status = pick(body.status, STATUSES, "status");
  if (body.source !== undefined) r.source = pick(body.source, SOURCES, "source");
  if (body.transfer_account_id !== undefined)
    r.transfer_account_id =
      body.transfer_account_id === null
        ? null
        : await usableAccount(ctx, body.transfer_account_id, "transfer_account_id");
  if (body.received_minor !== undefined)
    r.received_minor =
      body.received_minor === null ? null : minor(body.received_minor, "received_minor");
  if (body.original_minor !== undefined)
    r.original_minor =
      body.original_minor === null ? null : minor(body.original_minor, "original_minor");
  if (body.original_currency !== undefined)
    r.original_currency =
      body.original_currency === null
        ? null
        : currency(body.original_currency, "original_currency");
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 20) bad("bad_tags");
    const ids = [...new Set(body.tags)];
    for (const t of ids) await exists(ctx, "money_tag", t, "tags");
    s.tags = (ids as string[]).sort();
  }
  if (body.splits !== undefined) {
    if (body.splits === null || (Array.isArray(body.splits) && body.splits.length === 0))
      s.splits = [];
    else {
      if (!Array.isArray(body.splits) || body.splits.length > 30) bad("bad_splits");
      const out: Record<string, unknown>[] = [];
      for (const [i, v] of body.splits.entries()) {
        if (!v || typeof v !== "object") bad("bad_splits");
        const sp = v as Record<string, unknown>;
        out.push({
          id: newId(),
          category_id:
            sp.category_id == null
              ? null
              : await exists(ctx, "money_category", sp.category_id, "splits"),
          amount_minor: minor(sp.amount_minor, "splits"),
          note: optString(sp, "note", 200) ?? null,
          sort: i,
        });
      }
      s.splits = out;
    }
  }
  if (body.to_finish !== undefined) r.to_finish = bool(body.to_finish, "to_finish");
  if (body.return_by !== undefined)
    r.return_by = body.return_by === null ? null : date(body.return_by, "return_by");
  if (body.warranty_until !== undefined)
    r.warranty_until =
      body.warranty_until === null ? null : date(body.warranty_until, "warranty_until");
  if (body.shared_with !== undefined)
    r.shared_with = body.shared_with === null ? null : int(body.shared_with, "shared_with", 1, 20);
  if (body.description !== undefined) r.description = optString(body, "description", 300) ?? null;
  if (body.items !== undefined) {
    if (body.items === null) r.items = null;
    else {
      if (!Array.isArray(body.items) || body.items.length > 100) bad("bad_items");
      const items: Record<string, unknown>[] = [];
      for (const v of body.items) {
        if (!v || typeof v !== "object") bad("bad_items");
        const it = v as Record<string, unknown>;
        items.push({
          name: reqString(it, "name", 120),
          price_minor: minor(it.price_minor, "items", { signed: true, zero: true }),
          category_id:
            it.category_id == null
              ? null
              : await exists(ctx, "money_category", it.category_id, "items"),
        });
      }
      r.items = JSON.stringify(items);
    }
  }
  // The whole entry must make sense.
  if (r.type === "transfer") {
    if (!r.transfer_account_id)
      bad("missing_transfer_account_id", "A transfer needs the other account");
    if (r.transfer_account_id === r.account_id)
      bad("bad_transfer_account_id", "Choose a different account");
    r.category_id = null;
    s.splits = [];
    // Pounds aren't euros: what arrived can't be guessed from what left.
    const moved = ["type", "account_id", "transfer_account_id", "amount_minor", "received_minor"];
    if (
      r.received_minor === null &&
      Number(r.amount_minor) > 0 &&
      moved.some((k) => body[k] !== undefined)
    ) {
      const { results } = await ctx.env.DB.prepare(
        "SELECT DISTINCT currency FROM money_account WHERE id IN (?, ?)",
      )
        .bind(r.account_id, r.transfer_account_id)
        .all<{ currency: string }>();
      if (results.length > 1)
        bad(
          "missing_received_minor",
          "Those accounts are in different currencies: enter the amount received too",
        );
    }
  } else {
    r.transfer_account_id = null;
    r.received_minor = null;
  }
  if (r.type === "adjustment" && r.amount_minor === 0) bad("bad_amount_minor", "Can't be zero");
  if (r.type !== "adjustment" && Number(r.amount_minor) < 0)
    bad("bad_amount_minor", "Can't be negative");
  // Only an entry to finish later may not have its amount yet.
  if (r.to_finish !== 1 && r.type !== "adjustment" && Number(r.amount_minor) === 0)
    bad("bad_amount_minor", "Enter the amount, or keep it to finish later");
  if (s.splits?.length) {
    const sum = s.splits.reduce((n, sp) => n + Number(sp.amount_minor), 0);
    if (sum !== Number(r.amount_minor)) bad("bad_splits", "The parts must add up to the amount");
    r.category_id = null;
  }
}

/** POST money/txns */
export async function createTxn(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const s = await createTxnRow(ctx, body);
  const id = String(s.row.id);
  const changes: Change[] = [{ entity: "txn", id, before: null, after: s, summary: summaryOf(s) }];
  // "Repeat every month" makes a recurring item, starting from the next one.
  if (body.repeat !== undefined && body.repeat !== null) {
    const every = pick<Every>(body.repeat, EVERY, "repeat");
    changes.push(repeatChange(ctx, s, every));
  }
  const batch = await commit(ctx, changes);
  const dup = await possibleDuplicate(ctx, s.row);
  const res = await respond(ctx, "txn", id, batch, 201);
  if (!dup) return res;
  const out = (await res.json()) as Record<string, unknown>;
  return json({ ...out, possible_duplicate: dup }, 201);
}

/** A new entry from a request body, checked, with payee rules applied; not yet saved. */
export async function createTxnRow(
  ctx: MoneyCtx,
  body: Record<string, unknown>,
): Promise<Snapshot> {
  const id = newId();
  const now = nowIso();
  const s: Snapshot = {
    row: {
      id,
      household_id: ctx.householdId,
      type: pick(body.type, TXN_TYPES, "type"),
      account_id: null,
      transfer_account_id: null,
      amount_minor: 0,
      received_minor: null,
      original_minor: null,
      original_currency: null,
      date: now.slice(0, 10),
      payee_id: null,
      category_id: null,
      person_id: ctx.personId,
      note: null,
      status: "cleared",
      source: "manual",
      import_id: null,
      to_finish: 0,
      return_by: null,
      warranty_until: null,
      items: null,
      shared_with: null,
      description: null,
      created_at: now,
      updated_at: now,
    },
    splits: [],
    tags: [],
  };
  if (body.account_id === undefined) bad("missing_account_id");
  if (body.amount_minor === undefined && body.to_finish !== true) bad("missing_amount_minor");
  await txnFields(ctx, body, s);
  // A payee rule names the payee and category from the bank's or receipt's wording.
  if (s.row.description && !s.row.payee_id) {
    const rule = await matchRule(ctx, String(s.row.description));
    if (rule) {
      s.row.payee_id = rule.payee_id;
      if (!s.row.category_id && !s.splits?.length && s.row.type !== "transfer")
        s.row.category_id = rule.category_id;
    }
  }
  return s;
}

/** What a repeat copies from an entry. */
export function templateOf(s: Snapshot): Record<string, unknown> {
  const r = s.row;
  return {
    type: r.type,
    account_id: r.account_id,
    transfer_account_id: r.transfer_account_id,
    amount_minor: r.amount_minor,
    ...(r.received_minor == null ? {} : { received_minor: r.received_minor }),
    payee_id: r.payee_id,
    category_id: r.category_id,
    note: r.note,
    splits: (s.splits ?? []).map((x) => ({
      category_id: x.category_id,
      amount_minor: x.amount_minor,
    })),
    tags: s.tags ?? [],
  };
}

/** The next date of a repeat. Monthly kinds keep `day` (the 31st stays the 31st after February). */
export function nextDate(from: string, every: string, day?: number | null): string {
  return nextOn(from, every, day ?? null);
}
/** The day a monthly, quarterly or yearly repeat keeps, from its first date. */
export function repeatDay(date: string, every: string): number | null {
  return ["month", "quarter", "year"].includes(every) ? Number(date.slice(8, 10)) : null;
}
/** What kind of repeat an entry makes. */
export function repeatKind(type: unknown): string {
  return type === "income" ? "income" : type === "transfer" ? "transfer" : "bill";
}

/** Another entry like this one within 2 days: shown as a note, never blocking. */
async function possibleDuplicate(ctx: MoneyCtx, r: Record<string, unknown>) {
  if (!r.amount_minor) return null;
  const d = new Date(`${String(r.date)}T12:00:00Z`).getTime();
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return ctx.env.DB.prepare(
    `SELECT id, date, amount_minor, payee_id FROM money_txn
      WHERE household_id = ? AND account_id = ? AND amount_minor = ? AND type = ? AND id != ?
        AND date BETWEEN ? AND ?
        AND COALESCE(transfer_account_id, '') NOT IN
            (SELECT id FROM money_account WHERE owner_id IS NOT NULL AND owner_id != ?) LIMIT 1`,
  )
    .bind(
      ctx.householdId,
      r.account_id,
      r.amount_minor,
      r.type,
      r.id,
      iso(d - 2 * 86400000),
      iso(d + 2 * 86400000),
      ctx.personId,
    )
    .first();
}

/** The first payee rule whose words are in this wording. */
export async function matchRule(ctx: MoneyCtx, text: string) {
  return ctx.env.DB.prepare(
    `SELECT payee_id, category_id FROM money_payee_rule
      WHERE household_id = ? AND instr(lower(?), lower(contains)) > 0
      ORDER BY sort, length(contains) DESC LIMIT 1`,
  )
    .bind(ctx.householdId, text)
    .first<{ payee_id: string | null; category_id: string | null }>();
}

function summaryOf(s: Snapshot): string {
  const r = s.row;
  return `${String(r.type)} ${(Number(r.amount_minor) / 100).toFixed(2)} on ${String(r.date)}`;
}

/** PATCH money/txns/{id} */
export async function updateTxn(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const sent = await readJson(request);
  const before = await load(ctx, "txn", id);
  const body = await mergeEdit(ctx, "txn", id, sent, before);
  if (sent.base && !Object.keys(body).length) return respond(ctx, "txn", id, null);
  if (
    before.row.status === "reconciled" &&
    (body.status === undefined || body.status === "reconciled") &&
    Object.keys(body).length
  )
    bad("reconciled", "This entry is reconciled with a statement. Un-reconcile it first.");
  const after = clone(before);
  await txnFields(ctx, body, after);
  after.row.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "txn", id, before, after, summary: summaryOf(after) },
  ]);
  return respond(ctx, "txn", id, batch);
}

/** DELETE money/txns/{id} */
export async function deleteTxn(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await load(ctx, "txn", id);
  const batch = await commit(ctx, [
    { entity: "txn", id, before, after: null, summary: summaryOf(before) },
  ]);
  return json({ id, batch_id: batch });
}

// ---- history and undo ----

/** GET money/history?entity&id&before&limit: newest first. */
export async function listHistory(_request: Request, ctx: MoneyCtx, url: URL): Promise<Response> {
  const q = url.searchParams;
  const where = ["household_id = ?"];
  const args: unknown[] = [ctx.householdId];
  if (q.get("entity")) {
    where.push("entity = ?");
    args.push(q.get("entity"));
  }
  if (q.get("id")) {
    where.push("entity_id = ?");
    args.push(q.get("id"));
  }
  const older = Number(q.get("before") ?? 0) || 0; // the next page
  if (older) {
    where.push("id < ?");
    args.push(older);
  }
  const limit = Math.min(Number(q.get("limit") ?? 50) || 50, 200);
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, batch_id, entity, entity_id, action, summary, device_name, person_name, undone_by, at,
            before_json, after_json
       FROM money_history WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`,
  )
    .bind(...args, limit)
    .all<Record<string, unknown>>();
  // Never show a record from another adult's private account, or a shop only used in one.
  const hidden = await hiddenAccounts(ctx);
  const shops = await hiddenPayees(ctx, hidden);
  const imports = await hiddenImports(ctx, hidden);
  const out = results.filter(
    (h) =>
      !(h.entity === "import" && imports.has(String(h.entity_id))) &&
      !(h.entity === "payee" && shops.has(String(h.entity_id))) &&
      !(
        h.entity === "rule" &&
        [h.before_json, h.after_json].some(
          (j) => j && shops.has(String((JSON.parse(String(j)) as Snapshot).row.payee_id)),
        )
      ) &&
      !historyHidden(
        ctx,
        h as { entity: unknown; before_json: unknown; after_json: unknown },
        hidden,
      ),
  );
  return json({
    history: out.map(({ before_json, after_json, ...h }) => ({
      ...h,
      fields:
        h.entity === "bulk" || h.entity === "import" ? [] : changedFields(before_json, after_json),
      can_undo: h.entity === "import" ? h.action !== "undone" : Boolean(before_json || after_json),
    })),
    next: results.length === limit ? results.at(-1)!.id : null,
  });
}

function changedFields(b: unknown, a: unknown): string[] {
  if (!b || !a) return [];
  const before = JSON.parse(String(b)) as Snapshot;
  const after = JSON.parse(String(a)) as Snapshot;
  const keys = new Set([...Object.keys(before.row), ...Object.keys(after.row)]);
  const out = [...keys].filter(
    (k) => k !== "updated_at" && JSON.stringify(before.row[k]) !== JSON.stringify(after.row[k]),
  );
  if (JSON.stringify(before.tags) !== JSON.stringify(after.tags)) out.push("tags");
  if (
    JSON.stringify(before.splits?.map((s) => [s.category_id, s.amount_minor])) !==
    JSON.stringify(after.splits?.map((s) => [s.category_id, s.amount_minor]))
  )
    out.push("splits");
  if (JSON.stringify(before.members) !== JSON.stringify(after.members)) out.push("members");
  return out;
}

export { undoBatch } from "./store";

/** POST money/rebuild: works every running total out again from the transactions. */
export async function rebuildTotals(_request: Request, ctx: MoneyCtx): Promise<Response> {
  await rebuildStatement(ctx.env.DB, ctx.householdId).run();
  return getOverview(_request, ctx);
}

// ---- the TV and Alexa ----

/** First day of this month in the household's time zone, and of the next. */
export function monthBounds(tz: string, now = new Date()): { from: string; to: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const m = Number(parts.find((p) => p.type === "month")!.value);
  const from = `${y}-${String(m).padStart(2, "0")}-01`;
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return { from, to: `${ny}-${String(nm).padStart(2, "0")}-01` };
}

/** This month's everyday spending in the main currency, from shared accounts only. */
export async function spentThisMonth(ctx: Ctx): Promise<{ minor: number; currency: string }> {
  const settings = await readSettings(ctx);
  const base = String(settings.base_currency);
  const { from, to } = monthBounds(ctx.tz);
  const { results } = await ctx.env.DB.prepare(
    `SELECT a.currency AS cur, SUM(t.amount_minor) AS spent FROM money_txn t
       JOIN money_account a ON a.id = t.account_id
      WHERE t.household_id = ? AND t.type = 'expense' AND t.to_finish = 0
        AND t.date >= ? AND t.date < ? AND a.owner_id IS NULL
      GROUP BY a.currency`,
  )
    .bind(ctx.householdId, from, to)
    .all<{ cur: string; spent: number }>();
  // Other currencies count at the latest rate; without one they're left out, never guessed.
  const rates = results.some((r) => r.cur !== base) ? await allRates(ctx) : [];
  const minor = results.reduce((n, r) => n + (convert(r.spent, r.cur, base, rates, to) ?? 0), 0);
  return { minor, currency: base };
}

/** GET money/tv: the one line a home TV may show, when an adult has turned it on. */
export async function tvLine(_request: Request, ctx: Ctx): Promise<Response> {
  if (ctx.kind !== "tv" || ctx.guest) throw new HttpError(403, "tv_only");
  const settings = await readSettings(ctx);
  if (!settings.tv_spent) return json({ show: false });
  return json({ show: true, spent: await spentThisMonth(ctx) });
}
