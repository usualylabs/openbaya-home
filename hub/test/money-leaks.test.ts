import { describe, expect, it } from "vitest";
import { routes } from "../src/api";
import { handle } from "../src/app";
import { call, testEnv } from "./helpers";
import { TODAY, twoAdults } from "./two-adults";

// The security review's searches (M17): every Money address tried without a key, and everything
// the hub sends the other adult searched for one adult's private words. Every name is invented.

const money = routes.filter(([, re]) => re.source.startsWith("^money"));
const pathOf = (re: RegExp, id = "abc") =>
  re.source
    .replace(/^\^|\$$/g, "")
    .replace(/\\\//g, "/")
    .replace(/\(\[A-Za-z0-9[^)]*\)/g, id);

describe("Money: every address is guarded", () => {
  it("refuses everyone without a key, and a locked phone everywhere but the lock itself", async () => {
    const { home } = await twoAdults();
    await call("PUT", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } });
    const open: string[] = [];
    for (const [method, re] of money) {
      const path = `/api/v0/${pathOf(re)}`;
      const body = method === "GET" || method === "DELETE" ? undefined : {};
      expect((await call(method, path, { body })).status, `${method} ${path}`).toBe(401);
      const locked = await call(method, path, { token: home.token, body });
      if (locked.body?.error !== "money_locked") open.push(`${method} ${pathOf(re)}`);
    }
    // Only the lock's own routes, and the TV's one line (off until an adult turns it on).
    expect(open.sort()).toEqual([
      "GET money/lock",
      "GET money/tv",
      "POST money/lock/end",
      "POST money/lock/options",
      "POST money/lock/pin",
      "POST money/lock/register",
      "POST money/lock/unlock",
    ]);
  });
});

describe("private accounts: nothing says they're there", () => {
  it("no list, search, report or export holds the other adult's private words or amounts", async () => {
    const { alex, sam, own, acc, cat } = await twoAdults();
    const ok = async (r: Promise<{ status: number; body: any }>) => {
      const x = await r;
      expect(x.status, JSON.stringify(x.body)).toBeLessThan(300);
      return x.body;
    };
    await ok(alex("PATCH", `accounts/${own}`, { name: "ZZACCOUNT" }));
    const payee = await ok(alex("POST", "payees", { name: "ZZPAYEE" }));
    const t = await ok(
      alex("POST", "txns", {
        type: "expense",
        account_id: own,
        amount_minor: 7654321,
        date: TODAY,
        note: "ZZNOTE",
        payee_id: payee.id,
        category_id: cat("Groceries"),
        repeat: "month",
        return_by: TODAY,
      }),
    );
    await ok(
      alex("POST", "txns", {
        type: "expense",
        account_id: own,
        amount_minor: 7654321,
        date: TODAY,
        payee_name: "ZZTYPED",
      }),
    );
    await ok(
      alex("POST", `txns/${t.id}/receipts`, {
        v: 1,
        shop: "ZZSHOP",
        date: TODAY,
        total_minor: 7654321,
        items: [{ name: "ZZITEM", price_minor: 7654321 }],
        lines: ["ZZLINE"],
      }),
    );
    await ok(alex("POST", "goals", { name: "ZZGOAL", target_minor: 7654321, account_id: own }));
    await ok(
      alex("POST", "ious", {
        kind: "lent",
        who: "ZZWHO",
        amount_minor: 7654321,
        account_id: own,
        date: TODAY,
        note: "ZZIOU",
      }),
    );
    await ok(
      alex("PUT", "import-formats", {
        account_id: own,
        name: "ZZFORMAT",
        header_sig: "a|b",
        mapping: { date: 0, amount: 1 },
      }),
    );
    await ok(alex("POST", "rules", { contains: "ZZRULE", payee_id: payee.id }));
    const imp = await ok(alex("POST", "imports", { file_name: "ZZFILE.csv", source: "CSV" }));
    await ok(
      alex("POST", `imports/${imp.id}/rows`, {
        rows: [
          { type: "expense", account_id: own, amount_minor: 7654321, date: TODAY, note: "ZZROW" },
        ],
      }),
    );
    await ok(alex("POST", `imports/${imp.id}/finish`, {}));
    await ok(
      alex("POST", "reports", {
        name: "ZZREPORT",
        spec: { by: ["none"], filters: { accounts: [own] } },
      }),
    );
    const gone = await ok(
      alex("POST", "txns", {
        type: "expense",
        account_id: own,
        amount_minor: 7654321,
        date: TODAY,
        note: "ZZGONE",
      }),
    );
    await ok(alex("DELETE", `txns/${gone.id}`));

    const joint = acc("Joint");
    const query: Record<string, string> = {
      calendar: `?month=${TODAY.slice(0, 7)}`,
      suggest: "?type=expense&q=zz",
      txns: "?q=zz",
    };
    const found: string[] = [];
    const search = (where: string, body: unknown) => {
      // Ids are random, and could hold those digits by chance.
      const said = JSON.stringify(body)?.replace(
        /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
        "id",
      );
      const hits = said?.match(/ZZ[A-Z]+|7654321|76,?543\.21/g);
      if (hits) found.push(`${where}: ${[...new Set(hits)].join(", ")}`);
      if (JSON.stringify(body)?.includes(own)) found.push(`${where}: the account's id`);
    };
    for (const [method, re] of money) {
      if (method !== "GET") continue;
      const id = re.source.includes("payees") ? payee.id : joint;
      const path = pathOf(re, id).replace(/^money\//, "");
      search(path.replace(id, "{id}"), (await sam("GET", path + (query[path] ?? ""))).body);
    }
    for (const q of ["", "?q=zz", "?q=76543.21"])
      search(`txns${q}`, (await sam("GET", `txns${q}`)).body);
    for (const by of ["none", "account", "payee", "category", "month", "person", "tag"])
      for (const path of ["report", "report/entries"])
        search(`${path} by ${by}`, (await sam("POST", path, { spec: { by: [by] } })).body);
    expect([...new Set(found)]).toEqual([]);

    // Alex still sees all of it, and a shop Sam uses too (or added) is a shared one again.
    expect(JSON.stringify((await alex("GET", "overview")).body.payees)).toContain("ZZPAYEE");
    expect((await alex("GET", "reports")).body.reports).toHaveLength(1);
    expect((await alex("GET", "import-formats")).body.formats).toHaveLength(1);
    const report = (await alex("GET", "reports")).body.reports[0].id;
    expect((await sam("PATCH", `reports/${report}`, { name: "x" })).status).toBe(404);
    expect((await sam("DELETE", `reports/${report}`)).status).toBe(404);
    const format = (await alex("GET", "import-formats")).body.formats[0].id;
    await sam("DELETE", `import-formats/${format}`);
    expect((await alex("GET", "import-formats")).body.formats).toHaveLength(1);
    await ok(
      alex("POST", "txns", {
        type: "expense",
        account_id: joint,
        amount_minor: 100,
        date: TODAY,
        payee_id: payee.id,
      }),
    );
    expect(JSON.stringify((await sam("GET", "overview")).body.payees)).toContain("ZZPAYEE");
  });
});
