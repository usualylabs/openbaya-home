import { describe, expect, it } from "vitest";
import { call, setUpHome, testEnv } from "./helpers";
import { open, TODAY, twoAdults } from "./two-adults";

// Every name here is invented. One adult's private account, and the other adult trying every way
// to see it, change it or be held up by it.

describe("private accounts: the other adult", () => {
  it("can't read, change, repeat, attach to or undo a private entry", async () => {
    const { alex, sam, own } = await twoAdults();
    const t = await alex("POST", "txns", {
      type: "expense",
      account_id: own,
      amount_minor: 4321,
      date: TODAY,
      note: "Surprise present",
      repeat: "year",
    });
    const id = t.body.id as string;
    const rep = (await alex("GET", "recurring")).body.recurring[0].id as string;
    const receipt = (
      await alex("POST", `txns/${id}/receipts`, {
        v: 1,
        shop: "Toy box",
        date: TODAY,
        total_minor: 4321,
        items: [{ name: "Kite", price_minor: 4321 }],
        lines: ["KITE 43.21"],
      })
    ).body;
    expect(receipt.id).toBeTruthy();
    for (const [method, path, body] of [
      ["PATCH", `txns/${id}`, { note: "x" }],
      ["DELETE", `txns/${id}`],
      ["POST", `txns/${id}/repeat`, { every: "month" }],
      ["GET", `txns/${id}/receipts`],
      ["POST", `txns/${id}/receipts`, { v: 1 }],
      ["POST", `txns/${id}/return`, { state: "kept" }],
      ["PATCH", `recurring/${rep}`, { amount_minor: 1 }],
      ["PATCH", `recurring/${rep}/plan`, { mode: "post" }],
      ["POST", `recurring/${rep}/add`, {}],
      ["DELETE", `recurring/${rep}`],
      ["POST", `history/${t.body.batch_id}/undo`],
      ["GET", `receipts/${receipt.id}`],
      ["DELETE", `receipts/${receipt.id}`],
    ] as [string, string, unknown?][])
      expect((await sam(method, path, body)).status, `${method} ${path}`).toBe(404);
    // And nothing says it's there.
    for (const path of [
      "overview",
      "txns",
      "history",
      "recurring",
      "pot",
      `calendar?month=${TODAY.slice(0, 7)}`,
      "suggest?type=expense&q=surprise",
      "forecast",
    ]) {
      const r = await sam("GET", path);
      expect(r.status, path).toBe(200);
      const text = JSON.stringify(r.body);
      // Ids are random and can hold those digits by chance: leave them out of the search.
      const said = text.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "id");
      expect(said, path).not.toMatch(/Surprise|4321/);
      expect(text, path).not.toContain(own);
    }
    expect((await alex("GET", "txns")).body.txns).toHaveLength(1);
  });

  it("counts only visible entries to finish and categories used", async () => {
    const { alex, sam, own, cat } = await twoAdults();
    await alex("POST", "txns", { type: "expense", account_id: own, to_finish: true });
    await alex("POST", "txns", {
      type: "expense",
      account_id: own,
      amount_minor: 100,
      category_id: cat("Groceries"),
    });
    expect((await alex("GET", "overview")).body.to_finish).toBe(1);
    const seen = (await sam("GET", "overview")).body;
    expect(seen.to_finish).toBe(0);
    expect(seen.category_use).toEqual({});
  });

  it("can't undo a bulk change that touched a private entry", async () => {
    const { alex, sam, own, acc } = await twoAdults();
    const mk = async (account_id: string) =>
      (await alex("POST", "txns", { type: "expense", account_id, amount_minor: 100 })).body.id;
    const bulk = await alex("POST", "txns/bulk", {
      ids: [await mk(own), await mk(acc("Joint"))],
      set: { status: "pending" },
    });
    expect(bulk.status).toBe(200);
    expect((await sam("POST", `history/${bulk.body.batch_id}/undo`)).status).toBe(404);
    expect(JSON.stringify((await sam("GET", "history")).body)).not.toContain(bulk.body.batch_id);
    expect((await alex("POST", `history/${bulk.body.batch_id}/undo`)).status).toBe(200);
  });

  it("isn't held up by a private repeat that posts itself, and one bad repeat doesn't stop the rest", async () => {
    const { alex, sam, own, acc, cat } = await twoAdults();
    const day = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
    const make = async (account_id: string, note: string, category_id?: string) => {
      await alex("POST", "txns", {
        type: "expense",
        account_id,
        amount_minor: 500,
        date: day,
        note,
        category_id,
        repeat: "month",
      });
      const r = (await alex("GET", "recurring")).body.recurring.find(
        (x: { template: { note: string } }) => x.template.note === note,
      );
      await alex("PATCH", `recurring/${r.id}/plan`, { mode: "post" });
      return r.id as string;
    };
    await make(own, "Alex club");
    const broken = await make(acc("Joint"), "Old club", cat("Hobbies"));
    await make(acc("Joint"), "Water");
    // A repeat whose account has since gone.
    await testEnv.DB.prepare(
      "UPDATE money_recurring SET template = json_set(template, '$.account_id', 'gone') WHERE id = ?",
    )
      .bind(broken)
      .run();
    const r = await sam("POST", "recurring/run", { today: TODAY });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ posted: 1, failed: [{ id: broken }] });
    expect((await alex("POST", "recurring/run", { today: TODAY })).body.posted).toBe(1);
  });
});

describe("two devices at the same moment", () => {
  it("never counts one entry's change twice in the balance", async () => {
    const { alex, sam, acc } = await twoAdults();
    const id = (
      await alex("POST", "txns", { type: "expense", account_id: acc("Joint"), amount_minor: 1000 })
    ).body.id;
    const res = await Promise.all([
      alex("PATCH", `txns/${id}`, { amount_minor: 2000 }),
      sam("PATCH", `txns/${id}`, { amount_minor: 3000 }),
      alex("PATCH", `txns/${id}`, { amount_minor: 4000 }),
    ]);
    for (const r of res) expect([200, 409]).toContain(r.status);
    const amount = (await alex("GET", "txns")).body.txns[0].amount_minor;
    const joint = (await alex("GET", "overview")).body.accounts.find(
      (a: { name: string }) => a.name === "Joint",
    );
    expect(joint.balance_minor).toBe(100000 - amount);
  });

  it("posts a repeat once when both open Money together", async () => {
    const { alex, sam, acc } = await twoAdults();
    const day = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 500,
      date: day,
      repeat: "month",
    });
    const r = (await alex("GET", "recurring")).body.recurring[0];
    await alex("PATCH", `recurring/${r.id}/plan`, { mode: "post" });
    const both = await Promise.all([
      alex("POST", "recurring/run", { today: TODAY }),
      sam("POST", "recurring/run", { today: TODAY }),
    ]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect((await alex("GET", "txns")).body.txns).toHaveLength(2);
  });
});

describe("Money: smaller fixes", () => {
  it("the Money PIN's five tries hold when guesses arrive all at once", async () => {
    const home = await setUpHome();
    await open(home.token);
    const tries = await Promise.all(
      Array.from({ length: 12 }, () =>
        call("POST", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "908172" } }),
      ),
    );
    expect(tries.filter((r) => r.status === 403)).toHaveLength(5);
    expect(tries.filter((r) => r.status === 429)).toHaveLength(7);
    const right = { token: home.token, body: { pin: "275193" } };
    expect((await call("POST", "/api/v0/money/lock/pin", right)).status).toBe(429);
    // The wait over, one wrong try doesn't lock it again straight away.
    await testEnv.DB.prepare(
      "UPDATE money_pin SET locked_until = '2020-01-01T00:00:00.000Z'",
    ).run();
    expect(
      (await call("POST", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "908172" } }))
        .status,
    ).toBe(403);
    expect((await call("POST", "/api/v0/money/lock/pin", right)).status).toBe(200);
  });

  it("round-ups count spending later on the day of the last move, and convert currencies", async () => {
    const { alex, acc } = await twoAdults();
    await alex("PATCH", `accounts/${acc("Joint")}`, { round_ups: true });
    await alex("PATCH", `accounts/${acc("Euros")}`, { round_ups: true });
    const spend = (n: string, amount_minor: number) =>
      alex("POST", "txns", { type: "expense", account_id: acc(n), amount_minor, date: TODAY });
    await spend("Joint", 160);
    expect(
      (await alex("POST", "roundups/sweep", { to_account_id: acc("Saver") })).body.moved_minor,
    ).toBe(40);
    await new Promise((r) => setTimeout(r, 5));
    await spend("Joint", 170);
    const again = await alex("POST", "roundups/sweep", { to_account_id: acc("Saver") });
    expect(again.body.moved_minor).toBe(30);
    // Euros without a rate stay put, and it says why.
    await spend("Euros", 150);
    const none = await alex("POST", "roundups/sweep", { to_account_id: acc("Saver") });
    expect([none.status, none.body.error]).toEqual([400, "no_rate"]);
    await alex("PUT", "rates", {
      rates: [{ currency: "EUR", quote: "GBP", date: TODAY, rate: 0.8 }],
    });
    const eur = await alex("POST", "roundups/sweep", { to_account_id: acc("Saver") });
    expect(eur.body.moved_minor).toBe(40); // 50 cents
  });

  it("keeps a reconciled entry closed unless it's un-reconciled, and moves only what fits", async () => {
    const { alex, acc } = await twoAdults();
    const id = (
      await alex("POST", "txns", { type: "expense", account_id: acc("Joint"), amount_minor: 100 })
    ).body.id;
    await alex("PATCH", `txns/${id}`, { status: "reconciled" });
    const sly = await alex("PATCH", `txns/${id}`, { status: "reconciled", amount_minor: 5 });
    expect([sly.status, sly.body.error]).toEqual([400, "reconciled"]);
    expect((await alex("PATCH", `txns/${id}`, { status: "cleared" })).status).toBe(200);
    const move = (ids: string[], account_id: string) =>
      alex("POST", "txns/bulk", { ids, set: { account_id } });
    expect((await move([id], acc("Euros"))).body.error).toBe("bad_account_id");
    const t = (
      await alex("POST", "txns", {
        type: "transfer",
        account_id: acc("Joint"),
        transfer_account_id: acc("Saver"),
        amount_minor: 100,
      })
    ).body.id;
    expect((await move([t], acc("Saver"))).body.error).toBe("bad_account_id");
    expect((await move([id], acc("Saver"))).status).toBe(200);
  });

  it("the TV's spent line leaves out entries to finish and counts other currencies with a rate", async () => {
    const { home, alex, acc } = await twoAdults();
    const { spentThisMonth } = await import("../src/money/model");
    const ctx = {
      env: testEnv,
      householdId: home.household.id,
      deviceId: "",
      personId: null,
      tz: "UTC",
    };
    await alex("POST", "txns", { type: "expense", account_id: acc("Joint"), amount_minor: 1000 });
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 700,
      to_finish: true,
    });
    await alex("POST", "txns", { type: "expense", account_id: acc("Euros"), amount_minor: 1000 });
    expect((await spentThisMonth(ctx)).minor).toBe(1000);
    await alex("PUT", "rates", {
      rates: [{ currency: "EUR", quote: "GBP", date: TODAY, rate: 0.8 }],
    });
    expect((await spentThisMonth(ctx)).minor).toBe(1800);
  });
});
