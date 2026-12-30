// M14 Money: planning on the hub. Budgets (lines, plan ahead, period close, the annual grid),
// repeats that post or remind, spotting regular payments, subscriptions, the cash-flow forecast,
// savings goals, round-ups, the bills pot, no-spend days, cards, loans and the debt plan.
// The maths lives in plan.ts; this file reads and writes.
import { isDate } from "../time";
import { HttpError, bad, json, newId, nowIso, objects, readJson } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { convert, type Rate } from "./everyday";
import { createTxnRow, nextDate, readSettings } from "./model";
import { postingOf, usableTemplates, withAmount, type Posting } from "./repeat";
import * as P from "./plan";
import { hiddenAccounts, touchesHidden, visible } from "./privacy";
import {
  commit,
  commitBulk,
  onlyIf,
  snapshot,
  type Change,
  type Row,
  type Snapshot,
} from "./store";

const KINDS: P.PeriodKind[] = ["month", "quarter", "year"];
const TARGETS = ["category", "tag", "group", "person", "income", "total"] as const;
type Target = (typeof TARGETS)[number];
const intIn = (v: unknown, name: string, min: number, max: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) bad(`bad_${name}`);
  return v as number;
};

/** The settings, rates and accounts read once for a screen made of several answers (planSummary). */
const once = new WeakMap<MoneyCtx, Map<string, Promise<unknown>>>();
function shared<T>(ctx: MoneyCtx, key: string, read: () => Promise<T>): Promise<T> {
  const had = once.get(ctx);
  if (!had) return read();
  if (!had.has(key)) had.set(key, read());
  return had.get(key) as Promise<T>;
}

const base = (ctx: MoneyCtx) => shared(ctx, "base", () => readBase(ctx));
const rates = (ctx: MoneyCtx) => shared(ctx, "rates", () => readRates(ctx));
/** Accounts this adult may see, with currency, type, balance and terms. */
const accounts = (ctx: MoneyCtx) => shared(ctx, "accounts", () => readAccounts(ctx));

async function readBase(ctx: MoneyCtx) {
  const s = await readSettings(ctx);
  return {
    currency: String(s.base_currency),
    calendar: P.calendarOf(s),
    kind: (KINDS.includes(s.budget_kind as P.PeriodKind) ? s.budget_kind : "month") as P.PeriodKind,
    settings: s,
  };
}
async function readRates(ctx: MoneyCtx): Promise<Rate[]> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT currency, quote, date, rate FROM money_rate WHERE household_id = ? ORDER BY date",
  )
    .bind(ctx.householdId)
    .all<Rate>();
  return results;
}
async function readAccounts(ctx: MoneyCtx) {
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, name, type, currency, round_ups, archived, meta, opening_minor + moved_minor AS balance
       FROM money_account WHERE household_id = ? AND (owner_id IS NULL OR owner_id = ?)`,
  )
    .bind(ctx.householdId, ctx.personId)
    .all<{
      id: string;
      name: string;
      type: string;
      currency: string;
      round_ups: number;
      archived: number;
      meta: string | null;
      balance: number;
    }>();
  return results.map((a) => ({
    ...a,
    terms: a.meta ? (JSON.parse(a.meta) as Record<string, unknown>) : {},
  }));
}

// ---------- spending ----------

type Spent = {
  cat: Map<string, number>;
  /** By top-level category only (each pound once). */
  top: Map<string, number>;
  tag: Map<string, number>;
  group: Map<string, number>;
  person: Map<string, number>;
  income: number;
  total: number;
};

const spending = async (ctx: MoneyCtx, from: string, to: string, cur: string, rs: Rate[]) =>
  (await spendingIn(ctx, [{ start: from, end: to }], cur, rs))[0]!;

/**
 * Spending in the main currency in each of these periods, by category (with parents), tag, group
 * and person: four queries however many periods there are.
 */
async function spendingIn(
  ctx: MoneyCtx,
  periods: P.Period[],
  cur: string,
  rs: Rate[],
): Promise<Spent[]> {
  if (!periods.length) return [];
  const list = JSON.stringify(periods.map((p) => [p.start, p.end]));
  const db = ctx.env.DB;
  const visible = `(SELECT id FROM money_account WHERE household_id = ?1 AND (owner_id IS NULL OR owner_id = ?2))`;
  const [rows, tags, cats, members] = await db.batch([
    db
      .prepare(
        `SELECT p.key AS p, t.type, COALESCE(s.category_id, t.category_id) AS cat, t.account_id AS acc, t.person_id AS person,
                a.currency, SUM(COALESCE(s.amount_minor, t.amount_minor)) AS amt
           FROM json_each(?3) p CROSS JOIN money_txn t JOIN money_account a ON a.id = t.account_id
           LEFT JOIN money_split s ON s.txn_id = t.id
          WHERE t.household_id = ?1 AND t.account_id IN ${visible} AND t.to_finish = 0
            AND t.type IN ('expense','income') AND t.date BETWEEN p.value->>0 AND p.value->>1
          GROUP BY 1, 2, 3, 4, 5, 6`,
      )
      .bind(ctx.householdId, ctx.personId, list),
    db
      .prepare(
        `SELECT p.key AS p, g.tag_id AS tag, a.currency, SUM(t.amount_minor) AS amt
           FROM json_each(?3) p CROSS JOIN money_txn t JOIN money_txn_tag g ON g.txn_id = t.id JOIN money_account a ON a.id = t.account_id
          WHERE t.household_id = ?1 AND t.account_id IN ${visible} AND t.to_finish = 0 AND t.type = 'expense'
            AND t.date BETWEEN p.value->>0 AND p.value->>1
          GROUP BY 1, 2, 3`,
      )
      .bind(ctx.householdId, ctx.personId, list),
    db
      .prepare("SELECT id, parent_id FROM money_category WHERE household_id = ?")
      .bind(ctx.householdId),
    db
      .prepare(
        "SELECT m.group_id, m.account_id FROM money_group_member m JOIN money_group g ON g.id = m.group_id WHERE g.household_id = ?",
      )
      .bind(ctx.householdId),
  ]);
  const parent = new Map(
    (cats!.results as { id: string; parent_id: string | null }[]).map((c) => [c.id, c.parent_id]),
  );
  const groupsOf = new Map<string, string[]>();
  for (const m of members!.results as { group_id: string; account_id: string }[])
    groupsOf.set(m.account_id, [...(groupsOf.get(m.account_id) ?? []), m.group_id]);
  const all: Spent[] = periods.map(() => ({
    cat: new Map(),
    top: new Map(),
    tag: new Map(),
    group: new Map(),
    person: new Map(),
    income: 0,
    total: 0,
  }));
  const add = (m: Map<string, number>, k: string | null, v: number) =>
    k && m.set(k, (m.get(k) ?? 0) + v);
  for (const r of rows!.results as {
    p: number;
    type: string;
    cat: string | null;
    acc: string;
    person: string | null;
    currency: string;
    amt: number;
  }[]) {
    const out = all[Number(r.p)]!;
    const v = convert(r.amt, r.currency, cur, rs, periods[Number(r.p)]!.end) ?? 0;
    if (r.type === "income") {
      out.income += v;
      continue;
    }
    out.total += v;
    add(out.cat, r.cat, v);
    if (r.cat && parent.get(r.cat)) add(out.cat, parent.get(r.cat)!, v);
    add(out.top, r.cat ? (parent.get(r.cat) ?? r.cat) : "(none)", v);
    add(out.person, r.person, v);
    for (const g of groupsOf.get(r.acc) ?? []) add(out.group, g, v);
  }
  for (const r of tags!.results as { p: number; tag: string; currency: string; amt: number }[])
    add(
      all[Number(r.p)]!.tag,
      r.tag,
      convert(r.amt, r.currency, cur, rs, periods[Number(r.p)]!.end) ?? 0,
    );
  return all;
}
const spentFor = (s: Spent, type: Target, id: string) =>
  type === "total"
    ? s.total
    : type === "income"
      ? s.income
      : (s[type === "category" ? "cat" : type].get(id) ?? 0);

// ---------- budgets ----------

type Line = {
  id: string;
  target_type: Target;
  target_id: string;
  planned_minor: number;
  carry: P.Carry;
  alerts: string | null;
};

async function lines(ctx: MoneyCtx, kind: P.PeriodKind, start: string): Promise<Line[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, target_type, target_id, planned_minor, carry, alerts FROM money_budget
      WHERE household_id = ? AND period_kind = ? AND start = ? ORDER BY target_type, target_id`,
  )
    .bind(ctx.householdId, kind, start)
    .all<Line>();
  return results;
}

const lineKey = (l: { target_type: string; target_id: string }) =>
  `${l.target_type}|${l.target_id}`;
const CARRY_BACK = 13;

/**
 * A period's lines and spending, and what each line carries in from the periods before (up to a
 * year back, for as long as each has a line that carries). One read for all of them.
 */
async function periodState(
  ctx: MoneyCtx,
  kind: P.PeriodKind,
  period: P.Period,
  calendar: P.Calendar,
  cur: string,
  rs: Rate[],
) {
  const back: P.Period[] = [period];
  for (let i = 0; i < CARRY_BACK; i++)
    back.push(P.periodOf(P.addDays(back[i]!.start, -1), kind, calendar));
  const { results } = await ctx.env.DB.prepare(
    `SELECT id, target_type, target_id, planned_minor, carry, alerts, start FROM money_budget
      WHERE household_id = ? AND period_kind = ? AND start IN (SELECT value FROM json_each(?))
      ORDER BY target_type, target_id`,
  )
    .bind(ctx.householdId, kind, JSON.stringify(back.map((p) => p.start)))
    .all<Line & { start: string }>();
  const linesOf = (p: P.Period) =>
    results.filter((l) => l.start === p.start).map(({ start: _, ...l }) => l as Line);
  const chain = [period];
  for (const p of back.slice(1)) {
    if (!linesOf(p).some((l) => l.carry !== "none")) break;
    chain.push(p);
  }
  const spent = await spendingIn(ctx, chain, cur, rs);
  // From the oldest forward: each period's leftover (or overspend) goes into the next.
  let carried = new Map<string, number>();
  for (let i = chain.length - 1; i > 0; i--) {
    const next = new Map<string, number>();
    for (const l of linesOf(chain[i]!)) {
      if (l.carry === "none") continue;
      const st = P.lineStatus(l.planned_minor, spentFor(spent[i]!, l.target_type, l.target_id), {
        carried: carried.get(lineKey(l)) ?? 0,
      });
      next.set(lineKey(l), P.carryOut(l.carry, st));
    }
    carried = next;
  }
  return { ls: linesOf(period), spent: spent[0]!, carried };
}

/** GET money/budget?date=&kind= : the period's lines with spent, left, safe per day and alerts. */
export async function getBudget(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const b = await base(ctx);
  const kind = KINDS.includes(q.get("kind") as P.PeriodKind)
    ? (q.get("kind") as P.PeriodKind)
    : b.kind;
  const day = isDate(q.get("date")) ? q.get("date")! : todayOf(ctx, q);
  const period = P.periodOf(day, kind, b.calendar);
  const rs = await rates(ctx);
  const { ls, spent, carried } = await periodState(ctx, kind, period, b.calendar, b.currency, rs);
  const now = todayOf(ctx, q);
  const out = ls.map((l) => ({
    ...l,
    alerts: l.alerts ? (JSON.parse(l.alerts) as number[]) : [80, 100],
    ...P.lineStatus(l.planned_minor, spentFor(spent, l.target_type, l.target_id), {
      carried: carried.get(`${l.target_type}|${l.target_id}`) ?? 0,
      today: now,
      period,
      alerts: l.alerts ? (JSON.parse(l.alerts) as number[]) : undefined,
    }),
  }));
  const spending_lines = out.filter((l) => l.target_type !== "income" && l.target_type !== "total");
  const income = out.find((l) => l.target_type === "income");
  const planned = spending_lines
    .filter((l) => l.target_type === "category")
    .reduce((a, l) => a + l.planned_minor, 0);
  const total = out.find((l) => l.target_type === "total");
  const overall = P.lineStatus(total?.planned_minor ?? planned, spent.total, {
    today: now,
    period,
  });
  return json({
    kind,
    period,
    own_dates: kind === "month" && b.calendar.own.some((o) => o.start === period.start),
    currency: b.currency,
    lines: out,
    spent_minor: spent.total,
    income_minor: spent.income,
    planned_income_minor: income?.planned_minor ?? null,
    left_to_assign_minor: income
      ? P.leftToAssign(
          income.planned_minor,
          spending_lines.filter((l) => l.target_type === "category").map((l) => l.planned_minor),
        )
      : null,
    zero_based: Boolean(b.settings.zero_based),
    overall,
    unplanned_minor: [...spent.top.entries()]
      .filter(([id]) => !ls.some((l) => l.target_type === "category" && l.target_id === id))
      .reduce((a, [, v]) => a + v, 0),
  });
}

function readLine(x: Record<string, unknown>) {
  const type = String(x.target_type) as Target;
  if (!TARGETS.includes(type)) bad("bad_target_type");
  const id = type === "income" || type === "total" ? "" : String(x.target_id ?? "");
  if (!id && type !== "income" && type !== "total") bad("bad_target_id");
  const planned = intIn(x.planned_minor, "planned_minor", 0, 1e12);
  const carry = (x.carry ?? "none") as P.Carry;
  if (!["none", "left", "both"].includes(carry)) bad("bad_carry");
  const alerts = x.alerts === undefined || x.alerts === null ? null : x.alerts;
  if (
    alerts !== null &&
    (!Array.isArray(alerts) ||
      alerts.length > 5 ||
      !alerts.every((a) => Number.isInteger(a) && a > 0 && a <= 500))
  )
    bad("bad_alerts");
  return {
    target_type: type,
    target_id: id,
    planned_minor: planned,
    carry,
    alerts: alerts ? JSON.stringify(alerts) : null,
  };
}

/** Lines whose category, tag, group or person is still there. */
async function liveLines(ctx: MoneyCtx, ls: Line[]): Promise<Line[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT id FROM money_category WHERE household_id = ?1 UNION ALL SELECT id FROM money_tag WHERE household_id = ?1
     UNION ALL SELECT id FROM money_group WHERE household_id = ?1 UNION ALL SELECT id FROM person WHERE household_id = ?1`,
  )
    .bind(ctx.householdId)
    .all<{ id: string }>();
  const here = new Set(results.map((r) => r.id));
  return ls.filter((l) => !l.target_id || here.has(l.target_id));
}

/** Checks a line's target is this family's. */
async function checkTargets(ctx: MoneyCtx, ls: { target_type: Target; target_id: string }[]) {
  const by = (t: Target) => [
    ...new Set(ls.filter((l) => l.target_type === t).map((l) => l.target_id)),
  ];
  const table: Partial<Record<Target, string>> = {
    category: "money_category",
    tag: "money_tag",
    group: "money_group",
    person: "person",
  };
  for (const [t, tb] of Object.entries(table) as [Target, string][]) {
    const ids = by(t);
    if (!ids.length) continue;
    const n = await ctx.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ${tb} WHERE household_id = ? AND id IN (SELECT value FROM json_each(?))`,
    )
      .bind(ctx.householdId, JSON.stringify(ids))
      .first<{ n: number }>();
    if ((n?.n ?? 0) !== ids.length) bad("bad_target_id");
  }
}

type Want = ReturnType<typeof readLine> & { start: string };

/**
 * Saves budget lines in one step with one Undo, however many change. `gone` are lines to remove.
 * Lines changed on another device since they were read stop it (409), so neither is lost.
 */
async function saveLines(
  ctx: MoneyCtx,
  kind: P.PeriodKind,
  old: Row[],
  want: Want[],
  gone: Row[],
  summary: string,
): Promise<string | null> {
  const key = (l: Row | Want) =>
    `${String(l.start)}|${String(l.target_type)}|${String(l.target_id)}`;
  const by = new Map(old.map((l) => [key(l), l]));
  const now = nowIso();
  const set: Row[] = [];
  const touched: Row[] = [...gone];
  const added: string[] = [];
  for (const w of want) {
    const o = by.get(key(w));
    if (
      o &&
      o.planned_minor === w.planned_minor &&
      o.carry === w.carry &&
      (o.alerts ?? null) === w.alerts
    )
      continue;
    const id = o ? String(o.id) : newId();
    if (o) touched.push(o);
    else added.push(id);
    set.push({ id, ...w });
  }
  if (!set.length && !gone.length) return null;
  const db = ctx.env.DB;
  const ids = JSON.stringify(gone.map((l) => l.id));
  return commitBulk(
    ctx,
    [
      db.prepare("DELETE FROM money_budget WHERE id IN (SELECT value FROM json_each(?))").bind(ids),
      db
        .prepare(
          `INSERT INTO money_budget (id, household_id, period_kind, start, target_type, target_id, planned_minor, carry, alerts, updated_at)
           SELECT value->>'$.id', ?1, ?2, value->>'$.start', value->>'$.target_type', value->>'$.target_id',
                  value->>'$.planned_minor', value->>'$.carry', value->>'$.alerts', ?3
             FROM json_each(?4) WHERE 1
           ON CONFLICT (id) DO UPDATE SET planned_minor = excluded.planned_minor, carry = excluded.carry,
                  alerts = excluded.alerts, updated_at = excluded.updated_at`,
        )
        .bind(ctx.householdId, kind, now, JSON.stringify(set)),
    ],
    { rows: { money_budget: touched }, added: { money_budget: added } },
    {
      stamps: {
        money_budget: Object.fromEntries([
          ...set.map((l) => [String(l.id), now]),
          ...gone.map((l) => [String(l.id), null]),
        ]),
      },
    },
    summary,
    {
      totals: false,
      guard: onlyIf(
        db,
        `(SELECT COUNT(*) FROM json_each(?1) o JOIN money_budget b
             ON b.id = o.value->>'$.id' AND b.updated_at IS o.value->>'$.at') = json_array_length(?1)
          AND NOT EXISTS (SELECT 1 FROM json_each(?2) n JOIN money_budget b
             ON b.household_id = ?3 AND b.period_kind = ?4 AND b.start = n.value->>'$.start'
            AND b.target_type = n.value->>'$.target_type' AND b.target_id = n.value->>'$.target_id')`,
        JSON.stringify(touched.map((l) => ({ id: l.id, at: l.updated_at }))),
        JSON.stringify(set.filter((l) => added.includes(String(l.id)))),
        ctx.householdId,
        kind,
      ),
    },
  );
}

/** Whole budget rows of these periods. */
async function budgetRows(ctx: MoneyCtx, kind: P.PeriodKind, starts: string[]): Promise<Row[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT * FROM money_budget WHERE household_id = ? AND period_kind = ?
        AND start IN (SELECT value FROM json_each(?))`,
  )
    .bind(ctx.householdId, kind, JSON.stringify(starts))
    .all<Row>();
  return results;
}

/** Writes a period's lines (replacing them), with one history entry for Undo. */
async function writeLines(
  ctx: MoneyCtx,
  kind: P.PeriodKind,
  start: string,
  want: ReturnType<typeof readLine>[],
  summary: string,
) {
  await checkTargets(ctx, want);
  const old = await budgetRows(ctx, kind, [start]);
  const keep = new Set(want.map(lineKey));
  return saveLines(
    ctx,
    kind,
    old,
    want.map((w) => ({ ...w, start })),
    old.filter((l) => !keep.has(`${String(l.target_type)}|${String(l.target_id)}`)),
    summary,
  );
}

/** PUT money/budget {date?, kind?, lines:[{target_type, target_id, planned_minor, carry?, alerts?}]} */
export async function putBudget(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const b = await base(ctx);
  const kind = KINDS.includes(body.kind as P.PeriodKind) ? (body.kind as P.PeriodKind) : b.kind;
  const day = isDate(body.date) ? body.date : todayOf(ctx);
  const period = P.periodOf(day, kind, b.calendar);
  if (!Array.isArray(body.lines) || body.lines.length > 300) bad("bad_lines");
  const want = objects(body.lines, "bad_lines").map(readLine);
  const keys = new Set(want.map((w) => `${w.target_type}|${w.target_id}`));
  if (keys.size !== want.length) bad("duplicate_line");
  const batch = await writeLines(ctx, kind, period.start, want, "Budget changed");
  return json({ period, batch_id: batch });
}

/**
 * GET money/budget/prefill?date=&kind=&method= : a suggested amount per category. With
 * method=dates&from=&to= it's what was spent between those days; when they cover several periods
 * of this length, the average of one.
 */
export async function prefillBudget(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const method = (q.get("method") ?? "avg3") as P.Prefill | "dates";
  if (
    !["dates", "recurring", "last_period", "avg3", "avg6", "last_year", "last_plan"].includes(
      method,
    )
  )
    bad("bad_method");
  const b = await base(ctx);
  const kind = KINDS.includes(q.get("kind") as P.PeriodKind)
    ? (q.get("kind") as P.PeriodKind)
    : b.kind;
  const period = P.periodOf(
    isDate(q.get("date")) ? q.get("date")! : todayOf(ctx, q),
    kind,
    b.calendar,
  );
  const rs = await rates(ctx);
  const out = new Map<string, number>();
  let income = 0;
  let over = 1;
  if (method === "dates") {
    const [from, to] = [q.get("from"), q.get("to")];
    if (!isDate(from) || !isDate(to) || to < from)
      bad("bad_dates", "Choose a first and a last day");
    const days = (x: P.Period) => P.daysBetween(x.start, x.end) + 1;
    const range = { start: from as string, end: to as string };
    over = Math.max(1, Math.round(days(range) / days(period)));
    const [spent] = await spendingIn(ctx, [range], b.currency, rs);
    for (const [id, v] of spent!.top)
      if (id !== "(none)" && v > 0) out.set(id, Math.round(v / over));
    income = Math.round(spent!.income / over);
  } else if (method === "recurring") {
    const due = await dueIn(ctx, period.start, period.end);
    const { results: cats } = await ctx.env.DB.prepare(
      "SELECT id, parent_id FROM money_category WHERE household_id = ?",
    )
      .bind(ctx.householdId)
      .all<{ id: string; parent_id: string | null }>();
    const top = new Map(cats.map((c) => [c.id, c.parent_id ?? c.id]));
    for (const d of due) {
      const v = convert(d.amount_minor, d.currency, b.currency, rs, d.date) ?? 0;
      if (d.type === "income") income += v;
      else if (d.type === "expense" && d.category_id)
        out.set(
          top.get(d.category_id) ?? d.category_id,
          (out.get(top.get(d.category_id) ?? d.category_id) ?? 0) + v,
        );
    }
  } else if (method === "last_plan") {
    let p = P.periodOf(P.addDays(period.start, -1), kind, b.calendar);
    for (let i = 0; i < 12; i++, p = P.periodOf(P.addDays(p.start, -1), kind, b.calendar)) {
      const ls = await lines(ctx, kind, p.start);
      if (!ls.length) continue;
      for (const l of ls) {
        if (l.target_type === "category") out.set(l.target_id, l.planned_minor);
        if (l.target_type === "income") income = l.planned_minor;
      }
      break;
    }
  } else {
    const n = method === "avg6" ? 6 : method === "avg3" ? 3 : 1;
    const periods: P.Period[] = [];
    if (method === "last_year") {
      const ly = P.periodOf(P.addMonths(period.start, -12), kind, b.calendar);
      periods.push(ly);
    } else
      for (
        let p = P.periodOf(P.addDays(period.start, -1), kind, b.calendar), i = 0;
        i < n;
        i++, p = P.periodOf(P.addDays(p.start, -1), kind, b.calendar)
      )
        periods.push(p);
    const spends = await spendingIn(ctx, periods, b.currency, rs);
    const { results: tops } = await ctx.env.DB.prepare(
      "SELECT id FROM money_category WHERE household_id = ? AND parent_id IS NULL AND kind = 'expense'",
    )
      .bind(ctx.householdId)
      .all<{ id: string }>();
    for (const { id } of tops) {
      const v = P.prefill(method, {
        history: spends.map((s) => s.cat.get(id) ?? 0),
        lastYear: spends[0]?.cat.get(id) ?? 0,
      });
      if (v) out.set(id, v);
    }
    income = P.prefill(method, {
      history: spends.map((s) => s.income),
      lastYear: spends[0]?.income ?? 0,
    });
  }
  return json({
    period,
    method,
    over,
    income_minor: income,
    lines: [...out.entries()].map(([category_id, planned_minor]) => ({
      target_type: "category",
      target_id: category_id,
      planned_minor,
    })),
  });
}

/**
 * POST money/budget/close {date?, kind?, choices:[{target_type, target_id, choice, pct?}]}:
 * reviews a period and makes the next one from it.
 */
export async function closePeriod(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const b = await base(ctx);
  const kind = KINDS.includes(body.kind as P.PeriodKind) ? (body.kind as P.PeriodKind) : b.kind;
  const day = isDate(body.date) ? body.date : todayOf(ctx);
  const period = P.periodOf(day, kind, b.calendar);
  const next = P.nextPeriod(period, kind, b.calendar);
  const rs = await rates(ctx);
  const [all, spent] = await Promise.all([
    lines(ctx, kind, period.start),
    spending(ctx, period.start, period.end, b.currency, rs),
  ]);
  // A line for something deleted since isn't carried into the next plan.
  const ls = await liveLines(ctx, all);
  if (!ls.length) bad("no_budget", "There's no budget for that period");
  const choices = new Map(
    (Array.isArray(body.choices) ? objects(body.choices, "bad_choices") : []).map((c) => [
      `${c.target_type}|${c.target_id ?? ""}`,
      c,
    ]),
  );
  const want = ls.map((l) => {
    const c = choices.get(`${l.target_type}|${l.target_id}`);
    const choice = (c?.choice ?? "keep") as "keep" | "actual" | "percent";
    if (!["keep", "actual", "percent"].includes(choice)) bad("bad_choice");
    const pct = c?.pct === undefined ? 0 : intIn(c.pct, "pct", -100, 1000);
    return {
      target_type: l.target_type,
      target_id: l.target_id,
      planned_minor: Math.max(
        0,
        P.closeLine(choice, l.planned_minor, spentFor(spent, l.target_type, l.target_id), pct),
      ),
      carry: l.carry,
      alerts: l.alerts,
    };
  });
  const batch = await writeLines(ctx, kind, next.start, want, "Next period planned");
  return json({ period: next, batch_id: batch, lines: want }, 201);
}

/**
 * The periods that start in each month of a year: one from its pay day, or none or a few when some
 * have dates of their own. The longest comes first: it's the one the grid's cell sets.
 */
function yearPeriods(year: number, calendar: P.Calendar): P.Period[][] {
  const out: P.Period[][] = Array.from({ length: 12 }, () => []);
  let p = P.periodOf(`${year}-01-01`, "month", calendar);
  for (; p.start <= `${year}-12-31`; p = P.nextPeriod(p, "month", calendar))
    if (p.start >= `${year}-01-01`) out[Number(p.start.slice(5, 7)) - 1]!.push(p);
  const days = (x: P.Period) => P.daysBetween(x.start, x.end);
  for (const m of out) m.sort((a, b) => days(b) - days(a));
  return out;
}

/** GET money/budget/grid?year=&mode=planned|actual : months across, categories down. */
export async function getGrid(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const year = Number(q.get("year") ?? todayOf(ctx, q).slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) bad("bad_year");
  const b = await base(ctx);
  const months = yearPeriods(year, b.calendar);
  const at = new Map(months.flatMap((ps, i) => ps.map((p) => [p.start, i] as const)));
  const periods = months.flat();
  const plannedCells: Record<string, number[]> = {};
  for (const p of await budgetRows(ctx, "month", [...at.keys()]))
    if (p.target_type === "category")
      (plannedCells[String(p.target_id)] ??= Array(12).fill(0))[at.get(String(p.start))!]! +=
        Number(p.planned_minor);
  const actual: Record<string, number[]> = {};
  if (q.get("mode") !== "planned") {
    // One query for the year, grouped by period, top category and currency.
    const { results } = await ctx.env.DB.prepare(
      `SELECT p.key AS m, COALESCE(c.parent_id, c.id) AS cat, a.currency, SUM(COALESCE(s.amount_minor, t.amount_minor)) AS amt
         FROM json_each(?3) p CROSS JOIN money_txn t JOIN money_account a ON a.id = t.account_id
         LEFT JOIN money_split s ON s.txn_id = t.id
         JOIN money_category c ON c.id = COALESCE(s.category_id, t.category_id)
        WHERE t.household_id = ?1 AND (a.owner_id IS NULL OR a.owner_id = ?2) AND t.to_finish = 0 AND t.type = 'expense'
          AND t.date BETWEEN p.value->>0 AND p.value->>1
        GROUP BY 1, 2, 3`,
    )
      .bind(ctx.householdId, ctx.personId, JSON.stringify(periods.map((p) => [p.start, p.end])))
      .all<{ m: number; cat: string; currency: string; amt: number }>();
    const rs = await rates(ctx);
    for (const r of results)
      (actual[r.cat] ??= Array(12).fill(0))[at.get(periods[Number(r.m)]!.start)!]! +=
        convert(r.amt, r.currency, b.currency, rs, periods[Number(r.m)]!.end) ?? 0;
  }
  return json({
    year,
    months: months.map((ps) => ps[0]?.start ?? null),
    currency: b.currency,
    planned: plannedCells,
    actual,
  });
}

/** PUT money/budget/grid {year, cells:[{category_id, month (1-12), planned_minor}]} (pasting a block). */
export async function putGrid(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request, 256 * 1024);
  const year = intIn(body.year, "year", 2000, 2100);
  if (!Array.isArray(body.cells) || !body.cells.length || body.cells.length > 1200)
    bad("bad_cells");
  const months = yearPeriods(year, (await base(ctx)).calendar);
  const cells = new Map<string, Want>();
  // A month where more than one period starts: the others' plans count towards its cell.
  const others = new Map<string, Want>();
  for (const c of objects(body.cells, "bad_cells")) {
    const [main, ...rest] = months[intIn(c.month, "month", 1, 12) - 1]!;
    if (!main) bad("no_period", "No plan period starts in one of those months");
    const start = main!.start;
    const id = String(c.category_id);
    cells.set(`${start}|${id}`, {
      start,
      target_type: "category",
      target_id: id,
      planned_minor: intIn(c.planned_minor, "planned_minor", 0, 1e12),
      carry: "none",
      alerts: null,
    });
    for (const p of rest) others.set(`${p.start}|${id}`, cells.get(`${start}|${id}`)!);
  }
  const want = [...cells.values()];
  await checkTargets(ctx, want);
  const old = await budgetRows(ctx, "month", [
    ...new Set([...cells.keys(), ...others.keys()].map((k) => k.slice(0, 10))),
  ]);
  for (const o of old) {
    const main = others.get(`${String(o.start)}|${String(o.target_id)}`);
    if (!main || o.target_type !== "category") continue;
    const had = Number(o.planned_minor);
    // It keeps its plan when the cell has room for it; otherwise it takes what there is.
    const part = Math.min(had, main.planned_minor);
    main.planned_minor -= part;
    if (part !== had)
      want.push({
        ...main,
        start: String(o.start),
        planned_minor: part,
        carry: o.carry as P.Carry,
        alerts: (o.alerts as string | null) ?? null,
      });
  }
  // The grid sets amounts only: a line keeps its carry-over and alerts.
  for (const o of old) {
    const w = cells.get(`${String(o.start)}|${String(o.target_id)}`);
    if (!w || o.target_type !== "category") continue;
    w.carry = o.carry as P.Carry;
    w.alerts = (o.alerts as string | null) ?? null;
  }
  const batch = await saveLines(ctx, "month", old, want, [], `Budget for ${year} changed`);
  return json({ saved: cells.size, batch_id: batch });
}

// ---------- repeats: posting, detection, subscriptions ----------

type Due = {
  id: string;
  date: string;
  amount_minor: number;
  currency: string;
  type: string;
  category_id: string | null;
  account_id: string;
  transfer_account_id: string | null;
  label: string;
  kind: string;
  mode: string;
};

/** Every repeat date between two days (for forecasts, plan ahead and Coming up). */
async function dueIn(ctx: MoneyCtx, from: string, to: string): Promise<Due[]> {
  const [{ results }, accs, payees] = await Promise.all([
    ctx.env.DB.prepare(
      "SELECT id, template, every, day, next_date, kind, mode, name FROM money_recurring WHERE household_id = ? AND active = 1 AND next_date <= ?",
    )
      .bind(ctx.householdId, to)
      .all<{
        id: string;
        template: string;
        every: string;
        day: number | null;
        next_date: string;
        kind: string;
        mode: string;
        name: string | null;
      }>(),
    accounts(ctx),
    ctx.env.DB.prepare("SELECT id, name FROM money_payee WHERE household_id = ?")
      .bind(ctx.householdId)
      .all<{ id: string; name: string }>(),
  ]);
  const acc = new Map(accs.map((a) => [a.id, a]));
  const payee = new Map(payees.results.map((p) => [p.id, p.name]));
  const out: Due[] = [];
  for (const r of results) {
    const t = JSON.parse(r.template) as Row;
    const a = acc.get(String(t.account_id));
    if (!a || (t.transfer_account_id && !acc.has(String(t.transfer_account_id)))) continue;
    for (const date of P.occurrences(r.next_date, r.every, to, r.day))
      if (date >= from)
        out.push({
          id: r.id,
          date,
          amount_minor: Number(t.amount_minor),
          currency: a.currency,
          type: String(t.type),
          category_id: (t.category_id as string) ?? null,
          account_id: a.id,
          transfer_account_id: (t.transfer_account_id as string) ?? null,
          label:
            r.name ??
            (t.payee_id ? payee.get(String(t.payee_id)) : null) ??
            (t.note as string) ??
            "Repeat",
          kind: r.kind,
          mode: r.mode,
        });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** What a request may spend on posting: the free tier allows 50 queries, a few already used. */
const POST_BUDGET = 38;

/**
 * POST money/recurring/run {today?, skip?: [ids]}: posts repeats set to post by themselves that are
 * due, a few at a time. `more` says there are others: ask again, with the failed ones in `skip`.
 */
export async function runRecurring(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request).catch(() => ({}) as Record<string, unknown>);
  const now = isDate(body.today) ? body.today : todayOf(ctx);
  const skip = Array.isArray(body.skip) ? body.skip.slice(0, 200).map(String) : [];
  // Another adult's private repeats wait for them to open Money.
  const hidden = await hiddenAccounts(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT * FROM money_recurring WHERE household_id = ?1 AND active = 1 AND mode = 'post' AND next_date <= ?2
        AND id NOT IN (SELECT value FROM json_each(?3))
        AND json_extract(template, '$.account_id') NOT IN (SELECT value FROM json_each(?4))
        AND COALESCE(json_extract(template, '$.transfer_account_id'), '') NOT IN (SELECT value FROM json_each(?4))
      ORDER BY next_date, id LIMIT 12`,
  )
    .bind(ctx.householdId, now, JSON.stringify(skip), JSON.stringify([...hidden]))
    .all<Row>();
  if (!results.length) return json({ posted: 0, failed: [], more: false, batch_id: null });
  const templates = await usableTemplates(
    ctx,
    results.map((r) => JSON.parse(String(r.template)) as Row),
  );
  const posted: string[] = [];
  const failed: { id: string; name: string | null; why: string }[] = [];
  const changes: Change[] = [];
  const read: Posting = {};
  let spent = 8; // reading what's due, and the parts of the save every batch has
  let more = false;
  for (const [i, before] of results.entries()) {
    const id = String(before.id);
    const t = templates[i]!;
    // What one posting costs: checking each thing it names, then writing it.
    const parts = ((t.splits as unknown[]) ?? []).length;
    const tags = ((t.tags as unknown[]) ?? []).length;
    const cost = 13 + 2 * (parts + tags);
    if (changes.length && spent + cost > POST_BUDGET) {
      more = true;
      break;
    }
    let date = String(before.next_date);
    const own: Change[] = [];
    spent += 3;
    try {
      do {
        spent += cost - 3;
        const s = await createTxnRow(ctx, {
          ...(await postingOf(ctx, t, { date }, read)),
          source: "recurring",
        });
        if (before.goal_id) s.row.goal_id = before.goal_id;
        own.push({
          entity: "txn",
          id: String(s.row.id),
          before: null,
          after: s,
          summary: `${before.name ?? "Repeat"} posted`,
        });
        date = nextDate(date, String(before.every), before.day as number | null);
      } while (date <= now && spent + cost <= POST_BUDGET);
    } catch (e) {
      // One that no longer fits (its account was deleted) never holds up the rest.
      if (!(e instanceof HttpError)) throw e;
      failed.push({ id, name: (before.name as string) ?? null, why: e.message });
      continue;
    }
    if (date <= now) more = true; // behind by several dates: the rest next time round
    posted.push(...own.map((c) => c.id));
    changes.push(...own, {
      entity: "recurring",
      id,
      before: { row: before },
      after: { row: { ...before, next_date: date, updated_at: nowIso() } },
      summary: "Repeat posted",
    });
  }
  if (results.length === 12) more = true;
  if (!changes.length) return json({ posted: 0, failed, more, batch_id: null });
  try {
    return json({ posted: posted.length, failed, more, batch_id: await commit(ctx, changes) });
  } catch (e) {
    // Another device opened Money at the same moment and posted them already.
    if (e instanceof HttpError && e.code === "changed_since")
      return json({ posted: 0, failed, more: false, batch_id: null });
    throw e;
  }
}

/** PATCH money/recurring/{id}/plan {mode?, kind?, name?, trial_end?, amount_minor?, goal_id?} */
export async function planRecurring(
  id: string,
  request: Request,
  ctx: MoneyCtx,
): Promise<Response> {
  const body = await readJson(request);
  const before = await visible(ctx, "recurring", id);
  const r = { ...before.row };
  if (body.mode !== undefined) {
    if (!["post", "remind", "suggest"].includes(String(body.mode))) bad("bad_mode");
    r.mode = body.mode;
  }
  if (body.kind !== undefined) {
    if (!["bill", "subscription", "income", "transfer", "pot", "goal"].includes(String(body.kind)))
      bad("bad_kind");
    r.kind = body.kind;
  }
  if (body.name !== undefined) r.name = body.name === null ? null : String(body.name).slice(0, 80);
  if (body.trial_end !== undefined) {
    if (body.trial_end !== null && !isDate(body.trial_end)) bad("bad_trial_end");
    r.trial_end = body.trial_end;
  }
  if (body.amount_minor !== undefined) {
    const amount = intIn(body.amount_minor, "amount_minor", 1, 1e12);
    const t = JSON.parse(String(r.template)) as Row;
    if (amount !== t.amount_minor) {
      const prices = r.prices
        ? (JSON.parse(String(r.prices)) as { date: string; amount_minor: number }[])
        : [];
      prices.push({ date: todayOf(ctx), amount_minor: Number(t.amount_minor) });
      r.prices = JSON.stringify(prices.slice(-12));
      r.template = JSON.stringify(withAmount(t, amount));
    }
  }
  if (body.goal_id !== undefined) {
    if (body.goal_id !== null && !(await goalOk(ctx, String(body.goal_id)))) bad("bad_goal_id");
    r.goal_id = body.goal_id;
  }
  r.updated_at = nowIso();
  const batch = await commit(ctx, [
    { entity: "recurring", id, before, after: { row: r }, summary: "Repeat changed" },
  ]);
  return json({ ...r, template: JSON.parse(String(r.template)), batch_id: batch });
}

/** GET money/recurring/detect : regular payments over the last year not yet a repeat or dismissed. */
export async function detect(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const now = todayOf(ctx, q);
  const from = P.addMonths(now, -13);
  const db = ctx.env.DB;
  const [rows, skips, reps] = await db.batch([
    db
      .prepare(
        `SELECT t.date, t.amount_minor, t.account_id, COALESCE(t.payee_id, lower(trim(t.description))) AS key, COALESCE(p.name, t.description) AS label
           FROM money_txn t JOIN money_account a ON a.id = t.account_id LEFT JOIN money_payee p ON p.id = t.payee_id
          WHERE t.household_id = ?1 AND (a.owner_id IS NULL OR a.owner_id = ?2) AND t.type = 'expense' AND t.date >= ?3
            AND (t.payee_id IS NOT NULL OR t.description IS NOT NULL) AND t.source != 'recurring'
          ORDER BY t.date LIMIT 5000`,
      )
      .bind(ctx.householdId, ctx.personId, from),
    db
      .prepare("SELECT key, account_id FROM money_detect_skip WHERE household_id = ?")
      .bind(ctx.householdId),
    db.prepare("SELECT template FROM money_recurring WHERE household_id = ?").bind(ctx.householdId),
  ]);
  const skip = new Set(
    (skips!.results as { key: string; account_id: string }[]).map(
      (s) => `${s.key}|${s.account_id}`,
    ),
  );
  const have = new Set(
    (reps!.results as { template: string }[]).map((r) => {
      const t = JSON.parse(r.template) as Row;
      return `${t.payee_id}|${t.account_id}`;
    }),
  );
  const found = P.detectRecurring(
    (rows!.results as P.Seen[]).map((r) => ({ ...r, amount_minor: -Math.abs(r.amount_minor) })),
  ).filter((d) => !skip.has(`${d.key}|${d.account_id}`) && !have.has(`${d.key}|${d.account_id}`));
  return json({ detected: found });
}

/** POST money/recurring/detect {key, account_id, decision: schedule|ignore|not_recurring, every?, amount_minor?, next_date?, kind?} */
export async function decideDetected(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const key = String(body.key ?? "").slice(0, 200);
  const account = String(body.account_id ?? "");
  if (!key || !(await accounts(ctx)).some((a) => a.id === account)) bad("bad_account_id");
  if (body.decision === "ignore" || body.decision === "not_recurring") {
    await ctx.env.DB.prepare(
      "INSERT OR REPLACE INTO money_detect_skip (household_id, key, account_id, decision) VALUES (?, ?, ?, ?)",
    )
      .bind(ctx.householdId, key, account, body.decision)
      .run();
    return json({ ok: true });
  }
  if (body.decision !== "schedule") bad("bad_decision");
  const every = String(body.every ?? "month");
  if (!P.EVERY.includes(every as P.Every)) bad("bad_every");
  const next = String(body.next_date ?? "");
  if (!isDate(next)) bad("bad_next_date");
  const amount = intIn(body.amount_minor, "amount_minor", 1, 1e12);
  const payee = await ctx.env.DB.prepare(
    "SELECT id, default_category_id FROM money_payee WHERE id = ? AND household_id = ?",
  )
    .bind(key, ctx.householdId)
    .first<{ id: string; default_category_id: string | null }>();
  const id = newId();
  const kind = body.kind === "subscription" ? "subscription" : "bill";
  const row = {
    id,
    household_id: ctx.householdId,
    template: JSON.stringify({
      type: "expense",
      account_id: account,
      amount_minor: amount,
      payee_id: payee?.id ?? null,
      category_id: payee?.default_category_id ?? null,
      note: payee ? null : key,
    }),
    every,
    day: ["month", "quarter", "year"].includes(every) ? Number(next.slice(8, 10)) : null,
    next_date: next,
    active: 1,
    mode: "remind",
    kind,
    name: typeof body.name === "string" ? body.name.slice(0, 80) : null,
    trial_end: null,
    prices: null,
    goal_id: null,
    updated_at: nowIso(),
  };
  const batch = await commit(ctx, [
    { entity: "recurring", id, before: null, after: { row }, summary: `Repeat ${row.name ?? key}` },
  ]);
  return json({ id, batch_id: batch }, 201);
}

/** GET money/subscriptions : monthly and yearly cost, renewals, price changes and trial ends. */
export async function subscriptions(request: Request, ctx: MoneyCtx): Promise<Response> {
  const now = todayOf(ctx, new URL(request.url).searchParams);
  const b = await base(ctx);
  const [{ results }, accs, rs] = await Promise.all([
    ctx.env.DB.prepare(
      "SELECT id, template, every, next_date, name, trial_end, prices, active FROM money_recurring WHERE household_id = ? AND kind = 'subscription'",
    )
      .bind(ctx.householdId)
      .all<{
        id: string;
        template: string;
        every: string;
        next_date: string;
        name: string | null;
        trial_end: string | null;
        prices: string | null;
        active: number;
      }>(),
    accounts(ctx),
    rates(ctx),
  ]);
  const acc = new Map(accs.map((a) => [a.id, a]));
  const subs = results
    .map((r) => {
      const t = JSON.parse(r.template) as Row;
      const a = acc.get(String(t.account_id));
      if (!a) return null;
      const amount = Number(t.amount_minor);
      const monthly = convert(P.monthlyCost(amount, r.every), a.currency, b.currency, rs, now) ?? 0;
      const prices = r.prices
        ? (JSON.parse(r.prices) as { date: string; amount_minor: number }[])
        : [];
      const last = prices[prices.length - 1];
      return {
        id: r.id,
        name: r.name ?? String(t.note ?? "Subscription"),
        active: Boolean(r.active),
        every: r.every,
        amount_minor: amount,
        currency: a.currency,
        monthly_minor: monthly,
        yearly_minor: monthly * 12,
        renews: r.next_date,
        days_to_renewal: P.daysBetween(now, r.next_date),
        price_change: last ? { from: last.amount_minor, to: amount, date: last.date } : null,
        trial_end: r.trial_end,
        trial_ends_soon: Boolean(
          r.trial_end && r.trial_end >= now && P.daysBetween(now, r.trial_end) <= 7,
        ),
      };
    })
    .filter(Boolean) as Record<string, unknown>[];
  const active = subs.filter((s) => s.active);
  return json({
    currency: b.currency,
    subscriptions: subs,
    monthly_minor: active.reduce((a, s) => a + Number(s.monthly_minor), 0),
    yearly_minor: active.reduce((a, s) => a + Number(s.yearly_minor), 0),
  });
}

// ---------- forecast ----------

/** GET money/forecast?days=30|60|90 : balances per account from repeats, and low warnings. */
export async function getForecast(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const days = [30, 60, 90].includes(Number(q.get("days"))) ? Number(q.get("days")) : 30;
  const now = todayOf(ctx, q);
  const b = await base(ctx);
  // What friends owe isn't an account that can run low.
  const accs = (await accounts(ctx)).filter((a) => !a.archived && !a.terms.holding);
  const due = await dueIn(ctx, P.addDays(now, 1), P.addDays(now, days));
  const currency = new Map((await accounts(ctx)).map((a) => [a.id, a.currency]));
  const abroad = (d: Due) =>
    d.type === "transfer" && currency.get(String(d.transfer_account_id)) !== d.currency;
  const rs = due.some(abroad) ? await rates(ctx) : [];
  // What a transfer between currencies brings in, at today's rate (nothing, without one).
  const arrives = (d: Due) =>
    abroad(d)
      ? (convert(
          d.amount_minor,
          d.currency,
          currency.get(String(d.transfer_account_id))!,
          rs,
          now,
        ) ?? 0)
      : d.amount_minor;
  const flows: P.Flow[] = due.map((d) => ({
    account_id: d.account_id,
    to_account_id: d.type === "transfer" ? d.transfer_account_id : null,
    to_amount_minor: d.type === "transfer" ? arrives(d) : undefined,
    date: d.date,
    amount_minor: d.type === "income" ? d.amount_minor : -d.amount_minor,
    label: d.label,
  }));
  const lows: Record<string, number> = {};
  for (const a of accs)
    lows[a.id] =
      typeof a.terms.low_minor === "number"
        ? a.terms.low_minor
        : a.type === "current"
          ? Number(b.settings.low_balance_minor ?? 0)
          : a.type === "credit_card" && typeof a.terms.limit_minor === "number"
            ? -a.terms.limit_minor
            : -Infinity;
  const f = P.forecast(
    Object.fromEntries(accs.map((a) => [a.id, a.balance])),
    flows,
    now,
    days,
    lows,
  );
  return json({
    days,
    accounts: accs.map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      ...f[a.id]!,
      low_minor: Number.isFinite(lows[a.id]!) ? lows[a.id] : null,
    })),
    coming: due.slice(0, 100),
    warnings: accs
      .filter((a) => f[a.id]!.low_on)
      .map((a) => ({
        account_id: a.id,
        name: a.name,
        type: a.type,
        date: f[a.id]!.low_on,
        lowest: f[a.id]!.lowest,
      })),
  });
}

// ---------- goals ----------

/** A goal kept in another adult's private account is theirs alone. */
async function goalVisible(ctx: MoneyCtx, row: Row) {
  if (!row.account_id) return true;
  return (await accounts(ctx)).some((a) => a.id === row.account_id);
}

/** The family's goal, and one this adult may see. */
async function goalOk(ctx: MoneyCtx, id: string) {
  const g = await snapshot(ctx.env.DB, "goal", id, ctx.householdId);
  return !!g && (await goalVisible(ctx, g.row as Row));
}

async function goalProgress(ctx: MoneyCtx) {
  const seen = new Set((await accounts(ctx)).map((a) => a.id));
  const [{ results: all }, { results: sums }] = await Promise.all([
    ctx.env.DB.prepare("SELECT * FROM money_goal WHERE household_id = ? ORDER BY state, by_date")
      .bind(ctx.householdId)
      .all<Row>(),
    ctx.env.DB.prepare(
      `SELECT goal_id, SUM(CASE WHEN type = 'transfer' THEN amount_minor WHEN type = 'expense' THEN -amount_minor ELSE amount_minor END) AS saved,
              SUM(CASE WHEN source = 'roundup' THEN amount_minor ELSE 0 END) AS roundups
         FROM money_txn WHERE household_id = ?1 AND goal_id IS NOT NULL
          AND (account_id IN (SELECT value FROM json_each(?2)) OR transfer_account_id IN (SELECT value FROM json_each(?2)))
        GROUP BY goal_id`,
    )
      .bind(ctx.householdId, JSON.stringify([...seen]))
      .all<{ goal_id: string; saved: number; roundups: number }>(),
  ]);
  const goals = all.filter((g) => !g.account_id || seen.has(String(g.account_id)));
  const by = new Map(sums.map((s) => [s.goal_id, s]));
  const now = todayOf(ctx);
  return goals.map((g) => {
    const s = by.get(String(g.id));
    const saved = Number(g.start_minor) + (s?.saved ?? 0);
    const m = P.goalMonthly(Number(g.target_minor), saved, now, (g.by_date as string) ?? null);
    return {
      ...g,
      saved_minor: saved,
      roundups_minor: s?.roundups ?? 0,
      pct: Math.min(100, Math.round((saved / Number(g.target_minor)) * 100)),
      ...m,
      monthly_minor: m.monthly,
    };
  });
}

/** GET money/goals */
export async function listGoals(ctx: MoneyCtx): Promise<Response> {
  return json({ goals: await goalProgress(ctx) });
}

function goalFields(body: Record<string, unknown>, r: Row) {
  if (body.name !== undefined) {
    const n = String(body.name ?? "")
      .trim()
      .slice(0, 80);
    if (!n) bad("bad_name");
    r.name = n;
  }
  if (body.target_minor !== undefined)
    r.target_minor = intIn(body.target_minor, "target_minor", 1, 1e12);
  if (body.start_minor !== undefined)
    r.start_minor = intIn(body.start_minor, "start_minor", 0, 1e12);
  if (body.by_date !== undefined) {
    if (body.by_date !== null && !isDate(body.by_date)) bad("bad_by_date");
    r.by_date = body.by_date;
  }
  if (body.state !== undefined) {
    if (!["active", "paused", "done"].includes(String(body.state))) bad("bad_state");
    r.state = body.state;
  }
  if (body.icon !== undefined) r.icon = body.icon === null ? null : String(body.icon).slice(0, 8);
}

/**
 * POST money/goals {name, target_minor, by_date?, account_id?, start_minor?, monthly?: {from_account_id, day?}}
 * With `monthly`, a monthly transfer into the goal's account is made as its repeat.
 */
export async function createGoal(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const accs = await accounts(ctx);
  const id = newId();
  const r: Row = {
    id,
    household_id: ctx.householdId,
    name: "",
    target_minor: 0,
    by_date: null,
    account_id: null,
    start_minor: 0,
    state: "active",
    icon: null,
    updated_at: nowIso(),
  };
  goalFields({ start_minor: 0, ...body }, r);
  if (!r.name || !r.target_minor) bad("missing_fields");
  if (body.account_id) {
    if (!accs.some((a) => a.id === body.account_id)) bad("bad_account_id");
    r.account_id = body.account_id;
  }
  const changes: Change[] = [
    { entity: "goal", id, before: null, after: { row: r }, summary: `Goal ${r.name}` },
  ];
  const monthly = body.monthly as Record<string, unknown> | undefined;
  if (monthly) {
    const from = String(monthly.from_account_id ?? "");
    if (!r.account_id || !accs.some((a) => a.id === from) || from === r.account_id)
      bad("bad_from_account_id");
    const now = todayOf(ctx);
    const m = P.goalMonthly(
      Number(r.target_minor),
      Number(r.start_minor),
      now,
      (r.by_date as string) ?? null,
    );
    const amount =
      monthly.amount_minor !== undefined
        ? intIn(monthly.amount_minor, "amount_minor", 1, 1e12)
        : m.monthly;
    if (!amount) bad("missing_amount_minor", "Give a monthly amount, or a date to work it out");
    const day =
      monthly.day !== undefined ? intIn(monthly.day, "day", 1, 31) : Number(now.slice(8, 10));
    let next = P.addMonths(now, 0, day);
    if (next <= now) next = P.addMonths(now, 1, day);
    const rid = newId();
    changes.push({
      entity: "recurring",
      id: rid,
      before: null,
      after: {
        row: {
          id: rid,
          household_id: ctx.householdId,
          template: JSON.stringify({
            type: "transfer",
            account_id: from,
            transfer_account_id: r.account_id,
            amount_minor: amount,
            note: `For ${r.name}`,
          }),
          every: "month",
          day,
          next_date: next,
          active: 1,
          mode: "post",
          kind: "goal",
          name: `${r.name}`,
          trial_end: null,
          prices: null,
          goal_id: id,
          updated_at: nowIso(),
        },
      },
      summary: `Monthly for ${r.name}`,
    });
  }
  const batch = await commit(ctx, changes);
  return json({ id, batch_id: batch }, 201);
}

/** PATCH money/goals/{id}: name, target, date, state (pause or finish: its repeat pauses too). */
export async function updateGoal(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await snapshot(ctx.env.DB, "goal", id, ctx.householdId);
  if (!before || !(await goalVisible(ctx, before.row as Row)))
    throw new HttpError(404, "not_found");
  const r = { ...before.row };
  goalFields(body, r);
  r.updated_at = nowIso();
  const changes: Change[] = [
    { entity: "goal", id, before, after: { row: r }, summary: `Goal ${r.name}` },
  ];
  if (body.state !== undefined && body.state !== before.row.state) {
    const { results } = await ctx.env.DB.prepare(
      "SELECT id FROM money_recurring WHERE household_id = ? AND goal_id = ?",
    )
      .bind(ctx.householdId, id)
      .all<{ id: string }>();
    for (const x of results) {
      const rb = await snapshot(ctx.env.DB, "recurring", x.id, ctx.householdId);
      if (rb)
        changes.push({
          entity: "recurring",
          id: x.id,
          before: rb,
          after: {
            row: { ...rb.row, active: body.state === "active" ? 1 : 0, updated_at: nowIso() },
          },
          summary: "Goal repeat",
        });
    }
  }
  const batch = await commit(ctx, changes);
  return json({ id, batch_id: batch });
}

/** DELETE money/goals/{id}: the goal and its repeat (entries stay). */
export async function deleteGoal(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await snapshot(ctx.env.DB, "goal", id, ctx.householdId);
  if (!before || !(await goalVisible(ctx, before.row as Row)))
    throw new HttpError(404, "not_found");
  const changes: Change[] = [
    { entity: "goal", id, before, after: null, summary: `Goal ${before.row.name} removed` },
  ];
  const { results } = await ctx.env.DB.prepare(
    "SELECT id FROM money_recurring WHERE household_id = ? AND goal_id = ?",
  )
    .bind(ctx.householdId, id)
    .all<{ id: string }>();
  for (const x of results) {
    const rb = await snapshot(ctx.env.DB, "recurring", x.id, ctx.householdId);
    if (rb)
      changes.push({
        entity: "recurring",
        id: x.id,
        before: rb,
        after: null,
        summary: "Goal repeat removed",
      });
  }
  return json({ id, batch_id: await commit(ctx, changes) });
}

// ---------- round-ups ----------

/** Round-ups not yet moved, per account (since that account's last sweep), and this month's. */
async function roundups(ctx: MoneyCtx, now: string) {
  const accs = (await accounts(ctx)).filter(
    (a) => a.round_ups && ["current", "cash", "wallet"].includes(a.type),
  );
  if (!accs.length) return { accounts: [], month_minor: 0 };
  const db = ctx.env.DB;
  const ids = JSON.stringify(accs.map((a) => a.id));
  const [spends, sweeps] = await db.batch([
    db
      .prepare(
        `SELECT account_id, date, amount_minor, created_at FROM money_txn WHERE household_id = ? AND type = 'expense' AND to_finish = 0
            AND account_id IN (SELECT value FROM json_each(?)) AND date >= ? ORDER BY date LIMIT 5000`,
      )
      .bind(ctx.householdId, ids, P.addMonths(now, -3)),
    db
      .prepare(
        `SELECT account_id, MAX(created_at) AS at FROM money_txn WHERE household_id = ? AND source = 'roundup'
            AND account_id IN (SELECT value FROM json_each(?)) GROUP BY account_id`,
      )
      .bind(ctx.householdId, ids),
  ]);
  const last = new Map(
    (sweeps!.results as { account_id: string; at: string }[]).map((s) => [s.account_id, s.at]),
  );
  const month = P.periodOf(now, "month", null).start;
  let monthTotal = 0;
  const out = accs.map((a) => {
    let pending = 0;
    const at = last.get(a.id) ?? "";
    const since = at.slice(0, 10);
    for (const t of spends!.results as {
      account_id: string;
      date: string;
      amount_minor: number;
      created_at: string;
    }[]) {
      if (t.account_id !== a.id) continue;
      const r = P.roundUp(t.amount_minor, a.currency);
      if (t.date >= month) monthTotal += r;
      // Spending later on the day of the last move still counts.
      if (t.date > since || (t.date === since && t.created_at > at)) pending += r;
    }
    return {
      account_id: a.id,
      name: a.name,
      currency: a.currency,
      pending_minor: pending,
      since: since || null,
      at: at || null,
    };
  });
  return { accounts: out, month_minor: monthTotal };
}

/** GET money/roundups */
export async function getRoundups(request: Request, ctx: MoneyCtx): Promise<Response> {
  const now = todayOf(ctx, new URL(request.url).searchParams);
  const r = await roundups(ctx, now);
  const lastSweep =
    r.accounts
      .map((a) => a.since)
      .filter(Boolean)
      .sort()
      .pop() ?? null;
  return json({
    ...r,
    accounts: r.accounts.map(({ at: _, ...a }) => a),
    sweep_due:
      r.accounts.some((a) => a.pending_minor > 0) &&
      (!lastSweep || P.daysBetween(lastSweep, now) >= 7),
  });
}

/** POST money/roundups/sweep {to_account_id, goal_id?}: moves each account's round-ups to savings. */
export async function sweepRoundups(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const accs = await accounts(ctx);
  const to = accs.find((a) => a.id === body.to_account_id);
  if (!to) bad("bad_to_account_id");
  if (body.goal_id && !(await goalOk(ctx, String(body.goal_id)))) bad("bad_goal_id");
  const now = todayOf(ctx);
  const r = await roundups(ctx, now);
  const changes: Change[] = [];
  const rs = r.accounts.some((a) => a.currency !== to!.currency) ? await rates(ctx) : [];
  let moved = 0;
  let noRate = false;
  for (const a of r.accounts) {
    if (!a.pending_minor || a.account_id === to!.id) continue;
    const received = convert(a.pending_minor, a.currency, to!.currency, rs, now);
    if (!received) {
      noRate = true; // left where it is until there's an exchange rate
      continue;
    }
    moved += received;
    const s = await createTxnRow(ctx, {
      type: "transfer",
      account_id: a.account_id,
      transfer_account_id: to!.id,
      amount_minor: a.pending_minor,
      date: now,
      note: "Round-ups",
      source: "roundup",
      ...(a.currency !== to!.currency ? { received_minor: received } : {}),
    });
    s.row.source = "roundup";
    if (body.goal_id) s.row.goal_id = body.goal_id;
    changes.push({
      entity: "txn",
      id: String(s.row.id),
      before: null,
      after: s,
      summary: "Round-ups moved",
    });
  }
  if (!changes.length) {
    if (noRate) bad("no_rate", "Add an exchange rate for that account's currency first");
    return json({ moved_minor: 0, batch_id: null });
  }
  // Two phones moving them at once: the second finds they've gone, and moves nothing.
  const guard = onlyIf(
    ctx.env.DB,
    `NOT EXISTS (SELECT 1 FROM json_each(?2) a WHERE a.value->>'$.at' IS NOT
        (SELECT MAX(t.created_at) FROM money_txn t WHERE t.household_id = ?1 AND t.source = 'roundup'
            AND t.account_id = a.value->>'$.id'))`,
    ctx.householdId,
    JSON.stringify(r.accounts.map((a) => ({ id: a.account_id, at: a.at }))),
  );
  return json({ moved_minor: moved, batch_id: await commit(ctx, changes, { guard }) });
}

// ---------- bills pot ----------

/** GET money/pot : bills that don't come monthly, the monthly amount, and what's short. */
export async function getPot(request: Request, ctx: MoneyCtx): Promise<Response> {
  const now = todayOf(ctx, new URL(request.url).searchParams);
  const b = await base(ctx);
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, template, every, next_date, name, kind FROM money_recurring WHERE household_id = ? AND active = 1 AND (kind = 'pot' OR (kind IN ('bill','subscription') AND every IN ('quarter','year')))",
  )
    .bind(ctx.householdId)
    .all<{
      id: string;
      template: string;
      every: string;
      next_date: string;
      name: string | null;
      kind: string;
    }>();
  const accs = await accounts(ctx);
  const seen = new Set(accs.map((a) => a.id));
  const pot = accs.find((a) => a.id === b.settings.pot_account_id) ?? null;
  const bills = results.flatMap((r) => {
    const t = JSON.parse(r.template) as Row;
    if (!seen.has(String(t.account_id))) return [];
    return {
      id: r.id,
      label: r.name ?? String(t.note ?? "Bill"),
      amount_minor: Number(t.amount_minor),
      every: r.every,
      next_date: r.next_date,
    };
  });
  const p = P.billsPot(bills, pot ? pot.balance : 0, now);
  // Is this month's transfer into the pot made?
  let late = false;
  if (pot) {
    const month = P.periodOf(now, "month", b.calendar);
    const n = await ctx.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_txn WHERE household_id = ? AND type = 'transfer' AND transfer_account_id = ? AND date BETWEEN ? AND ?",
    )
      .bind(ctx.householdId, pot.id, month.start, month.end)
      .first<{ n: number }>();
    late = !n?.n && P.daysBetween(month.start, now) >= 5 && p.monthly > 0;
  }
  return json({
    account: pot
      ? { id: pot.id, name: pot.name, balance_minor: pot.balance, currency: pot.currency }
      : null,
    bills: bills.map((x) => ({ ...x, monthly_minor: P.monthlyCost(x.amount_minor, x.every) })),
    monthly_minor: p.monthly,
    short: p.short,
    transfer_late: late,
  });
}

// ---------- no-spend days ----------

/** GET money/nospend?month=YYYY-MM : days without everyday spending (bills and fixed costs don't count). */
export async function getNoSpend(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const now = todayOf(ctx, q);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q.get("month") ?? "")
    ? q.get("month")!
    : now.slice(0, 7);
  const from = `${month}-01`;
  const end = P.addDays(P.addMonths(from, 1, 1), -1);
  const to = end < now ? end : now;
  const { results } = await ctx.env.DB.prepare(
    `SELECT DISTINCT t.date FROM money_txn t JOIN money_account a ON a.id = t.account_id
       LEFT JOIN money_category c ON c.id = t.category_id LEFT JOIN money_category pc ON pc.id = c.parent_id
      WHERE t.household_id = ? AND (a.owner_id IS NULL OR a.owner_id = ?) AND t.type = 'expense' AND t.to_finish = 0
        AND t.source != 'recurring' AND COALESCE(c.fixed, 0) = 0 AND COALESCE(pc.fixed, 0) = 0
        AND t.date BETWEEN ? AND ?`,
  )
    .bind(ctx.householdId, ctx.personId, from, to)
    .all<{ date: string }>();
  const r =
    to < from
      ? { days: [], streak: 0 }
      : P.noSpendDays(new Set(results.map((x) => x.date)), from, to);
  const s = await readSettings(ctx);
  return json({
    month,
    count: r.days.length,
    days: r.days,
    streak: r.streak,
    goal: (s.no_spend_goal as number | null) ?? null,
  });
}

// ---------- cards and loans ----------

/** GET money/accounts/{id}/plan?overpay= : a card's cycle or a loan's schedule. */
export async function accountPlan(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const now = todayOf(ctx, q);
  const a = (await accounts(ctx)).find((x) => x.id === id);
  if (!a) throw new HttpError(404, "not_found");
  const t = a.terms;
  if (a.type === "credit_card") {
    if (typeof t.statement_day !== "number" || typeof t.due_day !== "number")
      return json({ type: "card", set_up: false });
    const { results } = await ctx.env.DB.prepare(
      `SELECT date, CASE WHEN type = 'income' THEN amount_minor WHEN type = 'expense' THEN -amount_minor
                         WHEN type = 'adjustment' THEN amount_minor
                         WHEN transfer_account_id = ?1 THEN COALESCE(received_minor, amount_minor) ELSE -amount_minor END AS amount_minor
         FROM money_txn WHERE household_id = ?2 AND (account_id = ?1 OR transfer_account_id = ?1) AND to_finish = 0 AND date >= ?3`,
    )
      .bind(id, ctx.householdId, P.addMonths(now, -2))
      .all<P.CardTxn>();
    return json({
      type: "card",
      set_up: true,
      terms: t,
      ...P.cardCycle(t as unknown as P.CardTerms, a.balance, results, now),
    });
  }
  if (a.type === "loan" || a.type === "mortgage") {
    if (
      typeof t.principal_minor !== "number" ||
      typeof t.rate_pct !== "number" ||
      typeof t.months !== "number" ||
      typeof t.start_date !== "string"
    )
      return json({ type: "loan", set_up: false, owed_minor: -a.balance });
    const terms = t as unknown as P.LoanTerms;
    const overpay = Number(q.get("overpay") ?? 0);
    const status = P.loanStatus(terms, now);
    const schedule = P.loanSchedule(terms);
    const out: Record<string, unknown> = {
      type: "loan",
      set_up: true,
      terms,
      ...status,
      schedule: schedule.slice(0, 600),
    };
    if (overpay > 0) {
      const what = P.loanStatus({ ...terms, overpay_minor: Math.round(overpay) }, now);
      out.overpay = {
        overpay_minor: Math.round(overpay),
        end_date: what.end_date,
        interest_total_minor: what.interest_total_minor,
        interest_saved_minor: status.interest_total_minor - what.interest_total_minor,
      };
    }
    return json(out);
  }
  return json({ type: a.type, set_up: false });
}

/** Card and loan terms, checked (stored in money_account.meta). */
export function readTerms(type: string, raw: unknown): Record<string, unknown> | null {
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) bad("bad_meta");
  const m = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const n = (k: string, min: number, max: number, isInt = true) => {
    if (m[k] === undefined || m[k] === null) return;
    const v = m[k];
    if (
      typeof v !== "number" ||
      !Number.isFinite(v) ||
      v < min ||
      v > max ||
      (isInt && !Number.isInteger(v))
    )
      bad(`bad_${k}`);
    out[k] = v;
  };
  n("low_minor", -1e12, 1e12);
  if (type === "credit_card") {
    n("limit_minor", 0, 1e12);
    n("statement_day", 1, 31);
    n("due_day", 1, 31);
    n("min_pct", 0, 100, false);
    n("min_floor_minor", 0, 1e9);
    n("rate_pct", 0, 100, false);
  }
  if (type === "loan" || type === "mortgage") {
    n("principal_minor", 1, 1e12);
    n("rate_pct", 0, 100, false);
    n("months", 1, 600);
    n("min_minor", 0, 1e12);
    if (m.start_date !== undefined) {
      if (!isDate(m.start_date)) bad("bad_start_date");
      out.start_date = m.start_date;
    }
    if (m.rate_changes !== undefined) {
      if (!Array.isArray(m.rate_changes) || m.rate_changes.length > 50) bad("bad_rate_changes");
      out.rate_changes = (m.rate_changes as Record<string, unknown>[]).map((c) => {
        if (
          typeof c.from !== "string" ||
          !isDate(c.from) ||
          typeof c.rate_pct !== "number" ||
          c.rate_pct < 0 ||
          c.rate_pct > 100
        )
          bad("bad_rate_changes");
        return { from: c.from, rate_pct: c.rate_pct };
      });
    }
  }
  return out;
}

// ---------- debt plan ----------

/** POST money/debt-plan {account_ids, monthly_minor, order, custom?, make_plan?} */
export async function debtPlan(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const accs = await accounts(ctx);
  if (!Array.isArray(body.account_ids) || !body.account_ids.length || body.account_ids.length > 20)
    bad("bad_account_ids");
  const debts: P.Debt[] = (body.account_ids as string[]).map((id) => {
    const a = accs.find((x) => x.id === id && ["credit_card", "loan", "mortgage"].includes(x.type));
    if (!a) bad("bad_account_ids");
    const owed = Math.max(0, -a!.balance);
    const rate = typeof a!.terms.rate_pct === "number" ? a!.terms.rate_pct : 0;
    const min =
      typeof a!.terms.min_minor === "number"
        ? a!.terms.min_minor
        : a!.type === "credit_card"
          ? Math.min(
              owed,
              Math.max(
                Math.ceil((owed * Number(a!.terms.min_pct ?? 3)) / 100),
                Number(a!.terms.min_floor_minor ?? 2500),
              ),
            )
          : Math.ceil(owed / 60);
    return { id: a!.id, name: a!.name, owed_minor: owed, rate_pct: rate, min_minor: min };
  });
  const monthly = intIn(body.monthly_minor, "monthly_minor", 1, 1e12);
  const order = String(body.order ?? "avalanche") as P.DebtOrder;
  if (!["avalanche", "snowball", "custom"].includes(order)) bad("bad_order");
  const custom = Array.isArray(body.custom) ? (body.custom as string[]) : [];
  const plan = P.debtPlan(debts, monthly, order, todayOf(ctx), custom);
  let batch: string | null = null;
  if (plan.ok && body.make_plan) {
    // A "Debt repayments" category line in this period's budget.
    const b = await base(ctx);
    const db = ctx.env.DB;
    let cat = await db
      .prepare(
        "SELECT id FROM money_category WHERE household_id = ? AND parent_id IS NULL AND kind = 'expense' AND name = 'Debt repayments'",
      )
      .bind(ctx.householdId)
      .first<{ id: string }>();
    if (!cat) {
      cat = { id: newId() };
      await db
        .prepare(
          "INSERT INTO money_category (id, household_id, kind, parent_id, name, icon, hidden, fixed, updated_at) VALUES (?, ?, 'expense', NULL, 'Debt repayments', '💳', 0, 1, ?)",
        )
        .bind(cat.id, ctx.householdId, nowIso())
        .run();
    }
    const period = P.periodOf(todayOf(ctx), b.kind, b.calendar);
    const ls = (await liveLines(ctx, await lines(ctx, b.kind, period.start))).map((l) => ({
      target_type: l.target_type,
      target_id: l.target_id,
      planned_minor: l.planned_minor,
      carry: l.carry,
      alerts: l.alerts,
    }));
    const rest = ls.filter((l) => !(l.target_type === "category" && l.target_id === cat!.id));
    batch = await writeLines(
      ctx,
      b.kind,
      period.start,
      [
        ...rest,
        {
          target_type: "category",
          target_id: cat.id,
          planned_minor: monthly,
          carry: "none",
          alerts: null,
        },
      ],
      "Debt plan added to the budget",
    );
  }
  return json({ debts, ...plan, batch_id: batch });
}

// ---------- Money's home: one look at the plan ----------

/** GET money/plan/summary : the cards on Money's home. */
export async function planSummary(request: Request, whole: MoneyCtx): Promise<Response> {
  const ctx = { ...whole };
  once.set(ctx, new Map()); // the parts below share what they read
  const q = new URL(request.url).searchParams;
  const now = todayOf(ctx, q);
  const sub = (path: string) =>
    new Request(
      `https://hub.local/api/v0/money/${path}${path.includes("?") ? "&" : "?"}today=${now}`,
    );
  const [budget, goals, subs, round, nospend, fc, pot] = await Promise.all([
    getBudget(sub("budget"), ctx).then((r) => r.json() as Promise<Record<string, unknown>>),
    goalProgress(ctx),
    subscriptions(sub("subscriptions"), ctx).then(
      (r) => r.json() as Promise<Record<string, unknown>>,
    ),
    roundups(ctx, now),
    getNoSpend(sub("nospend"), ctx).then((r) => r.json() as Promise<Record<string, unknown>>),
    getForecast(sub("forecast?days=30"), ctx).then(
      (r) => r.json() as Promise<Record<string, unknown>>,
    ),
    getPot(sub("pot"), ctx).then((r) => r.json() as Promise<Record<string, unknown>>),
  ]);
  const cards = await Promise.all(
    (await accounts(ctx))
      .filter(
        (a) => a.type === "credit_card" && !a.archived && typeof a.terms.statement_day === "number",
      )
      .map(async (a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        ...((await (await accountPlan(a.id, sub(`accounts/${a.id}/plan`), ctx)).json()) as Record<
          string,
          unknown
        >),
      })),
  );
  const lines = (budget.lines as { alert: number | null; target_type: string }[]) ?? [];
  return json({
    budget: {
      period: budget.period,
      overall: budget.overall,
      alerts: lines.filter((l) => l.alert && l.target_type !== "income").length,
      left_to_assign_minor: budget.left_to_assign_minor,
      has_plan: lines.length > 0,
    },
    goals: goals.filter((g) => (g as Row).state === "active").slice(0, 5),
    subscriptions: {
      monthly_minor: subs.monthly_minor,
      count: (subs.subscriptions as unknown[]).length,
      soon: (subs.subscriptions as { days_to_renewal: number; trial_ends_soon: boolean }[]).filter(
        (s) => (s.days_to_renewal >= 0 && s.days_to_renewal <= 7) || s.trial_ends_soon,
      ),
    },
    roundups: {
      month_minor: round.month_minor,
      pending_minor: round.accounts.reduce((a, x) => a + x.pending_minor, 0),
    },
    nospend: { count: nospend.count, streak: nospend.streak, goal: nospend.goal },
    forecast: { warnings: fc.warnings },
    pot: { short: pot.short, transfer_late: pot.transfer_late, monthly_minor: pot.monthly_minor },
    cards: cards.filter((c) => (c as Record<string, unknown>).remind),
  });
}

export type { Snapshot };
