// Any other XML file as tables: the element that repeats is a row, what's inside it the columns.
import type { DbTable } from "./sqlite";

type Node = { name: string; attrs: [string, string][]; kids: Node[]; text: string };

const plain = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (all, e: string) => {
    const known: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
    if (e[0] !== "#") return known[e.toLowerCase()] ?? all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });
const local = (n: string) => n.replace(/^.*:/, "");

export function isXml(text: string): boolean {
  return /^\s*<(\?xml|!--|[A-Za-z_])/.test(text) && !/^\s*<(!doctype )?html/i.test(text);
}

/** A small reader: no outside files or made-up entities are ever followed. */
export function parseXml(text: string): Node {
  const root: Node = { name: "", attrs: [], kids: [], text: "" };
  const open = [root];
  const re =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  for (const m of text.matchAll(re)) {
    const top = open[open.length - 1]!;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[5] !== undefined) top.text += plain(m[5]);
    else if (m[2] !== undefined) {
      if (open.length < 2 || top.name !== local(m[2])) throw new Error("bad_xml");
      open.pop();
    } else if (m[3] !== undefined) {
      const inner = m[4] ?? "";
      const node: Node = {
        name: local(m[3]),
        attrs: [...inner.matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [
          local(a[1]!),
          plain(a[2] ?? a[3] ?? ""),
        ]),
        kids: [],
        text: "",
      };
      top.kids.push(node);
      if (!/\/\s*$/.test(inner)) open.push(node);
      if (open.length > 200) throw new Error("bad_xml");
    }
  }
  if (open.length !== 1 || root.kids.length !== 1) throw new Error("bad_xml");
  return root.kids[0]!;
}

/** Tables found in the file. Throws "settings_file" for an Android app's saved settings. */
export function readXml(text: string): DbTable[] {
  const root = parseXml(text);
  if (
    root.name === "map" &&
    root.kids.every((k) => /^(string|int|long|float|boolean|set)$/.test(k.name))
  )
    throw new Error("settings_file");

  // Excel's own XML spreadsheets: Worksheet, Table, Row, Cell.
  if (root.name === "Workbook") {
    const out: DbTable[] = [];
    for (const ws of root.kids.filter((k) => k.name === "Worksheet")) {
      const rows = (ws.kids.find((k) => k.name === "Table")?.kids ?? [])
        .filter((k) => k.name === "Row")
        .map((r) => {
          const cells: string[] = [];
          for (const c of r.kids.filter((k) => k.name === "Cell")) {
            const at = Number(c.attrs.find(([n]) => n === "Index")?.[1] ?? 0);
            while (at > 0 && at <= 1000 && cells.length < at - 1) cells.push("");
            cells.push(all(c).trim());
          }
          return cells;
        })
        .filter((r) => r.some(Boolean));
      if (rows.length > 1)
        out.push({
          name: ws.attrs.find(([n]) => n === "Name")?.[1] ?? "Sheet",
          columns: rows[0]!,
          rows: rows.slice(1),
        });
    }
    return out;
  }

  const groups = new Map<string, Map<string, string>[]>();
  const walk = (n: Node) => {
    for (const k of n.kids) {
      const row = new Map<string, string>();
      fill(k, "", row);
      // A row has several facts. What only holds other rows isn't one.
      if (row.size >= 2 && !holdsRows(k)) {
        const list = groups.get(k.name);
        if (list) list.push(row);
        else groups.set(k.name, [row]);
      }
      if (k.kids.some((x) => x.kids.length || x.attrs.length > 1)) walk(k);
    }
  };
  walk({ name: "", attrs: [], kids: [root], text: "" });
  const out: DbTable[] = [];
  for (const [name, rows] of groups) {
    const columns = [...new Set(rows.flatMap((r) => [...r.keys()]))];
    if (columns.length > 60) continue; // a wrapper around the real rows
    out.push({ name, columns, rows: rows.map((r) => columns.map((c) => r.get(c) ?? null)) });
  }
  return out;
}

/** Somewhere inside it, elements with several facts repeat. */
function holdsRows(n: Node): boolean {
  const deep = n.kids.filter((x) => x.kids.length || x.attrs.length > 1);
  return new Set(deep.map((x) => x.name)).size < deep.length || deep.some(holdsRows);
}

function all(n: Node): string {
  return n.text + n.kids.map(all).join("");
}
/** An element's attributes and the plain elements inside it, as named values. */
function fill(n: Node, path: string, row: Map<string, string>) {
  const put = (k: string, v: string) => {
    const t = v.trim();
    if (!t) return;
    if (row.size < 200) row.set(k, row.has(k) ? `${row.get(k)}, ${t}` : t);
  };
  for (const [k, v] of n.attrs) if (!/^xmlns/.test(k)) put(path ? `${path} ${k}` : k, v);
  if (!n.kids.length && path) return put(path, n.text);
  for (const k of n.kids) fill(k, k.name, row);
}
