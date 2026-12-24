import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { localClock, noticeFor, readPrefs, remindPerson, type Item } from "../src/money/reminders";
import { call, setUpHome, testEnv } from "./helpers";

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
