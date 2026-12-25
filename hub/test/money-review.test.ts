import { describe, expect, it } from "vitest";
import { testEnv } from "./helpers";
import { TODAY, twoAdults, type Money } from "./two-adults";

// What an independent review of Money broke: each test here failed before its fix. Every name is
// invented.

const day = (n: number, from = TODAY) =>
  new Date(Date.parse(`${from}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const bal = async (m: Money, id: string) =>
  (await m("GET", "overview")).body.accounts.find((a: { id: string }) => a.id === id)
    .balance_minor as number;
const undo = (m: Money, batch: string) => m("POST", `history/${batch}/undo`);
const photo = async (m: Money, txn: string) =>
  (
    await m("POST", `txns/${txn}/receipts`, {
      v: 1,
      shop: "Toy box",
      date: TODAY,
      total_minor: 999,
      items: [{ name: "Kite", price_minor: 999 }],
      lines: ["KITE 9.99"],
    })
  ).body.id as string;

describe("a transfer from a shared account to a private one", () => {
  it("tells the other adult nothing but the amount on their statement", async () => {
    const { alex, sam, own, acc } = await twoAdults();
    const joint = acc("Joint");
    const t = await alex("POST", "txns", {
      type: "transfer",
      account_id: joint,
      transfer_account_id: own,
      amount_minor: 4321,
      date: TODAY,
      note: "Surprise party fund",
      repeat: "month",
    });
    expect(t.status).toBe(201);
    const back = await alex("POST", "txns", {
      type: "transfer",
      account_id: own,
      transfer_account_id: joint,
      amount_minor: 1234,
      date: TODAY,
      note: "Surprise refund",
    });
    for (const path of [
      "overview",
      "txns",
      "txns?q=surprise",
      "history",
      "deleted",
      "recurring",
      "recurring/detect",
      `accounts/${joint}/trend`,
      `calendar?month=${TODAY.slice(0, 7)}`,
      "suggest?type=transfer&q=surprise",
      "suggest?type=transfer",
      "forecast",
      "pot",
      "pulse",
      "insights",
      "plan/summary",
      "budget",
      "subscriptions",
      "goals",
      "roundups",
      "returns",
      "ious",
      "export",
      "export/txns",
      "imports",
      `reconcile/${joint}`,
    ]) {
      const r = await sam("GET", path);
      expect(r.status, path).toBe(200);
      const text = JSON.stringify(r.body);
      expect(text, path).not.toMatch(/Surprise/i);
      expect(text, path).not.toContain(own);
      // Ids and times are random digits: 4321 can turn up in them by chance.
      const words = text.replace(
        /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z/g,
        "",
      );
      if (!path.startsWith("reconcile")) expect(words, path).not.toContain("4321");
    }
    // The amount is on the shared account's statement, so it's there to tick, and only that.
    const rec = (await sam("GET", `reconcile/${joint}`)).body;
    const seen = rec.txns.find((x: { id: string }) => x.id === t.body.id);
    expect(seen).toMatchObject({ amount_minor: 4321, note: null, transfer_account_id: null });
    const done = await sam("POST", `reconcile/${joint}`, {
      statement_date: TODAY,
      closing_minor: 100000 - 4321 + 1234,
      ids: [t.body.id, back.body.id],
    });
    expect(done.status).toBe(200);
    expect(JSON.stringify((await sam("GET", "history")).body)).not.toMatch(/Surprise/);
    // Their own Undo still works, and Alex's own words are untouched.
    expect((await undo(sam, done.body.batch_id)).status).toBe(200);
    const mine = (await alex("GET", "txns")).body.txns;
    expect(mine.map((x: { status: string }) => x.status)).toEqual(["cleared", "cleared"]);
    expect(JSON.stringify(mine)).toContain("Surprise party fund");
    // Entering the same amount doesn't bring it up either.
    const same = await sam("POST", "txns", {
      type: "transfer",
      account_id: joint,
      transfer_account_id: acc("Saver"),
      amount_minor: 4321,
      date: TODAY,
    });
    expect(same.body.possible_duplicate).toBeUndefined();
  });

  it("an undone import into a private account stays unseen; a shared one doesn't", async () => {
    const { alex, sam, own, acc } = await twoAdults();
    const run = async (file: string, account: string) => {
      const id = (await alex("POST", "imports", { file_name: file, source: "CSV" })).body.id;
      const rows = [
        {
          type: "expense",
          account_id: account,
          amount_minor: 500,
          date: TODAY,
          fingerprint: `f-${file}`,
        },
      ];
      expect((await alex("POST", `imports/${id}/rows`, { rows })).status).toBe(200);
      expect((await alex("POST", `imports/${id}/finish`, {})).status).toBe(200);
      expect((await alex("DELETE", `imports/${id}`)).status).toBe(200);
      return id as string;
    };
    await run("secret-bank.csv", own);
    await run("joint-bank.csv", acc("Joint"));
    for (const path of ["imports", "history"]) {
      const text = JSON.stringify((await sam("GET", path)).body);
      expect(text, path).not.toContain("secret-bank");
      expect(text, path).toContain("joint-bank");
      expect(JSON.stringify((await alex("GET", path)).body), path).toContain("secret-bank");
    }
  });

  it("a private entry deleted in bulk, put back and deleted again never shows", async () => {
    const { alex, sam, own } = await twoAdults();
    const t = await alex("POST", "txns", {
      type: "expense",
      account_id: own,
      amount_minor: 700,
      date: TODAY,
    });
    const del = await alex("POST", "txns/bulk", { ids: [t.body.id], delete: true });
    const back = await undo(alex, del.body.batch_id);
    expect(back.status).toBe(200);
    const seen = (await sam("GET", "history")).body.history;
    expect(seen.filter((h: { entity: string }) => h.entity === "bulk")).toEqual([]);
    expect((await undo(sam, back.body.batch_id)).status).toBe(404);
  });
});

describe("repeats that post themselves", () => {
  it("catch up however many are due, and one that can't post is named", async () => {
    const { alex, sam, acc, cat } = await twoAdults();
    const make = async (body: object, every = "month") => {
      const t = await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 1000,
        date: day(-40),
        category_id: cat("Food"),
        repeat: every,
        ...body,
      });
      expect(t.status, JSON.stringify(t.body)).toBe(201);
    };
    for (let i = 0; i < 11; i++) await make({ note: `Bill ${i}`, amount_minor: 1000 + i });
    await make({ note: "Weekly", amount_minor: 200 }, "week");
    await testEnv.DB.prepare("UPDATE money_recurring SET mode = 'post'").run();
    // One whose account is gone from under it.
    await testEnv.DB.prepare(
      "UPDATE money_recurring SET name = 'Old gym', template = json_set(template, '$.account_id', 'gone') WHERE json_extract(template, '$.note') = 'Bill 3'",
    ).run();
    const due = (await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_recurring WHERE next_date <= ?",
    )
      .bind(TODAY)
      .first<{ n: number }>())!.n;
    expect(due).toBe(12);
    const skip: string[] = [];
    let posted = 0;
    let turns = 0;
    for (let more = true; more && turns < 40; turns++) {
      const r = await sam("POST", "recurring/run", { today: TODAY, skip });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      posted += r.body.posted;
      for (const f of r.body.failed) skip.push(f.id);
      if (r.body.failed.length) expect(r.body.failed[0].name).toBe("Old gym");
      more = r.body.more;
    }
    expect(skip).toHaveLength(1);
    const left = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_recurring WHERE next_date <= ?",
    )
      .bind(TODAY)
      .first<{ n: number }>();
    expect(left!.n).toBe(1); // only the one that can't
    expect(posted).toBe(10 + 5); // ten monthly once, the weekly one five times
    expect(turns).toBeLessThan(20);
  });

  it("post without a category that has since been deleted", async () => {
    const { alex, acc, cat } = await twoAdults();
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1000,
      date: day(-40),
      category_id: cat("Food"),
      repeat: "month",
    });
    await testEnv.DB.prepare(
      "UPDATE money_recurring SET mode = 'post', template = json_set(template, '$.category_id', 'gone')",
    ).run();
    const r = await alex("POST", "recurring/run", { today: TODAY });
    expect(r.body).toMatchObject({ posted: 1, failed: [] });
  });

  it("keep a split's shares when the amount changes", async () => {
    const { alex, acc, cat } = await twoAdults();
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1000,
      date: TODAY,
      splits: [
        { category_id: cat("Food"), amount_minor: 750 },
        { category_id: cat("Housing"), amount_minor: 250 },
      ],
      repeat: "month",
    });
    const id = (await alex("GET", "recurring")).body.recurring[0].id;
    await alex("PATCH", `recurring/${id}`, { amount_minor: 2000 });
    expect((await alex("POST", `recurring/${id}/add`, {})).status).toBe(201);
    const r = await alex("POST", `recurring/${id}/add`, { amount_minor: 400 });
    const t = (await alex("GET", "txns")).body.txns.find((x: { id: string }) => x.id === r.body.id);
    expect(t.splits.map((s: { amount_minor: number }) => s.amount_minor)).toEqual([300, 100]);
  });
});

describe("merging and deleting", () => {
  const plan = (m: Money, lines: [string, number][]) =>
    m("PUT", "budget", {
      lines: lines.map(([target_id, planned_minor]) => ({
        target_type: "category",
        target_id,
        planned_minor,
      })),
    });
  const planned = async (m: Money) =>
    Object.fromEntries(
      (await m("GET", "budget")).body.lines.map(
        (l: { target_id: string; planned_minor: number }) => [l.target_id, l.planned_minor],
      ),
    );

  it("a merged category takes its repeats, budget and reports along, and Undo brings them back", async () => {
    const { alex, acc, cat } = await twoAdults();
    const [food, home] = [cat("Food"), cat("Housing")];
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1000,
      date: TODAY,
      category_id: food,
      repeat: "month",
    });
    await plan(alex, [
      [food, 5000],
      [home, 7000],
    ]);
    const rep = await alex("POST", "reports", {
      name: "Food only",
      spec: {
        data: "spending",
        from: TODAY,
        to: TODAY,
        by: ["month"],
        filters: { category: [food] },
      },
    });
    const merged = await alex("POST", `categories/${food}/merge`, { into: home });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    expect(await planned(alex)).toEqual({ [home]: 12000 });
    const rec = (await alex("GET", "recurring")).body.recurring[0];
    expect(rec.template.category_id).toBe(home);
    expect((await alex("POST", `recurring/${rec.id}/add`, {})).status).toBe(201);
    expect((await alex("POST", "budget/close", {})).status).toBe(201);
    if (rep.status === 201)
      expect(JSON.stringify((await alex("GET", "reports")).body)).not.toContain(food);

    const u = await undo(alex, merged.body.batch_id);
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(await planned(alex)).toEqual({ [food]: 5000, [home]: 7000 });
    expect((await alex("GET", "recurring")).body.recurring[0].template.category_id).toBe(food);
    // And the undo can be undone: merged again.
    expect((await undo(alex, u.body.batch_id)).status).toBe(200);
    expect(await planned(alex)).toEqual({ [home]: 12000 });
    expect(
      (await alex("GET", "overview")).body.categories.some((c: { id: string }) => c.id === food),
    ).toBe(false);
  });

  it("merging a sub-category into its own parent doesn't raise the parent's plan", async () => {
    const { alex, cat } = await twoAdults();
    const food = cat("Food");
    const kid = (
      await alex("POST", "categories", { kind: "expense", name: "Snacks", parent_id: food })
    ).body.id;
    await plan(alex, [
      [food, 5000],
      [kid, 1000],
    ]);
    const m = await alex("POST", `categories/${kid}/merge`, { into: food });
    expect(m.status).toBe(200);
    expect(await planned(alex)).toEqual({ [food]: 5000 });
    expect((await undo(alex, m.body.batch_id)).status).toBe(200);
    expect(await planned(alex)).toEqual({ [food]: 5000, [kid]: 1000 });
  });

  it("undoing a merge leaves what the other adult changed since", async () => {
    const { alex, sam, acc, cat } = await twoAdults();
    const [food, home, travel] = [cat("Food"), cat("Housing"), cat("Transport")];
    const add = async () =>
      (
        await alex("POST", "txns", {
          type: "expense",
          account_id: acc("Joint"),
          amount_minor: 1000,
          date: TODAY,
          category_id: food,
        })
      ).body.id as string;
    const [a, b] = [await add(), await add()];
    const shop = (await alex("POST", "payees", { name: "Corner shop", default_category_id: food }))
      .body.id;
    const merged = await alex("POST", `categories/${food}/merge`, { into: home });
    expect((await sam("PATCH", `txns/${a}`, { category_id: travel })).status).toBe(200);
    expect((await sam("PATCH", `payees/${shop}`, { name: "Corner store" })).status).toBe(200);
    expect((await undo(alex, merged.body.batch_id)).status).toBe(200);
    const list = (await alex("GET", "txns")).body.txns as { id: string; category_id: string }[];
    expect(list.find((t) => t.id === a)!.category_id).toBe(travel);
    expect(list.find((t) => t.id === b)!.category_id).toBe(food);
    const p = (await alex("GET", "overview")).body.payees.find(
      (x: { id: string }) => x.id === shop,
    );
    expect(p).toMatchObject({ name: "Corner store", default_category_id: food });
  });

  it("a merge made before this version is undone only where nothing was touched since", async () => {
    const { alex, sam, acc, cat } = await twoAdults();
    const [food, home, travel] = [cat("Food"), cat("Housing"), cat("Transport")];
    const ids: string[] = [];
    for (let i = 0; i < 2; i++)
      ids.push(
        (
          await alex("POST", "txns", {
            type: "expense",
            account_id: acc("Joint"),
            amount_minor: 1000,
            date: TODAY,
            category_id: food,
          })
        ).body.id,
      );
    const merged = await alex("POST", `categories/${food}/merge`, { into: home });
    await testEnv.DB.prepare(
      `UPDATE money_history SET before_json = json_remove(before_json, '$.moves[0].to') WHERE batch_id = ?`,
    )
      .bind(merged.body.batch_id)
      .run();
    await new Promise((r) => setTimeout(r, 5));
    await sam("PATCH", `txns/${ids[0]}`, { category_id: travel });
    expect((await undo(alex, merged.body.batch_id)).status).toBe(200);
    const list = (await alex("GET", "txns")).body.txns as { id: string; category_id: string }[];
    expect(list.find((t) => t.id === ids[0])!.category_id).toBe(travel);
    expect(list.find((t) => t.id === ids[1])!.category_id).toBe(food);
  });

  it("a merged payee's repeats go with it, and come back", async () => {
    const { alex, acc } = await twoAdults();
    const p = async (name: string) => (await alex("POST", "payees", { name })).body.id as string;
    const [a, b] = [await p("Gas Co"), await p("Gas Company")];
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1000,
      date: TODAY,
      payee_id: a,
      repeat: "month",
    });
    const m = await alex("POST", `payees/${a}/merge`, { into: b });
    const payee = async () =>
      (await alex("GET", "recurring")).body.recurring[0].template.payee_id as string;
    expect(await payee()).toBe(b);
    expect((await undo(alex, m.body.batch_id)).status).toBe(200);
    expect(await payee()).toBe(a);
  });

  it("a category a repeat or a budget uses can't be deleted", async () => {
    const { alex, cat } = await twoAdults();
    await plan(alex, [[cat("Food"), 5000]]);
    const kids = (await alex("GET", "overview")).body.categories.filter(
      (c: { parent_id: string }) => c.parent_id === cat("Food"),
    );
    for (const k of kids) await alex("DELETE", `categories/${k.id}`);
    const r = await alex("DELETE", `categories/${cat("Food")}`);
    expect(r.body.error).toBe("in_use");
  });

  it("deleted entries get their receipts back, one by one and in bulk", async () => {
    const { alex, acc } = await twoAdults();
    const t = (
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 999,
        date: TODAY,
      })
    ).body.id as string;
    const r = await photo(alex, t);
    for (const del of [
      () => alex("DELETE", `txns/${t}`),
      () => alex("POST", "txns/bulk", { ids: [t], delete: true }),
    ]) {
      const d = await del();
      expect((await alex("GET", `receipts/${r}`)).status).toBe(404);
      expect((await undo(alex, d.body.batch_id)).status).toBe(200);
      expect((await alex("GET", `receipts/${r}`)).status).toBe(200);
    }
    const kept = () =>
      testEnv.DB.prepare("SELECT COUNT(*) AS n FROM money_receipt_kept").first<{ n: number }>();
    expect((await kept())!.n).toBe(0);
    // Housekeeping is what removes them for good.
    await alex("DELETE", `txns/${t}`);
    expect((await kept())!.n).toBe(1);
    const gone = (await alex("GET", "deleted")).body.deleted.map((x: { id: number }) => x.id);
    expect((await alex("POST", "deleted/remove", { ids: gone })).status).toBe(200);
    expect((await kept())!.n).toBe(0);
  });

  it("a deleted category or account comes back with what pointed at it", async () => {
    const { alex } = await twoAdults();
    const c = (await alex("POST", "categories", { kind: "expense", name: "Pets" })).body.id;
    const p = (await alex("POST", "payees", { name: "Vet", default_category_id: c })).body.id;
    const a = (await alex("POST", "accounts", { name: "Tin", type: "cash" })).body.id;
    const g = (await alex("POST", "groups", { name: "Tins", members: [a] })).body.id;
    for (const path of [`categories/${c}`, `accounts/${a}`]) {
      const d = await alex("DELETE", path);
      expect(d.status).toBe(200);
      const u = await undo(alex, d.body.batch_id);
      expect(u.status).toBe(200);
      // Undone, done again and undone again: the links survive each turn.
      const again = await undo(alex, u.body.batch_id);
      expect(again.status).toBe(200);
      expect((await undo(alex, again.body.batch_id)).status).toBe(200);
    }
    const ov = (await alex("GET", "overview")).body;
    expect(ov.payees.find((x: { id: string }) => x.id === p).default_category_id).toBe(c);
    expect(ov.groups.find((x: { id: string }) => x.id === g).members).toEqual([a]);
  });
});

describe("Undo", () => {
  it("takes back anything just added, and puts it back again", async () => {
    const { alex, acc, cat } = await twoAdults();
    const joint = acc("Joint");
    const spend = { type: "expense", account_id: joint, amount_minor: 1000, date: TODAY };
    const made: [string, object][] = [
      ["txns", spend],
      ["txns", { ...spend, to_finish: true, amount_minor: 0 }],
      ["txns", { ...spend, repeat: "month", category_id: cat("Food") }],
      ["txns/batch", { txns: [{ ...spend, repeat: "week" }, spend] }],
      ["accounts", { name: "Jar", type: "cash" }],
      ["groups", { name: "Some", members: [joint] }],
      ["categories", { kind: "expense", name: "Model trains" }],
      ["tags", { name: "holiday" }],
      ["payees", { name: "Corner shop" }],
      ["goals", { name: "Trip", target_minor: 50000, account_id: acc("Saver") }],
      ["reports", { name: "Mine", spec: { data: "spending", dates: { kind: "month" } } }],
    ];
    for (const [path, body] of made) {
      const r = await alex("POST", path, body);
      const label = `${path} ${JSON.stringify(body)} ${JSON.stringify(r.body)}`;
      expect(r.status, label).toBe(201);
      const u = await undo(alex, r.body.batch_id);
      expect(u.status, `${label} undo: ${JSON.stringify(u.body)}`).toBe(200);
      expect((await undo(alex, u.body.batch_id)).status, label).toBe(200);
    }
  });

  it("goes back one step at a time, newest first", async () => {
    const { alex, acc } = await twoAdults();
    const t = await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1000,
      date: TODAY,
      repeat: "month",
    });
    const r = (await alex("GET", "recurring")).body.recurring[0];
    const plan = await alex("PATCH", `recurring/${r.id}/plan`, { mode: "post", name: "Gym" });
    const note = await alex("PATCH", `txns/${t.body.id}`, { note: "x" });
    for (const step of [note, plan, t])
      expect((await undo(alex, step.body.batch_id)).status).toBe(200);
    expect((await alex("GET", "recurring")).body.recurring).toEqual([]);
    expect(await bal(alex, acc("Joint"))).toBe(100000);
  });
});

describe("money between currencies", () => {
  it("can wait for its amounts when it's kept to finish later", async () => {
    const { alex, acc } = await twoAdults();
    const move = {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: acc("Euros"),
      amount_minor: 0,
      date: TODAY,
    };
    expect((await alex("POST", "txns", move)).status).toBe(400);
    const t = await alex("POST", "txns/batch", { txns: [{ ...move, to_finish: true }] });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const id = (await alex("GET", "txns?to_finish=1")).body.txns[0].id;
    const done = { amount_minor: 1000, to_finish: false };
    expect((await alex("PATCH", `txns/${id}`, done)).body.error).toBe("missing_received_minor");
    const ok = await alex("PATCH", `txns/${id}`, { ...done, received_minor: 1200 });
    expect(ok.status).toBe(200);
    expect(await bal(alex, acc("Euros"))).toBe(11200);
  });

  it("needs the amount received, and repeats use the latest rate", async () => {
    const { alex, acc } = await twoAdults();
    const move = {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: acc("Euros"),
      amount_minor: 10000,
      date: day(-40),
    };
    expect((await alex("POST", "txns", move)).body.error).toBe("missing_received_minor");
    expect((await alex("POST", "txns/batch", { txns: [move] })).status).toBe(400);
    const t = await alex("POST", "txns", { ...move, received_minor: 12000, repeat: "month" });
    expect(t.status).toBe(201);
    expect(await bal(alex, acc("Euros"))).toBe(22000);
    const id = (await alex("GET", "recurring")).body.recurring[0].id;
    // No rate saved: the same share as last time, for half the amount.
    await alex("POST", `recurring/${id}/add`, { amount_minor: 5000 });
    expect(await bal(alex, acc("Euros"))).toBe(28000);
    await alex("PUT", "rates", {
      rates: [{ currency: "GBP", quote: "EUR", date: day(-60), rate: 1.1 }],
    });
    await alex("POST", `recurring/${id}/add`, {});
    expect(await bal(alex, acc("Euros"))).toBe(39000);
    // A note can still be put right without touching the amounts.
    expect((await alex("PATCH", `txns/${t.body.id}`, { note: "Holiday" })).status).toBe(200);
  });
});

describe("the same money, once", () => {
  it("two phones moving round-ups together move them once", async () => {
    const { alex, sam, acc } = await twoAdults();
    await alex("PATCH", `accounts/${acc("Joint")}`, { round_ups: true });
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 1040,
      date: TODAY,
    });
    const all = await Promise.all([
      alex("POST", "roundups/sweep", { to_account_id: acc("Saver") }),
      sam("POST", "roundups/sweep", { to_account_id: acc("Saver") }),
    ]);
    expect(all.filter((r) => r.status >= 500)).toEqual([]);
    expect(await bal(alex, acc("Saver"))).toBe(60);
  });

  it("undoing an import leaves a bill that has moved on since", async () => {
    const { alex, acc } = await twoAdults();
    const make = async (note: string) => {
      await alex("POST", "txns", {
        type: "expense",
        account_id: acc("Joint"),
        amount_minor: 1000,
        date: day(-35),
        note,
        repeat: "month",
      });
    };
    await make("Water");
    await make("Phone");
    const list = async () =>
      (await alex("GET", "recurring")).body.recurring as {
        id: string;
        next_date: string;
        template: { note: string };
      }[];
    const before = await list();
    const id = (await alex("POST", "imports", { file_name: "a.csv", source: "CSV" })).body.id;
    await alex("POST", `imports/${id}/finish`, { bills: before.map((b) => b.id) });
    const water = before.find((b) => b.template.note === "Water")!;
    const phone = before.find((b) => b.template.note === "Phone")!;
    await alex("POST", `recurring/${water.id}/add`, {});
    const moved = (await list()).find((b) => b.id === water.id)!.next_date;
    expect((await alex("DELETE", `imports/${id}`)).status).toBe(200);
    const after = await list();
    expect(after.find((b) => b.id === water.id)!.next_date).toBe(moved);
    expect(after.find((b) => b.id === phone.id)!.next_date).toBe(phone.next_date);
  });

  it("an import stopped part-way still adds up", async () => {
    const { alex, acc } = await twoAdults();
    const id = (await alex("POST", "imports", { file_name: "b.csv", source: "CSV" })).body.id;
    const rows = [
      { type: "expense", account_id: acc("Joint"), amount_minor: 2500, date: TODAY },
      {
        type: "transfer",
        account_id: acc("Joint"),
        transfer_account_id: acc("Saver"),
        amount_minor: 500,
        date: TODAY,
      },
    ];
    expect((await alex("POST", `imports/${id}/rows`, { rows })).status).toBe(200);
    expect(await bal(alex, acc("Joint"))).toBe(97000);
    expect(await bal(alex, acc("Saver"))).toBe(500);
    expect((await alex("POST", `imports/${id}/finish`, {})).status).toBe(200);
    expect(await bal(alex, acc("Joint"))).toBe(97000);
    expect((await alex("DELETE", `imports/${id}`)).status).toBe(200);
    expect(await bal(alex, acc("Joint"))).toBe(100000);
  });
});

describe("budgets", () => {
  const many = async (m: Money, n: number) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++)
      ids.push((await m("POST", "categories", { kind: "expense", name: `Extra ${i}` })).body.id);
    return ids;
  };

  it("save any number of lines, with one Undo", async () => {
    const { alex } = await twoAdults();
    const ids = await many(alex, 60);
    const put = (n: number, amount: number) =>
      alex("PUT", "budget", {
        lines: ids
          .slice(0, n)
          .map((target_id) => ({ target_type: "category", target_id, planned_minor: amount })),
      });
    const sum = async () =>
      (await alex("GET", "budget")).body.lines.reduce(
        (a: number, l: { planned_minor: number }) => a + l.planned_minor,
        0,
      );
    expect((await put(30, 100)).status).toBe(200);
    const big = await put(60, 200);
    expect(big.status).toBe(200);
    expect(await sum()).toBe(12000);
    const fewer = await put(10, 200);
    expect(await sum()).toBe(2000);
    expect((await undo(alex, fewer.body.batch_id)).status).toBe(200);
    expect(await sum()).toBe(12000);
    expect((await undo(alex, big.body.batch_id)).status).toBe(200);
    expect(await sum()).toBe(3000);
    expect((await put(30, 100)).body.batch_id).toBeNull(); // nothing changed, nothing to undo
  });

  it("the year grid is the same plan the budget shows, pay day or not", async () => {
    const { alex, cat } = await twoAdults();
    const year = Number(TODAY.slice(0, 4));
    for (const pay_day of [null, 25, 31]) {
      await alex("PATCH", "settings", { pay_day });
      const months = (await alex("GET", `budget/grid?year=${year}&mode=planned`)).body.months;
      expect(months).toHaveLength(12);
      expect(new Set(months.map((d: string) => d.slice(0, 7))).size).toBe(12);
      const amount = 1000 + (pay_day ?? 0);
      const put = await alex("PUT", "budget/grid", {
        year,
        cells: [{ category_id: cat("Food"), month: 3, planned_minor: amount }],
      });
      const seen = async () =>
        (await alex("GET", `budget?date=${months[2]}`)).body.lines.map(
          (l: { planned_minor: number }) => l.planned_minor,
        );
      expect(await seen(), String(pay_day)).toEqual([amount]);
      const grid = (await alex("GET", `budget/grid?year=${year}`)).body;
      expect(grid.planned[cat("Food")][2]).toBe(amount);
      if (pay_day === 25) {
        // Undo puts back March's plan from before the pay day changed: it moved along with it.
        expect((await undo(alex, put.body.batch_id)).status).toBe(200);
        expect(await seen()).toEqual([1000]);
      }
    }
  });

  it("carry over many months to the same figure as before", async () => {
    const { alex, acc, cat } = await twoAdults();
    const first = `${TODAY.slice(0, 7)}-01`;
    let d = first;
    for (let i = 0; i < 6; i++) {
      await alex("PUT", "budget", {
        date: d,
        lines: [
          {
            target_type: "category",
            target_id: cat("Food"),
            planned_minor: 1000,
            carry: "both",
          },
        ],
      });
      if (i)
        await alex("POST", "txns", {
          type: "expense",
          account_id: acc("Joint"),
          amount_minor: i === 2 ? 1700 : 600,
          date: d,
          category_id: cat("Food"),
        });
      d = `${day(-1, d).slice(0, 7)}-01`;
    }
    // Five months before: four with 400 left and one 700 over.
    const line = (await alex("GET", `budget?date=${first}`)).body.lines[0];
    expect(line.left).toBe(1000 + 4 * 400 - 700);
  });
});
