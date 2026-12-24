import { describe, expect, it } from "vitest";
import { testEnv } from "./helpers";
import { TODAY, twoAdults, type Money } from "./two-adults";

// Every name here is invented. Two adults changing the same things from two phones, and keeping
// the data tidy.

/** Saves an edit as the app does: with the values the form was opened with. */
const save = (m: Money, path: string, opened: Record<string, unknown>, form: object) =>
  m("PATCH", path, {
    ...form,
    base: Object.fromEntries(Object.keys(form).map((k) => [k, opened[k] ?? null])),
  });

describe("two adults editing at once", () => {
  async function entry(extra: object = {}) {
    const all = await twoAdults();
    const t = (
      await all.alex("POST", "txns", {
        type: "expense",
        account_id: all.acc("Joint"),
        amount_minor: 1000,
        date: TODAY,
        category_id: all.cat("Groceries"),
        note: "Weekly shop",
        ...extra,
      })
    ).body;
    const now = async () => (await all.alex("GET", "txns")).body.txns[0];
    const form = (over: object = {}) => ({
      type: "expense",
      account_id: all.acc("Joint"),
      amount_minor: 1000,
      date: TODAY,
      category_id: all.cat("Groceries"),
      splits: [],
      note: "Weekly shop",
      tags: [],
      status: "cleared",
      transfer_account_id: null,
      received_minor: null,
      to_finish: false,
      ...over,
    });
    return { ...all, t, now, form, path: `txns/${t.id}` };
  }

  it("keeps both adults' changes when they touched different things", async () => {
    const { alex, sam, now, form, path, cat } = await entry();
    const opened = await now();
    expect((await save(alex, path, opened, form({ amount_minor: 2500 }))).status).toBe(200);
    // Sam's form still holds the old amount.
    expect((await save(sam, path, opened, form({ category_id: cat("Hobbies") }))).status).toBe(200);
    expect(await now()).toMatchObject({
      amount_minor: 2500,
      category_id: cat("Hobbies"),
      note: "Weekly shop",
    });
    const joint = (await sam("GET", "overview")).body.accounts.find(
      (a: { name: string }) => a.name === "Joint",
    );
    expect(joint.balance_minor).toBe(100000 - 2500);
  });

  it("shows a real clash, and saves the choice", async () => {
    const { alex, sam, now, form, path } = await entry();
    const opened = await now();
    await save(alex, path, opened, form({ note: "Market", amount_minor: 1200 }));
    const mine = form({ note: "Corner shop", status: "pending" });
    const clash = await save(sam, path, opened, mine);
    expect(clash.status).toBe(409);
    expect(clash.body).toMatchObject({
      error: "clash",
      by: { person_name: "Alex" },
      clashes: [
        {
          fields: [{ field: "note", base: "Weekly shop", theirs: "Market", yours: "Corner shop" }],
        },
      ],
    });
    expect((await now()).note).toBe("Market"); // nothing saved until it's chosen
    // Keep mine: the form is now based on what's saved.
    const kept = await save(sam, path, { ...opened, note: "Market" }, mine);
    expect(kept.status).toBe(200);
    expect(await now()).toMatchObject({
      note: "Corner shop",
      status: "pending",
      amount_minor: 1200,
    });
    // The same change made twice isn't a clash.
    expect((await save(alex, path, opened, form({ note: "Corner shop" }))).status).toBe(200);
  });

  it("treats an amount and its parts as one thing", async () => {
    const { alex, sam, now, form, path, cat } = await entry();
    const opened = await now();
    const parts = [
      { category_id: cat("Groceries"), amount_minor: 600 },
      { category_id: cat("Hobbies"), amount_minor: 400 },
    ];
    expect(
      (await save(alex, path, opened, form({ category_id: null, splits: parts }))).status,
    ).toBe(200);
    const clash = await save(sam, path, opened, form({ amount_minor: 3000 }));
    expect([clash.status, clash.body.error]).toEqual([409, "clash"]);
    const c = clash.body.clashes[0];
    expect(c.fields.map((f: { field: string }) => f.field).sort()).toEqual([
      "amount_minor",
      "category_id",
      "splits",
    ]);
    // Mine: one amount, no parts.
    const mine = await save(sam, path, { ...opened, ...c.now }, form({ amount_minor: 3000 }));
    expect(mine.status).toBe(200);
    expect(await now()).toMatchObject({
      amount_minor: 3000,
      splits: [],
      category_id: cat("Groceries"),
    });
    // Theirs again: choosing what's there changes nothing, and adds no history.
    const latest = (await sam("GET", "latest")).body.latest;
    const still = await now();
    expect((await save(sam, path, still, form({ amount_minor: 3000 }))).body.batch_id).toBeNull();
    expect((await sam("GET", "latest")).body.latest).toBe(latest);
  });

  it("respects a statement reconciled meanwhile, and says when an entry has gone", async () => {
    const { alex, sam, now, form, path } = await entry();
    const opened = await now();
    await alex("PATCH", path, { status: "reconciled" });
    const r = await save(sam, path, opened, form({ amount_minor: 5 }));
    expect([r.status, r.body.error]).toEqual([400, "reconciled"]);
    await alex("PATCH", path, { status: "cleared" });
    await alex("DELETE", path);
    expect((await save(sam, path, opened, form({ amount_minor: 5 }))).status).toBe(404);
  });

  it("works the same for payees, categories, accounts and groups", async () => {
    const { alex, sam, acc, cat, own } = await twoAdults();
    const p = (await alex("POST", "payees", { name: "Corner Bakery", aliases: ["CORNER BKY"] }))
      .body;
    const opened = { ...p, aliases: JSON.parse(p.aliases) };
    await save(alex, `payees/${p.id}`, opened, {
      name: "Corner Bakery",
      aliases: ["CORNER BKY", "CB LTD"],
      default_category_id: null,
    });
    await save(sam, `payees/${p.id}`, opened, {
      name: "The Corner Bakery",
      aliases: ["CORNER BKY"],
      default_category_id: cat("Groceries"),
    });
    const after = (await alex("GET", "overview")).body.payees[0];
    expect(after).toMatchObject({
      name: "The Corner Bakery",
      aliases: ["CORNER BKY", "CB LTD"],
      default_category_id: cat("Groceries"),
    });
    // An account made private by neither: the tick compares with who owns it.
    const joint = (await alex("GET", "overview")).body.accounts.find(
      (a: { name: string }) => a.name === "Joint",
    );
    const same = { ...joint, private: false };
    expect(
      (await save(sam, `accounts/${joint.id}`, same, { name: "Joint", private: false })).body
        .batch_id,
    ).toBeNull();
    // A private account in a group is neither shown as a clash nor dropped from it.
    const g = (await alex("POST", "groups", { name: "Ours", members: [own, acc("Joint")] })).body;
    const seen = (await sam("GET", "overview")).body.groups.find(
      (x: { id: string }) => x.id === g.id,
    );
    expect(seen.members).toEqual([acc("Joint")]);
    expect(
      (
        await save(sam, `groups/${g.id}`, seen, {
          members: [acc("Joint"), acc("Saver")],
        })
      ).status,
    ).toBe(200);
    const all = (await alex("GET", "overview")).body.groups.find(
      (x: { id: string }) => x.id === g.id,
    );
    expect([...all.members].sort()).toEqual([own, acc("Joint"), acc("Saver")].sort());
  });

  it("tells the other phone something changed, without keeping Money unlocked", async () => {
    const { alex, sam, acc } = await twoAdults();
    const before = (await sam("GET", "overview")).body.latest;
    expect((await sam("GET", "latest")).body).toEqual({ latest: before });
    await alex("POST", "txns", { type: "expense", account_id: acc("Joint"), amount_minor: 1 });
    expect((await sam("GET", "latest")).body.latest).toBeGreaterThan(before);
    const used = () =>
      testEnv.DB.prepare("SELECT last_used_at AS at FROM money_session WHERE person_id = 'sam'")
        .first<{ at: string }>()
        .then((r) => r!.at);
    const quiet = new Date(Date.now() - 2 * 60_000).toISOString();
    const idle = (at: string) =>
      testEnv.DB.prepare("UPDATE money_session SET last_used_at = ? WHERE person_id = 'sam'")
        .bind(at)
        .run();
    await idle(quiet);
    await sam("GET", "latest");
    expect(await used()).toBe(quiet);
    await sam("GET", "overview");
    expect(await used()).not.toBe(quiet);
    await idle(new Date(Date.now() - 6 * 60_000).toISOString());
    expect((await sam("GET", "latest")).body.error).toBe("money_locked");
  });
});

describe("housekeeping", () => {
  it("lists deleted items, removes only those listed, and never the other adult's private ones", async () => {
    const { alex, sam, acc, own } = await twoAdults();
    const add = async (account_id: string, note: string) =>
      (await alex("POST", "txns", { type: "expense", account_id, amount_minor: 700, note })).body
        .id as string;
    const kept = await add(acc("Joint"), "Kept");
    const old = await add(acc("Joint"), "Old lamp");
    const secret = await add(own, "Hidden gift");
    const later = await add(acc("Joint"), "Later one");
    const many = [await add(acc("Joint"), "Many a"), await add(acc("Joint"), "Many b")];
    for (const id of [old, secret]) await alex("DELETE", `txns/${id}`);
    await alex("POST", "txns/bulk", { ids: many, delete: true });
    const list = (await sam("GET", "deleted")).body;
    const text = JSON.stringify(list);
    expect(text).toContain("Old lamp");
    expect(text).toContain("Many b");
    expect(text).not.toMatch(/Kept|Hidden gift|Later one/);
    expect(list.next).toBeNull();
    // Deleted after the copy was made: it stays.
    const gone = await alex("DELETE", `txns/${later}`);
    const ids = list.deleted.map((d: { id: number }) => d.id);
    const r = await sam("POST", "deleted/remove", { ids });
    expect(r.status).toBe(200);
    const db = JSON.stringify(
      (await testEnv.DB.prepare("SELECT * FROM money_history").all()).results,
    );
    expect(db).not.toMatch(/Old lamp|Many a|Many b/);
    expect(db).toMatch(/Kept/);
    expect(db).toMatch(/Hidden gift/);
    expect((await alex("POST", `history/${gone.body.batch_id}/undo`)).status).toBe(200);
    expect((await alex("GET", "txns")).body.txns.map((t: { id: string }) => t.id).sort()).toEqual(
      [kept, later].sort(),
    );
    // The history says it was done, and by whom.
    expect((await alex("GET", "history")).body.history.map((h: object) => h)).toContainEqual(
      expect.objectContaining({ action: "cleared", person_name: "Sam", can_undo: false }),
    );
    expect((await sam("POST", "deleted/remove", { ids })).status).toBe(409);
    expect((await sam("POST", "deleted/remove", { ids: ["x"] })).status).toBe(400);
  });

  it("leaves an item alone once it has been put back", async () => {
    const { alex, acc } = await twoAdults();
    const t = await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1,
      note: "Back again",
    });
    const del = await alex("DELETE", `txns/${t.body.id}`);
    const ids = (await alex("GET", "deleted")).body.deleted.map((d: { id: number }) => d.id);
    expect(ids).toHaveLength(2);
    await alex("POST", `history/${del.body.batch_id}/undo`);
    expect((await alex("POST", "deleted/remove", { ids })).status).toBe(409);
    expect((await alex("GET", "deleted")).body.deleted).toEqual([]);
  });

  it("works every balance out again to the same figures, and mends a wrong one", async () => {
    const { alex, sam, acc, own } = await twoAdults();
    await alex("POST", "txns", { type: "income", account_id: acc("Joint"), amount_minor: 5000 });
    await alex("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: acc("Euros"),
      amount_minor: 1000,
      received_minor: 1150,
    });
    await alex("POST", "txns", { type: "adjustment", account_id: own, amount_minor: -250 });
    const t = await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Saver"),
      amount_minor: 99,
    });
    await alex("DELETE", `txns/${t.body.id}`);
    const totals = async () =>
      (await alex("GET", "overview")).body.accounts.map(
        (a: { name: string; balance_minor: number }) => [a.name, a.balance_minor],
      );
    const right = await totals();
    await sam("POST", "rebuild");
    expect(await totals()).toEqual(right);
    await testEnv.DB.prepare("UPDATE money_account SET moved_minor = moved_minor + 12345").run();
    expect(await totals()).not.toEqual(right);
    await sam("POST", "rebuild");
    expect(await totals()).toEqual(right);
  });

  it("pages the history", async () => {
    const { alex, acc } = await twoAdults();
    for (let i = 0; i < 5; i++)
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 100 + i,
      });
    const one = (await alex("GET", "history?limit=3")).body;
    const two = (await alex("GET", `history?limit=3&before=${one.next}`)).body;
    const ids = [...one.history, ...two.history].map((h: { id: number }) => h.id);
    expect(new Set(ids).size).toBe(6);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
  });
});
