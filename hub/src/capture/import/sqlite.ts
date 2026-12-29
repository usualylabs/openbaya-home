// Reads the tables of a SQLite database file (the backup many phone apps make). Read only, and only
// what an import needs: ordinary tables, whole. The file format: sqlite.org/fileformat2.html
export type DbValue = string | number | null;
export type DbTable = { name: string; columns: string[]; rows: DbValue[][] };

const MAGIC = "SQLite format 3\0";
const MAX_ROWS = 200_000;

export function isSqlite(b: Uint8Array): boolean {
  return b.length >= 100 && [...MAGIC].every((c, i) => b[i] === c.charCodeAt(0));
}

/** The column names in a CREATE TABLE, and which one is the row's own number. */
export function tableColumns(sql: string): { columns: string[]; rowid: number } {
  const body = sql.slice(sql.indexOf("(") + 1, sql.lastIndexOf(")"));
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let part = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "-" && body[i + 1] === "-") {
      while (i < body.length && body[i] !== "\n") i++;
      part += " ";
      continue;
    } else if (ch === "/" && body[i + 1] === "*") {
      const end = body.indexOf("*/", i + 2);
      i = end < 0 ? body.length : end + 1;
      part += " ";
      continue;
    } else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if (ch === "[") quote = "]";
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(part);
      part = "";
      continue;
    }
    part += ch;
  }
  parts.push(part);
  const columns: string[] = [];
  let rowid = -1;
  let keyed = "";
  for (const raw of parts) {
    const p = raw.trim();
    const key = /^(?:constraint\s+\S+\s+)?primary\s+key\s*\(\s*["'`[]?([^"'`\],)]+?)["'`\]]?\s*\)/i;
    if (key.test(p)) keyed = key.exec(p)![1]!;
    if (!p || /^(constraint\s|primary\s+key|unique\s*\(|check\s*\(|foreign\s+key)/i.test(p))
      continue;
    const m = /^(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|'([^']+)'|([^\s(]+))\s*([\s\S]*)$/.exec(p);
    if (!m) continue;
    if (/^integer\b[\s\S]*\bprimary\s+key\b/i.test(m[6]!)) rowid = columns.length;
    columns.push((m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5])!);
  }
  if (keyed && rowid < 0) {
    const i = columns.findIndex((c) => c.toLowerCase() === keyed.toLowerCase());
    const type = parts.find((p) =>
      p
        .trim()
        .replace(/^["'`[]/, "")
        .startsWith(columns[i] ?? "\0"),
    );
    if (type && /\binteger\b/i.test(type)) rowid = i;
  }
  return { columns, rowid };
}

/** Every ordinary table with rows. Throws "bad_database" for a damaged or locked file. */
export function readSqlite(bytes: Uint8Array): DbTable[] {
  if (!isSqlite(bytes)) throw new Error("bad_database");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = v.getUint16(16) === 1 ? 65536 : v.getUint16(16);
  if (size < 512 || size & (size - 1)) throw new Error("bad_database");
  const usable = size - bytes[20]!;
  const encoding = v.getUint32(56);
  const text = new TextDecoder(encoding === 2 ? "utf-16le" : encoding === 3 ? "utf-16be" : "utf-8");

  const varint = (p: number): [number, number] => {
    let n = 0n;
    for (let i = 0; i < 8; i++) {
      const b = bytes[p + i]!;
      n = (n << 7n) | BigInt(b & 0x7f);
      if (b < 0x80) return [Number(n), p + i + 1];
    }
    n = (n << 8n) | BigInt(bytes[p + 8]!);
    return [Number(BigInt.asIntN(64, n)), p + 9];
  };

  /** A row's whole record, following the pages a long one spills on to. */
  const payload = (p: number, total: number): Uint8Array => {
    const max = usable - 35;
    if (total <= max) return bytes.subarray(p, p + total);
    const min = Math.floor(((usable - 12) * 32) / 255) - 23;
    const k = min + ((total - min) % (usable - 4));
    const local = k <= max ? k : min;
    if (total > bytes.length) throw new Error("bad_database");
    const out = new Uint8Array(total);
    out.set(bytes.subarray(p, p + local));
    let at = local;
    let page = v.getUint32(p + local);
    while (at < total && page) {
      const start = (page - 1) * size;
      const part = bytes.subarray(start + 4, start + 4 + Math.min(usable - 4, total - at));
      if (!part.length) throw new Error("bad_database");
      out.set(part, at);
      at += part.length;
      page = v.getUint32(start);
    }
    return out;
  };

  const record = (b: Uint8Array): DbValue[] => {
    const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const vi = (p: number): [number, number] => {
      let n = 0;
      for (let i = 0; i < 8; i++) {
        n = n * 128 + (b[p + i]! & 0x7f);
        if (b[p + i]! < 0x80) return [n, p + i + 1];
      }
      return [n * 256 + b[p + 8]!, p + 9];
    };
    let [head, p] = vi(0);
    let at = head;
    const out: DbValue[] = [];
    while (p < head) {
      let type: number;
      [type, p] = vi(p);
      if (type === 0) out.push(null);
      else if (type <= 6) {
        const len = [0, 1, 2, 3, 4, 6, 8][type]!;
        if (len === 1) out.push(d.getInt8(at));
        else if (len === 2) out.push(d.getInt16(at));
        else if (len === 3) out.push(d.getInt8(at) * 65536 + d.getUint16(at + 1));
        else if (len === 4) out.push(d.getInt32(at));
        else if (len === 6) out.push(d.getInt16(at) * 2 ** 32 + d.getUint32(at + 2));
        else out.push(Number(d.getBigInt64(at)));
        at += len;
      } else if (type === 7) {
        out.push(d.getFloat64(at));
        at += 8;
      } else if (type === 8 || type === 9) out.push(type - 8);
      else {
        const len = (type - (type % 2 ? 13 : 12)) / 2;
        // Pictures and other binary data are no use to an import.
        out.push(type % 2 ? text.decode(b.subarray(at, at + len)) : null);
        at += len;
      }
    }
    return out;
  };

  const rows = (root: number): { id: number; values: DbValue[] }[] => {
    const out: { id: number; values: DbValue[] }[] = [];
    const seen = new Set<number>();
    const walk = (page: number) => {
      if (page < 1 || seen.has(page) || page * size > bytes.length + size - 1)
        throw new Error("bad_database");
      seen.add(page);
      const start = (page - 1) * size;
      const head = start + (page === 1 ? 100 : 0);
      const kind = bytes[head];
      const cells = v.getUint16(head + 3);
      if (kind === 5) {
        for (let i = 0; i < cells; i++) walk(v.getUint32(start + v.getUint16(head + 12 + i * 2)));
        walk(v.getUint32(head + 8));
      } else if (kind === 13) {
        for (let i = 0; i < cells; i++) {
          const [total, a] = varint(start + v.getUint16(head + 8 + i * 2));
          const [id, b] = varint(a);
          out.push({ id, values: record(payload(b, total)) });
          if (out.length > MAX_ROWS) throw new Error("too_big");
        }
      } else if (kind !== 2 && kind !== 10) throw new Error("bad_database");
    };
    walk(root);
    return out;
  };

  try {
    const tables: DbTable[] = [];
    for (const { values } of rows(1)) {
      const [type, name, , root, sql] = values;
      if (type !== "table" || !root || typeof sql !== "string") continue;
      if (/^(sqlite_|android_metadata$|room_master_table$)/i.test(String(name))) continue;
      const { columns, rowid } = tableColumns(sql);
      const found = rows(Number(root)).map(({ id, values: r }) =>
        columns.map((_, i) => (i === rowid ? (r[i] ?? id) : (r[i] ?? null))),
      );
      if (found.length) tables.push({ name: String(name), columns, rows: found });
    }
    return tables;
  } catch (e) {
    if (e instanceof Error && e.message === "too_big") throw e;
    throw new Error("bad_database"); // cut short, encrypted or damaged
  }
}
