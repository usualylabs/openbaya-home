import { describe, expect, it } from "vitest";
import { handle } from "../src/app";
import { moneyImport as I } from "../src/capture";
import { call, setUpHome, testEnv, type Home } from "./helpers";

// Every name, shop and amount here is invented.

async function money(home: Home) {
  const session = (
    await call("PUT", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } })
  ).body.session as string;
  const m = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${home.token}`,
      "x-money-session": session,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await handle(
      new Request(`https://hub.test/api/v0/money/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const setup = await m("POST", "setup", {
    base_currency: "GBP",
    accounts: [
      { name: "Joint current", type: "current", opening_minor: 100000 },
      { name: "Rainy day", type: "savings", opening_minor: 50000 },
    ],
  });
  const ov = setup.body;
  const acc = (n: string) => ov.accounts.find((a: { name: string }) => a.name === n).id as string;
  const overview = async () => (await m("GET", "overview")).body;
  const balances = async () =>
    Object.fromEntries(
      (await overview()).accounts.map((a: { name: string; balance_minor: number }) => [
        a.name,
        a.balance_minor,
      ]),
    );
  return { m, acc, overview, balances };
}
type M = Awaited<ReturnType<typeof money>>["m"];

/** What the import screen does with a one-account statement. */
async function importStatement(
  m: M,
  account: string,
  text: string,
  opts: { override?: number[] } = {},
) {
  const r = await I.readMoneyFile("statement.csv", new TextEncoder().encode(text), "2026-12-20");
  if (r.kind !== "table") throw new Error("table");
  const rows = I.statementRows(r.table, r.mapping).filter((x) => !x.problems.length);
  const fp = rows.map((x) => I.fingerprint(x));
  const check = await m("POST", "imports/check", {
    rows: rows.map((x, i) => ({
      account_id: account,
      date: x.date,
      amount_minor: x.amount_minor,
      fingerprint: fp[i],
    })),
  });
  expect(check.status).toBe(200);
  const results = check.body.results as {
    status: string;
    reason?: string;
    recurring_id?: string;
  }[];
  const keep = rows.map((_, i) => results[i]!.status !== "skip" || opts.override?.includes(i));
  const payees = [...new Set(rows.map((x) => x.payee || x.description).filter(Boolean))];
  const start = await m("POST", "imports", {
    file_name: "statement.csv",
    source: "CSV",
    names: { payees: payees.map((name) => ({ name })) },
  });
  expect(start.status).toBe(201);
  const id = start.body.id as string;
  const out = rows
    .map((x, i) => ({ x, i }))
    .filter(({ i }) => keep[i])
    .map(({ x, i }) => ({
      type: x.amount_minor! < 0 ? "expense" : "income",
      account_id: account,
      amount_minor: Math.abs(x.amount_minor!),
      date: x.date,
      payee_id: start.body.payees[(x.payee || x.description).toLowerCase()] ?? null,
      description: x.description,
      fingerprint: fp[i],
    }));
  if (out.length) expect((await m("POST", `imports/${id}/rows`, { rows: out })).status).toBe(200);
  const bills = results.filter((r, i) => keep[i] && r.status === "bill").map((r) => r.recurring_id);
  const fin = await m("POST", `imports/${id}/finish`, {
    counts: { skipped: keep.filter((k) => !k).length },
    bills,
  });
  expect(fin.status).toBe(200);
  return { id, results, batch: fin.body.batch_id as string, added: out.length };
}

const DEC = `Date,Description,Amount
01/12/2026,CORNER BAKERY,-4.50
02/12/2026,ACME LTD SALARY,2000.00
03/12/2026,COFFEE CART,-3.20
03/12/2026,COFFEE CART,-3.20
04/12/2026,RIVERSIDE WATER,-37.99
`;

describe("M13: importing a statement", () => {
  it("adds the rows, then a re-import of an overlapping statement adds only what's new", async () => {
    const { m, acc, balances } = await money(await setUpHome());
    const j = acc("Joint current");
    const first = await importStatement(m, j, DEC);
    expect(first.added).toBe(5);
    expect((await balances())["Joint current"]).toBe(100000 - 450 + 200000 - 320 - 320 - 3799);
    // The same file again: nothing added.
    const again = await importStatement(m, j, DEC);
    expect(again.added).toBe(0);
    expect(again.results.every((r) => r.status === "skip" && r.reason === "imported")).toBe(true);
    // The next statement overlaps: one coffee of the two is new on 03/12, plus a new row.
    const next = await importStatement(
      m,
      j,
      `Date,Description,Amount
03/12/2026,COFFEE CART,-3.20
03/12/2026,COFFEE CART,-3.20
03/12/2026,COFFEE CART,-3.20
05/12/2026,HILLTOP PIZZA,-23.99
`,
    );
    expect(next.results.map((r) => r.status)).toEqual(["skip", "skip", "new", "new"]);
    expect(next.added).toBe(2);
    // The new payees exist, matched case-blind on a second import.
    const payees = (await m("GET", "overview")).body.payees.map((p: { name: string }) => p.name);
    expect(payees.filter((n: string) => n === "COFFEE CART")).toHaveLength(1);
  });

  it("an entry typed by hand isn't added twice; it can still be added on purpose", async () => {
    const { m, acc, balances } = await money(await setUpHome());
    const j = acc("Joint current");
    await m("POST", "txns", {
      type: "expense",
      account_id: j,
      amount_minor: 450,
      date: "2026-12-02",
      note: "Bread",
    });
    const r = await importStatement(m, j, DEC);
    expect(r.results[0]).toMatchObject({ status: "skip", reason: "entered" });
    expect(r.added).toBe(4);
    expect((await balances())["Joint current"]).toBe(100000 - 450 + 200000 - 320 - 320 - 3799);
    const forced = await importStatement(
      m,
      j,
      "Date,Description,Amount\n01/12/2026,CORNER BAKERY,-4.50\n",
      { override: [0] },
    );
    expect(forced.added).toBe(1);
  });

  it("a due bill is marked as paid instead of doubled, and undo puts its date back", async () => {
    const { m, acc } = await money(await setUpHome());
    const j = acc("Joint current");
    await m("POST", "txns", {
      type: "expense",
      account_id: j,
      amount_minor: 3650,
      date: "2026-11-04",
      note: "Water",
      repeat: "month",
    });
    const before = (await m("GET", "recurring")).body.recurring[0];
    expect(before.next_date).toBe("2026-12-04");
    const r = await importStatement(m, j, DEC);
    expect(r.results[4]).toMatchObject({ status: "bill", recurring_id: before.id });
    expect((await m("GET", "recurring")).body.recurring[0].next_date).toBe("2027-01-04");
    expect((await m("DELETE", `imports/${r.id}`)).status).toBe(200);
    expect((await m("GET", "recurring")).body.recurring[0].next_date).toBe("2026-12-04");
  });

  it("undo takes the whole import back, balances exactly as before; it can't be undone twice", async () => {
    const { m, acc, balances } = await money(await setUpHome());
    const j = acc("Joint current");
    await m("POST", "txns", {
      type: "expense",
      account_id: j,
      amount_minor: 999,
      date: "2026-11-20",
      note: "Before",
    });
    const was = await balances();
    const cats = (await m("GET", "overview")).body.categories.length;
    const r = await importStatement(m, j, DEC);
    // In history as one line, undone from there.
    const h = (await m("GET", "history")).body.history.find(
      (x: { batch_id: string }) => x.batch_id === r.batch,
    );
    expect(h).toMatchObject({ entity: "import", can_undo: true });
    expect(h.summary).toBe("Imported 5 entries from statement.csv");
    expect((await m("POST", `history/${r.batch}/undo`)).status).toBe(200);
    expect(await balances()).toEqual(was);
    expect((await m("GET", "overview")).body.categories.length).toBe(cats);
    // Payees the import made are gone again.
    expect(
      (await m("GET", "overview")).body.payees.map((p: { name: string }) => p.name),
    ).not.toContain("CORNER BAKERY");
    expect((await m("POST", `history/${r.batch}/undo`)).status).toBe(409);
    expect((await m("GET", "imports")).body.imports[0]).toMatchObject({
      state: "undone",
      entries: 0,
    });
  });

  it("refuses to undo when an entry was changed since", async () => {
    const { m, acc } = await money(await setUpHome());
    const r = await importStatement(m, acc("Joint current"), DEC);
    const txns = (await m("GET", "txns")).body.txns;
    const t = txns[0];
    await new Promise((ok) => setTimeout(ok, 5));
    await m("PATCH", `txns/${t.id}`, { note: "changed", updated_at: t.updated_at });
    const u = await m("DELETE", `imports/${r.id}`);
    expect(u.status).toBe(409);
    expect(u.body.error).toBe("changed_since");
  });

  it("refuses rows that don't add up or point at someone else's things", async () => {
    const { m, acc } = await money(await setUpHome());
    const start = await m("POST", "imports", { file_name: "x.csv", source: "CSV" });
    const id = start.body.id;
    const row = {
      type: "expense",
      account_id: acc("Joint current"),
      amount_minor: 500,
      date: "2026-12-01",
    };
    expect(
      (await m("POST", `imports/${id}/rows`, { rows: [{ ...row, account_id: "acc_not_ours" }] }))
        .status,
    ).toBe(400);
    expect(
      (await m("POST", `imports/${id}/rows`, { rows: [{ ...row, amount_minor: -5 }] })).status,
    ).toBe(400);
    expect(
      (await m("POST", `imports/${id}/rows`, { rows: [{ ...row, date: "01/12/2026" }] })).status,
    ).toBe(400);
    expect(
      (
        await m("POST", `imports/${id}/rows`, {
          rows: [{ ...row, splits: [{ amount_minor: 200 }, { amount_minor: 200 }] }],
        })
      ).status,
    ).toBe(400);
    // A payee or category that isn't this family's is quietly dropped, not linked.
    const ok = await m("POST", `imports/${id}/rows`, {
      rows: [{ ...row, payee_id: "payee_not_ours", category_id: "cat_not_ours" }],
    });
    expect(ok.status).toBe(200);
    expect((await m("GET", "txns")).body.txns[0].payee_id).toBeNull();
    expect(
      (
        await m("POST", "imports/check", {
          rows: [
            { account_id: "acc_not_ours", date: "2026-12-01", amount_minor: 1, fingerprint: "x" },
          ],
        })
      ).status,
    ).toBe(400);
  });
});

describe("M13: whole histories", () => {
  it("a QIF with two accounts, a transfer, splits and new categories, then undo", async () => {
    const { m, balances, overview } = await money(await setUpHome());
    const qif = `!Account
NJoint current
TBank
^
!Type:Bank
D12/01/2026
T-54.20
PGreenleaf Market
SFood:Groceries
$-40.20
SGarden sundries
$-14.00
^
D12/02/2026
T-100.00
L[Holiday pot]
^
!Account
NHoliday pot
TBank
^
!Type:Bank
D12/02/2026
T100.00
L[Joint current]
^
`;
    const r = await I.readMoneyFile("all.qif", new TextEncoder().encode(qif), "2026-12-20");
    if (r.kind !== "rows") throw new Error("rows");
    const was = await balances();
    const accounts = [
      ...new Set(
        r.rows.flatMap((x) => [x.account!, x.transfer_account].filter(Boolean) as string[]),
      ),
    ];
    const categories = [...new Set(r.rows.flatMap((x) => (x.splits ?? []).map((s) => s.category)))];
    const start = await m("POST", "imports", {
      file_name: "all.qif",
      source: "QIF",
      names: {
        accounts: accounts.map((name) => ({ name })),
        categories: categories.map((path) => ({ path })),
        payees: [{ name: "Greenleaf Market" }],
      },
    });
    expect(start.body.made).toMatchObject({ accounts: 1, payees: 1 });
    const id = start.body.id;
    const A = (n: string) => start.body.accounts[n.toLowerCase()];
    const rows = r.rows.map((x) =>
      x.transfer_account
        ? {
            type: "transfer",
            account_id: A(x.account!),
            transfer_account_id: A(x.transfer_account),
            amount_minor: Math.abs(x.amount_minor!),
            date: x.date,
          }
        : {
            type: "expense",
            account_id: A(x.account!),
            amount_minor: Math.abs(x.amount_minor!),
            date: x.date,
            payee_id: start.body.payees["greenleaf market"],
            splits: x.splits!.map((s) => ({
              category_id: start.body.categories[s.category],
              amount_minor: Math.abs(s.amount_minor),
            })),
          },
    );
    expect((await m("POST", `imports/${id}/rows`, { rows })).status).toBe(200);
    await m("POST", `imports/${id}/finish`, {});
    const now = await balances();
    expect(now["Joint current"]).toBe(100000 - 5420 - 10000);
    expect(now["Holiday pot"]).toBe(10000);
    const cats = (await overview()).categories.map((c: { name: string }) => c.name);
    expect(cats).toContain("Groceries");
    expect(cats).toContain("Garden sundries");
    await m("DELETE", `imports/${id}`);
    expect(await balances()).toEqual(was);
    expect((await overview()).categories.map((c: { name: string }) => c.name)).not.toContain(
      "Garden sundries",
    );
  });

  it("export, then import into a new home, gives the same balances, names, repeats and rules", async () => {
    const a = await money(await setUpHome());
    const j = a.acc("Joint current");
    await a.m("POST", "txns", {
      type: "expense",
      account_id: j,
      amount_minor: 1250,
      date: "2026-12-01",
      note: 'Lunch, with "friends"',
    });
    await a.m("POST", "txns", {
      type: "transfer",
      account_id: j,
      transfer_account_id: a.acc("Rainy day"),
      amount_minor: 5000,
      date: "2026-12-02",
    });
    await a.m("POST", "txns", {
      type: "expense",
      account_id: j,
      amount_minor: 3799,
      date: "2026-11-04",
      note: "Water",
      repeat: "month",
    });
    const exp = (await a.m("GET", "export")).body;
    const txns: unknown[] = [];
    for (let after = ""; ;) {
      const page = (await a.m("GET", `export/txns?after=${after}&limit=2`)).body;
      txns.push(...page.txns);
      if (!page.next) break;
      after = page.next;
    }
    expect(txns).toHaveLength(3);
    const zip = I.buildExportZip({ ...exp, txns }, "2026-12-20T00:00:00Z");
    const read = await I.readMoneyFile("openbaya-money.zip", zip, "2026-12-20");
    if (read.kind !== "full") throw new Error("full");
    const b = read.bundle;
    expect(b.source).toBe("OpenBaya");

    // Into copies with new names, in the same family (one hub is one family).
    const m = a.m;
    const cp = (n?: string) => (n ? `Copy of ${n}` : n);
    b.accounts.forEach((x) => (x.name = cp(x.name)!));
    b.rows.forEach(
      (x) => ((x.account = cp(x.account)), (x.transfer_account = cp(x.transfer_account))),
    );
    b.recurring.forEach((x) => (x.template.account = cp(String(x.template.account))!));
    const start = await m("POST", "imports", {
      file_name: "openbaya-money.zip",
      source: b.source,
      names: { accounts: b.accounts, categories: b.categories, payees: b.payees, tags: b.tags },
      extras: { rules: b.rules, recurring: b.recurring, rates: b.rates },
    });
    expect(start.status).toBe(201);
    const A = (n: string) => start.body.accounts[n.toLowerCase()];
    const rows = b.rows.map((x) => ({
      type: x.transfer_account ? "transfer" : x.amount_minor! < 0 ? "expense" : "income",
      account_id: A(x.account!),
      transfer_account_id: x.transfer_account ? A(x.transfer_account) : undefined,
      amount_minor: Math.abs(x.amount_minor!),
      date: x.date,
      note: x.note,
      status: x.status,
    }));
    expect((await m("POST", `imports/${start.body.id}/rows`, { rows })).status).toBe(200);
    await m("POST", `imports/${start.body.id}/finish`, {});
    const bal = await a.balances();
    expect(bal["Copy of Joint current"]).toBe(bal["Joint current"]);
    expect(bal["Copy of Rainy day"]).toBe(bal["Rainy day"]);
    const notes = (await m("GET", "txns")).body.txns.map((t: { note: string }) => t.note);
    expect(notes.filter((n: string) => n === 'Lunch, with "friends"')).toHaveLength(2);
    const reps = (await m("GET", "recurring")).body.recurring;
    expect(reps.map((r: { next_date: string }) => r.next_date)).toEqual([
      "2026-12-04",
      "2026-12-04",
    ]);
  });
});

describe("M13: saved formats", () => {
  it("are saved per header and offered again", async () => {
    const { m, acc } = await money(await setUpHome());
    const sig = I.headerSignature(["Date", "Details", "Out", "In"]);
    const mapping = { date: 0, description: 1, out: 2, in: 3, decimal: ".", order: "dmy" };
    const s = await m("PUT", "import-formats", {
      name: "Invented Bank",
      header_sig: sig,
      mapping,
      account_id: acc("Joint current"),
    });
    expect(s.status).toBe(201);
    expect(
      (
        await m("PUT", "import-formats", {
          name: "Invented Bank",
          header_sig: sig,
          mapping: { ...mapping, order: "mdy" },
          account_id: acc("Joint current"),
        })
      ).status,
    ).toBe(200);
    const list = (await m("GET", "import-formats")).body.formats;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ header_sig: sig, mapping: { order: "mdy" } });
    expect((await m("DELETE", `import-formats/${list[0].id}`)).status).toBe(204);
    expect((await m("GET", "import-formats")).body.formats).toHaveLength(0);
  });
});
