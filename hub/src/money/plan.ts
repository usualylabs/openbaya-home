// M14 Money: the planning maths, kept apart from the database so every rule is tested on its own.
// Periods, even splits that always add up, budget lines, schedules, spotting regular payments,
// forecasts, savings goals, round-ups, the bills pot, no-spend days, card cycles, loans and debt plans.
// Amounts are minor units (pence). Dates are YYYY-MM-DD.

// ---------- dates ----------

const D = (s: string) => new Date(`${s}T12:00:00Z`);
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(s: string, n: number): string {
  const d = D(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((D(b).getTime() - D(a).getTime()) / 86400000);
}
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
/** The date `months` months on, on `day` (or the month's last day when shorter). */
export function addMonths(s: string, months: number, day?: number): string {
  const d = D(s);
  const want = day ?? d.getUTCDate();
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return iso(new Date(Date.UTC(yy, mm, Math.min(want, lastDay(yy, mm)), 12)));
}
const isWeekend = (s: string) => [0, 6].includes(D(s).getUTCDay());
/** The last Monday to Friday of the month the date is in. */
export function lastWorkingDay(s: string): string {
  const d = D(s);
  let out = iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)));
  while (isWeekend(out)) out = addDays(out, -1);
  return out;
}

// ---------- periods ----------

export type PeriodKind = "month" | "quarter" | "year";
export type Period = { start: string; end: string };
/** A period whose dates the family chose. `was`: the start of the one it took the place of. */
export type OwnPeriod = Period & { id: string; was: string };
/** What decides the monthly periods: the pay day alone, or with some periods' own dates. */
export type Calendar = number | null | { payDay: number | null; own: OwnPeriod[] };
export const calendarOf = (s: Record<string, unknown>) => ({
  payDay: s.pay_day === null || s.pay_day === undefined ? null : Number(s.pay_day),
  own: (typeof s.plan_dates === "string"
    ? JSON.parse(s.plan_dates)
    : (s.plan_dates ?? [])) as OwnPeriod[],
});

/**
 * The period a date falls in. Monthly periods start on pay day (the 1st when none); a pay day past
 * a short month's end starts on that month's last day. Quarters and years start on the 1st.
 * A period with dates of its own counts as chosen; the ones beside it give way, so every day is in
 * exactly one period.
 */
export function periodOf(
  date: string,
  kind: PeriodKind = "month",
  calendar: Calendar = null,
): Period {
  if (calendar && typeof calendar === "object") {
    const p = periodOf(date, kind, calendar.payDay);
    if (kind !== "month") return p;
    for (const o of calendar.own) {
      if (date >= o.start && date <= o.end) return { start: o.start, end: o.end };
      if (o.end < date && o.end >= p.start) p.start = addDays(o.end, 1);
      if (o.start > date && o.start <= p.end) p.end = addDays(o.start, -1);
    }
    return p;
  }
  const payDay = calendar;
  const d = D(date);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (kind === "year") return { start: `${y}-01-01`, end: `${y}-12-31` };
  if (kind === "quarter") {
    const q = Math.floor(m / 3) * 3;
    const start = iso(new Date(Date.UTC(y, q, 1, 12)));
    return { start, end: addDays(addMonths(start, 3, 1), -1) };
  }
  const pd = payDay && payDay > 1 ? payDay : 1;
  const startIn = (yy: number, mm: number) =>
    iso(new Date(Date.UTC(yy, mm, Math.min(pd, lastDay(yy, mm)), 12)));
  let start = startIn(y, m);
  if (date < start) start = startIn(m === 0 ? y - 1 : y, (m + 11) % 12);
  const nm = D(start).getUTCMonth() + 1;
  const ny = D(start).getUTCFullYear() + (nm === 12 ? 1 : 0);
  return { start, end: addDays(startIn(ny, nm % 12), -1) };
}
export function nextPeriod(p: Period, kind: PeriodKind, calendar: Calendar = null): Period {
  return periodOf(addDays(p.end, 1), kind, calendar);
}

/**
 * Where each plan goes when the periods change: from the old start to the new one. A period given
 * other dates takes its plan along; the rest go to the period they share most days with. A plan
 * left with no period keeps its place, unseen, and is back when the dates are.
 */
export function movedStarts(
  starts: string[],
  before: Exclude<Calendar, number | null>,
  after: Exclude<Calendar, number | null>,
): Map<string, string> {
  const to = new Map<string, string>();
  const taken = new Set<string>();
  const put = (from: string, start: string) => {
    if (to.has(from) || taken.has(start)) return;
    to.set(from, start);
    taken.add(start);
  };
  const startsPeriod = (d: string) => periodOf(d, "month", after).start === d;
  for (const o of before.own) {
    const same = after.own.find((n) => n.id === o.id);
    put(o.start, same ? same.start : periodOf(o.was, "month", after).start);
  }
  for (const n of after.own) if (!before.own.some((o) => o.id === n.id)) put(n.was, n.start);
  // Another pay day: each month's plan stays that month's.
  if ((before.payDay ?? 1) !== (after.payDay ?? 1))
    for (const s of starts) {
      const c = addMonths(s, 0, after.payDay ?? 1);
      if (startsPeriod(c)) put(s, c);
    }
  const pairs: [number, string, string][] = [];
  for (const s of starts) {
    if (to.has(s)) continue;
    const was = periodOf(s, "month", before);
    // One left without a period earlier: a month from its start.
    const end = was.start === s ? was.end : addDays(addMonths(s, 1), -1);
    for (let p = periodOf(s, "month", after); p.start <= end; p = nextPeriod(p, "month", after)) {
      const from = p.start > s ? p.start : s;
      pairs.push([daysBetween(from, p.end < end ? p.end : end), s, p.start]);
    }
  }
  pairs.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
  for (const [, s, start] of pairs) put(s, start);
  for (const s of starts) {
    if (to.has(s) || !taken.has(s)) continue;
    let d = addDays(s, 1);
    while (startsPeriod(d) || starts.includes(d)) d = addDays(d, 1);
    to.set(s, d);
  }
  return new Map([...to].filter(([from, start]) => from !== start && starts.includes(from)));
}

// ---------- splitting ----------

/** Splits a total into parts by weight; the parts always add up to the total exactly. */
export function splitByWeights(total: number, weights: number[]): number[] {
  if (!weights.length) return [];
  const sum = weights.reduce((a, w) => a + Math.max(0, w), 0);
  const ws = sum > 0 ? weights.map((w) => Math.max(0, w)) : weights.map(() => 1);
  const wsum = ws.reduce((a, b) => a + b, 0);
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const raw = ws.map((w) => (abs * w) / wsum);
  const parts = raw.map(Math.floor);
  let left = abs - parts.reduce((a, b) => a + b, 0);
  // The pennies left go to the largest remainders, earliest first on a tie.
  const order = raw
    .map((r, i) => [r - Math.floor(r), i] as const)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) parts[order[k]![1]]! += 1;
  return parts.map((p) => p * sign);
}
export const splitEvenly = (total: number, n: number) => splitByWeights(total, Array(n).fill(1));

// ---------- budget lines ----------

export type Carry = "none" | "left" | "both";
export type LineStatus = {
  planned: number;
  carried: number;
  available: number;
  spent: number;
  left: number;
  used_pct: number;
  safe_per_day: number | null;
  alert: number | null;
};

/**
 * One budget line in a period. `carried` comes from the previous period: with "left" only money
 * not spent carries; with "both" an overspend carries too (as less to spend).
 */
export function lineStatus(
  planned: number,
  spent: number,
  opts: { carried?: number; today?: string; period?: Period; alerts?: number[] } = {},
): LineStatus {
  const carried = opts.carried ?? 0;
  const available = planned + carried;
  const left = available - spent;
  const used = available > 0 ? Math.round((spent / available) * 100) : spent > 0 ? 100 : 0;
  let safe: number | null = null;
  if (
    opts.today &&
    opts.period &&
    opts.today >= opts.period.start &&
    opts.today <= opts.period.end
  ) {
    const days = daysBetween(opts.today, opts.period.end) + 1;
    safe = left > 0 ? Math.floor(left / days) : 0;
  }
  const alerts = [...(opts.alerts ?? [80, 100])].sort((a, b) => b - a);
  return {
    planned,
    carried,
    available,
    spent,
    left,
    used_pct: used,
    safe_per_day: safe,
    alert: alerts.find((a) => used >= a) ?? null,
  };
}
/** What a line carries into the next period. */
export function carryOut(mode: Carry, status: Pick<LineStatus, "left">): number {
  if (mode === "none") return 0;
  if (mode === "left") return Math.max(0, status.left);
  return status.left;
}

/** A yearly or quarterly plan split into its months: evenly, or by last year's pattern. */
export function spreadPlan(total: number, months: number, pattern?: number[]): number[] {
  return pattern && pattern.length === months && pattern.some((x) => x > 0)
    ? splitByWeights(total, pattern)
    : splitEvenly(total, months);
}

// ---------- plan ahead ----------

export type Prefill = "recurring" | "last_period" | "avg3" | "avg6" | "last_year" | "last_plan";
/**
 * Pre-fills a plan per line. `history` is spent per period, newest first (index 0 = the last
 * period); `lastYear` the same period a year ago; `recurring` the repeats due in the period.
 */
export function prefill(
  method: Prefill,
  src: { history?: number[]; lastYear?: number; recurring?: number; lastPlan?: number },
): number {
  const h = src.history ?? [];
  const avg = (n: number) => {
    const xs = h.slice(0, n);
    return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0;
  };
  switch (method) {
    case "recurring":
      return src.recurring ?? 0;
    case "last_period":
      return h[0] ?? 0;
    case "avg3":
      return avg(3);
    case "avg6":
      return avg(6);
    case "last_year":
      return src.lastYear ?? 0;
    case "last_plan":
      return src.lastPlan ?? 0;
  }
}
/** Income less every planned line: what's left to assign (zero-based: this should reach 0). */
export const leftToAssign = (income: number, lines: number[]) =>
  income - lines.reduce((a, b) => a + b, 0);

/** Period close: keep the plan, use what was spent, or change it by a percentage. */
export function closeLine(
  choice: "keep" | "actual" | "percent",
  planned: number,
  spent: number,
  pct = 0,
): number {
  if (choice === "actual") return spent;
  if (choice === "percent") return Math.round(planned * (1 + pct / 100));
  return planned;
}

// ---------- schedules ----------

export type Every = "week" | "fortnight" | "month" | "quarter" | "year" | "last_working_day";
export const EVERY: Every[] = ["week", "fortnight", "month", "quarter", "year", "last_working_day"];

/**
 * The next date after `from`. Monthly-type schedules keep their own day (`day`), so the 31st stays
 * the 31st (or the month's last day) instead of drifting to the 28th after February.
 */
export function nextOn(from: string, every: string, day?: number | null): string {
  switch (every) {
    case "week":
      return addDays(from, 7);
    case "fortnight":
      return addDays(from, 14);
    case "quarter":
      return addMonths(from, 3, day ?? undefined);
    case "year":
      return addMonths(from, 12, day ?? undefined);
    case "last_working_day":
      return lastWorkingDay(addMonths(from, 1, 1));
    default:
      return addMonths(from, 1, day ?? undefined);
  }
}
/** Every date of a schedule from `next` up to and including `until`. */
export function occurrences(
  next: string,
  every: string,
  until: string,
  day?: number | null,
  max = 400,
): string[] {
  const out: string[] = [];
  for (let d = next; d <= until && out.length < max; d = nextOn(d, every, day)) out.push(d);
  return out;
}
/** A schedule's cost per month (for subscriptions and the bills pot). */
export function monthlyCost(amount: number, every: string): number {
  const perYear =
    { week: 52, fortnight: 26, month: 12, quarter: 4, year: 1, last_working_day: 12 }[
      every as Every
    ] ?? 12;
  return Math.round((amount * perYear) / 12);
}

// ---------- spotting regular payments ----------

export type Seen = {
  date: string;
  amount_minor: number;
  key: string;
  account_id: string;
  label?: string;
};
export type Detected = {
  key: string;
  account_id: string;
  label: string;
  every: Every;
  amount_minor: number;
  last_date: string;
  next_date: string;
  count: number;
  price_change: { from: number; to: number; date: string } | null;
};

/**
 * Regular payments: by payee (the key), at least 3 times, gaps near a week, fortnight, month,
 * quarter or year, amounts within `tolerance` (10%) of the usual one.
 */
export function detectRecurring(rows: Seen[], tolerance = 0.1): Detected[] {
  const groups = new Map<string, Seen[]>();
  for (const r of rows)
    groups.set(`${r.key}|${r.account_id}`, [...(groups.get(`${r.key}|${r.account_id}`) ?? []), r]);
  const out: Detected[] = [];
  const shapes: [Every, number, number][] = [
    ["week", 6, 8],
    ["fortnight", 12, 16],
    ["month", 26, 35],
    ["quarter", 84, 98],
    ["year", 355, 375],
  ];
  for (const list of groups.values()) {
    if (list.length < 3) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const gaps = list.slice(1).map((r, i) => daysBetween(list[i]!.date, r.date));
    const shape = shapes.find(
      ([, lo, hi]) =>
        gaps.filter((g) => g >= lo && g <= hi).length >= Math.ceil(gaps.length * 0.75),
    );
    if (!shape) continue;
    const amounts = list.map((r) => Math.abs(r.amount_minor));
    const usual = [...amounts].sort((a, b) => a - b)[Math.floor(amounts.length / 2)]!;
    const last = list[list.length - 1]!;
    const lastAmount = Math.abs(last.amount_minor);
    // A price change: the latest amounts all differ from the earlier ones by the same step.
    const prev = amounts[amounts.length - 2]!;
    const priceChange =
      lastAmount !== prev &&
      amounts.slice(0, -1).every((a) => Math.abs(a - prev) <= prev * tolerance)
        ? { from: prev, to: lastAmount, date: last.date }
        : null;
    const near = amounts.filter((a) => Math.abs(a - usual) <= usual * tolerance).length;
    if (near < Math.ceil(amounts.length * 0.75) && !priceChange) continue;
    const day = D(list[0]!.date).getUTCDate();
    out.push({
      key: list[0]!.key,
      account_id: last.account_id,
      label: last.label ?? last.key,
      every: shape[0],
      amount_minor: lastAmount,
      last_date: last.date,
      next_date: nextOn(
        last.date,
        shape[0],
        ["month", "quarter", "year"].includes(shape[0]) ? day : null,
      ),
      count: list.length,
      price_change: priceChange,
    });
  }
  return out.sort((a, b) => b.amount_minor - a.amount_minor);
}

// ---------- forecast ----------

export type Flow = {
  account_id: string;
  date: string;
  amount_minor: number;
  label: string;
  to_account_id?: string | null;
  /** What arrives, when it isn't the same amount (another currency). */
  to_amount_minor?: number;
};
export type ForecastPoint = { date: string; balance: number };
/** Each account's balance day by day for the next `days` days, and the first day it runs low. */
export function forecast(
  balances: Record<string, number>,
  flows: Flow[],
  today: string,
  days: number,
  lows: Record<string, number> = {},
): Record<string, { points: ForecastPoint[]; lowest: ForecastPoint; low_on: string | null }> {
  const out: Record<
    string,
    { points: ForecastPoint[]; lowest: ForecastPoint; low_on: string | null }
  > = {};
  const until = addDays(today, days);
  for (const [acc, start] of Object.entries(balances)) {
    let bal = start;
    const points: ForecastPoint[] = [{ date: today, balance: bal }];
    let lowest = points[0]!;
    let lowOn: string | null = bal < (lows[acc] ?? 0) ? today : null;
    const byDay = new Map<string, number>();
    for (const f of flows) {
      if (f.date <= today || f.date > until) continue;
      if (f.account_id === acc) byDay.set(f.date, (byDay.get(f.date) ?? 0) + f.amount_minor);
      if (f.to_account_id === acc)
        byDay.set(f.date, (byDay.get(f.date) ?? 0) + (f.to_amount_minor ?? -f.amount_minor));
    }
    for (let d = addDays(today, 1); d <= until; d = addDays(d, 1)) {
      bal += byDay.get(d) ?? 0;
      const p = { date: d, balance: bal };
      points.push(p);
      if (bal < lowest.balance) lowest = p;
      if (lowOn === null && bal < (lows[acc] ?? 0)) lowOn = d;
    }
    out[acc] = { points, lowest, low_on: lowOn };
  }
  return out;
}

// ---------- savings goals ----------

/** What to put by each month to reach the target by the date (rounded up to the penny). */
export function goalMonthly(
  target: number,
  saved: number,
  today: string,
  by: string | null,
): { months: number | null; monthly: number | null; done: boolean } {
  const left = target - saved;
  if (left <= 0) return { months: 0, monthly: 0, done: true };
  if (!by) return { months: null, monthly: null, done: false };
  const a = D(today);
  const b = D(by);
  let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() >= a.getUTCDate()) months += 1;
  months = Math.max(1, months);
  return { months, monthly: Math.ceil(left / months), done: false };
}
/** When the goal is reached at a monthly amount. */
export function goalReachedOn(
  target: number,
  saved: number,
  monthly: number,
  today: string,
): string | null {
  if (saved >= target) return today;
  if (monthly <= 0) return null;
  const months = Math.ceil((target - saved) / monthly);
  return months > 1200 ? null : addMonths(today, months); // over 100 years: never, really
}

// ---------- round-ups ----------

/** Currencies without minor units round to the next 10 (JPY 197 → 200); others to the next unit. */
const ZERO_DECIMAL = new Set([
  "JPY",
  "KRW",
  "VND",
  "CLP",
  "ISK",
  "HUF",
  "TWD",
  "UGX",
  "XAF",
  "XOF",
  "IDR",
]);
export function roundUp(spentMinor: number, currency: string): number {
  const step = ZERO_DECIMAL.has(currency.toUpperCase()) ? 10 : 100;
  const abs = Math.abs(spentMinor);
  const r = abs % step;
  return r === 0 ? 0 : step - r;
}

// ---------- bills pot ----------

export type PotBill = { amount_minor: number; every: string; next_date: string; label: string };
/**
 * The monthly amount to set aside for bills that don't come monthly, and a warning a month before
 * a bill the pot won't cover (saving the monthly amount until then).
 */
export function billsPot(
  bills: PotBill[],
  held: number,
  today: string,
): { monthly: number; short: { label: string; date: string; need: number }[] } {
  const monthly = bills.reduce((a, b) => a + monthlyCost(b.amount_minor, b.every), 0);
  const short: { label: string; date: string; need: number }[] = [];
  let pot = held;
  let saved = today;
  for (const b of [...bills].sort((x, y) => x.next_date.localeCompare(y.next_date))) {
    if (b.next_date > addDays(today, 366)) continue;
    // Months of saving between now and the bill.
    const months = Math.max(0, Math.floor(daysBetween(saved, b.next_date) / 30.44));
    pot += months * monthly;
    saved = b.next_date;
    if (pot < b.amount_minor && daysBetween(today, b.next_date) <= 31)
      short.push({ label: b.label, date: b.next_date, need: b.amount_minor - pot });
    pot -= b.amount_minor;
  }
  return { monthly, short };
}

// ---------- no-spend days ----------

/** Days in a range with no everyday spending (bills, fixed costs and transfers don't count). */
export function noSpendDays(
  spendDays: Set<string>,
  from: string,
  to: string,
): { days: string[]; streak: number } {
  const days: string[] = [];
  let streak = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (spendDays.has(d)) streak = 0;
    else {
      days.push(d);
      streak++;
    }
  }
  return { days, streak };
}

// ---------- credit cards ----------

export type CardTerms = {
  limit_minor?: number;
  statement_day: number;
  due_day: number;
  min_pct?: number; // e.g. 3 (%)
  min_floor_minor?: number; // e.g. 2500
};
export type CardTxn = { date: string; amount_minor: number }; // signed: - spend, + payment
/**
 * A card's cycle: the last statement date, its balance, what's unbilled since, the due date and
 * the minimum payment, payments since the statement, and how far through the limit it is.
 */
export function cardCycle(terms: CardTerms, balance: number, txns: CardTxn[], today: string) {
  const t = D(today);
  const thisMonth = iso(
    new Date(
      Date.UTC(
        t.getUTCFullYear(),
        t.getUTCMonth(),
        Math.min(terms.statement_day, lastDay(t.getUTCFullYear(), t.getUTCMonth())),
        12,
      ),
    ),
  );
  const statement = thisMonth <= today ? thisMonth : addMonths(thisMonth, -1, terms.statement_day);
  const s = D(statement);
  let due = iso(
    new Date(
      Date.UTC(
        s.getUTCFullYear(),
        s.getUTCMonth(),
        Math.min(terms.due_day, lastDay(s.getUTCFullYear(), s.getUTCMonth())),
        12,
      ),
    ),
  );
  if (due <= statement) due = addMonths(due, 1, terms.due_day);
  const after = txns.filter((x) => x.date > statement);
  const movedSince = after.reduce((a, x) => a + x.amount_minor, 0);
  const statementBalance = Math.max(0, -(balance - movedSince));
  const spentSince = -after
    .filter((x) => x.amount_minor < 0)
    .reduce((a, x) => a + x.amount_minor, 0);
  const paid = after.filter((x) => x.amount_minor > 0).reduce((a, x) => a + x.amount_minor, 0);
  const minimum = statementBalance
    ? Math.min(
        statementBalance,
        Math.max(
          Math.ceil((statementBalance * (terms.min_pct ?? 3)) / 100),
          terms.min_floor_minor ?? 2500,
        ),
      )
    : 0;
  const owing = Math.max(0, -balance);
  return {
    statement_date: statement,
    statement_minor: statementBalance,
    unbilled_minor: spentSince,
    paid_since_minor: paid,
    due_date: due,
    days_to_due: daysBetween(today, due),
    minimum_minor: minimum,
    cleared: paid >= minimum,
    paid_in_full: paid >= statementBalance,
    used_pct: terms.limit_minor ? Math.round((owing / terms.limit_minor) * 100) : null,
    remind:
      !(paid >= minimum) && statementBalance > 0 && [5, 1, 0].includes(daysBetween(today, due)),
  };
}

// ---------- loans ----------

export type LoanTerms = {
  principal_minor: number;
  rate_pct: number; // yearly
  months: number;
  start_date: string; // first instalment date
  rate_changes?: { from: string; rate_pct: number }[];
  overpay_minor?: number; // extra each month (what-if)
};
export type Instalment = {
  n: number;
  date: string;
  payment: number;
  interest: number;
  principal: number;
  owed: number;
  rate_pct: number;
};

/** The fixed monthly payment for an amount over n months at a yearly rate. */
export function payment(principal: number, ratePct: number, months: number): number {
  const r = ratePct / 100 / 12;
  if (months <= 0) return principal;
  if (r === 0) return Math.ceil(principal / months);
  return Math.round((principal * r) / (1 - Math.pow(1 + r, -months)));
}
/**
 * A repayment schedule. A rate change works the payment out again over the months left; an
 * overpayment shortens the loan. The last payment is whatever clears it.
 */
export function loanSchedule(terms: LoanTerms): Instalment[] {
  const out: Instalment[] = [];
  let owed = terms.principal_minor;
  let rate = terms.rate_pct;
  let pay = payment(owed, rate, terms.months);
  const day = D(terms.start_date).getUTCDate();
  const changes = [...(terms.rate_changes ?? [])].sort((a, b) => a.from.localeCompare(b.from));
  for (let n = 1; owed > 0 && n <= terms.months + 600; n++) {
    const date = addMonths(terms.start_date, n - 1, day);
    const change = changes.filter((c) => c.from <= date).pop();
    if (change && change.rate_pct !== rate) {
      rate = change.rate_pct;
      pay = payment(owed, rate, Math.max(1, terms.months - n + 1));
    }
    const interest = Math.round((owed * rate) / 100 / 12);
    let principal = pay - interest + (terms.overpay_minor ?? 0);
    if (principal >= owed || n === terms.months) principal = owed;
    owed -= principal;
    out.push({ n, date, payment: principal + interest, interest, principal, owed, rate_pct: rate });
  }
  return out;
}
/** Where a loan stands today: owed, interest so far, the next instalment and the end date. */
export function loanStatus(terms: LoanTerms, today: string) {
  const s = loanSchedule(terms);
  const done = s.filter((i) => i.date <= today);
  const next = s.find((i) => i.date > today) ?? null;
  return {
    owed_minor: done.length ? done[done.length - 1]!.owed : terms.principal_minor,
    interest_paid_minor: done.reduce((a, i) => a + i.interest, 0),
    interest_total_minor: s.reduce((a, i) => a + i.interest, 0),
    next,
    end_date: s.length ? s[s.length - 1]!.date : null,
    payments_left: s.length - done.length,
  };
}

// ---------- debt plan ----------

export type Debt = {
  id: string;
  name: string;
  owed_minor: number;
  rate_pct: number;
  min_minor: number;
};
export type DebtOrder = "avalanche" | "snowball" | "custom";
/**
 * Pays every debt's minimum and puts the rest of the monthly amount on the first debt in order:
 * highest rate first ("avalanche", least interest), smallest first ("snowball"), or your own.
 * Returns when each is cleared, the debt-free date and the interest, and the interest saved against
 * paying only the minimums.
 */
export function debtPlan(
  debts: Debt[],
  monthly: number,
  order: DebtOrder,
  today: string,
  custom: string[] = [],
) {
  // Your own order; a debt added since goes after the ones you placed.
  const place = (id: string) => (custom.includes(id) ? custom.indexOf(id) : custom.length);
  const run = (budget: number | null) => {
    const left = new Map(debts.map((d) => [d.id, d.owed_minor]));
    const cleared: Record<string, string | null> = Object.fromEntries(
      debts.map((d) => [d.id, d.owed_minor <= 0 ? today : null]),
    );
    const sorted = [...debts].sort((a, b) =>
      order === "avalanche"
        ? b.rate_pct - a.rate_pct || a.owed_minor - b.owed_minor
        : order === "snowball"
          ? a.owed_minor - b.owed_minor || b.rate_pct - a.rate_pct
          : place(a.id) - place(b.id),
    );
    let interest = 0;
    let month = 0;
    for (; month < 600 && [...left.values()].some((v) => v > 0); month++) {
      const date = addMonths(today, month + 1);
      for (const d of debts) {
        const owed = left.get(d.id)!;
        if (owed <= 0) continue;
        const i = Math.round((owed * d.rate_pct) / 100 / 12);
        interest += i;
        left.set(d.id, owed + i);
      }
      let money = budget ?? Infinity;
      for (const d of debts) {
        const owed = left.get(d.id)!;
        if (owed <= 0) continue;
        const pay = Math.min(owed, d.min_minor, money);
        left.set(d.id, owed - pay);
        money -= pay;
      }
      if (budget !== null)
        for (const d of sorted) {
          const owed = left.get(d.id)!;
          if (owed <= 0 || money <= 0) continue;
          const pay = Math.min(owed, money);
          left.set(d.id, owed - pay);
          money -= pay;
        }
      for (const d of debts)
        if (cleared[d.id] === null && left.get(d.id)! <= 0) cleared[d.id] = date;
      // Minimums that don't cover the interest never finish.
      if (
        budget === null &&
        month > 0 &&
        [...left.values()].every((v, k) => v >= debts[k]!.owed_minor)
      )
        break;
    }
    const free = Object.values(cleared).every(Boolean)
      ? (Object.values(cleared) as string[]).sort().pop()!
      : null;
    return { cleared, free, interest };
  };
  const minTotal = debts.reduce((a, d) => a + d.min_minor, 0);
  if (monthly < minTotal)
    return { ok: false as const, reason: "below_minimums", min_total_minor: minTotal };
  const plan = run(monthly);
  const minimumsOnly = run(null);
  return {
    ok: true as const,
    order: [...debts].map((d) => d.id),
    cleared: plan.cleared,
    debt_free: plan.free,
    interest_minor: plan.interest,
    interest_saved_minor: minimumsOnly.free ? minimumsOnly.interest - plan.interest : null,
  };
}
