// A list that says which old name becomes which of Money's, so hundreds needn't be picked by hand.
// Either three columns: What (account, category, tag or payee), Old name, New name;
// or a pair of columns for each kind: Old category, Old sub-category, New category, New sub-category…
import { parseCsv } from "./csv";
import { isZip, readZip, sheetRows } from "./zip";

export type Match = { what: "account" | "category" | "tag" | "payee"; old: string; now: string };

/** "Food > Groceries" and "Food › Groceries" are the same place. */
export const catPath = (s: string) =>
  s
    .split(/\s*[›>]\s*/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(" › ");

// Money writes '=… so Excel shows a name and never runs it.
const name = (s = "") => s.trim().replace(/^'(?=[=+\-@])/, "");

const KINDS: [Match["what"] | "sub", RegExp][] = [
  ["sub", /sub/],
  ["category", /categor/],
  ["account", /account/],
  ["payee", /payee|payer|merchant|shop/],
  ["tag", /tag|label/],
];

/** "Old category" is the category's old column; anything else is null. */
function columnOf(head: string): { side: "old" | "new"; kind: Match["what"] | "sub" } | null {
  const t = head.trim().toLowerCase();
  const side = /\b(old|from|previous)\b/.test(t)
    ? "old"
    : /\b(new|to|renamed)\b/.test(t)
      ? "new"
      : null;
  const kind = KINDS.find(([, re]) => re.test(t))?.[0];
  return side && kind ? { side, kind } : null;
}

/** A sheet with an old and a new column for each kind of name. */
function readPairs(rows: string[][]): Match[] | null {
  for (const [i, r] of rows.slice(0, 20).entries()) {
    const at = new Map<string, number>();
    r.forEach((c, n) => {
      const x = columnOf(c ?? "");
      if (x && !at.has(`${x.side} ${x.kind}`)) at.set(`${x.side} ${x.kind}`, n);
    });
    const kinds = (["category", "account", "payee", "tag"] as const).filter(
      (k) => at.has(`old ${k}`) && at.has(`new ${k}`),
    );
    if (!kinds.length) continue;
    const out: Match[] = [];
    for (const row of rows.slice(i + 1)) {
      const cell = (key: string) => name(at.has(key) ? row[at.get(key)!] : "");
      for (const what of kinds) {
        const old = cell(`old ${what}`);
        if (!old) continue;
        const now = cell(`new ${what}`);
        if (what !== "category") out.push({ what, old, now });
        else {
          const sub = (top: string, s: string) => catPath(top && s ? `${top} › ${s}` : top);
          out.push({
            what,
            old: sub(old, cell("old sub")),
            now: sub(now, cell("new sub")),
          });
        }
      }
    }
    return out;
  }
  return null;
}

/** A mapping file, CSV or Excel; in Excel every sheet that holds a list counts. */
export async function readMatchFile(bytes: Uint8Array): Promise<Match[] | null> {
  if (!isZip(bytes)) return readMatches(parseCsv(bytes));
  const files = await readZip(bytes);
  const lists = [...files.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((n) => readMatches(sheetRows(files, n).rows))
    .filter((x) => x !== null);
  return lists.length ? lists.flat() : null;
}

/** The list's rows; an empty new name means leave it out. Null when it isn't such a list. */
export function readMatches(rows: string[][]): Match[] | null {
  const head = rows.findIndex(
    (r) =>
      /^what$/i.test(r[0]?.trim() ?? "") &&
      /^old/i.test(r[1]?.trim() ?? "") &&
      /^new/i.test(r[2]?.trim() ?? ""),
  );
  if (head < 0) return readPairs(rows);
  const out: Match[] = [];
  for (const r of rows.slice(head + 1)) {
    const what = (r[0] ?? "").trim().toLowerCase();
    const old = name(r[1]);
    if (!old || !/^(account|category|tag|payee)$/.test(what)) continue;
    const now = name(r[2]);
    out.push({
      what: what as Match["what"],
      old: what === "category" ? catPath(old) : old,
      now: what === "category" ? catPath(now) : now,
    });
  }
  return out;
}
