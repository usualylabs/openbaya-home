// Importing money (M13): one entry point that recognises a file and reads it.
import {
  isCamt,
  isMt940,
  isOfx,
  isQif,
  readCamt,
  readMt940,
  readOfx,
  readQif,
  type ImportRow,
} from "./banks";
import { appRows, detectApp, pairTransfers } from "./apps";
import {
  completeMapping,
  decodeBytes,
  findHeader,
  guessMapping,
  readCsvTable,
  type DateOrder,
  type Mapping,
  type Table,
} from "./csv";
import { backupTables, type NamedTable } from "./backup";
import { readFullExport, type Bundle } from "./full";
import { isSqlite, readSqlite } from "./sqlite";
import { isXml, readXml } from "./xml";
import { isZip, readXlsx } from "./zip";

export * from "./csv";
export * from "./banks";
export * from "./apps";
export * from "./full";
export * from "./matches";
export * from "./sqlite";
export * from "./zip";
export * from "./xlsx";
export * from "./weekly";
export * from "./setup";

export type Read =
  /** A whole history (accounts, categories, entries…). */
  | { kind: "full"; source: string; bundle: Bundle }
  /** Rows ready to check; `orders` has two entries when the person must choose the date order. */
  | {
      kind: "rows";
      source: string;
      rows: ImportRow[];
      orders: DateOrder[];
      account?: string;
      currency?: string;
      multi: boolean;
      table?: Table;
    }
  /** A bank statement to map column by column. */
  | { kind: "table"; source: string; table: Table; mapping: Mapping; orders: DateOrder[] }
  /** A database or XML file with several tables: the person picks the one with the entries. */
  | { kind: "tables"; source: string; tables: NamedTable[] };

export function tableFromRows(all: string[][]): Table {
  const h = findHeader(all);
  const header = h >= 0 ? all[h]! : (all[0] ?? []).map((_, i) => `Column ${i + 1}`);
  return { header, rows: all.slice(h + 1), first: h + 2, separator: ",", encoding: "utf-8" };
}

function fromTables(tables: NamedTable[], source: string): Read {
  if (!tables.length) throw new Error("no_tables");
  return tables.length === 1
    ? fromTable(tables[0]!.table, source)
    : { kind: "tables", source, tables };
}

/** One table, as an app's own export when its columns say so. */
export function fromTable(table: Table, source: string): Read {
  const app = detectApp(table.header);
  if (app) {
    const { rows, orders } = appRows(table, app);
    return {
      kind: "rows",
      source: app.app,
      rows: pairTransfers(rows),
      orders,
      multi: rows.some((r) => r.account),
      table,
    };
  }
  const { mapping, orders } = completeMapping(table, guessMapping(table.header));
  return { kind: "table", source, table, mapping, orders };
}

/** Reads any supported file. Throws "unknown_format" for anything else. */
export async function readMoneyFile(name: string, bytes: Uint8Array, today: string): Promise<Read> {
  const lower = name.toLowerCase();
  if (isZip(bytes)) {
    if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm"))
      return fromTable(tableFromRows(await readXlsx(bytes)), "Excel");
    const bundle = await readFullExport(bytes, today);
    if (bundle) return { kind: "full", source: bundle.source, bundle };
    try {
      return fromTable(tableFromRows(await readXlsx(bytes)), "Excel");
    } catch {
      throw new Error("unknown_format");
    }
  }
  if (isSqlite(bytes)) return fromTables(backupTables(readSqlite(bytes)), "Database");
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("old_excel"); // .xls: save as .xlsx or CSV
  const { text } = decodeBytes(bytes);
  if (isOfx(text)) {
    const r = readOfx(text);
    return {
      kind: "rows",
      source: lower.endsWith(".qfx") ? "QFX" : "OFX",
      rows: r.rows,
      orders: ["dmy"],
      account: r.account,
      currency: r.currency,
      multi: false,
    };
  }
  if (isCamt(text)) {
    const r = readCamt(text);
    return {
      kind: "rows",
      source: "CAMT.053",
      rows: r.rows,
      orders: ["dmy"],
      account: r.account,
      currency: r.currency,
      multi: false,
    };
  }
  if (isMt940(text)) {
    const r = readMt940(text);
    return {
      kind: "rows",
      source: "MT940",
      rows: r.rows,
      orders: ["dmy"],
      account: r.account,
      currency: r.currency,
      multi: false,
    };
  }
  if (isQif(text)) {
    const r = readQif(text);
    const multi = r.rows.some((x) => x.account);
    return { kind: "rows", source: "QIF", rows: pairTransfers(r.rows), orders: r.orders, multi };
  }
  if (isXml(text)) return fromTables(backupTables(readXml(text)), "XML");
  return fromTable(readCsvTable(bytes), "CSV");
}

/** Reads QIF again in the order the person chose (when day and month both fit). */
export function rereadQif(bytes: Uint8Array, order: DateOrder): ImportRow[] {
  return pairTransfers(readQif(decodeBytes(bytes).text, order).rows);
}

// ---------- rules: the same everywhere (import, quick add, receipts) ----------

export type Rule = {
  contains: string;
  payee_id: string | null;
  category_id: string | null;
  sort: number;
};
export type PayeeLite = {
  id: string;
  name: string;
  aliases: string[];
  default_category_id: string | null;
};

/** The rule for this wording: lowest sort first, then the longest words. Matches the hub. */
export function pickRule(text: string, rules: Rule[]): Rule | null {
  const t = text.toLowerCase();
  return (
    [...rules]
      .filter((r) => r.contains && t.includes(r.contains.toLowerCase()))
      .sort((a, b) => a.sort - b.sort || b.contains.length - a.contains.length)[0] ?? null
  );
}

/** The payee whose name or other name appears in the wording (longest wins). */
export function matchPayee(text: string, payees: PayeeLite[]): PayeeLite | null {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, " ")} `;
  let best: PayeeLite | null = null;
  let len = 0;
  for (const p of payees)
    for (const n of [p.name, ...p.aliases]) {
      const w = n
        .toLowerCase()
        .replace(/[^a-z0-9à-ÿ]+/g, " ")
        .trim();
      if (w.length >= 3 && w.length > len && t.includes(` ${w} `)) {
        best = p;
        len = w.length;
      }
    }
  return best;
}

/**
 * Who it was and which category: a rule first; then a payee named in the wording (with its
 * usual category); then what the file said. `rule` says which rule was used.
 */
export function classify(
  row: { description: string; payee: string },
  ctx: { rules: Rule[]; payees: PayeeLite[] },
): { payee_id: string | null; category_id: string | null; rule: Rule | null } {
  const text = `${row.payee} ${row.description}`.trim();
  const rule = pickRule(text, ctx.rules);
  const named = row.payee
    ? ctx.payees.find((p) =>
        [p.name, ...p.aliases].some((n) => n.toLowerCase() === row.payee.toLowerCase()),
      )
    : undefined;
  const payee =
    (rule?.payee_id ? ctx.payees.find((p) => p.id === rule.payee_id) : null) ??
    named ??
    matchPayee(text, ctx.payees);
  return {
    payee_id: rule?.payee_id ?? payee?.id ?? null,
    category_id: rule?.category_id ?? payee?.default_category_id ?? null,
    rule,
  };
}
