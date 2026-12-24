// Exports from other money apps (M13): each is recognised from its columns, then read into rows
// with accounts, categories, tags and transfers. Built from each app's documented CSV export.
import type { ImportRow } from "./banks";
import {
  dateOrders,
  detectDecimal,
  normHeader,
  parseAmount,
  parseDate,
  type DateOrder,
  type Table,
} from "./csv";

type Get = (name: string) => string;
type Read = {
  date: string;
  amount: string;
  account?: string;
  category?: string;
  payee?: string;
  note?: string;
  tags?: string;
  currency?: string;
  /** Override the sign: "out" makes it money out, "in" money in. */
  dir?: "out" | "in";
  transfer?: boolean;
  transfer_account?: string;
  received?: string;
  adjustment?: boolean;
  skip?: boolean;
  status?: "pending" | "cleared" | "reconciled";
};
type AppSpec = { app: string; needs: string[]; order?: DateOrder; read: (g: Get) => Read };

const cat = (parent: string, child: string) =>
  parent && child && parent !== child ? `${parent} › ${child}` : child || parent;
const tagList = (s: string) =>
  s
    .split(/[,;|]/)
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean);
const isTransferWord = (s: string) =>
  /^(transfer|transfers|internal transfer|credit card payment|transfer in|transfer out|balance transfer)$/i.test(
    s.trim(),
  );

export const APPS: AppSpec[] = [
  {
    app: "Expense Planner",
    needs: [
      "date",
      "account",
      "amount",
      "currency",
      "type",
      "payee",
      "category",
      "tags",
      "note",
      "status",
      "transfer account",
      "id",
    ],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: g("category"),
      payee: g("payee"),
      note: g("note"),
      tags: g("tags"),
      currency: g("currency"),
      transfer_account: g("type") === "TRANSFER" ? g("transfer account") : undefined,
      adjustment: g("type") === "ADJUSTMENT",
      status: (g("status").toLowerCase() || undefined) as Read["status"],
    }),
  },
  {
    app: "OpenBaya",
    needs: [
      "date",
      "account",
      "amount",
      "currency",
      "type",
      "payee",
      "category",
      "tags",
      "note",
      "status",
      "transfer account",
      "description",
    ],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: g("category"),
      payee: g("payee"),
      note: g("note"),
      tags: g("tags"),
      currency: g("currency"),
      transfer_account: g("type").toLowerCase() === "transfer" ? g("transfer account") : undefined,
      adjustment: g("type").toLowerCase() === "adjustment",
      status: (g("status").toLowerCase() || undefined) as Read["status"],
    }),
  },
  {
    app: "Money Manager",
    needs: ["category", "subcategory", "note", "income/expense"],
    read: (g) => {
      const t = g("income/expense").toLowerCase();
      const out = /^exp|transfer-out/.test(t);
      return {
        date: g("period") || g("date"),
        amount: g("amount") || g("gbp") || g("eur") || g("usd"),
        account: g("accounts") || g("account"),
        category: /transfer/.test(t) ? "" : cat(g("category"), g("subcategory")),
        transfer_account: /transfer/.test(t) ? g("category") : undefined,
        note: [g("note"), g("description")].filter(Boolean).join(" · "),
        currency: g("currency"),
        dir: out ? "out" : "in",
      };
    },
  },
  {
    app: "Wallet by BudgetBakers",
    needs: ["account", "category", "currency", "amount", "type", "payment_type", "date"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: g("category"),
      payee: g("payee"),
      note: g("note"),
      tags: g("labels"),
      currency: g("currency"),
      transfer: g("transfer").toLowerCase() === "true",
    }),
  },
  {
    app: "Spendee",
    needs: ["date", "wallet", "type", "category name", "amount", "currency"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("wallet"),
      category: g("category name"),
      note: g("note"),
      tags: g("labels"),
      currency: g("currency"),
      transfer: /transfer/i.test(g("type")),
    }),
  },
  {
    app: "Money Lover",
    needs: ["id", "date", "category", "amount", "currency", "note", "wallet"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("wallet"),
      category: /transfer/i.test(g("category")) ? "" : g("category"),
      note: g("note"),
      currency: g("currency"),
      transfer: /transfer/i.test(g("category")),
      skip: g("exclude report").toLowerCase() === "yes" && /adjust/i.test(g("category")),
    }),
  },
  {
    app: "Bluecoins",
    needs: ["type", "date", "item or payee", "amount", "parent category", "category", "account"],
    read: (g) => {
      const t = g("type").toLowerCase();
      return {
        date: g("date"),
        amount: g("amount"),
        account: g("account"),
        category: /^t/.test(t) ? "" : cat(g("parent category"), g("category")),
        payee: g("item or payee"),
        note: g("notes"),
        tags: g("label"),
        transfer: /^t/.test(t),
        dir: /^e/.test(t) ? "out" : /^i/.test(t) ? "in" : undefined,
        status: /reconciled/i.test(g("status")) ? "reconciled" : undefined,
      };
    },
  },
  {
    app: "Toshl",
    needs: ["date", "account", "category", "tags", "expense amount", "income amount", "currency"],
    read: (g) => {
      const exp = g("expense amount");
      const isIn = !exp || parseAmount(exp) === 0;
      return {
        date: g("date"),
        amount: isIn ? g("income amount") : exp,
        dir: isIn ? "in" : "out",
        account: g("account"),
        category: isTransferWord(g("category")) ? "" : g("category"),
        tags: g("tags"),
        note: g("description"),
        currency: g("currency"),
        transfer: isTransferWord(g("category")),
      };
    },
  },
  {
    app: "Monefy",
    needs: ["date", "account", "category", "amount", "currency", "converted amount", "description"],
    read: (g) => {
      const m = /^(To|From) '(.+)'$/i.exec(g("category"));
      return {
        date: g("date"),
        amount: g("amount"),
        account: g("account"),
        category: m ? "" : g("category"),
        note: g("description"),
        currency: g("currency"),
        transfer_account: m ? m[2] : undefined,
      };
    },
  },
  {
    app: "1Money",
    needs: ["date", "type", "from account", "to account / to category", "amount", "currency"],
    read: (g) => {
      const t = g("type").toLowerCase();
      if (t.startsWith("transfer"))
        return {
          date: g("date"),
          amount: g("amount"),
          dir: "out",
          account: g("from account"),
          transfer_account: g("to account / to category"),
          received: g("amount 2"),
          tags: g("tags"),
          note: g("notes"),
          currency: g("currency"),
        };
      const income = t.startsWith("income");
      return {
        date: g("date"),
        amount: g("amount"),
        dir: income ? "in" : "out",
        account: income ? g("to account / to category") : g("from account"),
        category: income ? g("from account") : g("to account / to category"),
        tags: g("tags"),
        note: g("notes"),
        currency: g("currency"),
      };
    },
  },
  {
    app: "YNAB",
    needs: ["account", "date", "payee", "memo", "outflow", "inflow"],
    read: (g) => {
      const tr = /^Transfer\s*:\s*(.+)$/i.exec(g("payee"));
      const c = g("category");
      const income =
        /^inflow|ready to assign|to be budgeted/i.test(c) || /inflow/i.test(g("category group"));
      const out = parseAmount(g("outflow")) ?? 0;
      return {
        date: g("date"),
        amount: out ? g("outflow") : g("inflow"),
        dir: out ? "out" : "in",
        account: g("account"),
        payee: tr ? "" : g("payee"),
        category: tr || income ? "" : cat(g("category group"), c),
        note: g("memo"),
        transfer_account: tr ? tr[1]!.trim() : undefined,
        status: /reconciled/i.test(g("cleared"))
          ? "reconciled"
          : /uncleared/i.test(g("cleared"))
            ? "pending"
            : undefined,
      };
    },
  },
  {
    app: "Goodbudget",
    needs: ["date", "envelope", "account", "name", "notes", "amount"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: g("envelope"),
      payee: g("name"),
      note: g("notes"),
      transfer: /transfer/i.test(g("details")) && !g("envelope"),
    }),
  },
  {
    app: "Monarch",
    needs: ["date", "merchant", "category", "account", "original statement", "notes", "amount"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: isTransferWord(g("category")) ? "" : g("category"),
      payee: g("merchant"),
      note: g("notes"),
      tags: g("tags"),
      transfer: isTransferWord(g("category")),
    }),
  },
  {
    app: "Copilot",
    needs: [
      "date",
      "name",
      "amount",
      "status",
      "category",
      "parent category",
      "excluded",
      "type",
      "account",
    ],
    order: "mdy",
    read: (g) => {
      const a = parseAmount(g("amount")) ?? 0;
      const t = g("type").toLowerCase();
      // Copilot shows spending as positive and money in as negative.
      return {
        date: g("date"),
        amount: g("amount"),
        dir: a > 0 ? "out" : "in",
        account: g("account"),
        category: t.includes("transfer") ? "" : cat(g("parent category"), g("category")),
        payee: g("name"),
        note: g("note"),
        tags: g("tags"),
        transfer: t.includes("transfer"),
        status: /pending/i.test(g("status")) ? "pending" : undefined,
      };
    },
  },
  {
    app: "Mint",
    needs: [
      "date",
      "description",
      "original description",
      "amount",
      "transaction type",
      "category",
      "account name",
    ],
    order: "mdy",
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      dir: /debit/i.test(g("transaction type")) ? "out" : "in",
      account: g("account name"),
      category: isTransferWord(g("category")) ? "" : g("category"),
      payee: g("description"),
      note: g("notes"),
      tags: g("labels"),
      transfer: isTransferWord(g("category")),
    }),
  },
  {
    app: "Emma",
    needs: ["date", "counterparty", "amount", "category", "account"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: isTransferWord(g("category")) ? "" : g("custom category") || g("category"),
      payee: g("counterparty"),
      note: g("notes"),
      tags: g("tags"),
      currency: g("currency"),
      transfer: isTransferWord(g("category")),
    }),
  },
  {
    app: "Snoop",
    needs: ["date", "merchant", "category", "amount", "account", "description"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: isTransferWord(g("category")) ? "" : g("category"),
      payee: g("merchant"),
      note: g("description"),
      transfer: isTransferWord(g("category")),
    }),
  },
  {
    app: "Actual Budget",
    needs: ["account", "date", "payee", "notes", "category", "amount", "cleared"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      account: g("account"),
      category: g("category"),
      payee: g("payee"),
      note: g("notes"),
      status: /reconciled/i.test(g("cleared"))
        ? "reconciled"
        : /false|^no$/i.test(g("cleared"))
          ? "pending"
          : undefined,
    }),
  },
  {
    app: "Firefly III",
    needs: ["type", "amount", "description", "date", "source_name", "destination_name"],
    read: (g) => {
      const t = g("type").toLowerCase();
      const base = {
        date: g("date"),
        amount: g("amount"),
        note: [g("description"), g("notes")].filter(Boolean).join(" · "),
        tags: g("tags"),
        currency: g("currency_code"),
        category: g("category"),
      };
      if (t.startsWith("withdrawal"))
        return { ...base, dir: "out", account: g("source_name"), payee: g("destination_name") };
      if (t.startsWith("deposit"))
        return { ...base, dir: "in", account: g("destination_name"), payee: g("source_name") };
      if (t.startsWith("transfer"))
        return {
          ...base,
          category: "",
          dir: "out",
          account: g("source_name"),
          transfer_account: g("destination_name"),
          received: g("foreign_amount"),
        };
      if (t.startsWith("opening"))
        return {
          ...base,
          category: "",
          dir: "in",
          account: g("destination_name"),
          adjustment: true,
        };
      return { ...base, skip: true };
    },
  },
  {
    app: "HomeBank",
    needs: ["date", "paymode", "info", "payee", "memo", "amount", "category"],
    read: (g) => ({
      date: g("date"),
      amount: g("amount"),
      category: g("paymode") === "4" ? "" : g("category").replace(/:/g, " › "),
      payee: g("payee"),
      note: [g("memo"), g("info")].filter(Boolean).join(" · "),
      tags: g("tags").replace(/ /g, ","),
      transfer: g("paymode") === "4",
    }),
  },
];

/** Which app made this file, from its column names; null for a bank statement. */
export function detectApp(header: string[]): AppSpec | null {
  const have = new Set(header.map(normHeader));
  if (have.has("transaction id") && have.has("full account name") && have.has("amount num."))
    return GNUCASH;
  let best: AppSpec | null = null;
  for (const spec of APPS)
    if (spec.needs.every((n) => have.has(n)) && (!best || spec.needs.length > best.needs.length))
      best = spec;
  return best;
}

const GNUCASH: AppSpec = { app: "GnuCash", needs: [], read: () => ({ date: "", amount: "" }) };

/** The app's rows; `orders` lists the date orders that fit (two means the person chooses). */
export function appRows(
  table: Table,
  spec: AppSpec,
  order?: DateOrder,
): { rows: ImportRow[]; orders: DateOrder[] } {
  if (spec === GNUCASH) return gnucashRows(table, order);
  const idx = new Map(table.header.map((h, i) => [normHeader(h), i] as const));
  const kept = table.rows.map((r, k) => [r, k] as const).filter(([r]) => r.some((f) => f !== ""));
  const reads = kept.map(([r]) => spec.read((name) => (r[idx.get(name) ?? -1] ?? "").trim()));
  const orders = spec.order
    ? [spec.order]
    : dateOrders(reads.map((x) => x.date.replace(/[T ]\d.*$/, "")));
  const use = order ?? orders[0] ?? "dmy";
  const decimal = detectDecimal(reads.map((x) => x.amount));
  const rows: ImportRow[] = [];
  reads.forEach((x, n) => {
    const k = kept[n]![1];
    if (x.skip) return;
    const problems: string[] = [];
    const date = parseDate(x.date, use);
    if (!date) problems.push("no date");
    let amount = parseAmount(x.amount, decimal);
    if (amount === null) problems.push("no amount");
    else {
      if (x.dir === "out") amount = -Math.abs(amount);
      if (x.dir === "in") amount = Math.abs(amount);
      if (amount === 0) problems.push("zero amount");
    }
    const row: ImportRow = {
      line: table.first + k,
      date,
      amount_minor: amount,
      description: x.payee ?? "",
      payee: x.payee ?? "",
      reference: "",
      balance_minor: null,
      currency: (x.currency ?? "").toUpperCase(),
      category: x.category ?? "",
      problems,
      account: x.account || undefined,
      note: x.note || undefined,
      tags: x.tags ? tagList(x.tags) : undefined,
      status: x.status,
    };
    if (x.transfer_account) row.transfer_account = x.transfer_account;
    else if (x.transfer) row.transfer = true;
    if (x.received) {
      const rec = parseAmount(x.received, decimal);
      if (rec) row.received_minor = Math.abs(rec);
    }
    if (x.adjustment) row.adjustment = true;
    rows.push(row);
  });
  // A payee that is one of the file's own accounts is a transfer (Actual Budget, HomeBank).
  const accounts = new Set(rows.map((r) => r.account).filter(Boolean));
  for (const r of rows)
    if (!r.transfer_account && r.payee && accounts.has(r.payee) && r.payee !== r.account) {
      r.transfer_account = r.payee;
      r.payee = r.description = "";
      r.category = "";
    }
  return { rows, orders };
}

/** GnuCash's transaction export: one row per split, grouped by transaction. */
function gnucashRows(table: Table, order?: DateOrder): { rows: ImportRow[]; orders: DateOrder[] } {
  const idx = new Map(table.header.map((h, i) => [normHeader(h), i] as const));
  const g = (r: string[], n: string) => (r[idx.get(n) ?? -1] ?? "").trim();
  const orders = dateOrders(table.rows.map((r) => g(r, "date")).filter(Boolean));
  const use = order ?? orders[0] ?? "dmy";
  type Leg = {
    line: number;
    full: string;
    name: string;
    amount: number;
    memo: string;
    rec: string;
  };
  const txns = new Map<
    string,
    { date: string; desc: string; notes: string; ccy: string; legs: Leg[] }
  >();
  let current = "";
  table.rows.forEach((r, k) => {
    if (!r.some((f) => f !== "")) return;
    const id = g(r, "transaction id") || current;
    current = id;
    let t = txns.get(id);
    if (!t)
      txns.set(
        id,
        (t = {
          date: g(r, "date"),
          desc: g(r, "description"),
          notes: g(r, "notes"),
          ccy: g(r, "commodity/currency"),
          legs: [],
        }),
      );
    t.legs.push({
      line: table.first + k,
      full: g(r, "full account name"),
      name: g(r, "account name") || g(r, "full account name").split(":").pop()!,
      amount: parseAmount(g(r, "amount num.")) ?? 0,
      memo: g(r, "memo"),
      rec: g(r, "reconcile"),
    });
  });
  const rows: ImportRow[] = [];
  const isBank = (l: Leg) => /^(assets|liabilities|asset|liability)\b/i.test(l.full);
  const catOf = (l: Leg) => l.full.split(":").slice(1).join(" › ") || l.name;
  for (const t of txns.values()) {
    const date = parseDate(t.date, use);
    const banks = t.legs.filter(isBank);
    const cats = t.legs.filter((l) => /^(expenses?|income)\b/i.test(l.full));
    const equity = t.legs.some((l) => /^equity\b/i.test(l.full));
    const currency = (/[A-Z]{3}/.exec(t.ccy)?.[0] ?? "").toUpperCase();
    const base = (l: Leg): ImportRow => ({
      line: l.line,
      date,
      amount_minor: l.amount,
      description: t.desc,
      payee: t.desc,
      reference: "",
      balance_minor: null,
      currency,
      category: "",
      problems: date ? [] : ["no date"],
      account: l.name,
      note: [t.notes, l.memo].filter(Boolean).join(" · ") || undefined,
      status: l.rec === "y" ? "reconciled" : l.rec === "n" ? "pending" : undefined,
    });
    if (banks.length === 2 && !cats.length) {
      const [a, b] = banks[0]!.amount < 0 ? [banks[0]!, banks[1]!] : [banks[1]!, banks[0]!];
      rows.push({
        ...base(a),
        transfer_account: b.name,
        payee: "",
        received_minor: Math.abs(b.amount),
      });
    } else if (banks.length === 1) {
      const r = base(banks[0]!);
      if (equity) r.adjustment = true;
      if (cats.length === 1) r.category = catOf(cats[0]!);
      else if (cats.length > 1)
        r.splits = cats.map((c) => ({ category: catOf(c), amount_minor: Math.abs(c.amount) }));
      if (r.amount_minor === 0) r.problems.push("zero amount");
      rows.push(r);
    } else
      for (const l of banks) {
        const r = base(l);
        r.problems.push("several accounts in one entry: check it");
        rows.push(r);
      }
  }
  return { rows, orders };
}

/**
 * Transfers in two legs (one per account) become one transfer. A leg naming its other account
 * stays a transfer even when the other side isn't in the file; an unnamed leg left over becomes
 * an ordinary entry with a note.
 */
export function pairTransfers(rows: ImportRow[]): ImportRow[] {
  const legs = rows.filter(
    (r) => (r.transfer || r.transfer_account) && r.amount_minor !== null && r.date,
  );
  const used = new Set<ImportRow>();
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
  const out = new Set(rows);
  for (const a of legs) {
    if (used.has(a) || a.amount_minor! >= 0) continue;
    const b = legs.find(
      (x) =>
        !used.has(x) &&
        x !== a &&
        x.amount_minor! > 0 &&
        x.account !== a.account &&
        days(x.date!, a.date!) <= 3 &&
        (!a.transfer_account || a.transfer_account === x.account) &&
        (!x.transfer_account || x.transfer_account === a.account) &&
        (x.amount_minor === -a.amount_minor! ||
          (x.currency && a.currency && x.currency !== a.currency)),
    );
    if (!b) continue;
    used.add(a).add(b);
    a.transfer_account = b.account;
    delete a.transfer;
    if (b.amount_minor !== -a.amount_minor!) a.received_minor = b.amount_minor!;
    out.delete(b);
  }
  for (const r of legs) {
    if (used.has(r) || !out.has(r)) continue;
    if (r.transfer_account) {
      if (r.amount_minor! > 0) {
        // Money into this account from a named one: the same transfer seen from the other side.
        const from = r.transfer_account;
        r.transfer_account = r.account;
        r.account = from;
        r.amount_minor = -r.amount_minor!;
      }
    } else {
      delete r.transfer;
      r.note = [r.note, "Transfer (the other side wasn't in the file)"].filter(Boolean).join(" · ");
    }
  }
  return rows.filter((r) => out.has(r));
}
