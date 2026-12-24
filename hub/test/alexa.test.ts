import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { daysFor, dayWords } from "../src/alexa/skill";
import { isCertUrl, setCertFetcher } from "../src/alexa/verify";
import { alexaCert, alexaKey, otherCert, otherKey } from "./fixtures/alexa-cert";
import { call, setUpHome, testEnv } from "./helpers";

const CERT_URL = "https://s3.amazonaws.com/echo.api/echo-api-cert-12.pem";
const OTHER_URL = "https://s3.amazonaws.com/echo.api/other.pem";

async function privateKey(pem: string): Promise<CryptoKey> {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s+/g, "")), (c) =>
    c.charCodeAt(0),
  );
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

let key: CryptoKey;
let other: CryptoKey;
beforeAll(async () => {
  key = await privateKey(alexaKey);
  other = await privateKey(otherKey);
  setCertFetcher(async (url) => (url === OTHER_URL ? otherCert : alexaCert));
});

type Req = Record<string, unknown>;
async function alexa(
  endpoint: string,
  request: Req,
  opts: { attrs?: Req; sign?: CryptoKey | null; certUrl?: string; timestamp?: string } = {},
) {
  const body = JSON.stringify({
    version: "1.0",
    session: { new: !opts.attrs, attributes: opts.attrs ?? {} },
    request: { timestamp: opts.timestamp ?? new Date().toISOString(), ...request },
  });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.sign !== null) {
    const sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      opts.sign ?? key,
      new TextEncoder().encode(body),
    );
    headers["Signature-256"] = btoa(String.fromCharCode(...new Uint8Array(sig)));
    headers.SignatureCertChainUrl = opts.certUrl ?? CERT_URL;
  }
  const res = await handle(new Request(endpoint, { method: "POST", headers, body }), testEnv);
  const data = (await res.json()) as {
    sessionAttributes?: Req;
    response?: { outputSpeech?: { text: string }; shouldEndSession?: boolean };
  };
  return {
    status: res.status,
    text: data.response?.outputSpeech?.text ?? "",
    attrs: data.sessionAttributes,
    data,
  };
}

const intent = (name: string, slots: Record<string, string> = {}) => ({
  type: "IntentRequest",
  intent: {
    name,
    slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }])),
  },
});

async function linked() {
  const home = await setUpHome();
  const link = await call("POST", "/api/v0/alexa/link", { token: home.token });
  expect(link.status).toBe(201);
  return {
    home,
    endpoint: link.body.endpoint.replace(/^https?:\/\/[^/]+/, "https://hub.test") as string,
  };
}

describe("Alexa endpoint checks (#84)", () => {
  it("accepts a signed request and refuses anything else", async () => {
    const { endpoint } = await linked();
    expect((await alexa(endpoint, { type: "LaunchRequest" })).text).toMatch(/Family board/);
    expect((await alexa(endpoint, { type: "LaunchRequest" }, { sign: null })).status).toBe(400);
    expect((await alexa(endpoint, { type: "LaunchRequest" }, { sign: other })).status).toBe(400);
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    expect((await alexa(endpoint, { type: "LaunchRequest" }, { timestamp: old })).status).toBe(400);
    // A real certificate, but not issued for echo-api.amazon.com.
    expect(
      (await alexa(endpoint, { type: "LaunchRequest" }, { sign: other, certUrl: OTHER_URL }))
        .status,
    ).toBe(400);
    expect(
      (
        await alexa(
          endpoint,
          { type: "LaunchRequest" },
          { certUrl: "https://evil.example.com/echo.api/c.pem" },
        )
      ).status,
    ).toBe(400);
  });

  it("only takes certificates from Amazon's S3 path", () => {
    expect(isCertUrl("https://s3.amazonaws.com/echo.api/echo-api-cert.pem")).toBe(true);
    expect(isCertUrl("https://s3.amazonaws.com:443/echo.api/../echo.api/c.pem")).toBe(true);
    expect(isCertUrl("http://s3.amazonaws.com/echo.api/c.pem")).toBe(false);
    expect(isCertUrl("https://s3.amazonaws.com/EcHo.aPi/c.pem")).toBe(false);
    expect(isCertUrl("https://s3.amazonaws.com:563/echo.api/c.pem")).toBe(false);
    expect(isCertUrl("https://s3.amazonaws.com/invalid/../echo.api/c.pem")).toBe(true);
    expect(isCertUrl("https://s3.amazonaws.com/echo.api/../invalid/c.pem")).toBe(false);
  });

  it("an unlinked or removed speaker is told to link again", async () => {
    const res = await alexa("https://hub.test/alexa/" + "x".repeat(43), { type: "LaunchRequest" });
    expect(res.text).toMatch(/isn't linked/);
  });
});

describe("voice intents (#25, #85-#88)", () => {
  it("adds to the lists and reads the shopping back", async () => {
    const { home, endpoint } = await linked();
    expect((await alexa(endpoint, intent("AddShoppingIntent", { item: "milk" }))).text).toBe(
      "Added milk to the shopping.",
    );
    await alexa(endpoint, intent("AddThinkingIntent", { item: "new sofa" }));
    await alexa(endpoint, intent("ParkIntent", { item: "call the plumber" }));
    const chores = (await call("GET", "/api/v0/chores?list=all", { token: home.token })).body as {
      title: string;
      list: string;
    }[];
    const lists = (await call("GET", "/api/v0/chores?list=thinking", { token: home.token }))
      .body as {
      title: string;
    }[];
    expect(lists.map((c) => c.title)).toContain("New sofa");
    void chores;
    expect((await alexa(endpoint, intent("ReadListIntent"))).text).toBe(
      "1 on the shopping list: Milk.",
    );
  });

  it("ticks off a chore by its words", async () => {
    const { home, endpoint } = await linked();
    await call("POST", "/api/v0/chores", {
      token: home.token,
      body: { title: "Bins out: blue and green" },
    });
    expect((await alexa(endpoint, intent("CompleteChoreIntent", { chore: "the bins" }))).text).toBe(
      "Ticked off Bins out: blue and green.",
    );
  });

  it("adds an event after reading it back, then a prep item", async () => {
    const { home, endpoint } = await linked();
    const ask = await alexa(
      endpoint,
      intent("AddEventIntent", { text: "GP for Kid on Tuesday at 10am" }),
    );
    expect(ask.text).toMatch(
      /^GP for Kid, (on Tuesday|tomorrow|today|on Tuesday \d+ \w+) at 10:00\. Shall I add it\?$/,
    );
    expect(ask.data.response?.shouldEndSession).toBe(false);

    const added = await alexa(endpoint, intent("AMAZON.YesIntent"), { attrs: ask.attrs });
    expect(added.text).toMatch(/^Added\. Anything to prepare/);
    const prep = await alexa(endpoint, intent("PrepItemIntent", { item: "the red book" }), {
      attrs: added.attrs,
    });
    expect(prep.text).toMatch(/^Added the red book for GP/);
    const offer = await alexa(endpoint, intent("AMAZON.NoIntent"), { attrs: prep.attrs });
    expect(offer.text).toMatch(/^Okay\. Want a reminder\?/);
    const reminded = await alexa(endpoint, intent("RemindIntent", { lead: "the night before" }), {
      attrs: offer.attrs,
    });
    expect(reminded.text).toBe("Okay, I'll remind you the evening before.");

    const agenda = (await call("GET", "/api/v0/agenda?days=8", { token: home.token })).body;
    const gp = agenda.days
      .flatMap(
        (d: { events: { title: string; owner_id: string; captured_via: string }[] }) => d.events,
      )
      .find((e: { title: string }) => e.title.startsWith("GP"));
    expect(gp).toMatchObject({ owner_id: home.kid, captured_via: "voice", remind: ["eve"] });
    const chores = (await call("GET", "/api/v0/chores", { token: home.token })).body as {
      title: string;
      event_id: string;
    }[];
    expect(chores.find((c) => c.title === "The red book")?.event_id).toBeTruthy();
    expect((await alexa(endpoint, intent("PrepareIntent"))).text).toMatch(/The red book, for GP/);
  });

  it("adds a birthday every year, with reminders", async () => {
    const { endpoint } = await linked();
    const res = await alexa(
      endpoint,
      intent("AddBirthdayIntent", { name: "Priya", date: "2026-03-04" }),
    );
    expect(res.text).toBe(
      "Added Priya's birthday on 4 March, every year. I'll remind you the evening before and that morning.",
    );
    const { results } = await env.DB.prepare(
      "SELECT starts_at, kind, remind FROM event WHERE title = ? ORDER BY starts_at",
    )
      .bind("Priya's birthday")
      .all<{ starts_at: string; kind: string; remind: string }>();
    expect(results.map((r) => r.starts_at)).toEqual(["2026-03-04", "2027-03-04"]);
    expect(results[0]).toMatchObject({ kind: "birthday", remind: '["eve","morning"]' });
  });

  it("takes a birth year as the year they were born", async () => {
    const { endpoint } = await linked();
    const res = await alexa(
      endpoint,
      intent("AddBirthdayIntent", { name: "Leo", date: "2018-03-04" }),
    );
    expect(res.text).toMatch(/^Added Leo's birthday on 4 March, every year. They turn (8|9)./);
    const row = await env.DB.prepare(
      "SELECT starts_at, meta FROM event WHERE title = ? ORDER BY starts_at LIMIT 1",
    )
      .bind("Leo's birthday")
      .first<{ starts_at: string; meta: string }>();
    expect(row!.starts_at >= "2026").toBe(true);
    expect(row!.meta).toBe('{"born":2018}');
  });

  it("records a gift for a family member", async () => {
    const { home, endpoint } = await linked();
    const res = await alexa(
      endpoint,
      intent("AddGiftIntent", { gift: "a lego set", giver: "Priya", person: "Kid" }),
    );
    expect(res.text).toMatch(/^Noted: a lego set from Priya for Kid\./);
    const gifts = (await call("GET", "/api/v0/gifts?open=1", { token: home.token })).body;
    expect(gifts[0]).toMatchObject({
      what: "Lego set",
      from_name: "Priya",
      to_person_id: home.kid,
    });
  });

  it("hears that something is running low or has run out", async () => {
    const { home, endpoint } = await linked();
    await call("POST", "/api/v0/stock", { token: home.token, body: { name: "Eggs 2 dozen" } });
    const low = await alexa(endpoint, intent("RunningLowIntent", { item: "egg" }));
    expect(low.text).toBe("Got it, Eggs 2 dozen is running low. I've put it on the shopping list.");
    const out = await alexa(endpoint, intent("RunOutIntent", { item: "the milk" }));
    expect(out.text).toMatch(/^Got it, Milk has run out./);
    const stock = (await call("GET", "/api/v0/stock", { token: home.token })).body;
    expect(stock.map((x: { name: string; status: string }) => [x.name, x.status]).sort()).toEqual([
      ["Eggs 2 dozen", "low"],
      ["Milk", "out"],
    ]);
    const shop = (
      await call("GET", "/api/v0/chores?status=open&list=shopping", { token: home.token })
    ).body;
    expect(shop.map((c: { title: string }) => c.title).sort()).toEqual(["Eggs 2 dozen", "Milk"]);
  });

  it("notes a gift idea and shows it for that person", async () => {
    const { home, endpoint } = await linked();
    const res = await alexa(
      endpoint,
      intent("GiftIdeaIntent", { idea: "a blue scarf", name: "Priya" }),
    );
    expect(res.text).toBe("Noted: a blue scarf for Priya. I'll show it on their birthday.");
    const ideas = (await call("GET", "/api/v0/gift-ideas?for=priya", { token: home.token })).body;
    expect(ideas).toMatchObject([{ for_name: "Priya", idea: "Blue scarf", done_on: null }]);
  });

  it("no cancels an event", async () => {
    const { endpoint } = await linked();
    const ask = await alexa(
      endpoint,
      intent("AddEventIntent", { text: "Swimming on Saturday at 9am" }),
    );
    expect((await alexa(endpoint, intent("AMAZON.NoIntent"), { attrs: ask.attrs })).text).toBe(
      "Okay, I didn't add it.",
    );
  });

  it("asks again when there's no day", async () => {
    const { endpoint } = await linked();
    const res = await alexa(endpoint, intent("AddEventIntent", { text: "dentist" }));
    expect(res.text).toMatch(/didn't catch a day/);
  });

  it("marks an observance, yearly or once", async () => {
    const { home, endpoint } = await linked();
    const ask = await alexa(
      endpoint,
      intent("MarkObservanceIntent", { date: "2027-03-10", name: "eid" }),
    );
    expect(ask.text).toBe("Eid on Wednesday 10 March. Is it on this date every year?");
    expect((await alexa(endpoint, intent("AMAZON.YesIntent"), { attrs: ask.attrs })).text).toBe(
      "Added Eid for the next 5 years.",
    );
    const once = await alexa(
      endpoint,
      intent("MarkObservanceIntent", { date: "2027-04-02", name: "Diwali" }),
    );
    expect((await alexa(endpoint, intent("AMAZON.NoIntent"), { attrs: once.attrs })).text).toBe(
      "Added Diwali, just this once.",
    );
    const day = (await call("GET", "/api/v0/agenda?from=2029-03-10", { token: home.token })).body
      .days[0];
    expect(day.events.map((e: { title: string; kind: string }) => [e.title, e.kind])).toEqual([
      ["Eid", "observance"],
    ]);
  });

  it("reads out a day", async () => {
    const { home, endpoint } = await linked();
    await call("POST", "/api/v0/events", {
      token: home.token,
      body: { title: "Parents' evening", starts_at: "2027-02-03T18:00:00Z", owner_id: home.me },
    });
    const res = await alexa(endpoint, intent("WhatsOnIntent", { day: "2027-02-03" }));
    expect(res.text).toBe("On Wednesday 3 February: Parents' evening for Alex at 18:00.");
  });
});

describe("voice words", () => {
  it("days, weekends and weeks", () => {
    expect(daysFor("2026-W51-WE", "2026-12-08")).toEqual(["2026-12-19", "2026-12-20"]);
    expect(daysFor("2026-W50", "2026-12-08")).toHaveLength(6);
    expect(daysFor("", "2026-12-08")).toEqual(["2026-12-08"]);
    expect(dayWords("2026-12-09", "2026-12-08")).toBe("tomorrow");
    expect(dayWords("2026-12-11", "2026-12-08")).toBe("on Friday");
  });
});

void env;

describe("Money on Alexa (M11)", () => {
  it("says nothing about money until an adult turns it on, and balances need their own switch", async () => {
    const { home, endpoint } = await linked();
    expect((await alexa(endpoint, intent("SpentIntent"))).text).toMatch(/switched off/);
    const s = (
      await call("PUT", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } })
    ).body.session;
    const h = {
      authorization: `Bearer ${home.token}`,
      "x-money-session": s,
      "content-type": "application/json",
    };
    const { handle } = await import("../src/app");
    const post = (path: string, method: string, body: unknown) =>
      handle(
        new Request(`https://hub.test/api/v0/${path}`, {
          method,
          headers: h,
          body: JSON.stringify(body),
        }),
        testEnv,
      ).then((r) => r.json() as Promise<Record<string, any>>);
    const ov = await post("money/setup", "POST", {
      base_currency: "GBP",
      accounts: [{ name: "Joint", type: "current", opening_minor: 10000 }],
    });
    await post("money/txns", "POST", {
      type: "expense",
      account_id: ov.accounts[0].id,
      amount_minor: 2550,
    });
    await post("money/settings", "PATCH", { alexa_money: true });
    expect((await alexa(endpoint, intent("SpentIntent"))).text).toBe(
      "So far this month, the family has spent £25.50 from shared accounts.",
    );
    expect((await alexa(endpoint, intent("BalanceIntent"))).text).toMatch(/aren't read out loud/);
    await post("money/settings", "PATCH", { alexa_balances: true });
    expect((await alexa(endpoint, intent("BalanceIntent"))).text).toBe("Joint: £74.50.");
  });
});
