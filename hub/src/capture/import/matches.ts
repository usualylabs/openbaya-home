// A list that says which old name becomes which of Money's, so hundreds needn't be picked by hand.
// Three columns: What (account, category, tag or payee), Old name, New name.
export type Match = { what: "account" | "category" | "tag" | "payee"; old: string; now: string };

/** "Food > Groceries" and "Food › Groceries" are the same place. */
export const catPath = (s: string) =>
  s
    .split(/\s*[›>]\s*/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(" › ");

/** The list's rows; an empty new name means leave it out. Null when it isn't such a list. */
export function readMatches(rows: string[][]): Match[] | null {
  const head = rows.findIndex(
    (r) =>
      /^what$/i.test(r[0]?.trim() ?? "") &&
      /^old/i.test(r[1]?.trim() ?? "") &&
      /^new/i.test(r[2]?.trim() ?? ""),
  );
  if (head < 0) return null;
  const out: Match[] = [];
  // Money writes '=… so Excel shows a name and never runs it.
  const name = (s = "") => s.trim().replace(/^'(?=[=+\-@])/, "");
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
