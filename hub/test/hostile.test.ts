import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { giftsOwed } from "../src/remind";
import { call, setUpHome, testEnv } from "./helpers";
import { TODAY, twoAdults } from "./two-adults";

// Someone trying to break the hub. Each case here once crashed it, or was saved when it
// shouldn't have been: found by repeating every request the other tests make with each part of it
// replaced by rubbish. Refusing (4xx) is right; crashing (5xx) or saving nonsense never is.
const NO_DAY = ["2026-02-30", "2026-13-01", "9999-99-99"];
const LONG = "a very long search that someone pasted in from a bank statement line";

describe("rubbish in, no crash out", () => {
  it("Money refuses lists with holes in them", async () => {
    const { alex, acc, cat } = await twoAdults();
    const t = (
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 900,
        date: TODAY,
        category_id: cat("Groceries"),
      })
    ).body;
    const line = { target_type: "category", target_id: cat("Groceries"), planned_minor: 5 };
    expect((await alex("PUT", "budget", { lines: [line] })).status).toBe(200);
    const imp = (await alex("POST", "imports", { file_name: "x.csv", names: {} })).body;
    const cases: [string, string, unknown][] = [
      ["PUT", "budget", { lines: [null] }],
      ["PUT", "budget", { lines: [[]] }],
      ["POST", "budget/close", { choices: [null] }],
      ["PUT", "budget/grid", { year: 2027, cells: [null] }],
      ["POST", "imports/check", { rows: [null] }],
      ["POST", "imports", { file_name: "x.csv", names: { payees: [null] } }],
      ["POST", `imports/${imp.id}/rows`, { rows: [null] }],
      ["POST", "split", { txn_id: t.id, mode: "equal", me: true, people: [null] }],
      ["POST", "rules", { contains: "fern", category_id: { a: 1 } }],
      ["POST", "txns/bulk", { ids: [t.id], set: { category_id: [] } }],
      ["POST", "txns/bulk", { ids: [t.id], add_tags: [{}] }],
    ];
    for (const [method, path, body] of cases)
      expect((await alex(method, path, body)).status, `${path} ${JSON.stringify(body)}`).toBe(400);
    const odd = await alex("PUT", "import-formats", {
      header_sig: "a",
      mapping: {},
      account_id: [],
    });
    expect(odd.status).toBeLessThan(500);
  });

  it("Money refuses days that don't exist, like 30 February", async () => {
    const { alex, acc } = await twoAdults();
    const t = { type: "expense", account_id: acc("Joint"), amount_minor: 900 };
    const made = (await alex("POST", "txns", { ...t, date: TODAY })).body;
    for (const date of NO_DAY) {
      const lent = { kind: "lent", who: "Jo", amount_minor: 5, account_id: acc("Joint"), date };
      const cases: [string, string, unknown][] = [
        ["POST", "txns", { ...t, date }],
        ["PATCH", `txns/${made.id}`, { date }],
        ["POST", "txns", { ...t, date: TODAY, warranty_until: date }],
        ["POST", "txns/batch", { txns: [{ ...t, date }] }],
        ["POST", "ious", lent],
        ["POST", "goals", { name: "Trip", target_minor: 500, by_date: date }],
        ["PUT", "rates", { rates: [{ currency: "EUR", quote: "GBP", date, rate: 0.9 }] }],
        ["POST", "imports/check", { rows: [{ ...t, date, fingerprint: "a" }] }],
      ];
      for (const [method, path, body] of cases)
        expect((await alex(method, path, body)).status, `${path} ${date}`).toBe(400);
      // A page asked for with a silly day shows today instead.
      for (const q of ["budget?date=", "budget/prefill?date=", "forecast?today=", "pulse?today=", "pot?today=", "roundups?today=", "plan/summary?today=", "suggest?today=", "insights?today="])
        expect((await alex("GET", q + date)).status, q + date).toBeLessThan(500); // prettier-ignore
    }
    expect((await alex("GET", "calendar?month=2026-13")).status).toBe(400);
    expect((await alex("GET", "nospend?month=2026-13")).status).toBeLessThan(500);
    // The real last day of a month, and a leap day, are fine.
    for (const date of ["2028-02-29", "2026-02-28"])
      expect((await alex("POST", "txns", { ...t, date })).status).toBe(201);
  });

  it("finds entries by a long phrase, any mix of capitals, and % is just a letter", async () => {
    const { alex, acc } = await twoAdults();
    const t = { type: "expense", account_id: acc("Joint"), amount_minor: 900, date: TODAY };
    await alex("POST", "txns", { ...t, note: `Fern: ${LONG.toUpperCase()}` });
    await alex("POST", "txns", { ...t, note: "20% off_day" });
    const find = async (q: string) =>
      (await alex("GET", `txns?q=${encodeURIComponent(q)}`)).body.txns.map(
        (x: { note: string }) => x.note,
      );
    expect(await find(LONG)).toHaveLength(1);
    expect(await find("20%")).toEqual(["20% off_day"]);
    expect(await find("%")).toEqual(["20% off_day"]);
    expect(await find("f_d")).toEqual(["20% off_day"]);
    expect(await find("a".repeat(3000))).toEqual([]);
  });

  it("the family's side", async () => {
    const home = await setUpHome();
    const send = (m: string, p: string, body?: unknown) =>
      call(m, `/api/v0/${p}`, { token: home.token, body });
    const swim = { title: "Swim", starts_at: "2027-03-01T10:00:00Z", owner_id: home.me };
    for (const repeat of ["constructor", "__proto__", "toString", [], {}])
      expect((await send("POST", "events", { ...swim, repeat })).status).toBe(400);
    for (const repeat_until of NO_DAY)
      expect((await send("POST", "events", { ...swim, repeat: "weekly", repeat_until })).status).toBe(400); // prettier-ignore
    expect((await send("POST", "library/items", { title: "x", mime: "constructor" })).status).toBe(400); // prettier-ignore
    // Letters that can't be seen are dropped, and a name of nothing else is no name.
    expect((await send("POST", "events", { ...swim, title: "Sw\u0000im\u0007" })).body.title).toBe(
      "Swim",
    );
    expect((await send("POST", "events", { ...swim, title: "\u0000" })).status).toBe(400);
    // A long name on a birthday, looked up in the gift list.
    await send("POST", "gift-ideas", { for_name: "Priya", idea: "Scarf" });
    expect((await send("GET", `gift-ideas?for=${encodeURIComponent(LONG)}`)).body).toEqual([]);
    expect((await send("GET", "gift-ideas?for=priya")).body).toHaveLength(1);
    expect(await giftsOwed(testEnv, home.household.id, LONG)).toEqual([]);
  });

  it("requests that aren't even requests", async () => {
    const home = await setUpHome();
    const raw = (body: BodyInit | null, path = "events") =>
      handle(
        new Request(`https://hub.test/api/v0/${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${home.token}`, "content-type": "application/json" },
          body,
        }),
        testEnv,
      ).then((r) => r.status);
    for (const b of ["{", null, "[]", "null", "5", "[".repeat(50_000), new Uint8Array([255, 0])])
      expect(await raw(b)).toBe(400);
    expect(await raw("{}", "nowhere/at/all")).toBe(404);
  });
});
