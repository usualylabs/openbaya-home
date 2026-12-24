// M15 Money: insights by fixed rules (no AI), and item prices over time. Plain sentences such
// as "Eating out is 40% higher than usual", worked out from the family's own entries. Only
// accounts this adult may see are counted.
import { bad, json } from "../http";
import { todayOf, type MoneyCtx } from "./access";
import { allRates, convert } from "./everyday";
import { readSettings } from "./model";
import * as P from "./plan";

// ---------- insights ----------

export interface Insight {
  /** A steady id, so a screen can hide one the family has seen. */
  key: string;
  kind: "up" | "down" | "pace" | "big" | "nospend" | "new";
  text: string;
  /** Bigger matters more; the list is sorted by it. */
  weight: number;
  category_id?: string;
}

export interface InsightInput {
  today: string;
  /** Spending this month so far, per top-level category. */
  now: Map<string, number>;
  /** Spending in each of the three months before, per category (whole months). */
  before: Map<string, number>[];
  /** Spending this month up to today, and last month up to the same day. */
  toDate: number;
  lastToDate: number;
  /** The biggest single spend this month. */
  biggest: { amount: number; label: string } | null;
  noSpend: { now: number; last: number };
  /** Payees paid this month never paid before. */
  newPayees: { label: string; amount: number }[];
  names: Map<string, string>;
  fmt: (minor: number) => string;
  /** Categories usually paid in one or two goes a month (rent, a mortgage): set against a whole month. */
  lumpy?: Set<string>;
}

/**
 * The rules. A category's month so far is set against its usual (the three months before,
 * scaled to the same share of the month), and only told when the gap is at least 25% and at
 * least 20.00, so small wobbles stay quiet.
 */
export function insights(i: InsightInput): Insight[] {
  const out: Insight[] = [];
  const day = Number(i.today.slice(8, 10));
  const daysIn = Number(P.periodOf(i.today).end.slice(8, 10));
  const share = day / daysIn;
  const cats = new Set([...i.now.keys(), ...i.before.flatMap((m) => [...m.keys()])]);
  for (const c of cats) {
    if (!c) continue;
    const months = i.before.map((m) => m.get(c) ?? 0);
    const seen = months.filter((v) => v > 0).length;
    if (seen < 2) continue; // not enough history to call anything "usual"
    const usual = Math.round(
      (months.reduce((a, b) => a + b, 0) / months.length) * (i.lumpy?.has(c) ? 1 : share),
    );
    const now = i.now.get(c) ?? 0;
    const gap = now - usual;
    if (!usual || Math.abs(gap) < 2000) continue;
    const pct = Math.round((gap / usual) * 100);
    const name = i.names.get(c) ?? "A category";
    if (pct >= 25)
      out.push({
        key: `up:${c}`,
        kind: "up",
        category_id: c,
        text: `${name} is ${pct}% higher than usual so far this month (${i.fmt(now)} against about ${i.fmt(usual)}).`,
        weight: gap,
      });
    else if (pct <= -25 && day >= 10)
      out.push({
        key: `down:${c}`,
        kind: "down",
        category_id: c,
        text: `${name} is ${-pct}% lower than usual so far this month. Nice.`,
        weight: -gap / 2,
      });
  }
  if (i.lastToDate > 0 && day >= 5) {
    const gap = i.toDate - i.lastToDate;
    const pct = Math.round((gap / i.lastToDate) * 100);
    if (Math.abs(pct) >= 15 && Math.abs(gap) >= 5000)
      out.push({
        key: "pace",
        kind: "pace",
        text:
          gap > 0
            ? `Spending is ${pct}% ahead of this point last month (${i.fmt(i.toDate)} against ${i.fmt(i.lastToDate)}).`
            : `Spending is ${-pct}% behind this point last month (${i.fmt(i.toDate)} against ${i.fmt(i.lastToDate)}).`,
        weight: Math.abs(gap),
      });
  }
  if (i.biggest && i.biggest.amount >= 10000)
    out.push({
      key: `big:${i.today.slice(0, 7)}`,
      kind: "big",
      text: `The biggest spend this month: ${i.fmt(i.biggest.amount)} at ${i.biggest.label}.`,
      weight: i.biggest.amount / 4,
    });
  for (const p of i.newPayees.slice(0, 2))
    if (p.amount >= 5000)
      out.push({
        key: `new:${p.label}`,
        kind: "new",
        text: `New this month: ${p.label} (${i.fmt(p.amount)}).`,
        weight: p.amount / 5,
      });
  if (day >= 7 && i.noSpend.now > i.noSpend.last && i.noSpend.now >= 3)
    out.push({
      key: "nospend",
      kind: "nospend",
      text: `${i.noSpend.now} no-spend days so far this month, more than all of last month (${i.noSpend.last}).`,
      weight: 1000,
    });
  return out.sort((a, b) => b.weight - a.weight).slice(0, 6);
}

/** GET money/insights?today= */
export async function getInsights(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const today =
    q.get("today") && /^\d{4}-\d{2}-\d{2}$/.test(q.get("today")!) ? q.get("today")! : todayOf(ctx);
  const month = P.periodOf(today);
  const start3 = P.addMonths(month.start, -3);
  const lastStart = P.addMonths(month.start, -1);
  const lastSameDay = P.addMonths(today, -1, Number(today.slice(8, 10)));
  const settings = await readSettings(ctx);
  const base = String(settings.base_currency);
  const rates = await allRates(ctx);
  const db = ctx.env.DB;
  const visible = "(a.owner_id IS NULL OR a.owner_id = ?2)";
  const [byCat, days, big, payees, names] = await db.batch([
    // Spending per month and top-level category, this month and the three before.
    db
      .prepare(
        `SELECT substr(t.date, 1, 7) AS ym, COALESCE(c.parent_id, c.id, '') AS cat, a.currency AS cur,
                SUM(COALESCE(s.amount_minor, t.amount_minor)) AS amt, COUNT(DISTINCT t.id) AS n
           FROM money_txn t JOIN money_account a ON a.id = t.account_id
           LEFT JOIN money_split s ON s.txn_id = t.id
           LEFT JOIN money_category c ON c.id = COALESCE(s.category_id, t.category_id)
          WHERE t.household_id = ?1 AND ${visible} AND t.type = 'expense' AND t.to_finish = 0
            AND t.date BETWEEN ?3 AND ?4
          GROUP BY 1, 2, 3`,
      )
      .bind(ctx.householdId, ctx.personId, start3, today),
    // Each day's everyday spending (bills, repeats and fixed costs don't break a no-spend day).
    db
      .prepare(
        `SELECT t.date, a.currency AS cur, SUM(t.amount_minor) AS amt,
                MAX(CASE WHEN t.source = 'recurring' OR c.fixed = 1 THEN 0 ELSE 1 END) AS everyday
           FROM money_txn t JOIN money_account a ON a.id = t.account_id
           LEFT JOIN money_category c ON c.id = t.category_id
          WHERE t.household_id = ?1 AND ${visible} AND t.type = 'expense' AND t.to_finish = 0
            AND t.date BETWEEN ?3 AND ?4
          GROUP BY 1, 2`,
      )
      .bind(ctx.householdId, ctx.personId, lastStart, today),
    db
      .prepare(
        `SELECT t.amount_minor AS amt, a.currency AS cur, COALESCE(p.name, c.name, t.note, 'an entry') AS label
           FROM money_txn t JOIN money_account a ON a.id = t.account_id
           LEFT JOIN money_payee p ON p.id = t.payee_id LEFT JOIN money_category c ON c.id = t.category_id
          WHERE t.household_id = ?1 AND ${visible} AND t.type = 'expense' AND t.to_finish = 0
            AND t.date BETWEEN ?3 AND ?4 AND t.source <> 'recurring' AND COALESCE(c.fixed, 0) = 0
          ORDER BY t.amount_minor DESC LIMIT 5`,
      )
      .bind(ctx.householdId, ctx.personId, month.start, today),
    // Payees paid this month that weren't paid before it.
    db
      .prepare(
        `SELECT p.name AS label, a.currency AS cur, SUM(t.amount_minor) AS amt
           FROM money_txn t JOIN money_account a ON a.id = t.account_id JOIN money_payee p ON p.id = t.payee_id
          WHERE t.household_id = ?1 AND ${visible} AND t.type = 'expense' AND t.to_finish = 0
            AND t.date BETWEEN ?3 AND ?4
            AND NOT EXISTS (SELECT 1 FROM money_txn o JOIN money_account oa ON oa.id = o.account_id
                             WHERE o.household_id = ?1 AND o.payee_id = t.payee_id AND o.date < ?3
                               AND (oa.owner_id IS NULL OR oa.owner_id = ?2))
          GROUP BY p.id, a.currency ORDER BY amt DESC LIMIT 5`,
      )
      .bind(ctx.householdId, ctx.personId, month.start, today),
    db.prepare("SELECT id, name FROM money_category WHERE household_id = ?").bind(ctx.householdId),
  ]);
  const toBase = (amt: number, cur: string, on: string) => convert(amt, cur, base, rates, on) ?? 0;
  const ym = (s: string) => s.slice(0, 7);
  const now = new Map<string, number>();
  const before = [0, 1, 2].map(() => new Map<string, number>());
  const prevMonths = [1, 2, 3].map((n) => ym(P.addMonths(month.start, -n)));
  const goes = new Map<string, number[]>();
  for (const r of byCat!.results as {
    ym: string;
    cat: string;
    cur: string;
    amt: number;
    n: number;
  }[]) {
    const v = toBase(r.amt, r.cur, today);
    if (r.ym !== ym(today)) goes.set(r.cat, [...(goes.get(r.cat) ?? []), r.n]);
    if (r.ym === ym(today)) now.set(r.cat, (now.get(r.cat) ?? 0) + v);
    const i = prevMonths.indexOf(r.ym);
    if (i >= 0) before[i]!.set(r.cat, (before[i]!.get(r.cat) ?? 0) + v);
  }
  let toDate = 0;
  let lastToDate = 0;
  const spendNow = new Set<string>();
  const spendLast = new Set<string>();
  for (const r of days!.results as { date: string; cur: string; amt: number; everyday: number }[]) {
    const v = toBase(r.amt, r.cur, today);
    if (r.date >= month.start) toDate += v;
    else if (r.date <= lastSameDay) lastToDate += v;
    if (r.everyday) (r.date >= month.start ? spendNow : spendLast).add(r.date);
  }
  const ns = (set: Set<string>, from: string, to: string) =>
    P.noSpendDays(set, from, to).days.length;
  const lastEnd = P.addDays(month.start, -1);
  const bigRows = (big!.results as { amt: number; cur: string; label: string }[])
    .map((r) => ({ amount: toBase(r.amt, r.cur, today), label: r.label }))
    .sort((a, b) => b.amount - a.amount);
  const list = insights({
    today,
    now,
    before,
    toDate,
    lastToDate,
    biggest: bigRows[0] ?? null,
    noSpend: { now: ns(spendNow, month.start, today), last: ns(spendLast, lastStart, lastEnd) },
    newPayees: (payees!.results as { label: string; cur: string; amt: number }[]).map((p) => ({
      label: p.label,
      amount: toBase(p.amt, p.cur, today),
    })),
    lumpy: new Set(
      [...goes]
        .filter(([, ns]) => ns.length >= 2 && ns.reduce((a, b) => a + b, 0) / ns.length <= 2)
        .map(([c]) => c),
    ),
    names: new Map((names!.results as { id: string; name: string }[]).map((c) => [c.id, c.name])),
    fmt: (m) => fmtMoney(m, base),
  });
  return json({ insights: list, currency: base });
}

/** £1,234.50 style, for sentences. Zero-decimal currencies have no pence. */
export function fmtMoney(minor: number, currency: string): string {
  const zero = ["JPY", "KRW", "VND", "CLP", "ISK", "HUF", "TWD", "UGX"].includes(currency);
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
      minimumFractionDigits: zero ? 0 : 2,
      maximumFractionDigits: zero ? 0 : 2,
    }).format(zero ? minor : minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

// ---------- item prices over time ----------

/**
 * A size in an item's name, as litres, kilograms or a count: "2L", "6x330ML", "500g", "1.5kg",
 * "4 x 125g", "12 pack". Returns the total in the base unit, or null.
 */
export function sizeOf(name: string): { qty: number; unit: "l" | "kg" | "each" } | null {
  const s = name.toLowerCase().replace(/,/g, ".");
  const m = s.match(
    /(?:(\d+)\s*[x×*]\s*)?(\d+(?:\.\d+)?)\s*(ml|cl|ltr|litres?|liters?|l|kg|kilos?|g|grams?)\b/,
  );
  if (m) {
    const n = m[1] ? Number(m[1]) : 1;
    const v = Number(m[2]);
    const u = m[3]!;
    if (!(v > 0) || !(n > 0) || n > 200) return null;
    if (u === "ml") return { qty: (n * v) / 1000, unit: "l" };
    if (u === "cl") return { qty: (n * v) / 100, unit: "l" };
    if (/^(l|ltr|litres?|liters?)$/.test(u)) return { qty: n * v, unit: "l" };
    if (/^(kg|kilos?)$/.test(u)) return { qty: n * v, unit: "kg" };
    return { qty: (n * v) / 1000, unit: "kg" };
  }
  const pack =
    s.match(/\b(\d+)\s*(?:pack|pk|pcs|pieces|x)\b/) ?? s.match(/\b(?:pack of|x)\s*(\d+)\b/);
  if (pack) {
    const n = Number(pack[1]);
    if (n > 1 && n <= 200) return { qty: n, unit: "each" };
  }
  return null;
}

/** The price per litre, kilogram or item, in minor units; null when the name gives no size. */
export function unitPrice(name: string, priceMinor: number) {
  const size = sizeOf(name);
  if (!size || priceMinor <= 0) return null;
  return { per: size.unit, minor: Math.round(priceMinor / size.qty) };
}

/** An item's name made comparable: lower case, sizes and extra spaces kept, punctuation dropped. */
export function itemKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.\s×x]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** GET money/items?q=&days= : items bought, with lowest, highest, average, latest and the cheapest shop. */
export async function getItems(request: Request, ctx: MoneyCtx): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const text = (q.get("q") ?? "").trim().toLowerCase();
  if (text.length > 80) bad("bad_q");
  const days = Math.min(Math.max(Number(q.get("days") ?? 365) || 365, 30), 3650);
  const today = todayOf(ctx);
  const from = P.addDays(today, -days);
  const recent = P.addDays(today, -90);
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.date, t.items, a.currency AS cur, COALESCE(p.name, '') AS shop
       FROM money_txn t JOIN money_account a ON a.id = t.account_id
       LEFT JOIN money_payee p ON p.id = t.payee_id
      WHERE t.household_id = ? AND (a.owner_id IS NULL OR a.owner_id = ?) AND t.items IS NOT NULL
        AND t.date >= ? ORDER BY t.date DESC LIMIT 2000`,
  )
    .bind(ctx.householdId, ctx.personId, from)
    .all<{ date: string; items: string; cur: string; shop: string }>();
  type Seen = {
    date: string;
    price: number;
    shop: string;
    cur: string;
    unit: ReturnType<typeof unitPrice>;
  };
  const by = new Map<string, { name: string; seen: Seen[] }>();
  for (const r of results) {
    let items: { name: string; price_minor: number }[] = [];
    try {
      items = JSON.parse(r.items);
    } catch {
      continue;
    }
    for (const it of items) {
      if (!it?.name || !(it.price_minor > 0)) continue;
      const key = itemKey(it.name);
      if (text && !key.includes(text)) continue;
      if (!by.has(key)) by.set(key, { name: it.name, seen: [] });
      by.get(key)!.seen.push({
        date: r.date,
        price: it.price_minor,
        shop: r.shop,
        cur: r.cur,
        unit: unitPrice(it.name, it.price_minor),
      });
    }
  }
  const items = [...by.entries()].map(([key, { name, seen }]) => {
    const prices = seen.map((s) => s.price);
    const latest = seen[0]!;
    // The cheapest shop in the last 90 days, by unit price when sizes are known.
    const cheap = seen
      .filter((s) => s.date >= recent && s.shop)
      .sort((a, b) => (a.unit && b.unit ? a.unit.minor - b.unit.minor : a.price - b.price))[0];
    return {
      key,
      name,
      count: seen.length,
      currency: latest.cur,
      lowest: Math.min(...prices),
      highest: Math.max(...prices),
      average: Math.round(prices.reduce((a, b) => a + b, 0) / prices.length),
      latest: { date: latest.date, price: latest.price, shop: latest.shop },
      unit: latest.unit,
      cheapest_shop: cheap
        ? { shop: cheap.shop, price: cheap.price, date: cheap.date, unit: cheap.unit }
        : null,
      history: seen.slice(0, 50).map((s) => ({ date: s.date, price: s.price, shop: s.shop })),
    };
  });
  items.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return json({ items: items.slice(0, 300), more: items.length > 300 });
}
