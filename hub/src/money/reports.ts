// M15 Money: reports. Any question about the family's money, added up inside the database (the
// free tier has little computing time per request): entries, or balances over time. Only
// accounts this adult may see are counted. Amounts in other currencies are converted with the
// rate on the period's last day; one without a rate is listed apart, never guessed.
import { isDate } from "../time";
import { HttpError, bad, json, newId, nowIso, readJson } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { allRates, convert, type Rate } from "./everyday";
import { readSettings } from "./model";
import * as P from "./plan";
import { hiddenAccounts, isHidden, visible } from "./privacy";
import { commit, type Snapshot } from "./store";

export const GROUPS = [
  "none",
  "category",
  "subcategory",
  "tag",
  "payee",
  "account",
  "group",
  "person",
  "type",
  "day",
  "week",
  "month",
  "quarter",
  "year",
  "dow",
  "currency",
] as const;
export type Group = (typeof GROUPS)[number];
export const TIME: ReadonlySet<string> = new Set([
  "day",
  "week",
  "month",
  "quarter",
  "year",
  "dow",
]);
const DATA = ["spending", "income", "both", "balances"] as const;
const MEASURES = ["sum", "count", "avg", "min", "max"] as const;
const CHARTS = ["bar", "stacked", "line", "area", "donut", "blocks", "heat", "table"];
const RANGES = [
  "this_month",
  "last_month",
  "last_3",
  "last_12",
  "this_period",
  "this_year",
  "last_year",
];
type Measure = (typeof MEASURES)[number];

export interface Spec {
  data: (typeof DATA)[number];
  from: string;
  to: string;
  compare: "previous" | "last_year" | null;
  by: Group[];
  measure: Measure;
  each_currency: boolean;
  /** How it's drawn, and a rolling date range ("this_month"…) kept with a saved report. */
  chart: string;
  running: boolean;
  range: string | null;
  filters: {
    accounts: string[];
    groups: string[];
    categories: string[];
    tags: string[];
    tag_mode: "any" | "all" | "none";
    payees: string[];
    people: string[];
    status: string[];
    source: string[];
    min: number | null;
    max: number | null;
    q: string;
  };
}

const ids = (v: unknown, key: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== "string" || x.length > 64))
    bad(`bad_${key}`);
  return v as string[];
};

/** Checks a report's settings and fills in the defaults. */
export function readSpec(raw: unknown, today: string): Spec {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const f = (b.filters && typeof b.filters === "object" ? b.filters : {}) as Record<
    string,
    unknown
  >;
  const data = (b.data ?? "spending") as Spec["data"];
  if (!DATA.includes(data)) bad("bad_data");
  const month = P.periodOf(today);
  const from = String(b.from ?? month.start);
  const to = String(b.to ?? month.end);
  if (!isDate(from) || !isDate(to) || from > to) bad("bad_dates");
  if (P.daysBetween(from, to) > 366 * 20) bad("bad_dates");
  const by = (Array.isArray(b.by) ? b.by : ["category"]) as Group[];
  if (by.length > 2 || by.some((g) => !GROUPS.includes(g))) bad("bad_by");
  const measure = (b.measure ?? "sum") as Measure;
  if (!MEASURES.includes(measure)) bad("bad_measure");
  const compare = (b.compare ?? null) as Spec["compare"];
  if (compare !== null && compare !== "previous" && compare !== "last_year") bad("bad_compare");
  const tagMode = (f.tag_mode ?? "any") as Spec["filters"]["tag_mode"];
  if (!["any", "all", "none"].includes(tagMode)) bad("bad_tag_mode");
  const num = (v: unknown, k: string) => {
    if (v === undefined || v === null || v === "") return null;
    if (!Number.isInteger(v) || (v as number) < 0) bad(`bad_${k}`);
    return v as number;
  };
  const q = String(f.q ?? "").trim();
  if (q.length > 100) bad("bad_q");
  return {
    data,
    from,
    to,
    compare,
    by: by.length ? by : ["none"],
    measure,
    each_currency: b.each_currency === true,
    chart: CHARTS.includes(String(b.chart)) ? String(b.chart) : "bar",
    running: b.running === true,
    range: RANGES.includes(String(b.range)) ? String(b.range) : null,
    filters: {
      accounts: ids(f.accounts, "accounts"),
      groups: ids(f.groups, "groups"),
      categories: ids(f.categories, "categories"),
      tags: ids(f.tags, "tags"),
      tag_mode: tagMode,
      payees: ids(f.payees, "payees"),
      people: ids(f.people, "people"),
      status: ids(f.status, "status"),
      source: ids(f.source, "source"),
      min: num(f.min, "min"),
      max: num(f.max, "max"),
      q,
    },
  };
}

/** The period to compare with: the one just before (same length), or the same dates a year back. */
export function comparePeriod(from: string, to: string, how: "previous" | "last_year") {
  if (how === "last_year") {
    // A month's last day stays its last day, so a leap year's 29 February is counted.
    const back = P.addMonths(to, -12);
    return {
      from: P.addMonths(from, -12),
      to: P.periodOf(to).end === to ? P.periodOf(back).end : back,
    };
  }
  const len = P.daysBetween(from, to);
  // Whole months compare with the same number of whole months before.
  const d = (s: string) => new Date(`${s}T12:00:00Z`);
  const end = d(to);
  end.setUTCDate(end.getUTCDate() + 1);
  if (from.endsWith("-01") && end.getUTCDate() === 1) {
    const months =
      (end.getUTCFullYear() - d(from).getUTCFullYear()) * 12 +
      end.getUTCMonth() -
      d(from).getUTCMonth();
    return { from: P.addMonths(from, -months), to: P.addDays(from, -1) };
  }
  return { from: P.addDays(from, -len - 1), to: P.addDays(from, -1) };
}

/** SQL for one grouping's key, over the "p" (entry part) and "c" (its category) rows. */
function keySql(g: Group): string {
  switch (g) {
    case "none":
      return "''";
    case "category":
      return "COALESCE(c.parent_id, p.cat, '')";
    case "subcategory":
      return "COALESCE(p.cat, '')";
    case "tag":
      return "COALESCE(tg.tag_id, '')";
    case "payee":
      return "COALESCE(p.payee, '')";
    case "account":
      return "p.acc";
    case "group":
      return "COALESCE(gm.group_id, '')";
    case "person":
      return "COALESCE(p.person, '')";
    case "type":
      return "p.type";
    case "day":
      return "p.date";
    case "week": // weeks start on Monday
      return "date(p.date, '-6 days', 'weekday 1')";
    case "month":
      return "substr(p.date, 1, 7)";
    case "quarter":
      return "substr(p.date, 1, 4) || '-Q' || ((CAST(substr(p.date, 6, 2) AS INTEGER) + 2) / 3)";
    case "year":
      return "substr(p.date, 1, 4)";
    case "dow": // 0 Sunday … 6 Saturday
      return "strftime('%w', p.date)";
    case "currency":
      return "p.currency";
  }
}

/** Every entry part (a split, or the whole entry) that the report counts, as SQL and its values. */
export function partsSql(
  spec: Spec,
  ctx: { householdId: string; personId: string },
  from: string,
  to: string,
) {
  const f = spec.filters;
  const where: string[] = [];
  const args: unknown[] = [ctx.householdId, ctx.personId, from, to];
  // Each list goes in as one value: D1 takes at most 100, and a long filter would pass that.
  const IN = "IN (SELECT value FROM json_each(?))";
  const list = (col: string, v: string[]) => {
    if (!v.length) return;
    where.push(`${col} ${IN}`);
    args.push(JSON.stringify(v));
  };
  list("p.acc", f.accounts);
  if (f.groups.length) {
    where.push(`p.acc IN (SELECT account_id FROM money_group_member WHERE group_id ${IN})`);
    args.push(JSON.stringify(f.groups));
  }
  if (f.categories.length) {
    where.push(`(p.cat ${IN} OR c.parent_id ${IN})`);
    args.push(JSON.stringify(f.categories), JSON.stringify(f.categories));
  }
  if (f.tags.length) {
    if (f.tag_mode === "all")
      where.push(
        `(SELECT COUNT(DISTINCT tag_id) FROM money_txn_tag WHERE txn_id = p.txn AND tag_id ${IN}) = ${new Set(f.tags).size}`,
      );
    else
      where.push(
        `p.txn ${f.tag_mode === "none" ? "NOT " : ""}IN (SELECT txn_id FROM money_txn_tag WHERE tag_id ${IN})`,
      );
    args.push(JSON.stringify(f.tags));
  }
  list("p.payee", f.payees);
  list("p.person", f.people);
  list("p.status", f.status);
  list("p.source", f.source);
  if (f.min !== null) {
    where.push("ABS(p.amt) >= ?");
    args.push(f.min);
  }
  if (f.max !== null) {
    where.push("ABS(p.amt) <= ?");
    args.push(f.max);
  }
  if (f.q) {
    where.push(
      `(instr(lower(p.note), lower(?)) > 0 OR p.payee IN (SELECT id FROM money_payee WHERE household_id = ?1 AND instr(lower(name), lower(?)) > 0))`,
    );
    args.push(f.q, f.q);
  }
  const types =
    spec.data === "spending"
      ? "('expense')"
      : spec.data === "income"
        ? "('income')"
        : "('expense','income')";
  // Spending and income count as positive; with both, spending is negative.
  const value =
    spec.data === "both" ? "CASE WHEN p.type = 'income' THEN p.amt ELSE -p.amt END" : "p.amt";
  const sql = `
    WITH p AS (
      SELECT t.id AS txn, t.date, t.type, a.currency, t.account_id AS acc, t.payee_id AS payee,
             t.person_id AS person, t.status, t.source, t.note,
             COALESCE(s.category_id, t.category_id) AS cat, COALESCE(s.amount_minor, t.amount_minor) AS amt
        FROM money_txn t JOIN money_account a ON a.id = t.account_id
        LEFT JOIN money_split s ON s.txn_id = t.id
       WHERE t.household_id = ?1 AND (a.owner_id IS NULL OR a.owner_id = ?2) AND t.to_finish = 0
         AND t.date BETWEEN ?3 AND ?4 AND t.type IN ${types}
    )
    SELECT %KEYS%, p.currency AS cur, SUM(${value}) AS total, COUNT(*) AS n,
           MIN(${value}) AS lo, MAX(${value}) AS hi
      FROM p LEFT JOIN money_category c ON c.id = p.cat
      %JOINS%
     WHERE 1 = 1 ${where.map((w) => `AND ${w}`).join(" ")} %EXTRA%
     %GROUP_BY%`;
  return { sql, args };
}

export interface Raw {
  k1: string;
  k2: string;
  cur: string;
  total: number;
  n: number;
  lo: number;
  hi: number;
}
export interface Out {
  keys: [string, string];
  currency: string;
  value: number;
  sum: number;
  count: number;
  min: number;
  max: number;
  pct: number;
  running: number;
  compare?: number | null;
  budget?: number | null;
}

/**
 * Puts the database's per-currency sums together: converted to the main currency (or kept per
 * currency), then the measure, % of the total and a running total. Time groups come in date
 * order; others largest first.
 */
export function combine(
  raw: Raw[],
  spec: Pick<Spec, "by" | "measure" | "each_currency">,
  base: string,
  rates: Rate[],
  on: string,
) {
  const unconverted = new Set<string>();
  const by = new Map<string, Out>();
  for (const r of raw) {
    const cur = spec.each_currency ? r.cur : base;
    const c = (v: number) => (spec.each_currency ? v : convert(v, r.cur, base, rates, on));
    const total = c(r.total);
    if (total === null) {
      unconverted.add(r.cur);
      continue;
    }
    const key = `${r.k1}\u0000${r.k2}\u0000${cur}`;
    const o = by.get(key);
    const lo = c(r.lo)!;
    const hi = c(r.hi)!;
    if (o) {
      o.sum += total;
      o.count += r.n;
      o.min = Math.min(o.min, lo);
      o.max = Math.max(o.max, hi);
    } else
      by.set(key, {
        keys: [r.k1, r.k2],
        currency: cur,
        value: 0,
        sum: total,
        count: r.n,
        min: lo,
        max: hi,
        pct: 0,
        running: 0,
      });
  }
  const rows = [...by.values()];
  for (const o of rows)
    o.value =
      spec.measure === "count"
        ? o.count
        : spec.measure === "avg"
          ? Math.round(o.sum / o.count)
          : spec.measure === "min"
            ? o.min
            : spec.measure === "max"
              ? o.max
              : o.sum;
  const timeFirst = TIME.has(spec.by[0]!);
  rows.sort((a, b) =>
    timeFirst
      ? a.keys[0] < b.keys[0]
        ? -1
        : a.keys[0] > b.keys[0]
          ? 1
          : Math.abs(b.value) - Math.abs(a.value)
      : Math.abs(b.value) - Math.abs(a.value) || (a.keys[0] < b.keys[0] ? -1 : 1),
  );
  const totals = new Map<string, number>();
  for (const o of rows) totals.set(o.currency, (totals.get(o.currency) ?? 0) + o.sum);
  const run = new Map<string, number>();
  for (const o of rows) {
    const t = totals.get(o.currency)!;
    o.pct = t ? Math.round((o.sum / t) * 1000) / 10 : 0;
    run.set(o.currency, (run.get(o.currency) ?? 0) + o.sum);
    o.running = run.get(o.currency)!;
  }
  return {
    rows,
    totals: Object.fromEntries(totals),
    unconverted: [...unconverted].sort(),
  };
}

async function runParts(spec: Spec, ctx: MoneyCtx, from: string, to: string) {
  const { sql, args } = partsSql(spec, ctx, from, to);
  const joins = [
    spec.by.includes("tag") ? "LEFT JOIN money_txn_tag tg ON tg.txn_id = p.txn" : "",
    spec.by.includes("group") ? "LEFT JOIN money_group_member gm ON gm.account_id = p.acc" : "",
  ].join(" ");
  const k1 = keySql(spec.by[0]!);
  const k2 = keySql(spec.by[1] ?? "none");
  const q = sql
    .replace("%KEYS%", `${k1} AS k1, ${k2} AS k2`)
    .replace("%JOINS%", joins)
    .replace("%EXTRA%", "")
    .replace("%GROUP_BY%", "GROUP BY 1, 2, p.currency");
  return (
    await ctx.env.DB.prepare(q)
      .bind(...args)
      .all<Raw>()
  ).results;
}

/**
 * Planned amounts per top-level category for the budget periods inside the dates. Only when the
 * dates are exactly whole budget periods (from pay day to pay day, when one is set) and every one
 * of them has a plan: a year against one month's plan would only mislead.
 */
async function budgets(ctx: MoneyCtx, from: string, to: string) {
  const s = await readSettings(ctx);
  const kind = (s.budget_kind ?? "month") as P.PeriodKind;
  const calendar = P.calendarOf(s);
  let p = P.periodOf(from, kind, calendar);
  if (p.start !== from) return new Map<string, number>();
  const starts = [p.start];
  while (p.end < to) {
    p = P.nextPeriod(p, kind, calendar);
    starts.push(p.start);
  }
  if (p.end !== to) return new Map<string, number>();
  const { n } = (await ctx.env.DB.prepare(
    "SELECT COUNT(DISTINCT start) AS n FROM money_budget WHERE household_id = ? AND period_kind = ? AND start IN (SELECT value FROM json_each(?))",
  )
    .bind(ctx.householdId, kind, JSON.stringify(starts))
    .first<{ n: number }>())!;
  if (n < starts.length) return new Map<string, number>();
  const { results } = await ctx.env.DB.prepare(
    `SELECT target_id, SUM(planned_minor) AS planned FROM money_budget
      WHERE household_id = ? AND target_type = 'category' AND period_kind = ? AND start IN (SELECT value FROM json_each(?)) GROUP BY 1`,
  )
    .bind(ctx.householdId, kind, JSON.stringify(starts))
    .all<{ target_id: string; planned: number }>();
  return new Map(results.map((r) => [r.target_id, r.planned]));
}

/** The months' last days from `from` to `to` (the last one is `to` itself). */
export function monthEnds(from: string, to: string): string[] {
  const out: string[] = [];
  let m = P.periodOf(from);
  while (m.end < to) {
    out.push(m.end);
    m = P.periodOf(P.addDays(m.end, 1));
  }
  out.push(to);
  return out;
}

/** Balances at each month's end: per account, per group, or all accounts counted in totals. */
async function balances(spec: Spec, ctx: MoneyCtx, base: string, rates: Rate[]) {
  const by = spec.by[0] === "account" || spec.by[0] === "group" ? spec.by[0] : "none";
  const ends = monthEnds(spec.from, spec.to);
  const [accR, movesR, membersR] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `SELECT id, currency, opening_minor, in_totals FROM money_account
        WHERE household_id = ? AND (owner_id IS NULL OR owner_id = ?)`,
    ).bind(ctx.householdId, ctx.personId),
    // Each account's movement by month, up to the last date.
    ctx.env.DB.prepare(
      `SELECT acc, substr(date, 1, 7) AS ym, SUM(d) AS d FROM (
         SELECT account_id AS acc, date, CASE type WHEN 'income' THEN amount_minor WHEN 'adjustment' THEN amount_minor
                                               ELSE -amount_minor END AS d
           FROM money_txn WHERE household_id = ?1 AND date <= ?2 AND to_finish = 0
         UNION ALL
         SELECT transfer_account_id, date, COALESCE(received_minor, amount_minor)
           FROM money_txn WHERE household_id = ?1 AND date <= ?2 AND type = 'transfer' AND to_finish = 0
       ) GROUP BY 1, 2`,
    ).bind(ctx.householdId, spec.to),
    ctx.env.DB.prepare(
      "SELECT m.group_id, m.account_id FROM money_group_member m JOIN money_group g ON g.id = m.group_id WHERE g.household_id = ?",
    ).bind(ctx.householdId),
  ]);
  const accs = accR!.results;
  const moves = movesR!.results;
  const members = membersR!.results;
  type A = { id: string; currency: string; opening_minor: number; in_totals: number };
  const seen = (accs as A[]).filter(
    (a) =>
      (!spec.filters.accounts.length || spec.filters.accounts.includes(a.id)) &&
      (by !== "none" || a.in_totals),
  );
  const perMonth = new Map<string, Map<string, number>>();
  for (const m of moves as { acc: string; ym: string; d: number }[]) {
    if (!perMonth.has(m.acc)) perMonth.set(m.acc, new Map());
    perMonth.get(m.acc)!.set(m.ym, m.d);
  }
  const groupsOf = new Map<string, string[]>();
  for (const m of members as { group_id: string; account_id: string }[])
    groupsOf.set(m.account_id, [...(groupsOf.get(m.account_id) ?? []), m.group_id]);
  const unconverted = new Set<string>();
  const out = new Map<string, Out>();
  for (const a of seen) {
    const months = [...(perMonth.get(a.id)?.entries() ?? [])].sort();
    let i = 0;
    let bal = a.opening_minor;
    for (const end of ends) {
      while (i < months.length && months[i]![0] <= end.slice(0, 7)) bal += months[i++]![1];
      const keys = by === "account" ? [a.id] : by === "group" ? (groupsOf.get(a.id) ?? [""]) : [""];
      const v = spec.each_currency ? bal : convert(bal, a.currency, base, rates, end);
      if (v === null) {
        unconverted.add(a.currency);
        continue;
      }
      for (const k of keys) {
        const cur = spec.each_currency ? a.currency : base;
        const key = `${end.slice(0, 7)}\u0000${k}\u0000${cur}`;
        const o = out.get(key);
        if (o) {
          o.value += v;
          o.sum += v;
          o.count += 1;
        } else
          out.set(key, {
            keys: [end.slice(0, 7), k],
            currency: cur,
            value: v,
            sum: v,
            count: 1,
            min: v,
            max: v,
            pct: 0,
            running: v,
          });
      }
    }
  }
  const rows = [...out.values()].sort((x, y) =>
    x.keys[0] === y.keys[0] ? (x.keys[1] < y.keys[1] ? -1 : 1) : x.keys[0] < y.keys[0] ? -1 : 1,
  );
  const last = ends.at(-1)!.slice(0, 7);
  const totals: Record<string, number> = {};
  for (const o of rows)
    if (o.keys[0] === last) totals[o.currency] = (totals[o.currency] ?? 0) + o.sum;
  return { rows, totals, unconverted: [...unconverted].sort(), by: ["month", by] };
}

/** A compared period's time key moved onto this period's calendar (other keys stay as they are). */
export function shiftKey(g: Group, key: string, thenFrom: string, nowFrom: string): string {
  if (!key) return key;
  const days = P.daysBetween(thenFrom, nowFrom);
  const d = (s: string) => new Date(`${s}T12:00:00Z`);
  const months =
    (d(nowFrom).getUTCFullYear() - d(thenFrom).getUTCFullYear()) * 12 +
    d(nowFrom).getUTCMonth() -
    d(thenFrom).getUTCMonth();
  switch (g) {
    case "day":
      return P.addDays(key, days);
    case "week":
      return P.addDays(key, Math.round(days / 7) * 7);
    case "month":
      return P.addMonths(`${key}-01`, months).slice(0, 7);
    case "quarter": {
      const [y, q] = key.split("-Q").map(Number);
      const m = P.addMonths(`${y}-${String((q! - 1) * 3 + 1).padStart(2, "0")}-01`, months);
      return `${m.slice(0, 4)}-Q${Math.floor((Number(m.slice(5, 7)) + 2) / 3)}`;
    }
    case "year":
      return String(Number(key) + Math.round(months / 12));
    default:
      return key;
  }
}

/** POST money/report {spec}: runs a report. */
export async function runReport(request: Request, ctx: MoneyCtx): Promise<Response> {
  const spec = readSpec((await readJson(request)).spec, todayOf(ctx));
  const settings = await readSettings(ctx);
  const base = String(settings.base_currency);
  const rates = await allRates(ctx);
  if (spec.data === "balances")
    return json({ spec, base, ...(await balances(spec, ctx, base, rates)) });
  const run = async (from: string, to: string) => {
    const out = combine(await runParts(spec, ctx, from, to), spec, base, rates, to);
    if (!spec.by.some((g) => g === "tag" || g === "group")) return out;
    // An entry with two tags is in both rows, but it was only spent once: the total counts it once.
    const whole = { ...spec, by: ["none"] as Group[] };
    out.totals = combine(await runParts(whole, ctx, from, to), whole, base, rates, to).totals;
    for (const r of out.rows) {
      const t = out.totals[r.currency];
      r.pct = t ? Math.round((r.sum / t) * 1000) / 10 : 0;
    }
    return out;
  };
  const now = await run(spec.from, spec.to);
  let compare: { from: string; to: string; totals: Record<string, number> } | null = null;
  if (spec.compare) {
    const cp = comparePeriod(spec.from, spec.to, spec.compare);
    const then = await run(cp.from, cp.to);
    // Time groups line up by the calendar (March against February); others by key.
    const g = spec.by[0]!;
    const look = new Map(
      then.rows.map((r) => [
        `${shiftKey(g, r.keys[0], cp.from, spec.from)}\u0000${r.keys[1]}\u0000${r.currency}`,
        r.value,
      ]),
    );
    for (const r of now.rows)
      r.compare = look.get(`${r.keys[0]}\u0000${r.keys[1]}\u0000${r.currency}`) ?? 0;
    compare = { ...cp, totals: then.totals };
  }
  if (spec.by[0] === "category" && spec.data === "spending") {
    const plan = await budgets(ctx, spec.from, spec.to);
    if (plan.size) for (const r of now.rows) r.budget = plan.get(r.keys[0]) ?? null;
  }
  return json({ spec, base, ...now, compare });
}

/** POST money/report/entries {spec, keys}: the entries behind one row, bar or slice. */
export async function reportEntries(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const spec = readSpec(body.spec, todayOf(ctx));
  if (spec.data === "balances") bad("bad_data");
  const keys = Array.isArray(body.keys) ? body.keys.map((k: unknown) => String(k ?? "")) : [];
  const { sql, args } = partsSql(spec, ctx, spec.from, spec.to);
  const joins = [
    spec.by.includes("tag") ? "LEFT JOIN money_txn_tag tg ON tg.txn_id = p.txn" : "",
    spec.by.includes("group") ? "LEFT JOIN money_group_member gm ON gm.account_id = p.acc" : "",
  ].join(" ");
  const conds: string[] = [];
  const more: unknown[] = [];
  spec.by.forEach((g, i) => {
    if (g === "none" || keys[i] === undefined) return;
    conds.push(`${keySql(g)} = ?`);
    more.push(keys[i]);
  });
  // The same parts, but the matching entries' ids (newest first) instead of sums.
  const select = sql
    .replace(
      /SELECT %KEYS%[\s\S]*?FROM p LEFT JOIN/,
      "SELECT p.txn AS id, MAX(p.date) AS d FROM p LEFT JOIN",
    )
    .replace("%JOINS%", joins)
    .replace("%EXTRA%", conds.map((w) => `AND ${w}`).join(" "))
    .replace("%GROUP_BY%", "GROUP BY p.txn");
  const { results: hits } = await ctx.env.DB.prepare(`${select} ORDER BY d DESC LIMIT 300`)
    .bind(...args, ...more)
    .all<{ id: string }>();
  if (!hits.length) return json({ txns: [], more: false });
  const list = hits.slice(0, 200).map((h) => h.id);
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.*, (SELECT json_group_array(tag_id) FROM money_txn_tag WHERE txn_id = t.id) AS tag_ids,
            (SELECT json_group_array(json_object('category_id', category_id, 'amount_minor', amount_minor, 'note', note))
               FROM money_split WHERE txn_id = t.id) AS split_json
       FROM money_txn t WHERE t.household_id = ? AND t.id IN (SELECT value FROM json_each(?))
      ORDER BY t.date DESC, t.id DESC`,
  )
    .bind(ctx.householdId, JSON.stringify(list))
    .all<Record<string, unknown>>();
  return json({
    txns: results.map(({ tag_ids, split_json, ...t }) => ({
      ...t,
      tags: JSON.parse(String(tag_ids)) as string[],
      splits: JSON.parse(String(split_json)) as unknown[],
    })),
    more: hits.length > 200,
  });
}

// ---------- saved reports ----------

const readName = (v: unknown) => {
  const s = String(v ?? "").trim();
  if (!s || s.length > 80) bad("bad_name");
  return s;
};

/** GET money/reports */
export async function listReports(ctx: MoneyCtx): Promise<Response> {
  const { results } = await ctx.env.DB.prepare(
    "SELECT id, name, spec, pinned, sort, created_by, updated_at FROM money_report WHERE household_id = ? ORDER BY sort, name",
  )
    .bind(ctx.householdId)
    .all<Record<string, unknown>>();
  const hidden = await hiddenAccounts(ctx);
  return json({
    reports: results
      .filter((r) => !isHidden(ctx, "report", { row: r } as Snapshot, hidden))
      .map(({ created_by: _, ...r }) => ({ ...r, spec: JSON.parse(String(r.spec)) })),
  });
}

/** POST money/reports {name, spec, pinned?} */
export async function createReport(request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const { n } = (await ctx.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM money_report WHERE household_id = ?",
  )
    .bind(ctx.householdId)
    .first<{ n: number }>())!;
  if (n >= 100) bad("too_many_reports");
  const id = newId();
  const row = {
    id,
    household_id: ctx.householdId,
    name: readName(body.name),
    spec: JSON.stringify(readSpec(body.spec, todayOf(ctx))),
    pinned: body.pinned === true ? 1 : 0,
    sort: n,
    created_by: ctx.personId,
    updated_at: nowIso(),
  };
  const batch_id = await commit(ctx, [
    { entity: "report", id, before: null, after: { row }, summary: `Report ${row.name} saved` },
  ]);
  return json({ id, batch_id }, 201);
}

/** PATCH money/reports/:id {name?, spec?, pinned?, sort?} */
export async function updateReport(id: string, request: Request, ctx: MoneyCtx): Promise<Response> {
  const body = await readJson(request);
  const before = await visible(ctx, "report", id);
  const r = { ...before.row };
  if (body.name !== undefined) r.name = readName(body.name);
  if (body.spec !== undefined) r.spec = JSON.stringify(readSpec(body.spec, todayOf(ctx)));
  if (body.pinned !== undefined) r.pinned = body.pinned === true ? 1 : 0;
  if (body.sort !== undefined) {
    const sort = Number(body.sort);
    if (!Number.isInteger(body.sort) || sort < 0 || sort > 1000) bad("bad_sort");
    r.sort = sort;
  }
  r.updated_at = nowIso();
  const batch_id = await commit(ctx, [
    { entity: "report", id, before, after: { row: r }, summary: `Report ${r.name}` },
  ]);
  return json({ batch_id });
}

/** DELETE money/reports/:id */
export async function deleteReport(id: string, ctx: MoneyCtx): Promise<Response> {
  const before = await visible(ctx, "report", id);
  const batch_id = await commit(ctx, [
    { entity: "report", id, before, after: null, summary: `Report ${before.row.name} removed` },
  ]);
  return json({ batch_id });
}
