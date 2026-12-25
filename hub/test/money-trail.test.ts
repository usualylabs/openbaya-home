import { expect, it } from "vitest";
import { handle } from "../src/app";
import { call, testEnv } from "./helpers";
import { TODAY, twoAdults, type Money } from "./two-adults";

// Every way of changing Money leaves a line saying who did it. Every name here is invented.

it("every kind of change is on the history, with who made it", { timeout: 60_000 }, async () => {
  const { home, alex, acc, cat, own } = await twoAdults();
  const db = testEnv.DB;
  const last = async () =>
    (await db
      .prepare("SELECT COALESCE(MAX(id), 0) AS n FROM money_history")
      .first<{ n: number }>())!.n;
  const silent: string[] = [];
  /** Does it, checks it worked and that new history lines name the adult. */
  const did = async (what: string, run: () => ReturnType<Money>) => {
    const before = await last();
    const r = await run();
    expect(r.status, `${what}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    const { results } = await db
      .prepare("SELECT person_id FROM money_history WHERE id > ?")
      .bind(before)
      .all<{ person_id: string }>();
    if (!results.length || results.some((x) => x.person_id !== home.me)) silent.push(what);
    return r.body;
  };
  const joint = acc("Joint");
  const spend = { type: "expense", account_id: joint, amount_minor: 1000, date: TODAY };

  for (const [path, body, change] of [
    ["accounts", { name: "Wallet", type: "wallet" }, { name: "Purse" }],
    ["groups", { name: "Trips", account_ids: [joint] }, { name: "Travel" }],
    ["categories", { name: "Hobbies", kind: "expense" }, { name: "Crafts" }],
    ["tags", { name: "Lakes" }, { name: "Lake trip" }],
    ["payees", { name: "Corner Bakery" }, { name: "Corner Bakery Ltd" }],
    ["goals", { name: "Bikes", target_minor: 50000 }, { target_minor: 60000 }],
    ["txns", spend, { amount_minor: 1100 }],
    [
      "reports",
      { name: "Mine", spec: { data: "spending", from: TODAY, to: TODAY, by: ["category"] } },
      { name: "Ours" },
    ],
  ] as [string, object, object][]) {
    const made = await did(`add ${path}`, () => alex("POST", path, body));
    const id = made.id ?? made.report?.id;
    await did(`change ${path}`, () => alex("PATCH", `${path}/${id}`, change));
    await did(`remove ${path}`, () => alex("DELETE", `${path}/${id}`));
  }
  await did("settings", () => alex("PATCH", "settings", { pay_day: 25 }));
  const p1 = (await alex("POST", "payees", { name: "Riverside Water" })).body.id;
  const p2 = (await alex("POST", "payees", { name: "RIVERSIDE WTR" })).body.id;
  const rule = await did("add rule", () =>
    alex("POST", "rules", { contains: "RIVERSIDE", payee_id: p1, category_id: cat("Utilities") }),
  );
  await did("change rule", () => alex("PATCH", `rules/${rule.id}`, { contains: "RIVER" }));
  await did("remove rule", () => alex("DELETE", `rules/${rule.id}`));
  await did("merge payees", () => alex("POST", `payees/${p2}/merge`, { into: p1 }));
  const extra = (await alex("POST", "categories", { name: "Old", kind: "expense" })).body.id;
  await did("merge categories", () =>
    alex("POST", `categories/${extra}/merge`, { into: cat("Food") }),
  );

  const t = await did("repeating entry", () =>
    alex("POST", "txns", { ...spend, payee_id: p1, repeat: "month", category_id: cat("Food") }),
  );
  await did("several at once", () => alex("POST", "txns/batch", { txns: [spend, spend] }));
  await did("change several", () =>
    alex("POST", "txns/bulk", { ids: [t.id], set: { category_id: cat("Housing") } }),
  );
  const rec = (await alex("GET", "recurring")).body.recurring[0].id;
  await did("change repeat", () => alex("PATCH", `recurring/${rec}`, { active: false }));
  await did("repeat's plan", () => alex("PATCH", `recurring/${rec}/plan`, { kind: "bill" }));
  await did("add repeat now", () => alex("POST", `recurring/${rec}/add`, {}));
  await did("remove repeat", () => alex("DELETE", `recurring/${rec}`));
  await did("budget", () =>
    alex("PUT", "budget", {
      date: TODAY,
      lines: [
        { target_type: "category", target_id: cat("Food"), planned_minor: 9000, carry: "none" },
      ],
    }),
  );
  const iou = await did("lend", () =>
    alex("POST", "ious", {
      kind: "lent",
      who: "Priya",
      account_id: joint,
      amount_minor: 2000,
      date: TODAY,
    }),
  );
  await did("paid back", () =>
    alex("POST", `ious/${iou.id}/settle`, { account_id: joint, amount_minor: 500, date: TODAY }),
  );
  await did("write off", () => alex("POST", `ious/${iou.id}/write-off`, {}));
  await did("return", () => alex("POST", `txns/${t.id}/return`, { state: "kept" }));
  await did("rate", () =>
    alex("PUT", "rates", { rates: [{ currency: "EUR", quote: "GBP", date: TODAY, rate: 0.85 }] }),
  );
  await did("remove rate", () => alex("DELETE", `rates?currency=EUR&quote=GBP&date=${TODAY}`));

  const secret = (await alex("POST", "txns", { ...spend, account_id: own })).body.id;
  // Receipt photos go as raw bytes.
  const session = (
    await call("POST", "/api/v0/money/lock/pin", { token: home.token, body: { pin: "275193" } })
  ).body.session as string;
  const raw = async (method: string, path: string, body?: Uint8Array) => {
    const res = await handle(
      new Request(`https://hub.test/api/v0/money/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${home.token}`,
          "x-money-session": session,
          ...(body ? { "content-type": "image/jpeg" } : {}),
        },
        body: body as BodyInit | undefined,
      }),
      testEnv,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const photo = (txn: string) =>
    raw("POST", `txns/${txn}/receipts`, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]));
  const kept = await did("add receipt", () => photo(t.id));
  await did("remove receipt", () => raw("DELETE", `receipts/${kept.id}`));
  expect(silent).toEqual([]);

  const mine = (await raw("GET", `history?entity=txn&id=${t.id}`)).body.history;
  expect(mine[0]).toMatchObject({ summary: "Receipt photo removed", can_undo: false });

  // A receipt on a private account's entry isn't told to the other adult.
  const before = await last();
  expect((await photo(secret)).status).toBe(201);
  expect(await last()).toBe(before);
});
