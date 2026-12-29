// Another money app's backup: a database or XML file, as the tables the column picker understands.
import { detectApp } from "./apps";
import { completeMapping, guessMapping, type Table } from "./csv";
import type { DbTable, DbValue } from "./sqlite";

export type NamedTable = { name: string; table: Table };

const DATEISH = /date|time|day|when|created|expensed|posted|stamp/i;

/** Databases keep dates as a count of seconds or milliseconds: as the day it was here. */
export function epochDate(n: number): string | null {
  const ms = Math.abs(n) >= 1e11 ? n : n * 1000;
  if (ms < 3e11 || ms > 4.2e12) return null; // 1979 to 2103
  const d = new Date(ms);
  const two = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const table = (header: string[], rows: string[][]): Table => ({
  header,
  rows,
  first: 1,
  separator: ",",
  encoding: "utf-8",
});
const show = (v: DbValue) => (v === null ? "" : String(v));

/** "Expense Manager" on Android: its database, in the columns of its own CSV export. */
function expenseManager(tables: DbTable[]): NamedTable | null {
  const t = tables.find((x) => x.name === "expense_report");
  if (!t) return null;
  const at = (n: string) => t.columns.indexOf(n);
  const need = ["account", "amount", "category", "subcategory", "expensed", "property"];
  if (need.some((n) => at(n) < 0)) return null;
  const header = [
    "Date",
    "Amount",
    "Category",
    "Subcategory",
    "Payment Method",
    "Description",
    "Ref/Check No",
    "Payee/Payer",
    "Status",
    "Account",
    "Tag",
    "Row Id",
  ];
  const rows = t.rows.map((r) => {
    const g = (n: string) => show(r[at(n)] ?? null);
    const amount = g("amount").trim();
    // Amounts have no sign there: its Income category is what makes one money in.
    const signed = amount && g("category") !== "Income" ? `-${amount}` : amount;
    return [
      epochDate(Number(g("expensed"))) ?? "",
      signed.replace(/^--/, ""),
      g("category"),
      g("subcategory"),
      g("payment_method"),
      g("description"),
      g("reference_number"),
      g("property"),
      g("status"),
      g("account"),
      g("expense_tag"),
      g("_id"),
    ];
  });
  return { name: "Entries", table: table(header, rows) };
}

/**
 * The tables that could hold entries, likeliest first. A number that points at another table
 * ("category_id": 7) becomes the name it points at.
 */
export function backupTables(tables: DbTable[]): NamedTable[] {
  const known = expenseManager(tables);
  if (known) return [known];
  const word = (s: string) =>
    s
      .toLowerCase()
      .replace(/(^|_)(tbl|table|t)_/g, "")
      .replace(/[^a-z]/g, "")
      .replace(/ies$/, "y")
      .replace(/s$/, "");
  const names = new Map<string, Map<string, string>>();
  for (const t of tables) {
    const id = t.columns.findIndex((c) => /^(_?id|uid|uuid|guid|key)$/i.test(c));
    const name = t.columns.findIndex((c) => /^(name|title|label)$/i.test(c));
    if (id >= 0 && name >= 0)
      names.set(word(t.name), new Map(t.rows.map((r) => [show(r[id]!), show(r[name]!)])));
  }
  return tables
    .map((t) => {
      const lookup = t.columns.map((c) => {
        const m = /^(.*?)_?(id|uid|uuid|fk|key)$/i.exec(c);
        return names.get(word(m?.[1] ? m[1] : c)) ?? null;
      });
      const rows = t.rows.map((r) =>
        r.map((v, i) => {
          const s = show(v);
          const named = lookup[i]?.get(s);
          if (named) return named;
          if (DATEISH.test(t.columns[i]!) && /^\d{9,13}$/.test(s)) return epochDate(Number(s)) ?? s;
          return s;
        }),
      );
      const header = t.columns.map((c, i) =>
        lookup[i] ? c.replace(/_?(id|uid|uuid|fk|key)$/i, "") || c : c.replace(/_/g, " "),
      );
      const made = table(header, rows);
      const { mapping: m } = completeMapping(made, guessMapping(header));
      const score =
        (detectApp(header) ? 8 : 0) +
        (m.date !== undefined ? 4 : 0) +
        (m.amount !== undefined || m.out !== undefined || m.in !== undefined ? 4 : 0) +
        (m.account !== undefined ? 1 : 0);
      return { name: t.name, table: made, score };
    })
    .sort((a, b) => b.score - a.score || b.table.rows.length - a.table.rows.length)
    .map(({ name, table }) => ({ name, table }));
}
