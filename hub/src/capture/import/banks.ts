// Bank files other than CSV (M13): OFX and QFX, QIF, CAMT.053 (XML) and MT940. Small readers
// written for the fields a family needs; read on the device, never on the hub.
import { dateOrders, parseAmount, parseDate, type DateOrder, type StatementRow } from "./csv";

/** A row from any reader. Apps' exports also name the account, category, tags and transfers. */
export type ImportRow = StatementRow & {
  account?: string;
  /** The other account of a transfer, when the file names it. */
  transfer_account?: string;
  /** One leg of a transfer whose other account isn't named (paired later). */
  transfer?: boolean;
  tags?: string[];
  note?: string;
  splits?: { category: string; amount_minor: number }[];
  status?: "pending" | "cleared" | "reconciled";
  /** For a transfer into another currency: what arrived. */
  received_minor?: number;
  /** A balance correction or opening balance, not spending. */
  adjustment?: boolean;
};

const blank = (line: number): ImportRow => ({
  line,
  date: null,
  amount_minor: null,
  description: "",
  payee: "",
  reference: "",
  balance_minor: null,
  currency: "",
  category: "",
  problems: [],
});

function check(r: ImportRow): ImportRow {
  if (!r.date) r.problems.push("no date");
  if (r.amount_minor === null) r.problems.push("no amount");
  else if (r.amount_minor === 0 && !r.splits?.length) r.problems.push("zero amount");
  return r;
}

const decodeXml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff)))
    .replace(/&amp;/g, "&")
    .trim();

// ---------- OFX and QFX (SGML or XML) ----------

export function isOfx(text: string): boolean {
  return /OFXHEADER|<OFX>/i.test(text.slice(0, 2000));
}

function ofxTag(block: string, tag: string): string {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i").exec(block);
  return m ? decodeXml(m[1]!) : "";
}

export function readOfx(text: string): { rows: ImportRow[]; account: string; currency: string } {
  const currency = ofxTag(text, "CURDEF").toUpperCase();
  const account = ofxTag(text, "ACCTID");
  const rows: ImportRow[] = [];
  const re = /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    const b = m[1]!;
    const r = blank(++n);
    const d = /^(\d{4})(\d{2})(\d{2})/.exec(ofxTag(b, "DTPOSTED"));
    r.date = d ? parseDate(`${d[1]}-${d[2]}-${d[3]}`) : null;
    const amt = ofxTag(b, "TRNAMT");
    r.amount_minor = parseAmount(amt, /,\d{1,2}$/.test(amt) ? "," : ".");
    r.payee = ofxTag(b, "NAME") || ofxTag(b, "PAYEE");
    r.description = [ofxTag(b, "NAME"), ofxTag(b, "MEMO")].filter(Boolean).join(" ");
    r.reference = ofxTag(b, "FITID") || ofxTag(b, "CHECKNUM") || ofxTag(b, "REFNUM");
    r.currency = (ofxTag(b, "CURRENCY") && ofxTag(b, "CURSYM")) || currency;
    rows.push(check(r));
  }
  return { rows, account, currency };
}

// ---------- QIF (Quicken, Microsoft Money, Moneydance, GnuCash, HomeBank…) ----------

export function isQif(text: string): boolean {
  return /^\s*!(Type|Account|Option)/im.test(text.slice(0, 500));
}

/** QIF dates: 12/25/2026, 25/12/2026, 12/25'26, 2026-12-25, 25.12.26. */
function qifDate(raw: string, order: DateOrder): string | null {
  return parseDate(raw.replace("'", "/").replace(/\s/g, ""), order);
}

export function readQif(
  text: string,
  order?: DateOrder,
): { rows: ImportRow[]; orders: DateOrder[] } {
  const lines = text.split(/\r?\n|\r/);
  type Rec = { [k: string]: string[] };
  const recs: { rec: Rec; account: string; line: number }[] = [];
  let account = "";
  let inAccount = false;
  let skip = false;
  let rec: Rec = {};
  let start = 1;
  lines.forEach((raw, i) => {
    const l = raw.trimEnd();
    if (!l) return;
    if (l.startsWith("!")) {
      const head = l.toLowerCase();
      inAccount = head.startsWith("!account");
      skip =
        /^!type:(cat|class|memorized|security|prices|invst)/.test(head) ||
        head.startsWith("!option");
      rec = {};
      start = i + 2;
      return;
    }
    if (l === "^") {
      if (inAccount) account = rec.N?.[0] ?? account;
      else if (!skip && Object.keys(rec).length) recs.push({ rec, account, line: start });
      rec = {};
      start = i + 2;
      return;
    }
    const k = l[0]!;
    (rec[k] ??= []).push(l.slice(1).trim());
  });
  // QIF comes from US software: month first when both fit (the person is still asked).
  const orders = dateOrders(
    recs.map((r) => (r.rec.D?.[0] ?? "").replace("'", "/").replace(/\s/g, "")),
  ).sort((a) => (a === "mdy" ? -1 : 1));
  const use = order ?? orders[0] ?? "mdy";
  const rows = recs.map(({ rec: q, account: acc, line }) => {
    const r = blank(line);
    r.date = qifDate(q.D?.[0] ?? "", use);
    r.amount_minor = parseAmount(
      (q.T ?? q.U)?.[0] ?? "",
      /,\d{2}$/.test((q.T ?? q.U)?.[0] ?? "") ? "," : ".",
    );
    r.payee = q.P?.[0] ?? "";
    r.description = [q.P?.[0], q.M?.[0]].filter(Boolean).join(" ");
    r.note = q.M?.[0] ?? "";
    r.reference = q.N?.[0] ?? "";
    if (acc) r.account = acc;
    const cat = q.L?.[0] ?? "";
    const t = /^\[(.+)\]$/.exec(cat);
    if (t) r.transfer_account = t[1]!;
    else r.category = cat.split("/")[0]!.replace(/:/g, " › ");
    if (q.C?.[0]) r.status = /^[xXrR]$/.test(q.C[0]) ? "reconciled" : "cleared";
    if (q.S?.length && q.$?.length) {
      r.splits = q.S.map((c, i) => ({
        category: c.replace(/:/g, " › "),
        amount_minor: parseAmount(q.$![i] ?? "") ?? 0,
      }));
      if (r.splits.some((s) => /^\[.*\]$/.test(s.category))) delete r.splits; // a split transfer: keep whole
    }
    return check(r);
  });
  return { rows, orders };
}

// ---------- CAMT.053 (ISO 20022 XML, common in Europe) ----------

export function isCamt(text: string): boolean {
  return /camt\.05[234]|<BkToCstmrStmt>/i.test(text.slice(0, 3000));
}

function xmlTag(block: string, path: string): string {
  let b = block;
  for (const t of path.split("/")) {
    const m = new RegExp(`<(?:\\w+:)?${t}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${t}>`).exec(b);
    if (!m) return "";
    b = m[1]!;
  }
  return decodeXml(b.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
}

export function readCamt(text: string): { rows: ImportRow[]; account: string; currency: string } {
  const account = xmlTag(text, "Acct/Id/IBAN") || xmlTag(text, "Acct/Id/Othr/Id");
  const currency = xmlTag(text, "Acct/Ccy").toUpperCase();
  const rows: ImportRow[] = [];
  const re = /<(?:\w+:)?Ntry>([\s\S]*?)<\/(?:\w+:)?Ntry>/g;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    const b = m[1]!;
    const r = blank(++n);
    r.date = parseDate(
      (xmlTag(b, "BookgDt/Dt") || xmlTag(b, "BookgDt/DtTm") || xmlTag(b, "ValDt/Dt")).slice(0, 10),
    );
    const amt = parseAmount(xmlTag(b, "Amt"));
    const sign = xmlTag(b, "CdtDbtInd") === "DBIT" ? -1 : 1;
    r.amount_minor = amt === null ? null : sign * Math.abs(amt);
    const ccy = /<(?:\w+:)?Amt[^>]*Ccy="([A-Z]{3})"/.exec(b);
    r.currency = ccy ? ccy[1]! : currency;
    const party =
      sign < 0
        ? xmlTag(b, "RltdPties/Cdtr/Nm") || xmlTag(b, "RltdPties/Cdtr/Pty/Nm")
        : xmlTag(b, "RltdPties/Dbtr/Nm") || xmlTag(b, "RltdPties/Dbtr/Pty/Nm");
    r.payee = party;
    r.description = [party, xmlTag(b, "RmtInf/Ustrd") || xmlTag(b, "AddtlNtryInf")]
      .filter(Boolean)
      .join(" ");
    r.reference = xmlTag(b, "AcctSvcrRef") || xmlTag(b, "Refs/EndToEndId") || xmlTag(b, "NtryRef");
    if (r.reference === "NOTPROVIDED") r.reference = "";
    if (xmlTag(b, "Sts") === "PDNG" || xmlTag(b, "Sts/Cd") === "PDNG") r.status = "pending";
    rows.push(check(r));
  }
  return { rows, account, currency };
}

// ---------- MT940 (SWIFT statements) ----------

export function isMt940(text: string): boolean {
  return /:20:[\s\S]*:61:/.test(text.slice(0, 5000)) && /:25:/.test(text);
}

export function readMt940(text: string): { rows: ImportRow[]; account: string; currency: string } {
  const account = (/:25:([^\r\n]+)/.exec(text)?.[1] ?? "").trim();
  const currency = /:60[FM]:[CD]\d{6}([A-Z]{3})/.exec(text)?.[1] ?? "";
  const rows: ImportRow[] = [];
  // Join continuation lines onto their tag.
  const tags: { tag: string; value: string; line: number }[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const m = /^:(\d{2}[A-Z]?):(.*)$/.exec(l);
    if (m) tags.push({ tag: m[1]!, value: m[2]!, line: i + 1 });
    else if (tags.length && l.trim() && l.trim() !== "-" && !/^-}?$/.test(l.trim()))
      tags[tags.length - 1]!.value += `\n${l}`;
  });
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i]!;
    if (t.tag !== "61") continue;
    const r = blank(t.line);
    const m =
      /^(\d{2})(\d{2})(\d{2})(\d{4})?(R?[CD])([A-Z])?(\d+,\d{0,2})(\w{4})?([^\n/]*)(?:\/\/([^\n]*))?([\s\S]*)$/.exec(
        t.value,
      );
    if (m) {
      r.date = parseDate(`20${m[1]}-${m[2]}-${m[3]}`);
      const amt = parseAmount(m[7]!, ",");
      const out = m[5] === "D" || m[5] === "RC";
      r.amount_minor = amt === null ? null : out ? -amt : amt;
      r.reference = (m[10] || m[9] || "").trim();
      if (r.reference === "NONREF") r.reference = "";
    }
    const next = tags[i + 1];
    if (next?.tag === "86") {
      const info = /\?\d\d/.test(next.value)
        ? next.value.replace(/\n/g, "")
        : next.value.replace(/\n/g, " ");
      // Structured ?20…?29 purpose and ?32/?33 name (German banks), else the plain text.
      const purpose = [...info.matchAll(/\?2\d([^?]*)/g)].map((x) => x[1]).join("");
      const name = [...info.matchAll(/\?3[23]([^?]*)/g)].map((x) => x[1]).join("");
      r.payee = name.trim();
      r.description = (purpose || name ? `${name} ${purpose}` : info).replace(/\s+/g, " ").trim();
    }
    r.currency = currency;
    rows.push(check(r));
  }
  return { rows, account, currency };
}
