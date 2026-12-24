// iCloud calendars over CalDAV (issues #7, #9), read only. The person makes an
// app-specific password at account.apple.com; it is stored encrypted like ICS links.
// Workers have no XML parser, so the small part of WebDAV used here is read by pattern.

export const ICLOUD = "https://caldav.icloud.com/";

export interface CaldavAuth {
  user: string;
  pass: string;
}

export interface CaldavCalendar {
  url: string;
  name: string;
  colour: string | null;
}

let fetcher: typeof fetch = (input, init) => fetch(input, init);
/** Tests swap in a fake server. */
export function setCaldavFetch(f: typeof fetch): void {
  fetcher = f;
}

/** Only Apple's own servers are ever contacted, so a stored URL can't point anywhere else. */
export function isIcloudUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.hostname === "caldav.icloud.com" || /^p\d+-caldav\.icloud\.com$/.test(url.hostname))
    );
  } catch {
    return false;
  }
}

export class CaldavError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

async function dav(
  method: "PROPFIND" | "REPORT",
  url: string,
  auth: CaldavAuth,
  depth: "0" | "1",
  body: string,
): Promise<string> {
  if (!isIcloudUrl(url)) throw new CaldavError("Unexpected calendar server");
  const res = await fetcher(url, {
    method,
    headers: {
      authorization: `Basic ${basic(auth.user, auth.pass)}`,
      depth,
      "content-type": "application/xml; charset=utf-8",
      "user-agent": "OpenBaya-hub",
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 || res.status === 403)
    throw new CaldavError(
      "iCloud didn't accept that Apple ID and app-specific password",
      res.status,
    );
  if (res.status !== 207 && !res.ok)
    throw new CaldavError(`iCloud returned HTTP ${res.status}`, res.status);
  const text = await res.text();
  if (text.length > 4 * 1024 * 1024) throw new CaldavError("Calendar is larger than 4 MB");
  return text;
}

// ---- A very small reader for WebDAV multistatus replies ----

const tag = (name: string) => `<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`;

/** Emoji are above 0xFFFF, which String.fromCharCode cuts in half. */
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");

/** Basic sign-in, as UTF-8: btoa alone fails on letters outside Latin-1. */
export function basic(user: string, pass: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(`${user}:${pass}`)));
}

export function unescapeXml(s: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(s);
  if (cdata) return cdata[1]!;
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => codePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => codePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function inner(xml: string, name: string): string | null {
  const m = new RegExp(tag(name), "i").exec(xml);
  return m ? m[1]! : null;
}

/** Each <response>: its href and the props of its 200 propstat. */
export function responses(xml: string): { href: string; props: string }[] {
  const out: { href: string; props: string }[] = [];
  for (const m of xml.matchAll(new RegExp(tag("response"), "gi"))) {
    const body = m[1]!;
    const href = unescapeXml((inner(body, "href") ?? "").trim());
    let props = "";
    for (const p of body.matchAll(new RegExp(tag("propstat"), "gi")))
      if (/\s200\s/.test(inner(p[1]!, "status") ?? "")) props += inner(p[1]!, "prop") ?? "";
    out.push({ href, props });
  }
  return out;
}

const resolve = (href: string, base: string) => new URL(href, base).toString();

/** The person's calendars that hold events (not reminders), from their Apple ID. */
export async function discoverCalendars(auth: CaldavAuth): Promise<CaldavCalendar[]> {
  const who = await dav(
    "PROPFIND",
    ICLOUD,
    auth,
    "0",
    `<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`,
  );
  const principalHref = inner(inner(who, "current-user-principal") ?? "", "href");
  if (!principalHref) throw new CaldavError("iCloud didn't say where your calendars are");
  const principal = resolve(unescapeXml(principalHref.trim()), ICLOUD);

  const homeXml = await dav(
    "PROPFIND",
    principal,
    auth,
    "0",
    `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
  );
  const homeHref = inner(inner(homeXml, "calendar-home-set") ?? "", "href");
  if (!homeHref) throw new CaldavError("iCloud didn't say where your calendars are");
  const home = resolve(unescapeXml(homeHref.trim()), principal);

  const list = await dav(
    "PROPFIND",
    home,
    auth,
    "1",
    `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><a:calendar-color/></d:prop></d:propfind>`,
  );
  const out: CaldavCalendar[] = [];
  for (const r of responses(list)) {
    if (!/<(?:[\w-]+:)?calendar\b/i.test(inner(r.props, "resourcetype") ?? "")) continue;
    const comps = inner(r.props, "supported-calendar-component-set");
    if (comps && !/name="VEVENT"/i.test(comps)) continue;
    const url = resolve(r.href, home);
    if (!isIcloudUrl(url)) continue;
    const colour = (inner(r.props, "calendar-color") ?? "").trim().slice(0, 7);
    out.push({
      url,
      name: unescapeXml((inner(r.props, "displayname") ?? "").trim()) || "Calendar",
      colour: /^#[0-9a-f]{6}$/i.test(colour) ? colour : null,
    });
  }
  return out;
}

const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");

/**
 * The calendar's events overlapping the window, as one iCalendar text for expandIcs.
 * Recurring events come back as their master event and are expanded there.
 */
export async function fetchCalendarIcs(
  auth: CaldavAuth,
  calendarUrl: string,
  window: { from: Date; to: Date },
): Promise<string> {
  const xml = await dav(
    "REPORT",
    calendarUrl,
    auth,
    "1",
    `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${icsTime(window.from)}" end="${icsTime(window.to)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
  );
  const timezones = new Map<string, string>();
  const events: string[] = [];
  for (const r of responses(xml)) {
    const data = inner(r.props, "calendar-data");
    if (!data) continue;
    const ics = unescapeXml(data).replace(/\r?\n/g, "\r\n");
    for (const tz of ics.matchAll(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r\n/g)) {
      const id = /TZID:([^\r\n]+)/.exec(tz[0])?.[1] ?? tz[0];
      timezones.set(id, tz[0]);
    }
    for (const ev of ics.matchAll(/BEGIN:VEVENT[\s\S]*?END:VEVENT\r\n/g)) events.push(ev[0]);
  }
  return [
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//OpenBaya//CalDAV//EN\r\n",
    ...timezones.values(),
    ...events,
    "END:VCALENDAR\r\n",
  ].join("");
}
