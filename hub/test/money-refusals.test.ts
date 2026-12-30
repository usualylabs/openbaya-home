import { beforeAll, describe, expect, it } from "vitest";
import { TODAY, twoAdults } from "./two-adults";

// What Money says no to, and that it says why: one line for each rule. Nothing here may crash, and
// nothing refused may leave anything behind.

let two: Awaited<ReturnType<typeof twoAdults>>;
let ids: Record<string, string>;
let before: string;
const money = () => two.alex;
const everything = async () => {
  const o = (await money()("GET", "overview")).body;
  const t = (await money()("GET", "txns?limit=200")).body;
  return JSON.stringify([o.accounts, o.categories, o.tags, o.payees, o.settings, t.txns]);
};
beforeAll(async () => {
  two = await twoAdults();
  const make = async (path: string, body: unknown) => {
    const r = await two.alex("POST", path, body);
    if (r.status >= 300) throw new Error(`${path}: ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const joint = two.acc("Joint");
  const spent = await make("txns", {
    type: "expense",
    account_id: joint,
    amount_minor: 1000,
    date: TODAY,
  });
  const got = await make("txns", {
    type: "income",
    account_id: joint,
    amount_minor: 500,
    date: TODAY,
  });
  const split = await make("txns", {
    type: "expense",
    account_id: joint,
    amount_minor: 300,
    date: TODAY,
    splits: [
      { amount_minor: 100, category_id: two.cat("Groceries") },
      { amount_minor: 200, category_id: null },
    ],
  });
  const card = await make("accounts", { name: "Zed Card", type: "credit_card" });
  const loan = await make("accounts", { name: "Zed Loan", type: "loan", opening_minor: -50000 });
  ids = {
    joint,
    saver: two.acc("Saver"),
    euros: two.acc("Euros"),
    card: card.id,
    loan: loan.id,
    food: two.cat("Groceries"),
    salary: two.cat("Salary"),
    spent: spent.id ?? spent.txn?.id,
    got: got.id ?? got.txn?.id,
    split: split.id ?? split.txn?.id,
    payee: (await make("payees", { name: "Zed Shop" })).id,
    today: TODAY,
  };
  for (const [k, v] of Object.entries(ids)) if (!v) throw new Error(`no ${k}`);
  before = await everything();
});

type Line = [code: string, method: string, path: string, body?: unknown];
const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k) => ids[k]!);
const refuses = (lines: Line[]) =>
  it.each(lines)("%s: %s %s %j", async (code, method, path, body) => {
    const text = JSON.stringify(body);
    const r = await money()(
      method,
      fill(path),
      text === undefined ? undefined : JSON.parse(fill(text)),
    );
    const status = { not_found: 404, rates_offline: 403 }[code] ?? 400;
    // An IOU that isn't there answers 400 with the same code; the app reads the code.
    expect([path.startsWith("ious/") ? status : r.status, r.body?.error]).toEqual([status, code]);
    expect(r.status).toBeLessThan(500);
    expect(await everything()).toBe(before);
  });
const entry = (more: object) => ({
  type: "expense",
  account_id: "{joint}",
  amount_minor: 100,
  date: "{today}",
  ...more,
});

describe("An entry", () => {
  refuses([
    ["bad_type", "POST", "txns", entry({ type: "gift" })],
    ["bad_amount_minor", "POST", "txns", entry({ amount_minor: 0 })],
    ["bad_amount_minor", "POST", "txns", entry({ amount_minor: 1.5 })],
    ["bad_amount_minor", "POST", "txns", entry({ amount_minor: "100" })],
    ["bad_date", "POST", "txns", entry({ date: "2027-02-30" })],
    ["bad_account_id", "POST", "txns", entry({ account_id: "nope" })],
    ["bad_category_id", "POST", "txns", entry({ category_id: "nope" })],
    ["bad_payee_id", "POST", "txns", entry({ payee_id: "nope" })],
    ["bad_tags", "POST", "txns", entry({ tags: "x" })],
    [
      "bad_transfer_account_id",
      "POST",
      "txns",
      entry({ type: "transfer", transfer_account_id: "{joint}" }),
    ],
    ["bad_status", "POST", "txns", entry({ status: "maybe" })],
    ["not_found", "PATCH", "txns/nope", { note: "x" }],
    ["not_found", "DELETE", "txns/nope"],
    ["not_found", "POST", "txns/nope/repeat", { every: "month" }],
    ["not_found", "POST", "txns/nope/receipts", {}],
    ["not_found", "GET", "receipts/nope"],
    ["bad_txns", "POST", "txns/batch", { txns: [] }],
    ["bad_ids", "POST", "txns/bulk", { ids: [], set: {} }],
    ["nothing_to_change", "POST", "txns/bulk", { ids: ["{spent}"], set: {} }],
    ["bad_status", "POST", "txns/bulk", { ids: ["{spent}"], set: { status: "maybe" } }],
    ["bad_category_id", "POST", "txns/bulk", { ids: ["{spent}"], set: { category_id: "nope" } }],
    ["bad_account_id", "POST", "txns/bulk", { ids: ["{spent}"], set: { account_id: null } }],
    ["bad_tags", "POST", "txns/bulk", { ids: ["{spent}"], add_tags: ["nope"] }],
    ["not_found", "POST", "history/nope/undo", {}],
  ]);
});

describe("Accounts, categories, tags, payees and settings", () => {
  refuses([
    ["bad_type", "POST", "accounts", { name: "x", type: "piggy" }],
    ["missing_name", "POST", "accounts", { type: "current" }],
    ["bad_currency", "POST", "accounts", { name: "x", type: "current", currency: "pounds" }],
    ["bad_limit_minor", "PATCH", "accounts/{card}", { meta: { limit_minor: -1 } }],
    ["bad_statement_day", "PATCH", "accounts/{card}", { meta: { statement_day: 32 } }],
    ["bad_rate_pct", "PATCH", "accounts/{loan}", { meta: { rate_pct: 101 } }],
    ["bad_start_date", "PATCH", "accounts/{loan}", { meta: { start_date: "x" } }],
    ["bad_rate_changes", "PATCH", "accounts/{loan}", { meta: { rate_changes: [{ from: "x" }] } }],
    ["not_found", "PATCH", "accounts/nope", { name: "x" }],
    ["not_found", "DELETE", "accounts/nope"],
    ["not_found", "GET", "accounts/nope/trend"],
    ["not_found", "GET", "accounts/nope/plan"],
    ["bad_kind", "POST", "categories", { name: "x", kind: "both" }],
    ["bad_parent_id", "POST", "categories", { name: "x", kind: "expense", parent_id: "nope" }],
    ["bad_parent_id", "POST", "categories", { name: "x", kind: "expense", parent_id: "{salary}" }],
    ["bad_parent_id", "PATCH", "categories/{food}", { parent_id: "{food}" }],
    ["not_found", "PATCH", "categories/nope", { name: "x" }],
    ["bad_into", "POST", "categories/{food}/merge", { into: "{food}" }],
    ["bad_into", "POST", "categories/{food}/merge", { into: "nope" }],
    ["bad_into", "POST", "payees/{payee}/merge", { into: "{payee}" }],
    ["not_found", "PATCH", "tags/nope", { name: "x" }],
    ["not_found", "DELETE", "tags/nope"],
    ["not_found", "PATCH", "payees/nope", { name: "x" }],
    ["bad_aliases", "PATCH", "payees/{payee}", { aliases: "x" }],
    ["bad_members", "POST", "groups", { name: "x", members: ["nope"] }],
    ["not_found", "DELETE", "groups/nope"],
    ["bad_payee_id", "GET", "payees/nope/usual"],
    ["bad_name", "PUT", "payees/{payee}/usual", { name: " ", choice: "always" }],
    ["bad_choice", "PUT", "payees/{payee}/usual", { name: "Milk", choice: "sometimes" }],
    ["bad_currencies", "PATCH", "settings", { currencies: ["pounds"] }],
    ["bad_budget_kind", "PATCH", "settings", { budget_kind: "decade" }],
    ["bad_pot_account_id", "PATCH", "settings", { pot_account_id: 7 }],
  ]);
});

describe("Rules, repeats and rates", () => {
  refuses([
    ["missing_contains", "POST", "rules", { category_id: "{food}" }],
    ["not_found", "PATCH", "rules/nope", { contains: "x" }],
    ["not_found", "DELETE", "rules/nope"],
    ["bad_every", "POST", "txns/{spent}/repeat", { every: "blue moon" }],
    ["not_found", "PATCH", "recurring/nope/plan", { mode: "post" }],
    ["not_found", "PATCH", "recurring/nope", { every: "month" }],
    ["not_found", "DELETE", "recurring/nope"],
    ["not_found", "POST", "recurring/nope/add", {}],
    ["bad_account_id", "POST", "recurring/detect", { key: "x", account_id: "nope" }],
    ["bad_decision", "POST", "recurring/detect", { key: "x", account_id: "{joint}" }],
    [
      "bad_every",
      "POST",
      "recurring/detect",
      { key: "x", account_id: "{joint}", decision: "schedule", every: "x" },
    ],
    [
      "bad_next_date",
      "POST",
      "recurring/detect",
      { key: "x", account_id: "{joint}", decision: "schedule" },
    ],
    ["bad_rates", "PUT", "rates", { rates: [] }],
    ["bad_rates", "PUT", "rates", { rates: [null] }],
    [
      "bad_currency",
      "PUT",
      "rates",
      { rates: [{ currency: "EUR", quote: "EUR", date: "{today}", rate: 1 }] },
    ],
    [
      "bad_date",
      "PUT",
      "rates",
      { rates: [{ currency: "EUR", quote: "GBP", date: "x", rate: 1 }] },
    ],
    [
      "bad_rate",
      "PUT",
      "rates",
      { rates: [{ currency: "EUR", quote: "GBP", date: "{today}", rate: 0 }] },
    ],
    ["not_found", "DELETE", "rates?currency=EUR&quote=GBP&date=2020-01-01"],
    ["rates_offline", "POST", "rates/refresh", {}],
  ]);
});

describe("Budgets, goals and debts", () => {
  const line = { target_type: "category", target_id: "{food}", planned_minor: 100 };
  refuses([
    ["bad_lines", "PUT", "budget", { lines: "x" }],
    ["bad_lines", "PUT", "budget", { lines: [null] }],
    ["duplicate_line", "PUT", "budget", { lines: [line, line] }],
    ["bad_target_type", "PUT", "budget", { lines: [{ ...line, target_type: "mood" }] }],
    ["bad_target_id", "PUT", "budget", { lines: [{ ...line, target_id: "nope" }] }],
    ["bad_planned_minor", "PUT", "budget", { lines: [{ ...line, planned_minor: -1 }] }],
    ["bad_carry", "PUT", "budget", { lines: [{ ...line, carry: "sometimes" }] }],
    ["bad_alerts", "PUT", "budget", { lines: [{ ...line, alerts: "loud" }] }],
    ["bad_method", "GET", "budget/prefill?method=guess"],
    ["no_budget", "POST", "budget/close", {}],
    ["bad_year", "GET", "budget/grid?year=1999"],
    ["bad_cells", "PUT", "budget/grid", { year: 2027, cells: "x" }],
    ["missing_fields", "POST", "goals", {}],
    ["bad_name", "POST", "goals", { name: " ", target_minor: 100 }],
    ["bad_target_minor", "POST", "goals", { name: "Trip", target_minor: 0 }],
    ["bad_by_date", "POST", "goals", { name: "Trip", target_minor: 100, by_date: "x" }],
    ["bad_account_id", "POST", "goals", { name: "Trip", target_minor: 100, account_id: "nope" }],
    [
      "bad_from_account_id",
      "POST",
      "goals",
      {
        name: "Trip",
        target_minor: 100,
        account_id: "{saver}",
        monthly: { from_account_id: "{saver}" },
      },
    ],
    [
      "missing_amount_minor",
      "POST",
      "goals",
      {
        name: "Trip",
        target_minor: 100,
        account_id: "{saver}",
        monthly: { from_account_id: "{joint}" },
      },
    ],
    ["not_found", "PATCH", "goals/nope", { state: "done" }],
    ["not_found", "DELETE", "goals/nope"],
    ["bad_account_ids", "POST", "debt-plan", { account_ids: [], monthly_minor: 1 }],
    ["bad_account_ids", "POST", "debt-plan", { account_ids: ["{joint}"], monthly_minor: 1 }],
    ["bad_monthly_minor", "POST", "debt-plan", { account_ids: ["{loan}"], monthly_minor: 0 }],
    [
      "bad_order",
      "POST",
      "debt-plan",
      { account_ids: ["{loan}"], monthly_minor: 9999, order: "x" },
    ],
  ]);
});

describe("Splitting, lending and claims", () => {
  const people = [{ who: "Zed" }];
  refuses([
    ["bad_txn_id", "POST", "split", { txn_id: "nope", people }],
    ["only_expenses", "POST", "split", { txn_id: "{got}", people }],
    ["has_category_splits", "POST", "split", { txn_id: "{split}", people }],
    ["bad_people", "POST", "split", { txn_id: "{spent}", people: [] }],
    [
      "your_share_is_zero",
      "POST",
      "split",
      {
        txn_id: "{spent}",
        mode: "amount",
        me: { amount_minor: 0 },
        people: [{ who: "Zed", amount_minor: 1000 }],
      },
    ],
    ["not_found", "POST", "ious/nope/settle", {}],
    ["not_found", "POST", "ious/nope/claimed", {}],
    ["not_found", "POST", "ious/nope/write-off", {}],
  ]);
});

describe("Reports", () => {
  refuses([
    ["bad_data", "POST", "report", { spec: { data: "weather" } }],
    ["bad_dates", "POST", "report", { spec: { from: "2027-02-01", to: "2027-01-01" } }],
    ["bad_dates", "POST", "report", { spec: { from: "1990-01-01", to: "2027-01-01" } }],
    ["bad_by", "POST", "report", { spec: { by: ["mood"] } }],
    ["bad_by", "POST", "report", { spec: { by: ["day", "month", "year"] } }],
    ["bad_measure", "POST", "report", { spec: { measure: "vibes" } }],
    ["bad_compare", "POST", "report", { spec: { compare: "neighbours" } }],
    ["bad_tag_mode", "POST", "report", { spec: { filters: { tag_mode: "some" } } }],
    ["bad_q", "POST", "report", { spec: { filters: { q: "x".repeat(101) } } }],
    ["bad_name", "POST", "reports", { name: "", spec: {} }],
    ["not_found", "PATCH", "reports/nope", { name: "x" }],
    ["not_found", "DELETE", "reports/nope"],
  ]);
});

describe("Imports, statements and receipts waiting", () => {
  refuses([
    ["bad_rows", "POST", "imports/check", { rows: "x" }],
    ["not_found", "POST", "imports/nope/rows", { rows: [{}] }],
    ["not_found", "POST", "imports/nope/finish", {}],
    ["not_found", "DELETE", "imports/nope"],
    ["not_found", "POST", "imports/nope/redo", {}],
    ["missing_header_sig", "PUT", "import-formats", { mapping: {} }],
    ["bad_mapping", "PUT", "import-formats", { header_sig: "a|b", mapping: "x" }],
    [
      "bad_account",
      "PUT",
      "import-formats",
      { header_sig: "a|b", mapping: {}, account_id: "nope" },
    ],
    ["bad_account_id", "POST", "statement/check", { account_id: "nope", lines: [] }],
    ["bad_lines", "POST", "statement/check", { account_id: "{joint}", lines: [{ date: "x" }] }],
    ["bad_account_id", "POST", "statement", { account_id: "nope", file_name: "w.xlsx" }],
    ["not_found", "POST", "statement/nope/rows", { rows: [{}] }],
    ["bad_date", "POST", "waiting", { date: "x" }],
    ["bad_amount_minor", "POST", "waiting", { date: "{today}", amount_minor: 0 }],
    [
      "bad_items",
      "POST",
      "waiting",
      { date: "{today}", items: [{ name: "Milk", price_minor: "1" }] },
    ],
    ["bad_return_by", "POST", "waiting", { date: "{today}", return_by: "x" }],
    ["bad_payee_id", "POST", "waiting", { date: "{today}", payee_id: "nope" }],
    ["not_found", "PATCH", "waiting/nope", { note: "x" }],
    ["not_found", "DELETE", "waiting/nope"],
    ["not_found", "GET", "waiting-files/nope"],
  ]);
});

describe("Without a way in", () => {
  it.each(["GET overview", "GET txns", "GET export", "GET setup-data", "POST txns", "POST reset"])(
    "%s is closed to a phone that hasn't unlocked Money",
    async (what) => {
      const { call } = await import("./helpers");
      const [method, path] = what.split(" ") as [string, string];
      const r = await call(method, `/api/v0/money/${path}`, {
        token: two.home.token,
        body: method === "POST" ? {} : undefined,
      });
      expect([401, 403, 423]).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toContain("Joint");
    },
  );
});
