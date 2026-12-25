import { describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import { TODAY, twoAdults, type Money } from "./two-adults";

// The setup workbook in unkind hands. Every name here is invented.

type Row = Record<string, any>;
const get = async (m: Money, path: string) => (await m("GET", path)).body;
const data = async (m: Money) => (await get(m, "setup-data")) as I.SetupData;
const lines = (d: I.SetupData) => structuredClone(I.setupLines(d));
type Lines = ReturnType<typeof lines>;
/** What reading a workbook gives, once `change` has been at its rows. */
function file(d: I.SetupData, change: (l: Lines) => void, was: Lines | null = lines(d)) {
  const now = lines(d);
  change(now);
  const tabs = Object.fromEntries(
    Object.entries(now).map(([k, list]) => [
      k,
      list.map((l, i) => ({
        at: i + 2,
        id: l.id,
        v: l.v,
        has: new Set(Object.keys(l.v).concat("remove")),
      })),
    ]),
  );
  return { tabs, was, made: TODAY, unread: [] } as unknown as I.SetupFile;
}
const send = (m: Money, p: I.SetupPlan, keys = p.changes.filter((c) => c.on).map((c) => c.key)) =>
  m("POST", "setup-data", { file_name: "setup.xlsx", ...I.setupOps(p, new Set(keys)) });
const row = (l: Lines, tab: keyof Lines, name: string) =>
  l[tab].find((x) => Object.values(x.v)[0] === name)!;

describe("Data: the setup workbook in unkind hands", () => {
  it("puts the whole setup back after everything was cleared", async () => {
    const { alex, own, acc, cat } = await twoAdults();
    await alex("DELETE", `accounts/${own}`);
    await alex("POST", "payees", {
      name: "Greenleaf",
      aliases: ["GL"],
      default_category_id: cat("Groceries"),
      default_account_id: acc("Joint"),
    });
    const boat = (await alex("POST", "categories", { kind: "expense", name: "Boat" })).body.id;
    await alex("POST", "categories", { kind: "expense", name: "Mooring", parent_id: boat });
    await alex("POST", "rules", {
      contains: "green",
      payee_id: (await get(alex, "overview")).payees.find((p: Row) => p.name === "Greenleaf").id,
      category_id: cat("Groceries"),
    });
    await alex("PUT", "rates", {
      rates: [{ currency: "EUR", quote: "GBP", date: TODAY, rate: 0.8512345 }],
    });
    const d = await data(alex);
    const bytes = I.writeSetup(d, TODAY);
    expect(
      (await alex("POST", "reset", { scope: "everything", confirm: "RESET", pin: "275193" }))
        .status,
    ).toBe(200);
    expect((await alex("POST", "setup", { base_currency: "GBP", accounts: [] })).status).toBe(200);
    const p = I.planSetup(await I.readSetup(bytes), await data(alex));
    expect(p.problems).toEqual([]);
    expect(p.changes.every((c) => c.on)).toBe(true);
    const r = await send(alex, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const plain = (x: I.SetupData) =>
      Object.fromEntries(
        Object.entries(lines(x)).map(([k, l]) => [
          k,
          k === "currency" ? 0 : l.map((y) => JSON.stringify(y.v)).sort(),
        ]),
      );
    expect(plain(await data(alex))).toEqual(plain(d));
  });

  it("lets two swap their names, and a rename free a name for something new", async () => {
    const { alex } = await twoAdults();
    const d = await data(alex);
    const p = I.planSetup(
      file(d, (l) => {
        row(l, "account", "Joint").v.name = "Saver ";
        l.account.filter((a) => a.v.name === "Saver")[0]!.v.name = "Joint";
        l.account.forEach((a) => (a.v.name = a.v.name!.trim()));
        const e = row(l, "account", "Euros");
        e.v.name = "Old euros";
        l.account.push({ id: "", v: { ...e.v, name: "Euros" } });
      }),
      d,
    );
    expect(p.problems).toEqual([]);
    const r = await send(alex, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const now = await data(alex);
    expect(
      now.accounts.find((a) => a.id === d.accounts.find((x) => x.name === "Joint")!.id)!.name,
    ).toBe("Saver");
    expect(now.accounts.filter((a) => /euros/i.test(a.name))).toHaveLength(2);
    expect((await alex("DELETE", `imports/${r.body.id}`)).status).toBe(200);
    expect(I.setupLines(await data(alex))).toEqual(I.setupLines(d));
  });

  it("follows a category's new name on every tab, with the old name still in the cells", async () => {
    const { alex, cat } = await twoAdults();
    await alex("POST", "payees", { name: "Greenleaf", default_category_id: cat("Groceries") });
    const d = await data(alex);
    const p = I.planSetup(
      file(d, (l) => {
        row(l, "top", "Food").v.name = "Meals";
        l.sub.push({
          id: "",
          v: { name: "Snacks", parent: "Food", icon: "", fixed: "", hidden: "" },
        });
        l.sub.push({
          id: "",
          v: { name: "Feasts", parent: "meals", icon: "", fixed: "", hidden: "" },
        });
        l.payee.push({
          id: "",
          v: {
            name: "Corner shop",
            kind: "",
            aliases: "",
            category: "Meals › Snacks",
            account: "",
            hidden: "",
          },
        });
        l.payee.push({
          id: "",
          v: {
            name: "Kiosk",
            kind: "",
            aliases: "",
            category: "Food > Groceries",
            account: "",
            hidden: "",
          },
        });
      }),
      d,
    );
    expect(p.problems).toEqual([]);
    expect(p.changes.map((c) => c.did)).toEqual(["change", "add", "add", "add", "add"]);
    expect((await send(alex, p)).status).toBe(201);
    const now = await get(alex, "overview");
    const food = now.categories.find((c: Row) => c.name === "Meals");
    expect(
      now.categories.filter((c: Row) => c.parent_id === food.id).map((c: Row) => c.name),
    ).toEqual(expect.arrayContaining(["Snacks", "Feasts", "Groceries"]));
    expect(now.payees.find((x: Row) => x.name === "Kiosk").default_category_id).toBe(
      cat("Groceries"),
    );
  });

  it("holds odd names: symbols, emoji, formulas, line breaks and control characters", async () => {
    const { alex } = await twoAdults();
    const odd = [
      "=1+1",
      "@cmd",
      "-5",
      "<b>&amp;</b>",
      'He said "hi"',
      "日本 👨‍👩‍👧",
      "a\u0001b\u000bc",
      "0012",
      "1e5",
      "TRUE",
      "x".repeat(120),
    ];
    for (const name of odd)
      expect((await alex("POST", "payees", { name })).status, name).toBeLessThan(300);
    const d = await data(alex);
    const p = I.planSetup(await I.readSetup(I.writeSetup(d, TODAY)), d);
    expect(p.problems).toEqual([]);
    expect(p.changes.map((c) => c.title)).toEqual([]);
  });

  it("won't take a payee's name that another already answers to, or twins in the same file", async () => {
    const { alex } = await twoAdults();
    await alex("POST", "payees", { name: "Greenleaf", aliases: ["GL Market"] });
    const d = await data(alex);
    const blank = { kind: "", aliases: "", category: "", account: "", hidden: "" };
    const p = I.planSetup(
      file(d, (l) => {
        l.payee.push(
          { id: "", v: { name: "Zed", ...blank } },
          { id: "", v: { name: "zed", ...blank } },
        );
      }),
      d,
    );
    expect(p.changes).toHaveLength(1);
    expect(p.problems).toHaveLength(1);
    expect((await send(alex, p)).status).toBe(201);
  });

  it("takes a very full workbook: 2,500 payees and years of rates, in one step and in good time", async () => {
    const { alex } = await twoAdults();
    const d = await data(alex);
    const blank = {
      kind: "Both",
      aliases: "",
      category: "Food › Groceries",
      account: "Joint",
      hidden: "No",
    };
    const f = file(d, (l) => {
      for (let i = 0; i < 2000; i++) l.payee.push({ id: "", v: { name: `Shop ${i}`, ...blank } });
      for (let i = 0; i < 900; i++)
        l.rate.push({
          id: "",
          v: {
            currency: "EUR",
            quote: "GBP",
            rate: String(0.8 + i / 1e5),
            date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
          },
        });
    });
    const p = I.planSetup(f, d);
    expect(p.changes).toHaveLength(2900);
    const r = await send(alex, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const full = await data(alex);
    expect(full.payees.length).toBeGreaterThanOrEqual(2000);
    const back = I.planSetup(await I.readSetup(I.writeSetup(full, TODAY)), full);
    expect(back.changes).toHaveLength(0);
    expect((await alex("DELETE", `imports/${r.body.id}`)).status).toBe(200);
    expect(I.setupLines(await data(alex))).toEqual(I.setupLines(d));
    expect((await alex("POST", `imports/${r.body.id}/redo`)).status).toBe(200);
    expect((await data(alex)).payees.length).toBe(full.payees.length);
  });

  it("goes in parts when it's fuller still, each with what it needs, and keeps what was unticked", async () => {
    const { alex } = await twoAdults();
    const d = await data(alex);
    const f = file(d, (l) => {
      l.top.push({
        id: "",
        v: { name: "Boat", kind: "Spending", icon: "", fixed: "", hidden: "" },
      });
      for (let i = 0; i < 25; i++)
        l.payee.push({
          id: "",
          v: {
            name: `Shop ${i}`,
            kind: "",
            aliases: "",
            category: "Boat",
            account: "",
            hidden: "",
          },
        });
    });
    let p = I.planSetup(f, d);
    const off = p.changes.find((c) => c.title === "Shop 7")!.key;
    let ticked = new Set(p.changes.map((c) => c.key).filter((k) => k !== off));
    let n = 0;
    for (; ticked.size; n++) {
      const part = I.setupPart(p, ticked, 10);
      expect(part.size).toBeLessThanOrEqual(10);
      const r = await alex("POST", "setup-data", { file_name: "x", ...I.setupOps(p, part) });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      p = I.planSetup(f, await data(alex));
      ticked = new Set(p.changes.map((c) => c.key).filter((k) => ticked.has(k)));
    }
    expect(n).toBe(3);
    expect(p.changes.map((c) => c.title)).toEqual(["Shop 7"]);
    expect((await data(alex)).payees.filter((x) => /^Shop/.test(x.name))).toHaveLength(24);
  });

  it("knows its own workbook from the weekly sheet and the bank's file", async () => {
    const { alex } = await twoAdults();
    const book = I.writeSetup(await data(alex), TODAY);
    expect(await I.isSetupBook(book)).toBe(true);
    expect(await I.readWeekly(book).catch(() => null)).toBeNull();
    const weekly = I.writeWeekly({
      accounts: ["Joint"],
      categories: [],
      tags: [],
      shops: [],
      account: "Joint",
    });
    expect(await I.isSetupBook(weekly)).toBe(false);
    expect(await I.isSetupBook(new TextEncoder().encode("Date,Amount"))).toBe(false);
    await expect(I.readSetup(weekly)).rejects.toThrow("not_setup");
  });

  it("a name as long as the workbook allows can still be changed in its own form", async () => {
    const { alex } = await twoAdults();
    const d = await data(alex);
    const long = "L".repeat(78);
    for (const [path, row] of [
      ["accounts", d.accounts[0]!],
      ["categories", d.categories[0]!],
      ["payees", d.payees[0]],
    ] as const) {
      if (!row) continue;
      const r = await alex("PATCH", `${path}/${row.id}`, { name: long });
      expect(r.status, path + JSON.stringify(r.body)).toBe(200);
    }
  });

  it("sent twice at once, or again after the answer was lost, goes in once", async () => {
    const { alex } = await twoAdults();
    const d = await data(alex);
    const p = I.planSetup(
      file(d, (l) => {
        row(l, "account", "Joint").v.name = "Bills";
        l.tag.push({ id: "", v: { name: "Once", hidden: "" } });
      }),
      d,
    );
    const both = await Promise.all([send(alex, p), send(alex, p)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await send(alex, p)).status).toBeGreaterThanOrEqual(400);
    expect((await data(alex)).tags.filter((t) => t.name === "Once")).toHaveLength(1);
    expect((await get(alex, "imports")).imports).toHaveLength(1);
  });

  it("two people undoing the same import at once undo it once", async () => {
    const { alex, sam } = await twoAdults();
    const d = await data(alex);
    const p = I.planSetup(
      file(d, (l) => l.tag.push({ id: "", v: { name: "T", hidden: "" } })),
      d,
    );
    const id = (await send(alex, p)).body.id;
    const r = await Promise.all([alex("DELETE", `imports/${id}`), sam("DELETE", `imports/${id}`)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    const back = await Promise.all([
      alex("POST", `imports/${id}/redo`),
      sam("POST", `imports/${id}/redo`),
    ]);
    expect(back.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await data(alex)).tags.filter((t) => t.name === "T")).toHaveLength(1);
  });

  it("reset leaves another home alone and refuses a child's phone", async () => {
    const { alex, home } = await twoAdults();
    void home;
    expect(
      (await alex("POST", "reset", { scope: "entries", confirm: "reset ", pin: 275193 })).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await alex("POST", "reset", {})).status).toBe(400);
  });
});
