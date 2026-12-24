// Whole-history moves (M13): the Expense Planner's full export, and Money's own export, which
// imports back. Both become one Bundle: accounts, categories, payees, tags, rules, repeats, rates
// and entries, all by name, so the hub can match them to what the family already has.
import type { ImportRow } from "./banks";
import { decodeBytes, parseAmount, parseDelimited } from "./csv";
import { readZip, writeZip } from "./zip";

export type AccountType =
  "current" | "savings" | "cash" | "wallet" | "credit_card" | "loan" | "mortgage";

export type Bundle = {
  source: string;
  accounts: {
    name: string;
    type: AccountType;
    currency: string;
    opening_minor: number;
    opening_date: string;
    archived?: boolean;
    in_totals?: boolean;
  }[];
  categories: { path: string; kind: "expense" | "income"; icon?: string; hidden?: boolean }[];
  payees: {
    name: string;
    aliases: string[];
    category?: string;
    kind?: "payee" | "payer" | "both";
  }[];
  tags: string[];
  rules: { contains: string; payee?: string; category?: string }[];
  recurring: {
    every: "week" | "month" | "year";
    next_date: string;
    active: boolean;
    template: {
      type: string;
      account: string;
      transfer_account?: string;
      amount_minor: number;
      payee?: string;
      category?: string;
      note?: string;
    };
  }[];
  rates: { currency: string; quote: string; date: string; rate: number }[];
  rows: ImportRow[];
  /** What the file had that Money can't take yet, e.g. "3 budgets". */
  left_out: string[];
};

type Rec = Record<string, string>;
function csvRecords(bytes: Uint8Array | undefined): Rec[] {
  if (!bytes) return [];
  const rows = parseDelimited(decodeBytes(bytes).text, ",");
  const head = rows[0] ?? [];
  return rows
    .slice(1)
    .filter((r) => r.some((f) => f !== ""))
    .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === "NULL" ? "" : (r[i] ?? "")])));
}

// ---------- the Expense Planner (expense-planner-full-1) ----------

const EP_TYPES: Record<string, AccountType> = {
  CASH: "cash",
  CURRENT: "current",
  SAVINGS: "savings",
  CREDIT_CARD: "credit_card",
  LOAN: "loan",
  WALLET: "wallet",
  INVESTMENT: "savings",
  OTHER: "current",
};

function addPeriod(date: string, every: "week" | "month" | "year", n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.getUTCDate();
  if (every === "week") d.setUTCDate(day + 7 * n);
  else {
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + (every === "year" ? 12 * n : n));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  }
  return d.toISOString().slice(0, 10);
}

export function readExpensePlanner(files: Map<string, Uint8Array>, today: string): Bundle {
  const t = (name: string) => csvRecords(files.get(`${name}.csv`)).filter((r) => !r.deleted_at);
  const left: string[] = [];
  const accounts = new Map(t("account").map((a) => [a.id!, a]));
  const cats = new Map(t("category").map((c) => [c.id!, c]));
  const path = (id: string | undefined): string => {
    const c = id ? cats.get(id) : undefined;
    if (!c) return "";
    const p = c.parent_id ? cats.get(c.parent_id) : undefined;
    return p ? `${p.name} › ${c.name}` : c.name!;
  };
  const payees = new Map(
    t("payee")
      .filter((p) => !p.merged_into_id)
      .map((p) => [p.id!, p]),
  );
  const aliases = t("payee_alias");
  const tags = new Map(t("tag").map((x) => [x.id!, x.name!]));
  const accName = (id?: string) => (id ? accounts.get(id)?.name : undefined);
  const payeeName = (id?: string) => (id ? payees.get(id)?.name : undefined) ?? "";

  const bundle: Bundle = {
    source: "Expense Planner",
    accounts: [...accounts.values()].map((a) => ({
      name: a.name!,
      type: EP_TYPES[a.type!] ?? "current",
      currency: a.currency!,
      opening_minor: Number(a.opening_balance_minor) || 0,
      opening_date: a.opening_date || today,
      archived: a.is_archived === "1",
      in_totals: a.include_in_totals !== "0",
    })),
    categories: [...cats.values()]
      .sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0))
      .map((c) => ({
        path: path(c.id),
        kind: c.kind === "INCOME" ? "income" : "expense",
        hidden: c.is_archived === "1",
      })),
    payees: [...payees.values()].map((p) => ({
      name: p.name!,
      aliases: aliases.filter((x) => x.payee_id === p.id).map((x) => x.alias!),
      category: path(p.default_category_id) || undefined,
      kind: (p.kind?.toLowerCase() as "payee" | "payer" | "both") || "both",
    })),
    tags: [...tags.values()],
    rules: [],
    recurring: [],
    rates: t("exchange_rate").map((r) => ({
      currency: r.from_currency!,
      quote: r.to_currency!,
      date: r.effective_date!,
      rate: Number(r.rate),
    })),
    rows: [],
    left_out: left,
  };
  let regex = 0;
  for (const r of t("payee_rule")) {
    if (r.is_enabled === "0") continue;
    if (r.match_type === "REGEX") {
      regex++;
      continue;
    }
    bundle.rules.push({
      contains: r.pattern!,
      payee: payeeName(r.payee_id) || undefined,
      category: path(r.category_id) || undefined,
    });
  }
  if (regex) left.push(`${regex} payee rule(s) written as patterns`);
  let odd = 0;
  for (const r of t("recurring_rule")) {
    const f = /FREQ=(WEEKLY|MONTHLY|YEARLY)/.exec(r.rrule ?? "")?.[1];
    const interval = Number(/INTERVAL=(\d+)/.exec(r.rrule ?? "")?.[1] ?? 1);
    if (!f || interval !== 1 || !accName(r.account_id)) {
      odd++;
      continue;
    }
    const every = f === "WEEKLY" ? "week" : f === "MONTHLY" ? "month" : "year";
    let next = r.start_date!;
    for (let k = 1; next < today && k < 2000; k++) next = addPeriod(r.start_date!, every, k);
    if (r.end_date && next > r.end_date) continue;
    bundle.recurring.push({
      every,
      next_date: next,
      active: r.is_paused !== "1" && !r.cancelled_on,
      template: {
        type: r.txn_type!.toLowerCase(),
        account: accName(r.account_id)!,
        transfer_account: accName(r.to_account_id),
        amount_minor: Number(r.amount_minor),
        payee: payeeName(r.payee_id) || undefined,
        category: path(r.category_id) || undefined,
        note: r.note || r.name || undefined,
      },
    });
  }
  if (odd) left.push(`${odd} repeat(s) on a pattern Money doesn't have (e.g. every 2 weeks)`);

  const txns = new Map(t("txn").map((x) => [x.id!, x]));
  const splits = new Map<string, Rec[]>();
  for (const s of t("txn_split")) splits.set(s.txn_id!, [...(splits.get(s.txn_id!) ?? []), s]);
  const txTags = new Map<string, string[]>();
  for (const x of t("txn_tag"))
    if (tags.has(x.tag_id!))
      txTags.set(x.txn_id!, [...(txTags.get(x.txn_id!) ?? []), tags.get(x.tag_id!)!]);
  const toLeg = new Map<string, Rec>(); // from leg id → transfer
  const skip = new Set<string>();
  for (const tr of t("transfer")) {
    toLeg.set(tr.from_txn_id!, tr);
    skip.add(tr.to_txn_id!);
  }
  let line = 0;
  for (const x of txns.values()) {
    line++;
    if (skip.has(x.id!)) continue;
    const signed = Number(x.direction) * Number(x.amount_minor);
    const row: ImportRow = {
      line,
      date: x.local_date || null,
      amount_minor: signed,
      description: payeeName(x.payee_id),
      payee: payeeName(x.payee_id),
      reference: x.id!,
      balance_minor: null,
      currency: x.currency ?? "",
      category: path(x.category_id),
      problems: [],
      account: accName(x.account_id),
      note: x.note || undefined,
      tags: txTags.get(x.id!),
      status: (x.status?.toLowerCase() as ImportRow["status"]) || undefined,
    };
    if (x.type === "ADJUSTMENT") row.adjustment = true;
    const tr = toLeg.get(x.id!);
    if (tr) {
      const other = txns.get(tr.to_txn_id!);
      row.transfer_account = accName(other?.account_id);
      row.payee = row.description = "";
      if (other && Number(other.amount_minor) !== Number(x.amount_minor))
        row.received_minor = Number(other.amount_minor);
    } else if (x.type === "TRANSFER") row.transfer = true;
    const sp = splits.get(x.id!);
    if (sp?.length)
      row.splits = sp.map((s) => ({
        category: path(s.category_id),
        amount_minor: Number(s.amount_minor),
      }));
    if (!row.account) row.problems.push("unknown account");
    bundle.rows.push(row);
  }
  const count = (name: string, label: string) => {
    const n = t(name).length;
    if (n) left.push(`${n} ${label}`);
  };
  count("budget_plan", "budget(s)");
  count("savings_goal", "savings goal(s)");
  count("reimbursement", "money owed back");
  count("attachment", "receipt file(s) (not in the export)");
  count("loan", "loan schedule(s)");
  return bundle;
}

// ---------- Money's own export (openbaya-money-1) ----------

export const EXPORT_FORMAT = "openbaya-money-1";

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
const money = (minor: number) => (minor / 100).toFixed(2);

/** What GET money/export gives (ids), turned into named CSV files in one zip. */
export type ExportData = {
  base_currency: string;
  accounts: {
    id: string;
    name: string;
    type: string;
    currency: string;
    opening_minor: number;
    opening_date: string;
    archived: number;
    in_totals: number;
  }[];
  categories: {
    id: string;
    kind: string;
    parent_id: string | null;
    name: string;
    icon: string | null;
    hidden: number;
  }[];
  payees: {
    id: string;
    name: string;
    kind: string;
    aliases: string;
    default_category_id: string | null;
  }[];
  tags: { id: string; name: string }[];
  rules: { contains: string; payee_id: string | null; category_id: string | null }[];
  recurring: { template: string; every: string; next_date: string; active: number }[];
  rates: { currency: string; quote: string; date: string; rate: number; source: string }[];
  txns: {
    id: string;
    type: string;
    account_id: string;
    transfer_account_id: string | null;
    amount_minor: number;
    received_minor: number | null;
    date: string;
    payee_id: string | null;
    category_id: string | null;
    note: string | null;
    description: string | null;
    status: string;
    splits: string | null; // JSON [{category_id, amount_minor}]
    tags: string | null; // JSON [tag_id]
  }[];
};

export function exportFiles(d: ExportData, exportedAt: string): { name: string; text: string }[] {
  const acc = new Map(d.accounts.map((a) => [a.id, a]));
  const cats = new Map(d.categories.map((c) => [c.id, c]));
  const path = (id: string | null) => {
    const c = id ? cats.get(id) : undefined;
    if (!c) return "";
    const p = c.parent_id ? cats.get(c.parent_id) : undefined;
    return p ? `${p.name} › ${c.name}` : c.name;
  };
  const payee = new Map(d.payees.map((p) => [p.id, p.name]));
  const tag = new Map(d.tags.map((t) => [t.id, t.name]));
  const name = (id: string | null) => (id ? (acc.get(id)?.name ?? "") : "");
  return [
    {
      name: "manifest.csv",
      text: toCsv(
        ["key", "value"],
        [
          ["format", EXPORT_FORMAT],
          ["exported_at", exportedAt],
          ["base_currency", d.base_currency],
        ],
      ),
    },
    {
      name: "accounts.csv",
      text: toCsv(
        ["Name", "Type", "Currency", "Opening balance", "Opening date", "Closed", "In totals"],
        d.accounts.map((a) => [
          a.name,
          a.type,
          a.currency,
          money(a.opening_minor),
          a.opening_date,
          a.archived ? "yes" : "no",
          a.in_totals ? "yes" : "no",
        ]),
      ),
    },
    {
      name: "categories.csv",
      text: toCsv(
        ["Category", "Kind", "Icon", "Hidden"],
        [...d.categories]
          .sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0))
          .map((c) => [path(c.id), c.kind, c.icon ?? "", c.hidden ? "yes" : "no"]),
      ),
    },
    {
      name: "payees.csv",
      text: toCsv(
        ["Name", "Kind", "Other names", "Usual category"],
        d.payees.map((p) => [
          p.name,
          p.kind,
          (JSON.parse(p.aliases || "[]") as string[]).join("; "),
          path(p.default_category_id),
        ]),
      ),
    },
    {
      name: "tags.csv",
      text: toCsv(
        ["Name"],
        d.tags.map((t) => [t.name]),
      ),
    },
    {
      name: "rules.csv",
      text: toCsv(
        ["Wording contains", "Payee", "Category"],
        d.rules.map((r) => [r.contains, payee.get(r.payee_id ?? "") ?? "", path(r.category_id)]),
      ),
    },
    {
      name: "repeats.csv",
      text: toCsv(
        [
          "Every",
          "Next date",
          "Active",
          "Type",
          "Account",
          "To account",
          "Amount",
          "Payee",
          "Category",
          "Note",
        ],
        d.recurring.map((r) => {
          const t = JSON.parse(r.template) as Record<string, string | number | null>;
          return [
            r.every,
            r.next_date,
            r.active ? "yes" : "no",
            t.type,
            name(t.account_id as string),
            name((t.transfer_account_id as string) ?? null),
            money(Number(t.amount_minor)),
            payee.get(String(t.payee_id ?? "")) ?? "",
            path((t.category_id as string) ?? null),
            t.note ?? "",
          ];
        }),
      ),
    },
    {
      name: "rates.csv",
      text: toCsv(
        ["Currency", "In", "Date", "Rate", "Source"],
        d.rates.map((r) => [r.currency, r.quote, r.date, r.rate, r.source]),
      ),
    },
    { name: "transactions.csv", text: transactionsCsv(d.txns, { acc, path, payee, tag }) },
  ];
}

/** Entries as CSV: one line each (a transfer once, from its first account), names not ids. */
/** A list field as the hub sends it: JSON text (export) or already a list (entries list). */
function asList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  return typeof v === "string" && v ? (JSON.parse(v) as unknown[]) : [];
}

/** Entries as one CSV, with names in place of ids (for "Entries as one CSV" and a filtered list). */
export function entriesCsv(d: ExportData): string {
  const cats = new Map(d.categories.map((c) => [c.id, c]));
  return transactionsCsv(d.txns, {
    acc: new Map(d.accounts.map((a) => [a.id, a])),
    path: (id) => {
      const c = id ? cats.get(id) : undefined;
      if (!c) return "";
      const p = c.parent_id ? cats.get(c.parent_id) : undefined;
      return p ? `${p.name} › ${c.name}` : c.name;
    },
    payee: new Map(d.payees.map((x) => [x.id, x.name])),
    tag: new Map(d.tags.map((x) => [x.id, x.name])),
  });
}

export function transactionsCsv(
  txns: ExportData["txns"],
  n: {
    acc: Map<string, { name: string; currency: string }>;
    path: (id: string | null) => string;
    payee: Map<string, string>;
    tag: Map<string, string>;
  },
): string {
  return toCsv(
    [
      "Date",
      "Account",
      "Amount",
      "Currency",
      "Type",
      "Payee",
      "Category",
      "Tags",
      "Note",
      "Status",
      "Transfer account",
      "Description",
      "Received",
      "Splits",
      "Id",
    ],
    txns.map((t) => {
      const a = n.acc.get(t.account_id);
      const signed =
        t.type === "income" || t.type === "adjustment" ? t.amount_minor : -t.amount_minor;
      const splits = (asList(t.splits) as { category_id: string | null; amount_minor: number }[])
        .map((s) => `${n.path(s.category_id)}=${money(s.amount_minor)}`)
        .join("; ");
      return [
        t.date,
        a?.name ?? "",
        money(signed),
        a?.currency ?? "",
        t.type,
        n.payee.get(t.payee_id ?? "") ?? "",
        n.path(t.category_id),
        (asList(t.tags) as (string | { id: string })[])
          .map((x) => (typeof x === "string" ? x : x.id))
          .map((id) => n.tag.get(id) ?? "")
          .filter(Boolean)
          .join(", "),
        t.note ?? "",
        t.status,
        t.transfer_account_id ? (n.acc.get(t.transfer_account_id)?.name ?? "") : "",
        t.description ?? "",
        t.received_minor === null ? "" : money(t.received_minor),
        splits,
        t.id,
      ];
    }),
  );
}

export function buildExportZip(d: ExportData, exportedAt: string): Uint8Array {
  const enc = new TextEncoder();
  return writeZip(
    exportFiles(d, exportedAt).map((f) => ({ name: f.name, data: enc.encode(`\ufeff${f.text}`) })),
  );
}

const yes = (s: string | undefined) => /^(yes|1|true)$/i.test(s ?? "");

export function readOwnExport(files: Map<string, Uint8Array>): Bundle {
  const t = (n: string) => csvRecords(files.get(n));
  const amt = (s: string | undefined) => parseAmount(s ?? "") ?? 0;
  const bundle: Bundle = {
    source: "OpenBaya",
    accounts: t("accounts.csv").map((a) => ({
      name: a.Name!,
      type: a.Type as AccountType,
      currency: a.Currency!,
      opening_minor: amt(a["Opening balance"]),
      opening_date: a["Opening date"]!,
      archived: yes(a.Closed),
      in_totals: a["In totals"] ? yes(a["In totals"]) : true,
    })),
    categories: t("categories.csv").map((c) => ({
      path: c.Category!,
      kind: c.Kind === "income" ? "income" : "expense",
      icon: c.Icon || undefined,
      hidden: yes(c.Hidden),
    })),
    payees: t("payees.csv").map((p) => ({
      name: p.Name!,
      kind: (p.Kind as "payee" | "payer" | "both") || "both",
      aliases: (p["Other names"] ?? "")
        .split(";")
        .map((x) => x.trim())
        .filter(Boolean),
      category: p["Usual category"] || undefined,
    })),
    tags: t("tags.csv")
      .map((x) => x.Name!)
      .filter(Boolean),
    rules: t("rules.csv").map((r) => ({
      contains: r["Wording contains"]!,
      payee: r.Payee || undefined,
      category: r.Category || undefined,
    })),
    recurring: t("repeats.csv").map((r) => ({
      every: r.Every as "week" | "month" | "year",
      next_date: r["Next date"]!,
      active: yes(r.Active),
      template: {
        type: r.Type!,
        account: r.Account!,
        transfer_account: r["To account"] || undefined,
        amount_minor: amt(r.Amount),
        payee: r.Payee || undefined,
        category: r.Category || undefined,
        note: r.Note || undefined,
      },
    })),
    rates: t("rates.csv").map((r) => ({
      currency: r.Currency!,
      quote: r.In!,
      date: r.Date!,
      rate: Number(r.Rate),
    })),
    rows: [],
    left_out: [],
  };
  t("transactions.csv").forEach((x, i) => {
    const type = x.Type;
    const row: ImportRow = {
      line: i + 2,
      date: x.Date || null,
      amount_minor: amt(x.Amount),
      description: x.Description ?? "",
      payee: x.Payee ?? "",
      reference: x.Id ?? "",
      balance_minor: null,
      currency: x.Currency ?? "",
      category: x.Category ?? "",
      problems: [],
      account: x.Account,
      note: x.Note || undefined,
      tags: (x.Tags ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      status: (x.Status as ImportRow["status"]) || undefined,
    };
    if (type === "adjustment") row.adjustment = true;
    if (type === "transfer") row.transfer_account = x["Transfer account"];
    if (x.Received) row.received_minor = amt(x.Received);
    if (x.Splits)
      row.splits = x.Splits.split(";").map((p) => {
        const k = p.lastIndexOf("=");
        return { category: p.slice(0, k).trim(), amount_minor: amt(p.slice(k + 1)) };
      });
    bundle.rows.push(row);
  });
  return bundle;
}

/** A zip that is a whole-history export: the Expense Planner's or Money's own. */
export async function readFullExport(bytes: Uint8Array, today: string): Promise<Bundle | null> {
  const files = await readZip(bytes);
  const manifest = Object.fromEntries(
    csvRecords(files.get("manifest.csv")).map((r) => [r.key, r.value]),
  );
  if (manifest.format === "expense-planner-full-1") return readExpensePlanner(files, today);
  if (manifest.format === EXPORT_FORMAT) return readOwnExport(files);
  return null;
}
