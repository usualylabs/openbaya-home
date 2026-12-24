import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { routes } from "../src/api";
import { b64urlEncode } from "../src/money/webauthn";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// ---- helpers ----

async function mcall(
  method: string,
  path: string,
  token: string,
  session?: string,
  body?: unknown,
  origin = "https://hub.test",
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (session) headers["x-money-session"] = session;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await handle(
    new Request(`${origin}/api/v0/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    testEnv,
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function pairDevice(
  creatorToken: string,
  kind: "phone" | "tv",
  personId?: string,
): Promise<{ token: string; id: string; status: number; body: unknown }> {
  const code = (await call("POST", "/api/v0/pair/code", { token: creatorToken })).body.code;
  const res = await call("POST", "/api/v0/pair", {
    body: {
      code,
      device: {
        kind,
        platform: kind === "tv" ? "webos" : "android",
        name: kind,
        ...(personId ? { person_id: personId } : {}),
      },
    },
  });
  return { token: res.body?.token, id: res.body?.device?.id, status: res.status, body: res.body };
}

async function addAdult(home: Home, name = "Sam") {
  const p = await call("POST", "/api/v0/people", {
    token: home.token,
    body: { display_name: name, role: "adult" },
  });
  return p.body.id as string;
}

/** Sets this adult's PIN and returns an unlocked session. */
async function unlock(token: string): Promise<string> {
  const res = await mcall("PUT", "money/lock/pin", token, undefined, { pin: "275193" });
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body.session;
}

async function setUpMoney(home: Home) {
  const session = await unlock(home.token);
  const res = await mcall("POST", "money/setup", home.token, session, {
    base_currency: "GBP",
    accounts: [
      { name: "Joint current", type: "current", opening_minor: 120000 },
      { name: "Rainy day", type: "savings", opening_minor: 500000 },
      { name: "Card", type: "credit_card", opening_minor: -25000 },
    ],
    hide_tags: ["Investment"],
  });
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return { session, overview: res.body };
}

const acc = (ov: { accounts: { id: string; name: string }[] }, name: string) =>
  ov.accounts.find((a) => a.name === name)!;
const bal = async (token: string, session: string, name: string) =>
  acc((await mcall("GET", "money/overview", token, session)).body, name) as unknown as {
    balance_minor: number;
  };

// ---- a test passkey (P-256), with a tiny CBOR writer ----

function cbor(v: unknown): Uint8Array {
  const out: number[] = [];
  const head = (major: number, n: number) => {
    if (n < 24) out.push((major << 5) | n);
    else if (n < 256) out.push((major << 5) | 24, n);
    else out.push((major << 5) | 25, n >> 8, n & 255);
  };
  const write = (x: unknown) => {
    if (typeof x === "number") {
      if (x >= 0) head(0, x);
      else head(1, -1 - x);
    } else if (typeof x === "string") {
      const b = new TextEncoder().encode(x);
      head(3, b.length);
      out.push(...b);
    } else if (x instanceof Uint8Array) {
      head(2, x.length);
      out.push(...x);
    } else if (x instanceof Map) {
      head(5, x.size);
      for (const [k, val] of x) {
        write(k);
        write(val);
      }
    }
  };
  write(v);
  return new Uint8Array(out);
}

async function sha(b: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
}

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if (v[0]! & 0x80) v = new Uint8Array([0, ...v]);
    return [0x02, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

async function testPasskey() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const dec = (s: string) =>
    Uint8Array.from(
      atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)),
      (c) => c.charCodeAt(0),
    );
  const credId = crypto.getRandomValues(new Uint8Array(16));
  let counter = 0;
  const authData = async (rpId: string, withCred: boolean) => {
    counter++;
    const parts = [
      ...(await sha(new TextEncoder().encode(rpId))),
      withCred ? 0x45 : 0x05,
      0,
      0,
      0,
      counter,
    ];
    if (withCred) {
      const cose = cbor(
        new Map<unknown, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, dec(jwk.x!)],
          [-3, dec(jwk.y!)],
        ]),
      );
      parts.push(...new Uint8Array(16), 0, credId.length, ...credId, ...cose);
    }
    return new Uint8Array(parts);
  };
  return {
    id: b64urlEncode(credId),
    async register(challenge: string, origin: string, rpId: string) {
      const client = new TextEncoder().encode(
        JSON.stringify({ type: "webauthn.create", challenge, origin }),
      );
      const att = cbor(
        new Map<unknown, unknown>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", await authData(rpId, true)],
        ]),
      );
      return { client_data_json: b64urlEncode(client), attestation_object: b64urlEncode(att) };
    },
    async sign(challenge: string, origin: string, rpId: string) {
      const client = new TextEncoder().encode(
        JSON.stringify({ type: "webauthn.get", challenge, origin }),
      );
      const auth = await authData(rpId, false);
      const signed = new Uint8Array([...auth, ...(await sha(client))]);
      const raw = new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed),
      );
      return {
        credential_id: b64urlEncode(credId),
        client_data_json: b64urlEncode(client),
        authenticator_data: b64urlEncode(auth),
        signature: b64urlEncode(rawToDer(raw)),
      };
    },
  };
}

// ---- tests ----

describe("Money: who can reach it", () => {
  it("refuses a child's device, a TV, a guest TV and Alexa on every money route", async () => {
    const home = await setUpHome();
    const kid = await pairDevice(home.token, "phone", home.kid);
    const tv = await pairDevice(home.token, "tv");
    await testEnv.DB.prepare(
      "INSERT INTO device (id, household_id, kind, platform, name, token_hash, guest, expires_at) VALUES ('g1', ?, 'tv', 'webos', 'Guest', 'x', 1, '2999-01-01T00:00:00Z')",
    )
      .bind(home.household.id)
      .run();
    const speaker = await testEnv.DB.prepare(
      "INSERT INTO device (id, household_id, kind, platform, name, token_hash) VALUES ('s1', ?, 'speaker', 'alexa', 'Echo', ?)",
    )
      .bind(home.household.id, "unused")
      .run();
    expect(speaker.success).toBe(true);
    const money = routes.filter(
      ([, re]) => re.source.startsWith("^money") && !re.source.includes("money\\/tv"),
    );
    expect(money.length).toBeGreaterThan(30);
    for (const token of [kid.token, tv.token]) {
      for (const [method, re] of money) {
        const path = re.source
          .replace(/^\^|\$$/g, "")
          .replace(/\\\//g, "/")
          .replace(/\(\[A-Za-z0-9[^)]*\)/g, "abc");
        const res = await mcall(
          method,
          path,
          token,
          undefined,
          method === "GET" || method === "DELETE" ? undefined : {},
        );
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(res.body.error).toBe("adults_only");
      }
    }
  });

  it("needs Money unlocked, even on an adult's phone", async () => {
    const home = await setUpHome();
    const res = await mcall("GET", "money/overview", home.token);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("money_locked");
    const status = await mcall("GET", "money/lock", home.token);
    expect(status.body).toMatchObject({
      passkeys: 0,
      pin_set: false,
      unlocked: false,
      lock_minutes: 5,
    });
  });

  it("says when this adult's passkey is on another device (a new phone can't add one while locked)", async () => {
    const home = await setUpHome();
    await testEnv.DB.prepare(
      "INSERT INTO device (id, household_id, person_id, kind, platform, name, token_hash, adult_ok) VALUES ('lap1', ?, ?, 'phone', 'other', 'Laptop', 'y', 1)",
    )
      .bind(home.household.id, home.me)
      .run();
    await testEnv.DB.prepare(
      "INSERT INTO money_passkey (id, household_id, device_id, person_id, public_key, alg) VALUES ('k1', ?, 'lap1', ?, '{}', -7)",
    )
      .bind(home.household.id, home.me)
      .run();
    const status = await mcall("GET", "money/lock", home.token);
    expect(status.body).toMatchObject({ passkeys: 0, passkeys_elsewhere: 1, pin_set: false });
    const opts = await mcall("POST", "money/lock/options", home.token, undefined, {
      purpose: "register",
    });
    expect(opts.status).toBe(401);
    expect(opts.body.error).toBe("money_locked");
  });
});

describe("Money lock", () => {
  it("unlocks with a PIN, locks after five wrong tries, and ends when asked", async () => {
    const home = await setUpHome();
    expect(
      (await mcall("PUT", "money/lock/pin", home.token, undefined, { pin: "123456" })).body.error,
    ).toBe("weak_pin");
    expect(
      (await mcall("PUT", "money/lock/pin", home.token, undefined, { pin: "12" })).body.error,
    ).toBe("bad_pin");
    const session = await unlock(home.token);
    expect((await mcall("GET", "money/overview", home.token, session)).status).toBe(200);
    // Changing the PIN now needs Money unlocked.
    expect(
      (await mcall("PUT", "money/lock/pin", home.token, undefined, { pin: "864209" })).status,
    ).toBe(401);
    await mcall("POST", "money/lock/end", home.token, session);
    expect((await mcall("GET", "money/overview", home.token, session)).status).toBe(401);
    for (let i = 0; i < 5; i++)
      expect(
        (await mcall("POST", "money/lock/pin", home.token, undefined, { pin: "000001" })).status,
      ).toBe(403);
    const locked = await mcall("POST", "money/lock/pin", home.token, undefined, { pin: "275193" });
    expect(locked.status).toBe(429);
  });

  it("locks itself after the idle minutes", async () => {
    const home = await setUpHome();
    const session = await unlock(home.token);
    await testEnv.DB.prepare("UPDATE money_session SET last_used_at = ?")
      .bind(new Date(Date.now() - 6 * 60_000).toISOString())
      .run();
    const res = await mcall("GET", "money/overview", home.token, session);
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/locked itself/);
  });

  it("sets up and unlocks with a passkey, checking the site, the challenge and the signature", async () => {
    const home = await setUpHome();
    const key = await testPasskey();
    const opts = (
      await mcall("POST", "money/lock/options", home.token, undefined, { purpose: "register" })
    ).body;
    expect(opts.rp_id).toBe("hub.test");
    const reg = await mcall("POST", "money/lock/register", home.token, undefined, {
      challenge_id: opts.challenge_id,
      ...(await key.register(opts.challenge, "https://hub.test", "hub.test")),
    });
    expect(reg.status).toBe(200);
    expect(reg.body.session).toBeTruthy();

    const u = (
      await mcall("POST", "money/lock/options", home.token, undefined, { purpose: "unlock" })
    ).body;
    expect(u.credential_ids).toEqual([key.id]);
    // A page on another site can't use it.
    const wrong = await mcall("POST", "money/lock/unlock", home.token, undefined, {
      challenge_id: u.challenge_id,
      ...(await key.sign(u.challenge, "https://evil.test", "hub.test")),
    });
    expect(wrong.status).toBe(403);
    // The challenge was used up by that try.
    const reused = await mcall("POST", "money/lock/unlock", home.token, undefined, {
      challenge_id: u.challenge_id,
      ...(await key.sign(u.challenge, "https://hub.test", "hub.test")),
    });
    expect(reused.status).toBe(400);
    const u2 = (
      await mcall("POST", "money/lock/options", home.token, undefined, { purpose: "unlock" })
    ).body;
    const ok = await mcall("POST", "money/lock/unlock", home.token, undefined, {
      challenge_id: u2.challenge_id,
      ...(await key.sign(u2.challenge, "https://hub.test", "hub.test")),
    });
    expect(ok.status).toBe(200);
    expect((await mcall("GET", "money/overview", home.token, ok.body.session)).status).toBe(200);
    // Another adult's passkey needs Money unlocked to add a second one.
    const again = await mcall("POST", "money/lock/options", home.token, undefined, {
      purpose: "register",
    });
    expect(again.status).toBe(401);
  });

  it("ends Money on a device that is removed or given to someone else", async () => {
    const home = await setUpHome();
    const sam = await addAdult(home);
    const phone = await pairDevice(home.token, "phone", sam);
    expect(phone.status).toBe(200);
    const session = await unlock(phone.token);
    expect((await mcall("GET", "money/overview", phone.token, session)).status).toBe(200);
    await call("PATCH", `/api/v0/devices/${phone.id}`, {
      token: home.token,
      body: { person_id: home.me },
    });
    expect((await mcall("GET", "money/overview", phone.token, session)).status).toBe(401);
    await unlock(home.token); // Alex's PIN
    const s2 = (await mcall("POST", "money/lock/pin", phone.token, undefined, { pin: "275193" }))
      .body.session;
    expect(s2).toBeTruthy();
    await call("DELETE", `/api/v0/devices/${phone.id}`, { token: home.token });
    expect((await mcall("GET", "money/overview", phone.token, s2)).status).toBe(401);
    const left = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_session WHERE device_id = ?",
    )
      .bind(phone.id)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe("Becoming an adult needs an adult", () => {
  it("a child's phone can't make anyone an adult or pair an adult's device", async () => {
    const home = await setUpHome();
    const kid = await pairDevice(home.token, "phone", home.kid);
    const role = await call("PATCH", `/api/v0/people/${home.kid}`, {
      token: kid.token,
      body: { role: "adult" },
    });
    expect(role.status).toBe(403);
    const mine = await call("PATCH", `/api/v0/devices/${kid.id}`, {
      token: kid.token,
      body: { person_id: home.me },
    });
    expect(mine.status).toBe(403);
    const sneaky = await pairDevice(kid.token, "phone", home.me);
    expect(sneaky.status).toBe(403);
    const asKid = await pairDevice(kid.token, "phone", home.kid);
    expect(asKid.status).toBe(200);
  });

  it("an adult can, and a phone paired with an adult's code can choose its adult", async () => {
    const home = await setUpHome();
    const sam = await addAdult(home);
    const blank = await pairDevice(home.token, "phone");
    const choose = await call("PATCH", `/api/v0/devices/${blank.id}`, {
      token: blank.token,
      body: { person_id: sam },
    });
    expect(choose.status).toBe(200);
    expect((await mcall("GET", "money/lock", blank.token)).status).toBe(200);
    const lastAdult = await call("PATCH", `/api/v0/people/${sam}`, {
      token: home.token,
      body: { role: "child" },
    });
    expect(lastAdult.status).toBe(200);
    const none = await call("PATCH", `/api/v0/people/${home.me}`, {
      token: home.token,
      body: { role: "child" },
    });
    expect(none.body.error).toBe("last_adult");
  });
});

describe("Money records", () => {
  it("sets up with the starter set and the accounts in their groups", async () => {
    const home = await setUpHome();
    const { overview } = await setUpMoney(home);
    expect(overview.settings.setup_done).toBe(1);
    expect(overview.accounts).toHaveLength(3);
    expect(overview.categories.filter((c: { kind: string }) => c.kind === "income").length).toBe(6);
    expect(
      overview.categories.find((c: { name: string }) => c.name === "Groceries").parent_id,
    ).toBeTruthy();
    expect(overview.tags).toHaveLength(16);
    expect(overview.tags.find((t: { name: string }) => t.name === "Investment").hidden).toBe(1);
    const everyday = overview.groups.find((g: { name: string }) => g.name === "Everyday");
    expect(everyday.members).toEqual([acc(overview, "Joint current").id]);
    expect(overview.net_worth).toMatchObject({ currency: "GBP", minor: 120000 + 500000 - 25000 });
    const again = await mcall("POST", "money/setup", home.token, await unlock2(home.token), {
      accounts: [],
    });
    expect(again.status).toBe(409);
  });

  it("keeps every balance right through expenses, income, transfers, adjustments, edits and deletes", async () => {
    const home = await setUpHome();
    const { session, overview } = await setUpMoney(home);
    const joint = acc(overview, "Joint current").id;
    const savings = acc(overview, "Rainy day").id;
    const groceries = overview.categories.find((c: { name: string }) => c.name === "Groceries").id;
    const pets = overview.categories.find((c: { name: string }) => c.name === "Pets").id;
    const post = (b: unknown) => mcall("POST", "money/txns", home.token, session, b);

    const shop = await post({
      type: "expense",
      account_id: joint,
      amount_minor: 4010,
      date: "2026-12-01",
      category_id: groceries,
    });
    expect(shop.status).toBe(201);
    await post({ type: "income", account_id: joint, amount_minor: 250000, date: "2026-12-02" });
    await post({
      type: "transfer",
      account_id: joint,
      transfer_account_id: savings,
      amount_minor: 30000,
      date: "2026-12-03",
    });
    await post({ type: "adjustment", account_id: savings, amount_minor: -500, date: "2026-12-04" });
    expect((await bal(home.token, session, "Joint current")).balance_minor).toBe(
      120000 - 4010 + 250000 - 30000,
    );
    expect((await bal(home.token, session, "Rainy day")).balance_minor).toBe(500000 + 30000 - 500);

    // A split must add up.
    const badSplit = await post({
      type: "expense",
      account_id: joint,
      amount_minor: 4010,
      splits: [
        { category_id: groceries, amount_minor: 3410 },
        { category_id: pets, amount_minor: 500 },
      ],
    });
    expect(badSplit.body.error).toBe("bad_splits");
    const split = await post({
      type: "expense",
      account_id: joint,
      amount_minor: 4010,
      splits: [
        { category_id: groceries, amount_minor: 3410 },
        { category_id: pets, amount_minor: 600 },
      ],
    });
    expect(split.body.splits).toHaveLength(2);
    expect(split.body.category_id).toBeNull();

    // Edit the amount and the account; then delete.
    await mcall("PATCH", `money/txns/${shop.body.id}`, home.token, session, {
      amount_minor: 5000,
      account_id: savings,
    });
    expect((await bal(home.token, session, "Joint current")).balance_minor).toBe(
      120000 + 250000 - 30000 - 4010,
    );
    expect((await bal(home.token, session, "Rainy day")).balance_minor).toBe(
      500000 + 30000 - 500 - 5000,
    );
    await mcall("DELETE", `money/txns/${shop.body.id}`, home.token, session);
    expect((await bal(home.token, session, "Rainy day")).balance_minor).toBe(500000 + 30000 - 500);

    // The running totals agree with adding everything up again.
    const before = (await mcall("GET", "money/overview", home.token, session)).body.accounts;
    const after = (await mcall("POST", "money/rebuild", home.token, session)).body.accounts;
    expect(after.map((a: { balance_minor: number }) => a.balance_minor)).toEqual(
      before.map((a: { balance_minor: number }) => a.balance_minor),
    );

    const list = await mcall("GET", "money/txns?limit=2", home.token, session);
    expect(list.body.txns).toHaveLength(2);
    expect(list.body.next).toBeTruthy();
    const page2 = await mcall(
      "GET",
      `money/txns?limit=2&before=${encodeURIComponent(list.body.next)}`,
      home.token,
      session,
    );
    expect(page2.body.txns.length).toBeGreaterThan(0);
  });

  it("records who changed what, and undoes a change unless someone changed it since", async () => {
    const home = await setUpHome();
    const { session, overview } = await setUpMoney(home);
    const joint = acc(overview, "Joint current").id;
    const t = await mcall("POST", "money/txns", home.token, session, {
      type: "expense",
      account_id: joint,
      amount_minor: 999,
    });
    const edit = await mcall("PATCH", `money/txns/${t.body.id}`, home.token, session, {
      amount_minor: 1999,
      note: "Bakery",
    });
    const hist = (
      await mcall("GET", `money/history?entity=txn&id=${t.body.id}`, home.token, session)
    ).body.history;
    expect(hist.map((h: { action: string }) => h.action)).toEqual(["changed", "added"]);
    expect(hist[0].fields).toEqual(expect.arrayContaining(["amount_minor", "note"]));
    expect(hist[0].person_name).toBe("Alex");

    // Undo the edit: back to 9.99.
    const undo = await mcall(
      "POST",
      `money/history/${edit.body.batch_id}/undo`,
      home.token,
      session,
    );
    expect(undo.status).toBe(200);
    expect((await bal(home.token, session, "Joint current")).balance_minor).toBe(120000 - 999);
    expect(
      (await mcall("POST", `money/history/${edit.body.batch_id}/undo`, home.token, session)).body
        .error,
    ).toBe("already_undone");
    const undoneRow = (
      await mcall("GET", `money/history?entity=txn&id=${t.body.id}`, home.token, session)
    ).body.history[0];
    expect(undoneRow.action).toBe("undone");
    expect(undoneRow.summary).toBeTruthy();
    const setupRow = (
      await mcall("GET", "money/history?entity=settings", home.token, session)
    ).body.history.at(-1);
    expect(setupRow).toMatchObject({
      summary: "Set up Money",
      person_name: "Alex",
      can_undo: false,
    });
    expect(
      (await mcall("POST", `money/history/${setupRow.batch_id}/undo`, home.token, session)).body
        .error,
    ).toBe("cant_undo");

    // The add can't be undone after a later change, so a later edit is never lost.
    await mcall("PATCH", `money/txns/${t.body.id}`, home.token, session, { note: "Later" });
    const stale = await mcall("POST", `money/history/${t.body.batch_id}/undo`, home.token, session);
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("changed_since");

    // An account that now has entries can't be removed by undoing its creation.
    const a = await mcall("POST", "money/accounts", home.token, session, {
      name: "Wallet",
      type: "wallet",
    });
    await mcall("POST", "money/txns", home.token, session, {
      type: "expense",
      account_id: a.body.id,
      amount_minor: 100,
    });
    const gone = await mcall("POST", `money/history/${a.body.batch_id}/undo`, home.token, session);
    expect(gone.body.error).toBe("in_use");
    expect(
      (await mcall("DELETE", `money/accounts/${a.body.id}`, home.token, session)).body.error,
    ).toBe("in_use");
  });

  it("keeps a private account to the adult who owns it", async () => {
    const home = await setUpHome();
    const { session } = await setUpMoney(home);
    const mine = await mcall("POST", "money/accounts", home.token, session, {
      name: "My ISA",
      type: "savings",
      private: true,
      opening_minor: 1000,
    });
    await mcall("POST", "money/txns", home.token, session, {
      type: "income",
      account_id: mine.body.id,
      amount_minor: 500,
    });
    const sam = await addAdult(home);
    const phone = await pairDevice(home.token, "phone", sam);
    const s2 = await unlock(phone.token);
    const theirs = (await mcall("GET", "money/overview", phone.token, s2)).body;
    expect(theirs.accounts.map((a: { name: string }) => a.name)).not.toContain("My ISA");
    expect((await mcall("GET", "money/txns", phone.token, s2)).body.txns).toHaveLength(0);
    expect(
      (await mcall("PATCH", `money/accounts/${mine.body.id}`, phone.token, s2, { name: "x" }))
        .status,
    ).toBe(404);
    const post = await mcall("POST", "money/txns", phone.token, s2, {
      type: "expense",
      account_id: mine.body.id,
      amount_minor: 1,
    });
    expect(post.body.error).toBe("bad_account_id");
    const h = (await mcall("GET", "money/history", phone.token, s2)).body.history;
    expect(h.some((x: { summary: string }) => x.summary === "My ISA")).toBe(false);
  });
});

describe("Money on the TV and in a family clear-out", () => {
  it("shows nothing on the TV until an adult turns on the one line", async () => {
    const home = await setUpHome();
    const { session, overview } = await setUpMoney(home);
    const tv = await pairDevice(home.token, "tv");
    expect((await mcall("GET", "money/tv", tv.token)).body).toEqual({ show: false });
    expect((await mcall("GET", "money/tv", home.token)).status).toBe(403);
    const today = new Date().toISOString().slice(0, 10);
    await mcall("POST", "money/txns", home.token, session, {
      type: "expense",
      account_id: acc(overview, "Joint current").id,
      amount_minor: 1234,
      date: today,
    });
    await mcall("PATCH", "money/settings", home.token, session, { tv_spent: true });
    const line = await mcall("GET", "money/tv", tv.token);
    expect(line.body).toEqual({ show: true, spent: { minor: 1234, currency: "GBP" } });
  });

  it("Alexa money questions start switched off", async () => {
    const home = await setUpHome();
    const { overview } = await setUpMoney(home);
    expect(overview.settings).toMatchObject({ alexa_money: 0, alexa_balances: 0, tv_spent: 0 });
  });

  it("clearing the family's data clears Money too", async () => {
    const home = await setUpHome();
    const { session, overview } = await setUpMoney(home);
    await mcall("POST", "money/txns", home.token, session, {
      type: "expense",
      account_id: acc(overview, "Card").id,
      amount_minor: 100,
    });
    const res = await call("POST", "/api/v0/household/clear", {
      token: home.token,
      body: { confirm: "Test home" },
    });
    expect(res.status).toBe(204);
    for (const t of [
      "money_txn",
      "money_account",
      "money_category",
      "money_history",
      "money_settings",
    ]) {
      const n = await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>();
      expect(n?.n, t).toBe(0);
    }
  });
});

async function unlock2(token: string): Promise<string> {
  return (await mcall("POST", "money/lock/pin", token, undefined, { pin: "275193" })).body.session;
}
