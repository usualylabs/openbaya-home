import { afterEach, describe, expect, it } from "vitest";
import { responses, setCaldavFetch, unescapeXml } from "../src/caldav";
import { call, setUpHome } from "./helpers";

const AUTH = `Basic ${btoa("alex@example.com:abcd-efgh-ijkl-mnop")}`;
const HOME = "https://p42-caldav.icloud.com/123456/calendars/";
const FAMILY = `${HOME}family-cal/`;

// iCloud's replies, trimmed: the same namespaces and shapes Apple sends.
const PRINCIPAL = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><current-user-principal><href>/123456/principal/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
const HOMESET = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response><href>/123456/principal/</href><propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${HOME}</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
const LIST = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:">
<response><href>/123456/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456/calendars/family-cal/</href><propstat><prop><displayname>Family &amp; Kids</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VEVENT"/></supported-calendar-component-set><calendar-color xmlns="http://apple.com/ns/ical/">#FF2968FF</calendar-color></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456/calendars/tasks/</href><propstat><prop><displayname>Reminders</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VTODO"/></supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456/calendars/inbox/</href><propstat><prop><resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>`;

const soon = (days: number, hour: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
};
const event = (uid: string, title: string, start: string, extra = "") =>
  `BEGIN:VCALENDAR&#13;
VERSION:2.0&#13;
BEGIN:VEVENT&#13;
UID:${uid}&#13;
DTSTART:${start}&#13;
DTEND:${start.replace(/T(\d\d)/, (_, h: string) => `T${String(Number(h) + 1).padStart(2, "0")}`)}&#13;
SUMMARY:${title}&#13;
${extra}END:VEVENT&#13;
END:VCALENDAR&#13;
`;
const REPORT = () => `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:">
<response><href>/123456/calendars/family-cal/a.ics</href><propstat><prop><getetag>"1"</getetag><calendar-data xmlns="urn:ietf:params:xml:ns:caldav">${event("a", "Swimming &amp; tea", soon(2, 16))}</calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456/calendars/family-cal/b.ics</href><propstat><prop><calendar-data xmlns="urn:ietf:params:xml:ns:caldav"><![CDATA[${event("b", "Piano", soon(1, 17), "RRULE:FREQ=WEEKLY;COUNT=3\r\n").replace(/&#13;/g, "\r")}]]></calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>`;

function fakeIcloud(seen: string[] = []): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    seen.push(`${method} ${url}`);
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== AUTH) return new Response("", { status: 401 });
    const xml = (body: string) =>
      new Response(body, { status: 207, headers: { "content-type": "application/xml" } });
    if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return xml(PRINCIPAL);
    if (method === "PROPFIND" && url === "https://caldav.icloud.com/123456/principal/")
      return xml(HOMESET);
    if (method === "PROPFIND" && url === HOME) return xml(LIST);
    if (method === "REPORT" && url === FAMILY) {
      expect(String(init?.body)).toContain("<c:time-range start=");
      return xml(REPORT());
    }
    return new Response("", { status: 404 });
  };
}

afterEach(() => setCaldavFetch((i, init) => fetch(i, init)));

describe("iCloud calendars over CalDAV (#9)", () => {
  it("reads WebDAV replies, escaped or in CDATA", () => {
    expect(unescapeXml("a &amp; b &lt;c&gt; &#65;")).toBe("a & b <c> A");
    expect(unescapeXml("<![CDATA[x & <y>]]>")).toBe("x & <y>");
    expect(responses(LIST).map((r) => r.href)).toHaveLength(4);
  });

  it("finds the calendars that hold events", async () => {
    setCaldavFetch(fakeIcloud());
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/sources/icloud/calendars", {
      token: home.token,
      body: { apple_id: "alex@example.com", password: " abcd-efgh-ijkl-mnop " },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ url: FAMILY, name: "Family & Kids", colour: "#FF2968" }]);
  });

  it("says so when the password is wrong", async () => {
    setCaldavFetch(fakeIcloud());
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/sources/icloud/calendars", {
      token: home.token,
      body: { apple_id: "alex@example.com", password: "wrong-pass-word-here" },
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/app-specific password/);
  });

  it("syncs a calendar's events, repeats included, without storing the password in the clear", async () => {
    const seen: string[] = [];
    setCaldavFetch(fakeIcloud(seen));
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/sources", {
      token: home.token,
      body: {
        kind: "caldav",
        name: "Family",
        apple_id: "alex@example.com",
        password: "abcd-efgh-ijkl-mnop",
        calendar_url: FAMILY,
        person_id: home.me,
      },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: "caldav", name: "Family", last_error: null });
    expect(JSON.stringify(res.body)).not.toContain("abcd");

    const week = await call("GET", "/api/v0/agenda?days=14", { token: home.token });
    const titles = week.body.days.flatMap((d: { events: { title: string }[] }) =>
      d.events.map((e) => e.title),
    );
    expect(titles).toContain("Swimming & tea");
    expect(titles.filter((t: string) => t === "Piano").length).toBe(2);
    expect(seen.some((s) => s.startsWith("REPORT"))).toBe(true);
  });

  it("only talks to Apple's servers", async () => {
    setCaldavFetch(fakeIcloud());
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/sources", {
      token: home.token,
      body: {
        kind: "caldav",
        name: "Elsewhere",
        apple_id: "alex@example.com",
        password: "abcd-efgh-ijkl-mnop",
        calendar_url: "https://evil.example.com/cal/",
      },
    });
    expect(res.status).toBe(400);
  });
});
