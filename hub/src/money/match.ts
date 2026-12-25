// Which waiting receipt, and which entry already in Money, a bank line is. Nothing here touches
// the database, so every rule can be tried by itself (see test/money-weekly.test.ts).
//
// A receipt joins by itself only when there's one sensible answer: the exact amount, from the
// receipt's day up to five days later (banks are often slow), and nothing else that could be it.
// Anything less certain is offered, never done.

export interface Line {
  date: string;
  /** As on the statement: below zero is money out. */
  amount_minor: number;
  /** The bank's wording, with the shop's name when the family gave one. */
  text: string;
  payee_id?: string | null;
}
export interface Waiting {
  id: string;
  date: string;
  amount_minor: number | null;
  refund: boolean;
  shop: string | null;
  payee_id: string | null;
}
export interface Held {
  id: string;
  date: string;
  amount_minor: number; // signed, as on this account
  payee_id: string | null;
  transfer: boolean;
  /** Between two currencies: this side may have been worked out from a rate, so near enough counts. */
  approx?: boolean;
}
export interface Match {
  /** The receipt that is this line. */
  sure: string | null;
  /** Receipts that might be, the likeliest first. */
  maybe: string[];
}

export const MOST_DAYS = 5;
const DAY = 86400000;
const days = new Map<string, number>();
/** A date as a day number, each worked out once. */
function dayNo(d: string): number {
  let n = days.get(d);
  if (n === undefined) {
    if (days.size > 5000) days.clear();
    days.set(d, (n = Date.parse(d) / DAY));
  }
  return n;
}
export const gap = (from: string, to: string) => dayNo(to) - dayNo(from);

/** Words in shop names and bank lines that say nothing about which shop it is. */
const COMMON = new Set(
  "cafe coffee restaurant bar pub market supermarket bakery pharmacy garage hotel kitchen house city centre center express local the and ltd limited plc llp inc com www gbr card visa debit credit contactless payment purchase pos store stores shop online direct uk co gb london services service".split(
    " ",
  ),
);
const said = new Map<string, string[]>();
/** The telling words of a name or a bank line, kept so a long statement works each out once. */
function wordsOf(s: string): string[] {
  let w = said.get(s);
  if (!w) {
    if (said.size > 5000) said.clear();
    said.set(s, (w = split(s)));
  }
  return w;
}
const split = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !COMMON.has(w));

/**
 * Whether the bank's wording names this shop. Banks cut names short and run them together
 * ("GREENLEAFMKT", "SUMUP *BOBS CA"), so a word that starts another of four letters or more counts.
 */
export function sameShop(line: Line, w: Pick<Waiting, "shop" | "payee_id">): boolean {
  if (line.payee_id && w.payee_id) return line.payee_id === w.payee_id;
  if (!w.shop) return false;
  const bank = wordsOf(line.text);
  return wordsOf(w.shop).some((s) =>
    bank.some(
      (b) => b === s || (Math.min(b.length, s.length) >= 4 && (b.startsWith(s) || s.startsWith(b))),
    ),
  );
}

/** Both shops are known, and they aren't the same one. */
const otherShop = (line: Line, w: Pick<Waiting, "payee_id">) =>
  !!line.payee_id && !!w.payee_id && line.payee_id !== w.payee_id;

interface Pair {
  line: number;
  w: Waiting;
  days: number;
  shop: boolean;
}

/** Each bank line's receipt. `lines` that can't have one are passed as null. */
export function matchReceipts(lines: (Line | null)[], waiting: Waiting[]): Match[] {
  const out: Match[] = lines.map(() => ({ sure: null, maybe: [] }));
  const byAmount = new Map<number, Waiting[]>();
  for (const w of waiting) {
    if (!w.amount_minor) continue;
    const signed = w.refund ? w.amount_minor : -w.amount_minor;
    byAmount.set(signed, [...(byAmount.get(signed) ?? []), w]);
  }
  const usedLine = new Set<number>();
  const usedReceipt = new Set<string>();
  const groups = new Map<number, Pair[]>();
  lines.forEach((l, i) => {
    if (!l) return;
    for (const w of byAmount.get(l.amount_minor) ?? []) {
      const days = gap(w.date, l.date);
      if (days < 0 || days > MOST_DAYS || otherShop(l, w)) continue;
      const g = groups.get(l.amount_minor) ?? [];
      g.push({ line: i, w, days, shop: sameShop(l, w) });
      groups.set(l.amount_minor, g);
    }
  });
  const take = (p: Pair) => {
    out[p.line]!.sure = p.w.id;
    usedLine.add(p.line);
    usedReceipt.add(p.w.id);
  };
  /** A round sum and another name: a coffee and a bus fare are often both £5.00, so it's offered. */
  const round = (p: Pair) => !!p.w.shop && !p.shop && p.w.amount_minor! % 100 === 0;
  const free = (p: Pair) => !usedLine.has(p.line) && !usedReceipt.has(p.w.id);
  for (const all of groups.values()) {
    // The shop's name first; then whatever is left with only one answer.
    for (const named of [true, false]) {
      for (let again = true; again;) {
        again = false;
        const pairs = all.filter((p) => free(p) && (p.shop || (!named && !round(p))));
        for (const p of pairs) {
          if (!free(p)) continue;
          const mine = pairs.filter((x) => free(x) && x.line === p.line);
          const theirs = pairs.filter((x) => free(x) && x.w.id === p.w.id);
          if (mine.length === 1 && theirs.length === 1) {
            take(p);
            again = true;
          }
        }
        if (again || !named) continue;
        // The same shop and price more than once (two bus fares): as many lines as receipts are
        // the same purchases in the same order.
        for (const p of pairs) {
          const lineIds = [...new Set(pairs.filter((x) => x.w.id === p.w.id).map((x) => x.line))];
          const receipts = [
            ...new Map(
              pairs.filter((x) => lineIds.includes(x.line)).map((x) => [x.w.id, x.w]),
            ).values(),
          ];
          const whole = pairs.filter(
            (x) => lineIds.includes(x.line) || receipts.some((r) => r.id === x.w.id),
          );
          if (
            lineIds.length < 2 ||
            lineIds.length !== receipts.length ||
            whole.length !== lineIds.length * receipts.length
          )
            continue;
          lineIds.sort((a, b) => lines[a]!.date.localeCompare(lines[b]!.date) || a - b);
          receipts.sort((a, b) => a.date.localeCompare(b.date));
          lineIds.forEach((line, k) =>
            take(whole.find((x) => x.line === line && x.w.id === receipts[k]!.id)!),
          );
          again = true;
          break;
        }
      }
    }
  }

  // The rest: offered, the likeliest first.
  lines.forEach((l, i) => {
    if (!l || usedLine.has(i)) return;
    const close = (w: Waiting): number | null => {
      if (usedReceipt.has(w.id)) return null;
      const days = gap(w.date, l.date);
      if (days < -3 || days > 14) return null;
      if (!w.amount_minor)
        // The total couldn't be read: only the shop can say.
        return days >= 0 && days <= MOST_DAYS && !w.refund === l.amount_minor < 0 && sameShop(l, w)
          ? 40 + days
          : null;
      const signed = w.refund ? w.amount_minor : -w.amount_minor;
      if (signed === l.amount_minor)
        return (sameShop(l, w) ? 0 : otherShop(l, w) ? 30 : 10) + Math.abs(days);
      // A tip, or a card abroad: near enough, at the same shop.
      if (Math.sign(signed) !== Math.sign(l.amount_minor) || days < 0 || days > MOST_DAYS)
        return null;
      const more = l.amount_minor / signed;
      return more >= 0.95 && more <= 1.25 && sameShop(l, w) ? 20 + days : null;
    };
    out[i]!.maybe = waiting
      .map((w) => [w.id, close(w)] as const)
      .filter((x): x is readonly [string, number] => x[1] !== null)
      .sort((a, b) => a[1] - b[1])
      .slice(0, 5)
      .map((x) => x[0]);
  });
  return out;
}

/**
 * Lines that look like one imported before under other wording: the bank's file was of another kind
 * that time, or it has reworded the line since. Asked about, because it may be a second purchase.
 * The very same words on another day are a new purchase: the bank's own wording didn't change.
 */
export function matchLike(
  lines: (Line | null)[],
  pool: { id: string; date: string; amount_minor: number; text: string }[],
): (string | null)[] {
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); // prettier-ignore
  const byAmount = new Map<number, typeof pool>();
  for (const e of pool) byAmount.set(e.amount_minor, [...(byAmount.get(e.amount_minor) ?? []), e]);
  const used = new Set<string>();
  return lines.map((l) => {
    if (!l) return null;
    const words = split(l.text);
    const hit = (byAmount.get(l.amount_minor) ?? [])
      .filter((e) => !used.has(e.id) && Math.abs(gap(e.date, l.date)) <= 3)
      .filter((e) => e.date === l.date || plain(e.text) !== plain(l.text))
      .filter((e) => {
        const theirs = split(e.text);
        return (
          !words.length ||
          !theirs.length ||
          words.some((w) => theirs.some((t) => t.startsWith(w) || w.startsWith(t)))
        );
      })
      .sort((a, b) => Math.abs(gap(a.date, l.date)) - Math.abs(gap(b.date, l.date)))[0];
    if (hit) used.add(hit.id);
    return hit?.id ?? null;
  });
}

/**
 * Entries already in Money that these lines are: typed, spoken or from a receipt, or the other
 * side of a transfer. One entry is one line, the closest first; the same shop beats a closer day.
 */
export function matchHeld(lines: (Line | null)[], held: Held[]): (string | null)[] {
  const byAmount = new Map<number, Held[]>();
  for (const e of held) byAmount.set(e.amount_minor, [...(byAmount.get(e.amount_minor) ?? []), e]);
  const abroad = held.filter((e) => e.transfer && e.approx);
  const pairs: { line: number; id: string; score: number }[] = [];
  lines.forEach((l, i) => {
    if (!l) return;
    const near = abroad.filter(
      (e) =>
        e.amount_minor !== l.amount_minor &&
        Math.abs(e.amount_minor - l.amount_minor) <= Math.abs(l.amount_minor) * 0.05,
    );
    for (const e of [...(byAmount.get(l.amount_minor) ?? []), ...near]) {
      const days = gap(e.date, l.date);
      const far = Math.abs(days);
      if (e.transfer ? far > 3 : days < -1 || days > MOST_DAYS) continue;
      // A day or two apart it's the same payment whoever it says; later, a different shop isn't.
      const differs = !!l.payee_id && !!e.payee_id && l.payee_id !== e.payee_id;
      if (differs && far > 1) continue;
      const same = !!l.payee_id && l.payee_id === e.payee_id;
      pairs.push({
        line: i,
        id: e.id,
        score: far + (same ? 0 : differs ? 20 : 10) + (e.amount_minor === l.amount_minor ? 0 : 50),
      });
    }
  });
  pairs.sort((a, b) => a.score - b.score || a.line - b.line);
  const out: (string | null)[] = lines.map(() => null);
  const used = new Set<string>();
  for (const p of pairs)
    if (out[p.line] === null && !used.has(p.id)) {
      out[p.line] = p.id;
      used.add(p.id);
    }
  return out;
}
