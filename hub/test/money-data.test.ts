import { describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import { COLUMNS, columnsOf, type KeptTable } from "../src/money/parts";
import { testEnv } from "./helpers";
import { TODAY, twoAdults, type Money } from "./two-adults";

// Every name, shop and amount here is invented.

type Row = Record<string, any>;
const get = async (m: Money, path: string) => (await m("GET", path)).body;
const balances = async (m: Money) =>
  Object.fromEntries(
    (await get(m, "overview")).accounts.map((a: Row) => [a.name, a.balance_minor]),
  );
const imports = async (m: Money) => (await get(m, "imports")).imports as Row[];
const undo = (m: Money, id: string, anyway = false) =>
  m("DELETE", `imports/${id}${anyway ? "?anyway=1" : ""}`);
const redo = (m: Money, id: string) => m("POST", `imports/${id}/redo`);

/** One import with a new shop, category, tag and rule, and a split. */
async function bring(m: Money, account: string, name: string, amount = 1000, more: Row = {}) {
  const start = await m("POST", "imports", {
    file_name: `${name}.csv`,
    source: "CSV",
    names: {
      payees: [{ name: `Shop ${name}` }],
      categories: [{ path: `Cat ${name} › Sub ${name}`, kind: "expense" }],
      tags: [`Tag ${name}`],
      ...more.names,
    },
    extras: {
      rules: [{ contains: `rule ${name}`, payee: `Shop ${name}` }],
      rates: [{ currency: "USD", quote: "GBP", date: more.day ?? "2026-01-01", rate: 0.79123456 }],
    },
  });
  expect(start.status).toBe(201);
  const id = start.body.id as string;
  const sub = start.body.categories[`Cat ${name} › Sub ${name}`];
  const rows = await m("POST", `imports/${id}/rows`, {
    rows: [
      {
        type: "expense",
        account_id: account,
        amount_minor: amount,
        date: TODAY,
        payee_id: start.body.payees[`shop ${name}`.toLowerCase()],
        category_id: sub,
        description: `SHOP ${name}`,
        tags: [start.body.tags[`tag ${name}`.toLowerCase()]],
        fingerprint: `f-${name}`,
      },
    ],
  });
  expect(rows.status, JSON.stringify(rows.body)).toBe(200);
  const fin = await m("POST", `imports/${id}/finish`, { counts: {} });
  expect(fin.status).toBe(200);
  return { id, batch: fin.body.batch_id as string };
}
/** Everything an import could touch, to see it come back exactly. */
async function everything() {
  const out: Row = {};
  for (const t of Object.keys(COLUMNS) as KeptTable[])
    out[t] = (
      await testEnv.DB.prepare(
        `SELECT ${columnsOf(t).join(", ")} FROM ${t} ORDER BY 1, 2, 3`.replace(
          "ORDER BY 1, 2, 3",
          t === "money_txn_tag" || t === "money_group_member"
            ? "ORDER BY 1, 2"
            : "ORDER BY 1, 2, 3",
        ),
      ).all()
    ).results;
  out.moved = (
    await testEnv.DB.prepare("SELECT id, moved_minor FROM money_account ORDER BY id").all()
  ).results;
  return out;
}

describe("Data: undo and redo of imports", () => {
  it("knows every column of every table it keeps, within D1's 32", async () => {
    for (const t of Object.keys(COLUMNS) as KeptTable[]) {
      const { results } = await testEnv.DB.prepare(`PRAGMA table_info(${t})`).all<{
        name: string;
      }>();
      const real = results.map((r) => r.name).filter((c) => c !== "moved_minor");
      expect([...columnsOf(t)].sort(), t).toEqual(real.sort());
      expect(columnsOf(t).length).toBeLessThanOrEqual(32);
    }
  });

  it("puts an undone import back exactly as it was", async () => {
    const { alex, acc } = await twoAdults();
    const a = await bring(alex, acc("Joint"), "One");
    const before = await everything();
    expect((await undo(alex, a.id)).status).toBe(200);
    expect((await balances(alex)).Joint).toBe(100000);
    const gone = await get(alex, "overview");
    expect(gone.payees.some((p: Row) => p.name === "Shop One")).toBe(false);
    const list = await imports(alex);
    expect(list[0]).toMatchObject({
      state: "undone",
      can_redo: 1,
      entries: 0,
      person_name: expect.any(String),
    });
    const r = await redo(alex, a.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await everything()).toEqual(before);
    // And round again, from the history this time.
    expect((await alex("POST", `history/${r.body.batch_id}/undo`)).status).toBe(200);
    expect((await redo(alex, a.id)).status).toBe(200);
    expect(await everything()).toEqual(before);
    expect((await redo(alex, a.id)).body.error).toBe("not_undone");
  });

  it("goes newest first, comes back oldest first, and lets go once something new is imported", async () => {
    const { alex, acc } = await twoAdults();
    const [a, b, c] = [
      await bring(alex, acc("Joint"), "A"),
      await bring(alex, acc("Joint"), "B"),
      await bring(alex, acc("Joint"), "C"),
    ];
    const no = await undo(alex, a.id);
    expect(no.status).toBe(409);
    expect(no.body.error).toBe("later_first");
    expect((await alex("POST", `history/${a.batch}/undo`)).body.error).toBe("later_first");
    for (const x of [c, b, a]) expect((await undo(alex, x.id)).status).toBe(200);
    expect((await balances(alex)).Joint).toBe(100000);
    expect((await redo(alex, b.id)).body.error).toBe("earlier_first");
    expect((await redo(alex, a.id)).status).toBe(200);
    expect((await redo(alex, b.id)).status).toBe(200);
    expect((await balances(alex)).Joint).toBe(98000);
    const d = await bring(alex, acc("Joint"), "D");
    expect((await redo(alex, c.id)).body.error).toBe("cant_redo");
    const list = await imports(alex);
    expect(list.map((i) => i.id)).toEqual([d.id, c.id, b.id, a.id]);
    expect(list[1]).toMatchObject({ state: "undone", can_redo: 0 });
    const left = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_import_part",
    ).first<Row>();
    expect(left!.n).toBe(0);
  });

  it("asks before taking entries that were changed since, and brings the change back with them", async () => {
    const { alex, acc } = await twoAdults();
    const a = await bring(alex, acc("Joint"), "A");
    const t = (await get(alex, "txns")).txns[0];
    await new Promise((r) => setTimeout(r, 5));
    expect((await alex("PATCH", `txns/${t.id}`, { note: "Mine" })).status).toBe(200);
    await alex("POST", `txns/${t.id}/receipts`, {
      v: 1,
      shop: "Shop A",
      date: TODAY,
      total_minor: 1000,
      items: [],
      lines: [],
    });
    const no = await undo(alex, a.id);
    expect(no.body).toMatchObject({ error: "changed_since", changed: 1 });
    expect((await undo(alex, a.id, true)).status).toBe(200);
    expect((await get(alex, "txns")).txns).toHaveLength(0);
    expect((await redo(alex, a.id)).status).toBe(200);
    expect((await get(alex, "txns")).txns[0].note).toBe("Mine");
    expect((await get(alex, `txns/${t.id}/receipts`)).receipts).toHaveLength(1);
  });

  it("comes back though its shop was made again or a category is gone, but not without its account", async () => {
    const { alex, acc } = await twoAdults();
    await alex("POST", "categories", { kind: "expense", name: "Short lived" });
    const cat = (await get(alex, "overview")).categories.find(
      (c: Row) => c.name === "Short lived",
    ).id;
    const own = (await alex("POST", "accounts", { name: "Soon gone", type: "cash" })).body.id;
    const a = await bring(alex, own, "A");
    await testEnv.DB.prepare("UPDATE money_txn SET category_id = ? WHERE import_id = ?")
      .bind(cat, a.id)
      .run();
    await undo(alex, a.id);
    expect((await alex("DELETE", `categories/${cat}`)).status).toBe(200);
    expect((await redo(alex, a.id)).status).toBe(200);
    expect((await get(alex, "txns")).txns[0].category_id).toBeNull();
    await undo(alex, a.id);
    expect((await alex("DELETE", `accounts/${own}`)).status).toBe(200);
    expect((await redo(alex, a.id)).body.error).toBe("account_gone");
    void acc;
  });

  it("holds a long history in pieces", async () => {
    const { alex, acc } = await twoAdults();
    const start = await alex("POST", "imports", {
      file_name: "long.csv",
      source: "CSV",
      names: {},
    });
    const id = start.body.id as string;
    for (let k = 0; k < 4; k++)
      expect(
        (
          await alex("POST", `imports/${id}/rows`, {
            rows: Array.from({ length: 300 }, (_, i) => ({
              type: "expense",
              account_id: acc("Joint"),
              amount_minor: 1 + i,
              date: TODAY,
              description: `LINE ${k} ${i}`,
              fingerprint: `${k}-${i}`,
            })),
          })
        ).status,
      ).toBe(200);
    await alex("POST", `imports/${id}/finish`, { counts: {} });
    const before = await balances(alex);
    expect((await undo(alex, id)).status).toBe(200);
    const parts = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM money_import_part WHERE kind = 'redo:money_txn'",
    ).first<Row>();
    expect(parts!.n).toBe(12);
    expect((await redo(alex, id)).status).toBe(200);
    expect(await balances(alex)).toEqual(before);
  });

  it("keeps another adult's private import out of it, both ways", async () => {
    const { alex, sam, acc, own } = await twoAdults();
    const shared = await bring(sam, acc("Joint"), "S");
    const secret = await bring(alex, own, "P");
    // Sam isn't held up by it, or told of it.
    expect((await undo(sam, shared.id)).status).toBe(200);
    expect((await redo(sam, secret.id)).status).toBe(404);
    expect(JSON.stringify(await imports(sam))).not.toContain(secret.id);
    expect((await redo(sam, shared.id)).status).toBe(200);
    // Alex's stays undoable after Sam imports something.
    expect((await undo(alex, shared.id)).body.error).toBe("later_first");
    expect((await undo(alex, secret.id)).status).toBe(200);
    await bring(sam, acc("Joint"), "T");
    expect((await imports(sam)).some((i) => i.id === secret.id)).toBe(false);
    expect((await redo(alex, secret.id)).status).toBe(200);
  });
});

// ---------- the setup workbook ----------

const enc = new TextEncoder();
const dec = new TextDecoder();
/** Changes cells of a workbook, as Excel would save them. `edits`: tab → { "A2": value }. */
async function edit(bytes: Uint8Array, edits: Record<string, Record<string, string | number>>) {
  const files = await I.readZip(bytes);
  const book = dec.decode(files.get("xl/workbook.xml")!);
  const names = [...book.matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]!);
  for (const [tab, cells] of Object.entries(edits)) {
    const path = `xl/worksheets/sheet${names.indexOf(tab) + 1}.xml`;
    let xml = dec.decode(files.get(path)!);
    for (const [ref, v] of Object.entries(cells)) {
      const n = ref.replace(/\D/g, "");
      const c =
        typeof v === "number"
          ? `<c r="${ref}"><v>${v}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t>${I.escXml(v)}</t></is></c>`;
      const cell = new RegExp(`<c r="${ref}"[^>]*?(/>|>.*?</c>)`);
      if (cell.test(xml)) xml = xml.replace(cell, () => c);
      else if (xml.includes(`<row r="${n}">`))
        xml = xml.replace(new RegExp(`(<row r="${n}">.*?)</row>`), (_, a) => `${a}${c}</row>`);
      else xml = xml.replace("</sheetData>", () => `<row r="${n}">${c}</row></sheetData>`);
    }
    files.set(path, enc.encode(xml));
  }
  return I.writeZip([...files].map(([name, data]) => ({ name, data })));
}
const data = async (m: Money) => (await get(m, "setup-data")) as I.SetupData;
const plan = async (m: Money, bytes: Uint8Array) =>
  I.planSetup(await I.readSetup(bytes), await data(m));
const send = (m: Money, p: I.SetupPlan, only = p.changes.filter((c) => c.on)) =>
  m("POST", "setup-data", {
    file_name: "setup.xlsx",
    ...I.setupOps(p, new Set(only.map((c) => c.key))),
  });
/** The row a name is on. */
const rowOf = (
  d: I.SetupData,
  tab: "account" | "top" | "sub" | "payee" | "tag" | "rule",
  name: string,
) => I.setupLines(d)[tab].findIndex((l) => Object.values(l.v)[0] === name) + 2;

describe("Data: the setup workbook", () => {
  it("comes back with nothing to do when nothing was changed", async () => {
    const { alex, acc, cat } = await twoAdults();
    await alex("POST", "payees", {
      name: "Tom & Jo's <Café>",
      aliases: ["TJ 1", "TJ;2".replace(";", " ")],
      default_category_id: cat("Groceries"),
      default_account_id: acc("Joint"),
    });
    await alex("PUT", "rates", {
      rates: [
        { currency: "INR", quote: "GBP", date: "2026-12-01", rate: 0.00912345 },
        { currency: "EUR", quote: "GBP", date: "2026-12-01", rate: 0.85 },
      ],
    });
    const p = await plan(alex, I.writeSetup(await data(alex), TODAY));
    expect(p.problems).toEqual([]);
    expect(p.changes).toEqual([]);
    expect(p.currency).toBeNull();
    expect(p.made).toBe(TODAY);
  });

  it("has a tab for each, lists to pick from, and holds nothing of the other adult's", async () => {
    const { alex, sam, own } = await twoAdults();
    await alex("POST", "payees", { name: "Secret shop", default_account_id: own });
    const files = await I.readZip(I.writeSetup(await data(sam), TODAY));
    const book = dec.decode(files.get("xl/workbook.xml")!);
    for (const t of [
      "Bank accounts",
      "Categories",
      "Sub-categories",
      "Payees",
      "Currencies",
      "Forex rates",
    ])
      expect(book).toContain(`name="${t}"`);
    const all = [...files.values()].map((f) => dec.decode(f)).join("");
    expect(all).not.toContain("Alex only");
    expect(all).not.toContain(own);
    expect(all).toContain("<dataValidation");
    expect(JSON.stringify(await get(sam, "setup-data"))).not.toContain(own);
  });

  it("takes in new, renamed and removed rows on every tab as one step, and undoes and redoes it", async () => {
    const { alex, acc, cat } = await twoAdults();
    await alex("POST", "payees", { name: "Greenleaf", default_category_id: cat("Groceries") });
    await alex("POST", "payees", { name: "Old shop" });
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 500,
      date: TODAY,
      category_id: cat("Groceries"),
    });
    const d = await data(alex);
    const n = {
      a: d.accounts.length + 2,
      top: I.setupLines(d).top.length + 2,
      sub: I.setupLines(d).sub.length + 2,
      p: d.payees.length + 2,
    };
    const file = await edit(I.writeSetup(d, TODAY), {
      "Bank accounts": {
        [`A${rowOf(d, "account", "Joint")}`]: "Joint bills",
        [`D${rowOf(d, "account", "Saver")}`]: 250.5,
        [`A${n.a}`]: "Car loan",
        [`B${n.a}`]: "Loan",
        [`C${n.a}`]: "GBP",
        [`D${n.a}`]: -1200,
        [`E${n.a}`]: 46023,
      },
      Categories: { [`A${n.top}`]: "Boat", [`B${n.top}`]: "Spending", [`C${n.top}`]: "⛵" },
      "Sub-categories": {
        [`A${n.sub}`]: "Mooring",
        [`B${n.sub}`]: "Boat",
        [`A${rowOf(d, "sub", "Groceries")}`]: "Food shop",
      },
      Payees: {
        [`A${n.p}`]: "Harbour",
        [`D${n.p}`]: "Boat > Mooring",
        [`E${n.p}`]: "Car loan",
        [`C${n.p}`]: "HBR LTD; HBR 2",
        [`G${rowOf(d, "payee", "Old shop")}`]: "Yes",
      },
      "Payee rules": { A2: "harb", B2: "Harbour", C2: "Boat > Mooring" },
      Currencies: { A4: "usd" },
      "Forex rates": { A2: "USD", B2: "GBP", C2: 0.7891234, D2: 46357 },
    });
    const before = await everything();
    const p = await plan(alex, file);
    expect(p.problems).toEqual([]);
    expect(p.changes.map((c) => `${c.did} ${c.title}`).sort()).toEqual(
      [
        "add 1 USD = 0.7891234 GBP from 2026-12-01",
        "add Boat",
        "add Boat › Mooring",
        "add Car loan",
        "add Harbour",
        "add harb",
        "change Currencies you use",
        "change Food › Groceries",
        "change Joint",
        "change Saver",
        "remove Old shop",
      ].sort(),
    );
    const r = await send(alex, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.counts).toEqual({ added: 6, changed: 4, removed: 1 });
    const now = await get(alex, "overview");
    const loan = now.accounts.find((a: Row) => a.name === "Car loan");
    expect(loan).toMatchObject({
      type: "loan",
      opening_minor: -120000,
      opening_date: "2026-01-01",
    });
    const moor = now.categories.find((c: Row) => c.name === "Mooring");
    expect(now.payees.find((x: Row) => x.name === "Harbour")).toMatchObject({
      default_category_id: moor.id,
      default_account_id: loan.id,
      aliases: ["HBR LTD", "HBR 2"],
    });
    expect(now.categories.find((c: Row) => c.id === cat("Groceries")).name).toBe("Food shop");
    expect((await get(alex, "rates")).rates[0].rate).toBe(0.7891234);
    expect(now.settings.currencies).toContain("USD");
    expect((await get(alex, "txns")).txns[0].category_id).toBe(cat("Groceries"));
    // It's in the same list as every other import.
    const after = await everything();
    expect((await imports(alex))[0]).toMatchObject({ source: "Setup workbook", state: "done" });
    expect((await undo(alex, r.body.id)).status).toBe(200);
    expect(await everything()).toEqual(before);
    expect((await get(alex, "overview")).settings.currencies).not.toContain("USD");
    const back = await redo(alex, r.body.id);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await everything()).toEqual(after);
    // The same file again: it's all there already, only what's been taken over by the new names.
    expect((await plan(alex, I.writeSetup(await data(alex), TODAY))).changes).toEqual([]);
  });

  it("never puts back what was changed in Money after the file was made", async () => {
    const { alex, acc } = await twoAdults();
    const d = await data(alex);
    const old = I.writeSetup(d, "2026-11-01");
    await alex("PATCH", `accounts/${acc("Joint")}`, { name: "Household" });
    await alex("PATCH", `accounts/${acc("Saver")}`, { name: "Rainy day" });
    const p = await plan(
      alex,
      await edit(old, { "Bank accounts": { [`A${rowOf(d, "account", "Saver")}`]: "Holiday pot" } }),
    );
    expect(p.changes).toHaveLength(1);
    expect(p.changes[0]).toMatchObject({
      did: "change",
      title: "Rainy day",
      lines: [{ label: "Name", from: "Rainy day", to: "Holiday pot" }],
    });
    expect(p.changes[0]!.note).toMatch(/changed its name after/);
  });

  it("closes or hides what's in use, and keeps what something still points at", async () => {
    const { alex, acc, cat } = await twoAdults();
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 500,
      date: TODAY,
    });
    await alex("POST", "payees", { name: "Greenleaf", default_category_id: cat("Groceries") });
    const d = await data(alex);
    const p = await plan(
      alex,
      await edit(I.writeSetup(d, TODAY), {
        "Bank accounts": { [`J${rowOf(d, "account", "Joint")}`]: "Yes" },
        "Sub-categories": { [`F${rowOf(d, "sub", "Groceries")}`]: "Yes" },
      }),
    );
    expect(p.changes.map((c) => c.did)).toEqual(["hide", "hide"]);
    expect((await send(alex, p)).status).toBe(201);
    const now = await get(alex, "overview");
    expect(now.accounts.find((a: Row) => a.name === "Joint").archived).toBe(1);
    expect(now.categories.find((c: Row) => c.name === "Groceries").hidden).toBe(1);
  });

  it("removes a category with its sub-categories, and won't leave one behind", async () => {
    const { alex } = await twoAdults();
    const top = (await alex("POST", "categories", { kind: "expense", name: "Boat" })).body.id;
    await alex("POST", "categories", { kind: "expense", name: "Mooring", parent_id: top });
    const d = await data(alex);
    const p = await plan(
      alex,
      await edit(I.writeSetup(d, TODAY), {
        Categories: { [`F${rowOf(d, "top", "Boat")}`]: "Yes" },
        "Sub-categories": { [`F${rowOf(d, "sub", "Mooring")}`]: "Yes" },
      }),
    );
    const boat = p.changes.find((c) => c.title === "Boat")!;
    expect(boat.did).toBe("remove");
    expect(boat.needs).toEqual([p.changes.find((c) => c.title === "Boat › Mooring")!.key]);
    expect((await send(alex, p, [boat])).status).toBe(400);
    expect((await send(alex, p)).status).toBe(201);
    const names = (await get(alex, "overview")).categories.map((c: Row) => c.name);
    expect(names).not.toContain("Boat");
    expect(names).not.toContain("Mooring");
  });

  it("says what's wrong with a row and takes the rest", async () => {
    const { alex } = await twoAdults();
    const d = await data(alex);
    const n = d.accounts.length + 2;
    const file = await edit(I.writeSetup(d, TODAY), {
      "Bank accounts": {
        [`A${n}`]: "Good one",
        [`B${n}`]: "cash",
        [`A${n + 1}`]: "Bad money",
        [`D${n + 1}`]: "lots",
        [`A${n + 2}`]: "Bad day",
        [`E${n + 2}`]: "31/02/2026",
        [`A${n + 3}`]: "good ONE",
        [`A${n + 4}`]: "Bad type",
        [`B${n + 4}`]: "Piggy",
      },
      Payees: { A2: "Nowhere", D2: "No such thing" },
      "Forex rates": {
        A2: "EUR",
        B2: "GBP",
        C2: -1,
        D2: "2026-12-01",
        A3: "EUR",
        B3: "EUR",
        C3: 1,
        D3: "2026-12-01",
      },
    });
    const p = await plan(alex, file);
    expect(p.changes.map((c) => c.title)).toEqual(["Good one"]);
    expect(p.problems).toHaveLength(7);
    expect(p.problems.join("\n")).toMatch(/Bank accounts, row \d+: "lots" isn't an amount/);
    expect(p.problems.join("\n")).toMatch(/no category called "No such thing"/);
    expect((await send(alex, p)).status).toBe(201);
  });

  it("isn't fooled by a copied row, a row that's gone, or a file from another home", async () => {
    const { alex, acc } = await twoAdults();
    const d = await data(alex);
    const n = d.accounts.length + 2;
    const at = rowOf(d, "account", "Joint");
    const copied = await edit(I.writeSetup(d, TODAY), {
      "Bank accounts": {
        [`A${n}`]: "Joint two",
        [`B${n}`]: "Current",
        [`C${n}`]: "GBP",
        [`D${n}`]: 5,
        [`E${n}`]: 46023,
        [`K${n}`]: acc("Joint"),
      },
    });
    const p = await plan(alex, copied);
    expect(p.changes.map((c) => `${c.did} ${c.title}`)).toEqual(["add Joint two"]);
    // A row deleted in Excel is offered, not done.
    const files = await I.readZip(I.writeSetup(d, TODAY));
    const xml = dec.decode(files.get("xl/worksheets/sheet2.xml")!);
    files.set(
      "xl/worksheets/sheet2.xml",
      enc.encode(xml.replace(new RegExp(`<row r="${at}">.*?</row>`), "")),
    );
    const q = await plan(alex, I.writeZip([...files].map(([name, data]) => ({ name, data }))));
    expect(q.changes).toMatchObject([{ did: "remove", title: "Joint", on: false }]);
    // Every id is unknown: matched by name, and the rest is new.
    const other: I.SetupData = JSON.parse(
      JSON.stringify(d).replace(/[0-9a-f]{8}-[0-9a-f]{4}-/g, "00000000-0000-"),
    );
    other.accounts.find((a) => a.name === "Saver")!.name = "Their saver";
    const r = await plan(alex, I.writeSetup(other, TODAY));
    expect(r.changes.map((c) => `${c.did} ${c.title} ${c.on}`)).toEqual(["add Their saver true"]);
    await expect(I.readSetup(I.writeXlsx([{ name: "Sheet", rows: [["Date"]] }]))).rejects.toThrow(
      "not_setup",
    );
    await expect(I.readSetup(enc.encode("a,b"))).rejects.toThrow("not_setup");
  });

  it("changes the main currency and gives a rate its new date", async () => {
    const { alex } = await twoAdults();
    await alex("PUT", "rates", {
      rates: [{ currency: "EUR", quote: "GBP", date: "2026-12-01", rate: 0.85 }],
    });
    const d = await data(alex);
    const codes = I.setupLines(d).currency.map((c) => c.id);
    const p = await plan(
      alex,
      await edit(I.writeSetup(d, TODAY), {
        Currencies: {
          [`C${codes.indexOf("GBP") + 2}`]: "No",
          [`C${codes.indexOf("EUR") + 2}`]: "Yes",
        },
        "Forex rates": { D2: "2026-12-05" },
      }),
    );
    expect(p.problems).toEqual([]);
    expect(p.currency).toMatchObject({ base_currency: "EUR", currencies: ["GBP"] });
    const r = await send(alex, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await get(alex, "overview")).settings.base_currency).toBe("EUR");
    expect((await get(alex, "rates")).rates.map((x: Row) => x.date)).toEqual(["2026-12-05"]);
    await undo(alex, r.body.id);
    expect((await get(alex, "overview")).settings.base_currency).toBe("GBP");
    expect((await get(alex, "rates")).rates.map((x: Row) => x.date)).toEqual(["2026-12-01"]);
  });

  it("is checked again by the hub, all or nothing", async () => {
    const { alex, sam, acc, own, cat } = await twoAdults();
    const d = await data(alex);
    const joint = d.accounts.find((a) => a.name === "Joint")!;
    const post = (changes: unknown, m = alex) =>
      m("POST", "setup-data", { file_name: "x", changes });
    const add = { t: "account", id: "+1", add: true, set: { name: "New" } };
    const cases: [unknown, number][] = [
      [[], 400],
      ["x", 400],
      [[{ t: "household", id: "1" }], 400],
      [[add, { ...add, id: "+2" }], 400], // twins
      [[{ ...add, set: { name: "" } }], 400],
      [[{ ...add, set: { name: "New", type: "piggy" } }], 400],
      [[{ ...add, set: { name: "New", currency: "POUNDS" } }], 400],
      [[{ ...add, set: { name: "New", opening_minor: 1.5 } }], 400],
      [[add, { t: "account", id: joint.id, was: "2020-01-01", set: { name: "x" } }], 409],
      [
        [add, { t: "payee", id: "+2", add: true, set: { name: "P", default_category_id: "nope" } }],
        400,
      ],
      [
        [
          {
            t: "category",
            id: "+1",
            add: true,
            set: { name: "Deep", kind: "expense", parent_id: cat("Groceries") },
          },
        ],
        400,
      ],
      [
        [
          {
            t: "category",
            id: "+1",
            add: true,
            set: { name: "Wrong side", kind: "income", parent_id: cat("Food") },
          },
        ],
        400,
      ],
      [
        [
          {
            t: "rate",
            id: "+1",
            add: true,
            set: { currency: "EUR", quote: "EUR", date: TODAY, rate: 1 },
          },
        ],
        400,
      ],
      [[{ t: "rule", id: "+1", add: true, set: { contains: "ab" } }], 400],
      [Array.from({ length: 3001 }, (_, i) => ({ ...add, id: `+${i}` })), 400],
    ];
    const before = await everything();
    for (const [c, status] of cases)
      expect((await post(c)).status, JSON.stringify(c).slice(0, 120)).toBe(status);
    expect(await everything()).toEqual(before);
    // Sam can't reach the private account, or learn that it's there.
    const other = d.accounts.find((a) => a.id === own)!;
    expect(
      (await post([{ t: "account", id: own, was: other.updated_at, set: { name: "Found" } }], sam))
        .status,
    ).toBe(409);
    expect(
      (
        await post(
          [{ t: "payee", id: "+1", add: true, set: { name: "P", default_account_id: own } }],
          sam,
        )
      ).status,
    ).toBe(400);
    // One about a private account is private itself.
    const mine = await post([
      { t: "account", id: own, was: other.updated_at, set: { name: "Renamed" } },
    ]);
    expect(mine.status).toBe(201);
    expect(JSON.stringify(await imports(sam))).not.toContain(mine.body.id);
    expect(JSON.stringify(await get(sam, "history"))).not.toContain(mine.body.id);
    expect((await undo(sam, mine.body.id)).status).toBe(404);
    void acc;
  });

  it("leaves what was changed since the workbook when it's undone, once that's agreed", async () => {
    const { alex, acc } = await twoAdults();
    const d = await data(alex);
    const p = await plan(
      alex,
      await edit(I.writeSetup(d, TODAY), {
        "Bank accounts": {
          [`A${rowOf(d, "account", "Joint")}`]: "One",
          [`A${rowOf(d, "account", "Saver")}`]: "Two",
        },
      }),
    );
    const r = await send(alex, p);
    await new Promise((ok) => setTimeout(ok, 5));
    await alex("PATCH", `accounts/${acc("Saver")}`, { name: "Three" });
    expect((await undo(alex, r.body.id)).body).toMatchObject({
      error: "changed_since",
      matched: 1,
    });
    expect((await undo(alex, r.body.id, true)).status).toBe(200);
    expect(Object.keys(await balances(alex)).sort()).toEqual([
      "Alex only",
      "Euros",
      "Joint",
      "Three",
    ]);
    expect((await redo(alex, r.body.id)).status).toBe(200);
    expect(Object.keys(await balances(alex)).sort()).toEqual([
      "Alex only",
      "Euros",
      "One",
      "Three",
    ]);
  });
});

// ---------- reset ----------

describe("Data: reset", () => {
  const yes = { confirm: "RESET", pin: "275193" };
  it("needs the word and the PIN again, and counts wrong ones", async () => {
    const { alex, acc } = await twoAdults();
    await alex("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 500,
      date: TODAY,
    });
    for (const [b, code] of [
      [{ scope: "all", ...yes }, "bad_scope"],
      [{ scope: "entries", pin: yes.pin }, "bad_confirm"],
      [{ scope: "entries", confirm: "RESET" }, "prove_again"],
      [{ scope: "entries", confirm: "RESET", pin: "999111" }, "bad_pin"],
      [
        { scope: "entries", confirm: "RESET", credential_id: "x", challenge_id: "y" },
        "bad_challenge",
      ],
    ] as [Row, string][])
      expect((await alex("POST", "reset", b)).body.error).toBe(code);
    expect((await get(alex, "txns")).txns).toHaveLength(1);
    for (let i = 0; i < 4; i++)
      await alex("POST", "reset", { ...yes, scope: "entries", pin: "999111" });
    expect((await alex("POST", "reset", { ...yes, scope: "entries" })).status).toBe(429);
  });

  it("clears the entries and keeps the setup, and what the other adult keeps private", async () => {
    const { alex, sam, acc, own, cat } = await twoAdults();
    const a = await bring(sam, acc("Joint"), "A");
    await sam("POST", "txns", {
      type: "expense",
      account_id: acc("Joint"),
      amount_minor: 500,
      date: TODAY,
      category_id: cat("Groceries"),
    });
    await alex("POST", "txns", {
      type: "transfer",
      account_id: acc("Joint"),
      transfer_account_id: own,
      amount_minor: 3000,
      date: TODAY,
    });
    await alex("POST", "txns", {
      type: "expense",
      account_id: own,
      amount_minor: 700,
      date: TODAY,
      note: "Surprise",
    });
    await sam("POST", "waiting", { date: TODAY, amount_minor: 900, shop: "Kite shop" });
    await sam("POST", "ious", {
      kind: "lent",
      who: "Bo",
      account_id: acc("Joint"),
      amount_minor: 1000,
      date: TODAY,
    });
    const was = await get(sam, "overview");
    expect((await get(sam, "reset")).entries).toBeGreaterThan(1);
    const r = await sam("POST", "reset", { scope: "entries", ...yes });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).toBe('{"ok":true}');
    const now = await get(sam, "overview");
    expect(await balances(sam)).toEqual({ Joint: 100000, Saver: 0, Euros: 10000 });
    expect(now.categories).toEqual(was.categories);
    expect(now.payees.map((p: Row) => p.name)).toEqual(was.payees.map((p: Row) => p.name));
    expect((await get(sam, "txns")).txns).toHaveLength(0);
    expect((await get(sam, "waiting")).waiting).toHaveLength(0);
    expect(await imports(sam)).toHaveLength(0);
    expect((await redo(sam, a.id)).status).toBe(404);
    // Alex's own account still has its balance and its entry.
    expect((await balances(alex))["Alex only"]).toBe(2300);
    expect((await get(alex, "txns")).txns.some((t: Row) => t.note === "Surprise")).toBe(true);
    expect((await get(alex, "history")).history[0]).toMatchObject({
      entity: "reset",
      person_name: "Sam",
    });
  });

  it("clears everything, back to the first screen, and can be set up again", async () => {
    const { alex, sam, acc, own, cat } = await twoAdults();
    await bring(sam, acc("Joint"), "A");
    await alex("POST", "txns", {
      type: "expense",
      account_id: own,
      amount_minor: 700,
      date: TODAY,
      category_id: cat("Groceries"),
    });
    expect((await sam("POST", "reset", { scope: "everything", ...yes })).status).toBe(200);
    const now = await get(sam, "overview");
    expect(now.settings.setup_done).toBeFalsy();
    expect(now.accounts).toHaveLength(0);
    expect(
      (
        await sam("POST", "setup", {
          base_currency: "EUR",
          accounts: [{ name: "Fresh", type: "current" }],
        })
      ).status,
    ).toBe(200);
    const again = await get(alex, "overview");
    // Food › Groceries was still used by the private account: kept, not doubled.
    expect(again.categories.filter((c: Row) => c.name === "Groceries")).toHaveLength(1);
    expect(again.categories.filter((c: Row) => c.name === "Food")).toHaveLength(1);
    expect((await balances(alex))["Alex only"]).toBe(-700);
  });

  it("leaves nothing behind when nobody keeps anything private", async () => {
    const { alex, own, acc } = await twoAdults();
    await alex("DELETE", `accounts/${own}`);
    await bring(alex, acc("Joint"), "A");
    expect((await alex("POST", "reset", { scope: "everything", ...yes })).status).toBe(200);
    const { results } = await testEnv.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'money_%'",
    ).all<{ name: string }>();
    const left: string[] = [];
    for (const t of results) {
      const n = await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).first<{
        n: number;
      }>();
      if (n!.n) left.push(t.name);
    }
    // Only the locks, and the line that says who did it.
    expect(left.sort()).toEqual(["money_history", "money_pin", "money_session"]);
  });
});
