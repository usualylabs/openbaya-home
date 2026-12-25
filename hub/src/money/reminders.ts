// M16 Money: reminders by notification, chosen by each adult. They go only to that adult's own
// Money phones (never the Echos, the TV or anyone else), and by default say nothing on the lock
// screen beyond "Money: 3 things to look at" — names and amounts only when the adult asks.
import type { Env } from "../env";
import { bad, json, nowIso, readJson } from "../http";
import { deliver, type Notice, type Row } from "../notify";
import { localDate } from "../time";
import type { MoneyCtx } from "./access";
import { allRates, convert } from "./everyday";
import { listIous } from "./family";
import { getPulse } from "./home";
import * as P from "./plan";
import { planSummary } from "./planning";
import { listReturns } from "./shop";

export const KINDS = [
  "bills",
  "budget",
  "pot",
  "cards",
  "goals",
  "returns",
  "owed",
  "claims",
  "daily",
  "weekly",
] as const;
export type Kind = (typeof KINDS)[number];

export interface Prefs {
  on: Record<Kind, boolean>;
  /** Local hour for the day's reminders (the daily nudge comes at 20:00, the weekly summary on Sunday). */
  hour: number;
  /** Names and amounts on the lock screen. */
  details: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  on: {
    bills: true,
    budget: true,
    pot: true,
    cards: true,
    goals: false,
    returns: true,
    owed: true,
    claims: true,
    daily: false,
    weekly: false,
  },
  hour: 9,
  details: false,
};

export function readPrefs(raw: string | null | undefined): Prefs {
  let v: Partial<Prefs> = {};
  try {
    v = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
  } catch {
    v = {};
  }
  const on = { ...DEFAULT_PREFS.on };
  for (const k of KINDS) if (typeof v.on?.[k] === "boolean") on[k] = v.on[k];
  return {
    on,
    hour: Number.isInteger(v.hour) && v.hour! >= 5 && v.hour! <= 22 ? v.hour! : DEFAULT_PREFS.hour,
    details: v.details === true,
  };
}

/** One thing to remind about: key makes it go once; short is lock-screen safe, long has detail. */
export interface Item {
  kind: Kind;
  key: string;
  short: string;
  long: string;
}

const NOUNS: Record<Kind, [string, string]> = {
  bills: ["a bill", "bills"],
  budget: ["a budget alert", "budget alerts"],
  pot: ["the bills pot", "the bills pot"],
  cards: ["a card payment", "card payments"],
  goals: ["a goal", "goals"],
  returns: ["a return", "returns"],
  owed: ["money owed", "money owed"],
  claims: ["a work claim", "work claims"],
  daily: ["today's entries", "today's entries"],
  weekly: ["the week's summary", "the week's summary"],
};

/** The notification for a set of items: generic unless the adult turned details on. */
export function noticeFor(items: Item[], details: boolean): Notice {
  const n = items.length;
  if (details)
    return {
      title: n === 1 ? "Money" : `Money: ${n} things`,
      body: items.map((i) => i.long).join("\n"),
      url: "/#money",
      tag: "money-reminders",
    };
  const kinds: Kind[] = [];
  for (const i of items) if (!kinds.includes(i.kind)) kinds.push(i.kind);
  const words = kinds.map((k) => NOUNS[k][items.filter((i) => i.kind === k).length > 1 ? 1 : 0]);
  const list = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0];
  return {
    title: "Money",
    body: `${n === 1 ? "1 thing" : `${n} things`} to look at: ${list}`,
    url: "/#money",
    tag: "money-reminders",
  };
}

/** The local hour and weekday in a time zone. */
export function localClock(now: Date, tz: string): { hour: number; weekday: number; date: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  return {
    hour,
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd),
    date: localDate(now, tz),
  };
}

const sub = (path: string, today: string) =>
  new Request(
    `https://hub.local/api/v0/money/${path}${path.includes("?") ? "&" : "?"}today=${today}`,
  );
const body = async <T>(r: Promise<Response>) => (await (await r).json()) as T;

/** Everything due a reminder today for one adult (before taking out what was already sent). */
export async function collect(
  ctx: MoneyCtx,
  today: string,
  prefs: Prefs,
  at: { hour: number; weekday: number },
) {
  const items: Item[] = [];
  const on = prefs.on;
  const money = (m: number, cur: string) =>
    new Intl.NumberFormat("en-GB", { style: "currency", currency: cur }).format(m / 100);
  const db = ctx.env.DB;
  const morning = at.hour === prefs.hour;
  if (morning) {
    const base =
      (
        await db
          .prepare("SELECT base_currency FROM money_settings WHERE household_id = ?")
          .bind(ctx.householdId)
          .first<{ base_currency: string }>()
      )?.base_currency ?? "GBP";
    if (on.bills) {
      // Repeats due today or tomorrow, on accounts this adult can see.
      const { results } = await db
        .prepare(
          `SELECT r.id, r.next_date, r.template, COALESCE(r.name, p.name) AS name
             FROM money_recurring r
             LEFT JOIN money_payee p ON p.id = r.template->>'payee_id' AND p.household_id = r.household_id
            WHERE r.household_id = ? AND r.active = 1 AND r.next_date BETWEEN ? AND ?`,
        )
        .bind(ctx.householdId, today, P.addDays(today, 1))
        .all<{ id: string; next_date: string; template: string; name: string | null }>();
      const accounts = new Map(
        (
          await db
            .prepare("SELECT id, currency, owner_id FROM money_account WHERE household_id = ?")
            .bind(ctx.householdId)
            .all<{ id: string; currency: string; owner_id: string | null }>()
        ).results.map((a) => [a.id, a]),
      );
      for (const r of results) {
        const t = JSON.parse(r.template) as {
          account_id?: string;
          amount_minor?: number;
          note?: string;
          type?: string;
        };
        const acc = accounts.get(String(t.account_id));
        if (!acc || (acc.owner_id && acc.owner_id !== ctx.personId) || t.type === "income")
          continue;
        const when = r.next_date === today ? "today" : "tomorrow";
        items.push({
          kind: "bills",
          key: `bill:${r.id}:${r.next_date}`,
          short: "a bill",
          long: `${t.note || r.name || "A bill"} ${money(Number(t.amount_minor ?? 0), acc.currency)} is due ${when}`,
        });
      }
    }
    const s = await body<{
      budget: { period: { start: string }; alerts: number; overall: { used_pct: number } };
      goals: { id: string; name: string; monthly_minor: number }[];
      pot: { short: { label: string; date: string; need: number }[]; transfer_late: boolean };
      cards: {
        id: string;
        name: string;
        currency: string;
        minimum_minor: number;
        due_date: string;
        days_to_due: number;
      }[];
    }>(planSummary(sub("plan/summary", today), ctx));
    if (on.budget && s.budget.alerts)
      items.push({
        kind: "budget",
        key: `budget:${s.budget.period.start}:${s.budget.alerts}`,
        short: "a budget alert",
        long: `${s.budget.alerts} budget line${s.budget.alerts === 1 ? " is" : "s are"} near or over`,
      });
    if (on.pot) {
      for (const x of s.pot.short)
        items.push({
          kind: "pot",
          key: `pot:${x.label}:${x.date}`,
          short: "the bills pot",
          long: `The bills pot is ${money(x.need, base)} short for ${x.label}`,
        });
      if (s.pot.transfer_late)
        items.push({
          kind: "pot",
          key: `pot-transfer:${today.slice(0, 7)}`,
          short: "the bills pot",
          long: "This month's bills pot transfer is due",
        });
    }
    if (on.cards)
      for (const c of s.cards)
        items.push({
          kind: "cards",
          // Five days before, the day before and on the day: each goes once.
          key: `card:${c.id}:${c.due_date}:${c.days_to_due}`,
          short: "a card payment",
          long: `${c.name}: ${money(c.minimum_minor, c.currency)} minimum due ${c.due_date}`,
        });
    if (on.goals && today.slice(8) === "01")
      for (const g of s.goals.filter((g) => g.monthly_minor > 0))
        items.push({
          kind: "goals",
          key: `goal:${g.id}:${today.slice(0, 7)}`,
          short: "a goal",
          long: `Put ${money(g.monthly_minor, base)} towards ${g.name} this month`,
        });
    if (on.returns) {
      const r = await body<{
        items: {
          id: string;
          soon: boolean;
          note: string | null;
          payee: string | null;
          return_by: string;
          return_days: number;
        }[];
      }>(listReturns(sub("returns", today), ctx));
      for (const x of r.items.filter((x) => x.soon))
        items.push({
          kind: "returns",
          key: `return:${x.id}`,
          short: "a return",
          long: `Return ${x.note || x.payee || "a purchase"} by ${x.return_by}`,
        });
    }
    if (on.owed || on.claims) {
      const o = await body<{
        ious: {
          id: string;
          kind: string;
          who: string;
          left_minor: number;
          currency: string;
          nudge: boolean;
        }[];
      }>(listIous(sub("ious", today), ctx));
      // Once a week while it's still open.
      const week = P.addDays(today, -at.weekday);
      for (const x of o.ious.filter((x) => x.nudge)) {
        const claim = x.kind === "claim";
        if (claim ? !on.claims : !on.owed) continue;
        const amt = money(x.left_minor, x.currency);
        items.push({
          kind: claim ? "claims" : "owed",
          key: `iou:${x.id}:${week}`,
          short: claim ? "a work claim" : "money owed",
          long: claim
            ? `Claim ${amt} from ${x.who}`
            : x.kind === "borrowed"
              ? `You owe ${x.who} ${amt}`
              : `${x.who} owes you ${amt}`,
        });
      }
    }
  }
  if (on.daily && at.hour === 20) {
    const added = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM money_txn t JOIN money_account a ON a.id = t.account_id
          WHERE t.household_id = ? AND (a.owner_id IS NULL OR a.owner_id = ?) AND (t.date = ? OR substr(t.created_at, 1, 10) = ?)`,
      )
      .bind(ctx.householdId, ctx.personId, today, today)
      .first<{ n: number }>();
    if (!added?.n)
      items.push({
        kind: "daily",
        key: `daily:${today}`,
        short: "today's entries",
        long: "Nothing added to Money today. Anything to add?",
      });
  }
  if (on.weekly && at.weekday === 0 && at.hour === 18) {
    // The seven days to today, in the family's main currency, beside how the budget stands.
    const { results } = await db
      .prepare(
        `SELECT a.currency AS cur, SUM(t.amount_minor) AS amt
           FROM money_txn t JOIN money_account a ON a.id = t.account_id
          WHERE t.household_id = ? AND (a.owner_id IS NULL OR a.owner_id = ?)
            AND t.type = 'expense' AND t.to_finish = 0 AND t.date BETWEEN ? AND ?
          GROUP BY a.currency`,
      )
      .bind(ctx.householdId, ctx.personId, P.addDays(today, -6), today)
      .all<{ cur: string; amt: number }>();
    const rates = await allRates(ctx);
    const p = await body<{
      currency: string;
      plan: { left_minor: number } | null;
    }>(getPulse(sub("pulse", today), ctx));
    const week = results.reduce(
      (a, r) => a + (convert(r.amt, r.cur, p.currency, rates, today) ?? 0),
      0,
    );
    items.push({
      kind: "weekly",
      key: `weekly:${today}`,
      short: "the week's summary",
      long: `This week: ${money(week, p.currency)} spent${p.plan ? `, ${money(Math.abs(p.plan.left_minor), p.currency)} ${p.plan.left_minor < 0 ? "over the budget" : "left in the budget"}` : ""}`,
    });
  }
  return items;
}

/** The adult's Money phones with notifications on. */
async function moneyPhones(env: Env, householdId: string, personId: string): Promise<Row[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscription s JOIN device d ON d.id = s.device_id
      WHERE d.household_id = ? AND d.person_id = ? AND d.adult_ok = 1 AND d.kind = 'phone'`,
  )
    .bind(householdId, personId)
    .all<Row>();
  return results;
}

/** Works out and sends one adult's reminders; returns what went (for tests). */
export async function remindPerson(
  env: Env,
  householdId: string,
  personId: string,
  tz: string,
  now: Date,
  send: (rows: Row[], n: Notice) => Promise<unknown> = (rows, n) => deliver(env, rows, n),
): Promise<Item[]> {
  const pref = await env.DB.prepare(
    "SELECT settings FROM money_reminder_pref WHERE household_id = ? AND person_id = ?",
  )
    .bind(householdId, personId)
    .first<{ settings: string }>();
  const prefs = readPrefs(pref?.settings);
  const at = localClock(now, tz);
  if (at.hour !== prefs.hour && at.hour !== 20 && !(at.weekday === 0 && at.hour === 18)) return [];
  const ctx = { env, householdId, personId, deviceId: "reminders", tz } as MoneyCtx;
  const all = await collect(ctx, at.date, prefs, at);
  if (!all.length) return [];
  const { results: sent } = await env.DB.prepare(
    "SELECT key FROM money_reminder_sent WHERE household_id = ? AND person_id = ? AND key IN (SELECT value FROM json_each(?))",
  )
    .bind(householdId, personId, JSON.stringify(all.map((i) => i.key)))
    .all<{ key: string }>();
  const done = new Set(sent.map((r) => r.key));
  const fresh = all.filter((i) => !done.has(i.key));
  if (!fresh.length) return [];
  const rows = await moneyPhones(env, householdId, personId);
  if (!rows.length) return [];
  await send(rows, noticeFor(fresh, prefs.details));
  await env.DB.batch(
    fresh.map((i) =>
      env.DB.prepare(
        "INSERT OR IGNORE INTO money_reminder_sent (household_id, person_id, key, sent_on) VALUES (?, ?, ?, ?)",
      ).bind(householdId, personId, i.key, at.date),
    ),
  );
  return fresh;
}

/** From the 15-minute job: every adult with a Money phone, in households that use Money. */
export async function runMoneyReminders(env: Env, now = new Date()): Promise<void> {
  // Only in the first quarter of each hour, so each hour's reminders are looked at once.
  if (now.getUTCMinutes() >= 15) return;
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT d.household_id, d.person_id, h.timezone
       FROM device d JOIN household h ON h.id = d.household_id
       JOIN money_settings m ON m.household_id = d.household_id
      WHERE d.adult_ok = 1 AND d.kind = 'phone' AND d.person_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM push_subscription s WHERE s.device_id = d.id)`,
  ).all<{ household_id: string; person_id: string; timezone: string }>();
  for (const r of results) {
    try {
      await remindPerson(env, r.household_id, r.person_id, r.timezone, now);
    } catch (err) {
      console.error("money reminders failed", err instanceof Error ? err.message : err);
    }
  }
  // Keep the "sent" list short: a key only matters for a few weeks.
  await env.DB.prepare("DELETE FROM money_reminder_sent WHERE sent_on < ?")
    .bind(P.addDays(P.iso(now), -60))
    .run();
}

/** GET money/reminders */
export async function getReminders(ctx: MoneyCtx): Promise<Response> {
  const r = await ctx.env.DB.prepare(
    "SELECT settings FROM money_reminder_pref WHERE household_id = ? AND person_id = ?",
  )
    .bind(ctx.householdId, ctx.personId)
    .first<{ settings: string }>();
  const phones = await moneyPhones(ctx.env, ctx.householdId, ctx.personId);
  return json({ ...readPrefs(r?.settings), phones: phones.length });
}

/** PUT money/reminders {on, hour, details} */
export async function putReminders(request: Request, ctx: MoneyCtx): Promise<Response> {
  const b = await readJson(request);
  if (b.on !== undefined && (typeof b.on !== "object" || b.on === null)) bad("bad_on");
  if (
    b.hour !== undefined &&
    (!Number.isInteger(b.hour) || Number(b.hour) < 5 || Number(b.hour) > 22)
  )
    bad("bad_hour");
  const prefs = readPrefs(JSON.stringify(b));
  await ctx.env.DB.prepare(
    `INSERT INTO money_reminder_pref (household_id, person_id, settings, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (household_id, person_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
  )
    .bind(ctx.householdId, ctx.personId, JSON.stringify(prefs), nowIso())
    .run();
  return json(prefs);
}
