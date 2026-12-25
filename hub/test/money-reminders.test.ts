import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import {
  collect,
  KINDS,
  localClock,
  noticeFor,
  readPrefs,
  remindPerson,
  type Item,
} from "../src/money/reminders";
import type { MoneyCtx } from "../src/money/access";
import { addDays } from "../src/money/plan";
import { call, setUpHome, testEnv } from "./helpers";
import { twoAdults } from "./two-adults";

// Every name and amount here is invented.
const items: Item[] = [
  { kind: "bills", key: "a", short: "a bill", long: "Water £37.99 is due tomorrow" },
  { kind: "bills", key: "b", short: "a bill", long: "Phone £15.00 is due today" },
  { kind: "returns", key: "c", short: "a return", long: "Return Walking boots by 2026-04-12" },
];

describe("M16: Money reminders", () => {
  it("say nothing private on the lock screen unless the adult asks", () => {
    const quiet = noticeFor(items, false);
    expect(quiet).toMatchObject({
      title: "Money",
      body: "3 things to look at: bills and a return",
    });
    expect(JSON.stringify(quiet)).not.toMatch(/Water|£|boots/);
    expect(noticeFor(items, true).body).toContain("Water £37.99 is due tomorrow");
  });

  it("settings: sensible defaults, and bad values ignored", () => {
    expect(readPrefs(null)).toMatchObject({
      hour: 9,
      details: false,
      on: { bills: true, daily: false },
    });
    expect(readPrefs('{"hour":3,"on":{"daily":true,"bills":"yes"}}')).toMatchObject({
      hour: 9,
      on: { daily: true, bills: true },
    });
    expect(readPrefs("not json").hour).toBe(9);
  });

  it("local clock follows the household's time zone", () => {
    const c = localClock(new Date("2026-07-05T08:05:00Z"), "Europe/London");
    expect(c).toEqual({ hour: 9, weekday: 0, date: "2026-07-05" });
  });

  it("on the hub: a bill due tomorrow reminds once, only on the adult's Money phone", async () => {
    const home = await setUpHome();
    const session = (
      await call("PUT", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } })
    ).body.session;
    const m = async (method: string, path: string, body?: unknown) => {
      const res = await handle(
        new Request(`https://hub.test/api/v0/money/${path}`, {
          method,
          headers: {
            authorization: `Bearer ${home.token}`,
            "x-money-session": session,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        testEnv,
      );
      return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const joint = (
      await m("POST", "setup", {
        base_currency: "GBP",
        accounts: [{ name: "Joint current", type: "current", opening_minor: 100000 }],
      })
    ).body.accounts[0].id;
    expect(
      (
        await m("POST", "txns", {
          type: "expense",
          account_id: joint,
          amount_minor: 3799,
          date: "2026-06-06",
          note: "Water",
          repeat: "month",
        })
      ).status,
    ).toBeLessThan(300);
    const hh = home.household.id;
    const device = await testEnv.DB.prepare(
      "SELECT id FROM device WHERE household_id = ? AND person_id = ?",
    )
      .bind(hh, home.me)
      .first<{ id: string }>();
    await testEnv.DB.prepare(
      "INSERT INTO push_subscription (id, device_id, endpoint, p256dh, auth) VALUES ('ps1', ?, 'https://push.test/x', 'k', 'a')",
    )
      .bind(device!.id)
      .run();
    const sent: { n: number; body: string }[] = [];
    const send = async (rows: unknown[], n: { body?: string }) =>
      sent.push({ n: rows.length, body: n.body ?? "" });
    const nine = new Date("2026-07-05T08:00:00Z"); // 09:00 in London
    // Not an adult's Money phone yet: nothing goes.
    await testEnv.DB.prepare("UPDATE device SET adult_ok = 0 WHERE id = ?").bind(device!.id).run();
    expect(await remindPerson(testEnv, hh, home.me, "Europe/London", nine, send)).toEqual([]);
    await testEnv.DB.prepare("UPDATE device SET adult_ok = 1 WHERE id = ?").bind(device!.id).run();
    const first = await remindPerson(testEnv, hh, home.me, "Europe/London", nine, send);
    expect(first.map((i) => i.long)).toEqual(["Water £37.99 is due tomorrow"]);
    expect(sent).toEqual([{ n: 1, body: "1 thing to look at: a bill" }]);
    // The same hour again (or the next day's run for the same bill): not sent twice.
    expect(await remindPerson(testEnv, hh, home.me, "Europe/London", nine, send)).toEqual([]);
    // Off for bills: nothing.
    await m("PUT", "reminders", { on: { bills: false } });
    expect((await m("GET", "reminders")).body).toMatchObject({ on: { bills: false }, phones: 1 });
    expect(
      await remindPerson(
        testEnv,
        hh,
        home.me,
        "Europe/London",
        new Date("2026-08-05T08:00:00Z"),
        send,
      ),
    ).toEqual([]);
    // Another hour: nothing to look at.
    expect(
      await remindPerson(
        testEnv,
        hh,
        home.me,
        "Europe/London",
        new Date("2026-07-05T12:00:00Z"),
        send,
      ),
    ).toEqual([]);
  });
});

describe("every kind of reminder, from a family's real records", () => {
  it("each goes when it should, says what it's about, and stops when switched off", async () => {
    const { home, alex, sam, acc, cat, own } = await twoAdults();
    const hh = home.household.id;
    const now = new Date();
    const first = `${now.toISOString().slice(0, 7)}-01`;
    const today = localClock(now, "Europe/London").date;
    const ok = async (p: Promise<{ status: number; body: any }>) => {
      const r = await p;
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      return r.body;
    };
    const spend = (extra: object) =>
      ok(
        alex("POST", "txns", {
          type: "expense",
          account_id: acc("Joint"),
          amount_minor: 1000,
          date: addDays(today, -40),
          ...extra,
        }),
      );
    // A bill with no note: named by its payee. Sam's own bill never reaches Alex.
    const water = (await ok(alex("POST", "payees", { name: "Riverside Water" }))).id;
    await spend({ payee_id: water, repeat: "month", note: undefined, amount_minor: 3799 });
    await testEnv.DB.prepare("UPDATE money_recurring SET next_date = ?")
      .bind(addDays(today, 1))
      .run();
    const samOwn = (
      await ok(sam("POST", "accounts", { name: "Sam only", type: "current", private: true }))
    ).id;
    const hidden = await ok(
      sam("POST", "txns", {
        type: "expense",
        account_id: samOwn,
        amount_minor: 1234,
        date: addDays(today, -40),
        note: "Secret present",
        repeat: "month",
      }),
    );
    expect(hidden).toBeTruthy();
    await testEnv.DB.prepare("UPDATE money_recurring SET next_date = ?")
      .bind(addDays(today, 1))
      .run();
    // A budget that's over, spent in the last seven days.
    await ok(
      alex("PUT", "budget", {
        date: today,
        lines: [
          { target_type: "category", target_id: cat("Food"), planned_minor: 2000, carry: "none" },
        ],
      }),
    );
    await spend({ category_id: cat("Food"), amount_minor: 2500, date: today });
    await spend({ amount_minor: 700, date: addDays(today, -7), note: "Eight days back" });
    // The bills pot is empty and a yearly bill is close.
    await ok(alex("PATCH", "settings", { pot_account_id: acc("Saver") }));
    await spend({ note: "Car insurance", amount_minor: 60000, repeat: "year" });
    await testEnv.DB.prepare(
      "UPDATE money_recurring SET next_date = ?, kind = 'pot' WHERE template->>'note' = 'Car insurance'",
    )
      .bind(addDays(today, 10))
      .run();
    // A euro card due in days.
    const due = addDays(today, 1);
    await ok(
      alex("POST", "accounts", {
        name: "Euro card",
        type: "credit_card",
        currency: "EUR",
        opening_minor: -50000,
        meta: {
          statement_day: Number(addDays(today, -14).slice(8)),
          due_day: Number(due.slice(8)),
          min_pct: 3,
          limit_minor: 200000,
          rate_pct: 20,
        },
      }),
    );
    await ok(
      alex("POST", "goals", {
        name: "Trip",
        target_minor: 120000,
        account_id: acc("Saver"),
        by_date: addDays(today, 300),
      }),
    );
    await spend({ note: "Walking boots", date: today, return_by: addDays(today, 2) });
    await ok(
      alex("POST", "ious", {
        kind: "lent",
        who: "Priya",
        account_id: acc("Joint"),
        amount_minor: 2000,
        date: addDays(today, -20),
      }),
    );
    await ok(
      alex("POST", "ious", {
        kind: "claim",
        who: "Work",
        account_id: acc("Joint"),
        amount_minor: 4500,
        date: addDays(today, -40),
      }),
    );
    const ctx = {
      env: testEnv,
      householdId: hh,
      personId: home.me,
      deviceId: "reminders",
      tz: "Europe/London",
    } as MoneyCtx;
    const all = readPrefs(JSON.stringify({ on: { goals: true, daily: true, weekly: true } }));
    const at = (day: string, hour: number, weekday = 3, prefs = all) =>
      collect(ctx, day, prefs, { hour, weekday });
    const morning = await at(today, 9);
    const said = (list: Item[], kind: string) =>
      list.filter((i) => i.kind === kind).map((i) => i.long);
    expect(said(morning, "bills")).toEqual(["Riverside Water £37.99 is due tomorrow"]);
    expect(said(morning, "budget")).toEqual(["1 budget line is near or over"]);
    expect(said(morning, "pot")).toContain("The bills pot is £600.00 short for Car insurance");
    expect(said(morning, "returns")).toEqual([`Return Walking boots by ${addDays(today, 2)}`]);
    expect(said(morning, "owed")).toEqual(["Priya owes you £20.00"]);
    expect(said(morning, "claims")).toEqual(["Claim £45.00 from Work"]);
    // Goals on the first of the month only.
    const onFirst = await at(first, 9);
    expect(said(onFirst, "goals")[0]).toMatch(/^Put £[\d.,]+ towards Trip this month$/);
    if (today !== first) expect(said(morning, "goals")).toEqual([]);
    // The card: the day before, and again on the day, in its own currency.
    const card = (d: string) => at(d, 9).then((l) => l.filter((i) => i.kind === "cards"));
    const [before, onDay] = [await card(today), await card(due)];
    expect(before.map((i) => i.long)).toEqual([`Euro card: €25.00 minimum due ${due}`]);
    expect(onDay).toHaveLength(1);
    expect(onDay[0]!.key).not.toBe(before[0]!.key);
    // Evening: only on a day nothing was added. Sunday at six: the week, not the month.
    expect(said(await at(today, 20), "daily")).toEqual([]);
    expect(said(await at(addDays(today, 1), 20), "daily")).toEqual([
      "Nothing added to Money today. Anything to add?",
    ]);
    const week = said(await at(today, 18, 0), "weekly")[0]!;
    // Food £25 and the boots £10, not what was spent eight days back.
    expect(week).toMatch(/^This week: £35\.00 spent, £[\d.,]+ (left in|over) the budget$/);
    // Each kind has its own switch, and at any other hour there's nothing.
    const off = readPrefs(JSON.stringify({ on: Object.fromEntries(KINDS.map((k) => [k, false])) }));
    for (const [h, w] of [
      [9, 3],
      [20, 3],
      [18, 0],
    ] as const)
      expect(await at(first, h, w, off)).toEqual([]);
    expect(await at(today, 12)).toEqual([]);
    expect(own).toBeTruthy();
  });
});
