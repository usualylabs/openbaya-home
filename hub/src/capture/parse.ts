// Capture parser (M3, issue #47): turns a pasted message, or text read from a PDF or photo,
// into a draft event. Free and offline: chrono-node for dates plus keyword rules. No network,
// no AI. Runs on the phone (bundled to public/vendor/capture.js) and on the hub (Alexa, M8).
// Unknown fields stay empty; the person checks the draft before anything is saved.
import * as chrono from "chrono-node";

import type { Kind } from "../events";
export type { Kind };

export interface PrepSuggestion {
  title: string;
  days_before: number;
}

export interface Draft {
  title: string;
  date: string | null; // YYYY-MM-DD, in the household's own calendar
  start_time: string | null; // HH:MM, 24-hour
  end_time: string | null;
  all_day: boolean;
  location: string | null;
  kind: Kind;
  amount: number | null; // pounds, e.g. renewal price
  provider: string | null; // renewals: who it is with; never policy or account numbers
  person_names: string[]; // household members named in the text
  /** A reply-by date found alongside the event ("requests until 2 December"). */
  deadline: { title: string; date: string } | null;
  prep: PrepSuggestion[];
}

export interface ParseOptions {
  /** Reference "now" for relative dates such as "next Tuesday". */
  now?: Date;
  /** Household members' names, to suggest who it's for. */
  people?: string[];
}

const KIND_RULES: [Kind, RegExp][] = [
  ["birthday", /\b(birthday|bday|b-day|(turns?|turning) \d+|\d+(st|nd|rd|th) party)\b/i],
  [
    "renewal",
    /\b(renew(al|s)?|policy|premium|expir(es|y)|auto-?renew|MOT|TV licen[cs]e|(road|vehicle|car) tax)\b/i,
  ],
  ["bin", /\b(bins?|recycling|refuse|waste collection|garden waste|food waste)\b/i],
  [
    "appointment",
    /\b(appointment|appt|gp|doctor|dentist|dental|hospital|clinic|surgery|optician|vaccin\w*|check-?up|physio)\b/i,
  ],
  [
    "observance",
    /\b(eid|diwali|ramadan|holi|navratri|pongal|onam|christmas day|easter|passover|hanukkah|vaisakhi|raksha bandhan|ganesh chaturthi)\b/i,
  ],
  [
    "school",
    /\b(school|inset|term|parents'? evening|parents and carers|pupils?|year \d+|nativity|teachers?|non-uniform|class|pta|nursery|sports day|half term|assembly|homework)\b/i,
  ],
  ["social", /\b(party|dinner|bbq|barbecue|drinks|playdate|play date|wedding|gathering|picnic)\b/i],
];

const PREP: Partial<Record<Kind, PrepSuggestion[]>> = {
  birthday: [
    { title: "Buy a present", days_before: 3 },
    { title: "Reply to the invite", days_before: 7 },
  ],
  renewal: [{ title: "Compare quotes", days_before: 30 }],
  appointment: [{ title: "Check what to bring", days_before: 1 }],
};

const GREETING =
  /^(hi|hello|hey|dear|good (morning|afternoon|evening))\b[^\n]*$|^(all|everyone|parents|carers)[,!]?$/i;
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const PLACE_LABEL = /^\s*(where|venue|location|address|place)\s*[:\-]\s*(.+)$/im;
const PLACE_AT =
  /\b(?:at|@) +((?:the +)?[A-Z][\w'.-]*(?: +(?:(?:&|and|of|the) +)?[A-Z][\w'.-]*){0,6})/;

const pad = (n: number) => String(n).padStart(2, "0");

// "Dr. Von" and "Dec. 1" are not the end of a sentence.
const ABBR_WORDS =
  "Dr|Mr|Mrs|Ms|Mx|Prof|St|Rd|Ave|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|[ap]\\.m|etc";
const ABBR = `(?<!\\b(?:${ABBR_WORDS}))`;
const SENTENCE_END = new RegExp(`(?<=[.!?])(?<!\\b(?:${ABBR_WORDS})\\.)\\s+(?=[A-Z(])`);
const CLAUSE_BREAK = new RegExp(`\\s*,\\s*|\\s[-–]\\s*|${ABBR}[.!?;]\\s`);

// Openings that say nothing about the event: "(Surgery) Alex, this is a reminder that you have an …".
const LEAD_INS = [
  /^\([^)]*\)\s*/,
  /^from:[^\n]*?(?=\bdear\b)/i,
  /^dear [^,\n]{1,40},\s*/i,
  /^[A-Z][a-z]+,\s+(?=this|you|just|please)/,
  /^(this is (just )?a (friendly )?reminder (that|of|for)|just a (quick )?reminder (that|of)?|reminder:?|re:)\s*/i,
  /^(you('| a)re (warmly )?invited to|please (join|come to)( us)?( for)?)\s*/i,
  /^please be aware that\s*/i,
  /^please find attached (a |an |the )?(flyer|letter|letters|information)?( for| about)?( an?| the)?( upcoming)?\s*/i,
  /^you have (been booked )?(a|an)\s+/i,
];

// The online meeting is the place: "at 1pm via Zoom".
const ONLINE = /\b(?:via|on|over|using)\s+(Zoom|Microsoft Teams|Teams|Google Meet|Skype)\b/i;
// "…for Christmas Jumper Day which will take place on…" names the event.
const TAKES_PLACE =
  /.*\b(?:for|on|called)\s+(.+?)\s+(?:which|that)\s+(?:will\s+)?(?:takes?|is taking)\s+place\b/i;
const FORM = /\bform to (?:complete|fill in|fill out|sign)(?: for)?:?\s+(.+)/i;
// A date after these words is when something is due, not when it happens.
const DEADLINE_BEFORE =
  /\b(until|by|before|deadline:?|no later than|closes?(?: on)?|due(?: by| on)?)\s+(?:the\s+)?(?:on\s+)?$/i;
const DEADLINE_TITLES: [RegExp, string][] = [
  [/\brequest/i, "Send request"],
  [/\b(reply|respond|rsvp)/i, "Reply"],
  [/\bbook/i, "Book"],
  [/\b(pay|payment)/i, "Pay"],
  [/\bform\b/i, "Return the form"],
  [/\b(sign up|register|enrol)/i, "Sign up"],
];

export function pickKind(text: string): Kind {
  for (const [kind, rule] of KIND_RULES) if (rule.test(text)) return kind;
  return "other";
}

/** Lines and sentences, without greetings such as "Hi all!" or "Dear parents,". */
function segments(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((l) => l.split(SENTENCE_END))
    .map((s) => s.trim())
    .filter((s) => s && !GREETING.test(s));
}

function pickLocation(text: string): string | null {
  const online = ONLINE.exec(text);
  if (online) return online[1]!;
  const labelled = PLACE_LABEL.exec(text);
  if (labelled) return labelled[2]!.trim().slice(0, 200);
  const withPostcode = segments(text).find((l) => POSTCODE.test(l));
  if (withPostcode) {
    const end = POSTCODE.exec(withPostcode)!;
    const upto = withPostcode.slice(0, end.index + end[0].length);
    const at = upto.lastIndexOf(" at ");
    return (at >= 0 ? upto.slice(at + 4) : upto)
      .replace(/^[^\w]+/, "")
      .trim()
      .slice(0, 200);
  }
  const at = PLACE_AT.exec(text);
  // "…Wellbeing Hub. View your appointment" ends at the full stop; "St. George's" does not.
  return at
    ? at[1]!
        .split(/(?<!\b(?:St|Dr|Mt))\.\s/)[0]!
        .replace(/[.,]+$/, "")
        .trim()
        .slice(0, 200)
    : null;
}

// What a renewal is for, as a title: "Car insurance renewal".
const RENEWED =
  /\b((?:car|home|contents|buildings|pet|travel|life|van|motorbike|breakdown|health|gadget)\s+insurance|MOT|TV licen[cs]e|(?:road|vehicle|car)\s+tax|passport|driving licen[cs]e|broadband|mobile contract|boiler cover|home emergency cover|warranty|membership|subscription)\b/i;
// "policy with Acme Insure", "from Direct Line"; a short letterhead otherwise.
const PROVIDER = /\b(?:with|from|by)\s+((?:[A-Z][\w&'.-]*|&)(?:\s+(?:[A-Z][\w&'.-]*|&)){0,3})/;

function pickRenewal(text: string): { title: string | null; provider: string | null } {
  const thing = RENEWED.exec(text)?.[1];
  const name = thing
    ?.toLowerCase()
    .replace(/\bmot\b/, "MOT")
    .replace(/\btv\b/, "TV");
  const title = name ? `${name[0]!.toUpperCase()}${name.slice(1)} renewal` : null;
  let provider = PROVIDER.exec(text)?.[1] ?? null;
  if (!provider) {
    const head = text.split("\n")[0]!.trim();
    if (
      head.length <= 40 &&
      /^[A-Z]/.test(head) &&
      !/\d/.test(head) &&
      !/\b(your|dear|hi)\b/i.test(head)
    )
      provider = head;
  }
  // A provider is a name, not "Last" or "Your" from the start of a sentence.
  if (provider && /^(Last|Your|The|This|Next|We|You)\b/.test(provider)) provider = null;
  return { title, provider };
}

function pickAmount(text: string): number | null {
  const m = /£\s?(\d[\d,]*(?:\.\d{1,2})?)/.exec(text);
  return m ? Number(m[1]!.replace(/,/g, "")) : null;
}

function pickTitle(
  text: string,
  dateText: string | null,
  location: string | null,
  kind: Kind,
): string {
  const lines = segments(text).filter((l) => !PLACE_LABEL.test(l) && !/^when\s*:/i.test(l));
  // In a letter the first line is often the letterhead; the line holding the date
  // ("Christmas Jumper Day is on Friday 18 December") says what is happening.
  let first = (dateText && lines.find((l) => l.includes(dateText))) || lines[0] || "";
  // A first line that is only the date says nothing about what it is.
  if (dateText && first.replace(dateText, "").replace(/[^a-z]/gi, "").length < 4)
    first = lines[1] ?? first;
  const form = FORM.exec(text);
  const named = TAKES_PLACE.exec(first);
  let title = form ? `Form: ${form[1]}` : named ? named[1]! : first;
  // The date and place become clause breaks, so what's left reads as the name of the thing.
  for (const cut of [dateText, location]) if (cut) title = title.replace(cut, ", ");
  title = tidy(stripLeadIns(title.replace(/\s+/g, " ").replace(/^[\s,.!:;-]+/, "")));
  if (!title) title = kind === "other" ? "" : kind[0]!.toUpperCase() + kind.slice(1);
  return title;
}

function stripLeadIns(title: string): string {
  for (let before = ""; before !== title;) {
    before = title;
    for (const lead of LEAD_INS) title = title.replace(lead, "");
  }
  return title;
}

/** First clause, without trailing joining words, capitalised, at most 80 characters. */
function tidy(title: string): string {
  // Keep the first clause: "Non-uniform day, £1 donation" is "Non-uniform day".
  const clause = title.split(CLAUSE_BREAK)[0]!;
  if (clause.replace(/[^a-z]/gi, "").length >= 4) title = clause;
  title = title
    .replace(/[\s,.!:;-]+$/, "")
    .replace(
      /(\s+(on|at|from|this|next|for|is|by|to|now|will|be|been|has|have|moves?|moved|changes?|changed|reminder)\b[\s,.!:;-]*)+$/i,
      "",
    )
    .trim();
  if (title.length > 80) title = `${title.slice(0, 79).replace(/\s+\S*$/, "")}…`;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** True when a and b differ by one letter swapped, added or dropped. */
function nearlySame(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i)
  );
}

/**
 * Tidies text read from a photo or PDF: sentences wrapped across lines are joined
 * again, and common misreadings ("0ct", "pecember", "2"d", "1at 11a.m.") are fixed.
 */
export function cleanScanned(input: string): string {
  const blocks = input
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const avg = lines.reduce((n, l) => n + l.length, 0) / (lines.length || 1);
      // Short lines (a letterhead, a list) keep their breaks; wrapped prose is joined.
      if (lines.length < 2 || avg < 20) return lines.join("\n");
      return lines.reduce((acc, l) => (/[A-Za-z0-9]-$/.test(acc) ? acc + l : `${acc} ${l}`));
    });
  return blocks
    .join("\n\n")
    .replace(/\b0ct\b/g, "Oct")
    .replace(/\b[a-z]{4,9}\b/gi, (w) => {
      const lower = w.toLowerCase();
      if (MONTHS.includes(lower)) return w;
      const month = MONTHS.find((m) => m.length >= 5 && nearlySame(lower, m));
      return month ? month[0]!.toUpperCase() + month.slice(1) : w;
    })
    .replace(
      /(\d)\s*["”'’]\s*(st|nd|rd|th|d)\b/gi,
      (_, d: string, s: string) =>
        d +
        (s.toLowerCase() === "d" ? (d.endsWith("2") ? "nd" : d.endsWith("3") ? "rd" : "th") : s),
    )
    .replace(/(\d)(at)\b/g, "$1 $2")
    .replace(/(\d)([ap])\.?m\.?(?=\W|$)/gi, "$1 $2m")
    .replace(/[|]\s*$/gm, "")
    .trim();
}

function isoDate(c: chrono.ParsedComponents): string {
  return `${c.get("year")}-${pad(c.get("month")!)}-${pad(c.get("day")!)}`;
}

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

function timeOf(c: chrono.ParsedComponents | null | undefined): string | null {
  if (!c || !c.isCertain("hour")) return null;
  return `${pad(c.get("hour")!)}:${pad(c.get("minute") ?? 0)}`;
}

/**
 * The times a family means: "at 2" is two in the afternoon, and "10 to 2" ends then. Only when
 * nothing says otherwise: "2am", "02:00" and "6 in the morning" stay as written.
 */
function timesOf(r: chrono.ParsedResult | undefined): [string | null, string | null] {
  const start = timeOf(r?.start);
  const end = timeOf(r?.end);
  if (!r || !start) return [start, end];
  const asWritten = /\b0\d[:.]?\d|\bmorning\b|\bnight\b/i.test(r.text);
  const hour = (t: string) => Number(t.slice(0, 2));
  const later = (t: string) => pad(hour(t) + 12) + t.slice(2);
  const plain = (c: chrono.ParsedComponents) => !asWritten && !c.isCertain("meridiem");
  const from = plain(r.start) && hour(start) >= 1 && hour(start) <= 6 ? later(start) : start;
  if (!end) return [from, null];
  const to = plain(r.end!) && hour(end) < 12 && end <= from ? later(end) : end;
  return [from, to];
}

const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const SPOKEN_HOURS = "one two three four five six seven eight nine ten eleven twelve".split(" ");

/** Ways of saying a day or a time that the date library doesn't read, in words that it does. */
function plainer(text: string, now: Date): string {
  const hourOf = (h: string) => SPOKEN_HOURS.indexOf(h.toLowerCase()) + 1 || Number(h);
  return (
    text
      // "half past 4", "quarter to five"
      .replace(
        new RegExp(
          `\\b(half|(?:a )?quarter|five|ten|twenty(?:[- ]five)?|\\d{1,2})(?: minutes)? (past|to) (\\d{1,2}|${SPOKEN_HOURS.join("|")})\\b(?![:.]\\d|\\s*[-–])`,
          "gi",
        ),
        (all, part: string, way: string, h: string) => {
          const p = part.toLowerCase();
          const words: Record<string, number> = { five: 5, ten: 10, twenty: 20, half: 30 };
          const mins = p.includes("quarter")
            ? 15
            : (words[p] ?? (/^twenty/.test(p) ? 25 : Number(p)));
          const to = way.toLowerCase() === "to";
          const hour = hourOf(h);
          // "10 to 2" is a stretch of time, "half to" is nothing, and hours stop at 12.
          if (
            hour < 1 ||
            hour > 12 ||
            mins > 30 ||
            (to && (p === "half" || !/quarter|minutes|five|twenty/i.test(all)))
          )
            return all;
          return to ? `${hour === 1 ? 12 : hour - 1}:${pad(60 - mins)}` : `${hour}:${pad(mins)}`;
        },
      )
      // "on the 3rd", "Tuesday the 3rd": the next one, on that weekday if one was said.
      .replace(
        new RegExp(
          `\\b(on|by|until|before|${WEEKDAY}) the (\\d{1,2})(?:st|nd|rd|th)\\b(?!\\s*(?:of\\b|floor|street|avenue|road|birthday|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))`,
          "gi",
        ),
        (all, lead: string, d: string) => {
          const day = Number(d);
          const wanted = /day$/i.test(lead)
            ? ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(
                lead.slice(0, 3).toLowerCase(),
              )
            : null;
          const found: Date[] = [];
          for (let m = 0; m < 13; m++) {
            const at = new Date(now.getFullYear(), now.getMonth() + m, day);
            if (at.getDate() !== day || (m === 0 && day < now.getDate())) continue;
            found.push(at);
          }
          const at = found.find((x) => x.getDay() === wanted) ?? found[0];
          if (!at) return all;
          const month = MONTHS[at.getMonth()]!;
          return `${lead} ${day} ${month[0]!.toUpperCase()}${month.slice(1)} ${at.getFullYear()}`;
        },
      )
  );
}
/** "Parents' evening on Tuesday" names an event, not a time of day. The same length, so places match. */
const eventNames = (text: string) =>
  text.replace(
    new RegExp(
      `(?<!\\b(?:${WEEKDAY}|this|tomorrow|in the|every|that)\\s)\\b(evening|night|afternoon|morning)(?=\\s+(?:on\\s+)?${WEEKDAY}\\b)`,
      "gi",
    ),
    (w) => "x".repeat(w.length),
  );

export function parseCapture(input: string, opts: ParseOptions = {}): Draft {
  const now = opts.now ?? new Date();
  const text = plainer(input.slice(0, 20000), now)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    // "13 Dec, 10-11am" would read as the year 2010: a comma before a time means "at".
    .replace(
      /,\s*(?=\d{1,2}(?:[:.]\d{2})?\s*(?:[-–]\s*\d{1,2}(?:[:.]\d{2})?\s*)?(?:am|pm)\b)/gi,
      " at ",
    )
    .trim()
    .slice(0, 20000);
  const results = chrono.en.GB.parse(eventNames(text), now, { forwardDate: true });
  // Prefer the first mention that names a day; times alone ("at 3pm") attach to it.
  // "Requests until Wednesday 2nd December" is a deadline: the event is the other date.
  const days = results.filter((r) => r.start.isCertain("day") || r.start.isCertain("weekday"));
  const isDeadline = (r: chrono.ParsedResult) =>
    DEADLINE_BEFORE.test(text.slice(Math.max(0, r.index - 40), r.index));
  const dated = days.find((r) => !isDeadline(r)) ?? days[0];
  const due = days.find((r) => r !== dated && isDeadline(r) && r.index !== dated?.index);
  const timed =
    dated && timeOf(dated.start)
      ? dated
      : results.find((r) => r !== dated && timeOf(r.start) && !r.start.isCertain("day"));
  const date = dated ? isoDate(dated.start) : null;
  let deadline: Draft["deadline"] = null;
  if (due && date) {
    const line = segments(text).find((l) => l.includes(due.text)) ?? "";
    const title = DEADLINE_TITLES.find(([re]) => re.test(line))?.[1] ?? "Deadline";
    deadline = { title, date: isoDate(due.start) };
  }
  const [startTime, endTime] = timesOf(timed);

  const kind = pickKind(text);
  const names = (opts.people ?? []).filter((p) =>
    new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text),
  );
  const location =
    kind === "bin" || kind === "observance" || kind === "renewal" ? null : pickLocation(text);
  const renewal = kind === "renewal" ? pickRenewal(text) : null;
  return {
    title: renewal?.title ?? pickTitle(text, dated?.text ?? null, location, kind),
    date,
    start_time: startTime,
    end_time: endTime,
    all_day: Boolean(date && !startTime),
    location,
    kind,
    amount: kind === "renewal" ? pickAmount(text) : null,
    provider: renewal?.provider ?? null,
    person_names: names,
    deadline,
    // A deadline before the event becomes a prep item, due on the day it says.
    prep: [
      ...(deadline && date && daysBetween(deadline.date, date) > 0
        ? [{ title: deadline.title, days_before: daysBetween(deadline.date, date) }]
        : []),
      ...(PREP[kind] ?? []),
    ],
  };
}
