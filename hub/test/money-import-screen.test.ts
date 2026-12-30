import { beforeEach, describe, expect, it } from "vitest";
import { moneyImport as I } from "../src/capture";
import { fire, h, openPage, toolbox, until } from "./page";
import { twoAdults } from "./two-adults";

// The Migration import, step by step as a person takes it, against the real hub.
// Every shop, account and amount here is invented.

let doc: any;
beforeEach(() => void ({ document: doc } = openPage()));

const EM = [
  "Date,Amount,Category,Subcategory,Payment Method,Description,Ref/Check No,Payee/Payer,Status,Receipt Picture,Account,Tag,Tax,Quantity,Unit,Split Total,Row Id,Type Id",
  "2025-01-01,100,Income,Initial Balance,,Initial Balance,,,Cleared,,Old Purse,,,,,,1,",
  "2025-02-02,-24.50,OldFood,Greens,Debit,early shop,,Early Shop,Cleared,,Old Purse,Early tag,,1,PCS,,2,",
  "2025-06-01,-10.00,OldFun,,Debit,first day,,Start Shop,Cleared,,Old Purse,Trip,,1,PCS,,3,",
  "2025-07-01,-11.00,OldFun,,Debit,middle,,Mid Shop,Cleared,,Old Purse,,,1,PCS,,4,",
  "2025-08-31,-12.00,Mystery,,Debit,last day,,End Shop,Cleared,,Old Purse,,,1,PCS,,5,",
  "2025-09-01,-13.00,LateCat,,Debit,late,,Late Shop,Cleared,,Old Purse,,,1,PCS,,6,",
].join("\n");

const file = (name: string, text: string | Uint8Array) =>
  new File([text as BlobPart], name) as unknown as Blob;

async function wizard(name: string, text: string | Uint8Array) {
  const two = await twoAdults();
  const { K, said } = await toolbox(two.alex);
  // @ts-expect-error the app's own page script
  const { importView } = await import("../public/money-import.js");
  const body = h("div");
  doc.querySelector("#app").append(body);
  await importView(K, body);
  const give = (label: string, n: string, t: string | Uint8Array) => {
    const input = body.querySelector(`input[aria-label="${label}"]`);
    input.files = [file(n, t)];
    fire(input, "change");
  };
  const title = () => body.querySelector(".money-import h2")?.textContent;
  const at = (t: string) => until(`"${t}"`, () => title() === t);
  const press = (t: string) => {
    const b = [...body.querySelectorAll("button")].find((x: any) => x.textContent.trim() === t);
    if (!b) throw new Error(`no button "${t}" on "${title()}"`);
    fire(b, "click");
  };
  const box = (label: string) => body.querySelector(`[aria-label="${label}"]`);
  const type = (label: string, value: string) => {
    box(label).value = value;
    fire(box(label), "input");
  };
  const text$ = () => body.textContent as string;
  give("File to import", name, text);
  return { ...two, K, said, body, give, title, at, press, box, type, text: text$ };
}
const entries = async (w: Awaited<ReturnType<typeof wizard>>) =>
  (await w.alex("GET", "txns?limit=200")).body.txns as any[];

describe("Migration import: which dates", () => {
  it("says what days the file covers, and brings it all in when both dates are empty", async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    expect(w.text()).toContain("This file runs from 1 January 2025 to 1 September 2025.");
    expect(w.text()).toContain("All 6 entries will come in.");
    w.press("Next");
    expect(w.title()).toBe("Have your names changed?");
  });

  it("counts as the dates are typed, and warns about balances once a start leaves entries out", async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    const warning = () =>
      [...w.body.querySelectorAll("p")].find((p: any) =>
        p.textContent.includes("opening balance"),
      ) as any;
    expect(warning().hidden).toBe(true);
    w.type("End date", "2025-08-31");
    expect(w.text()).toContain("5 of 6 entries will come in; 1 are outside these dates.");
    expect(warning().hidden).toBe(true);
    w.type("Start date", "2025-06-01");
    expect(w.text()).toContain("3 of 6 entries will come in; 3 are outside these dates.");
    expect(warning().hidden).toBe(false);
    w.type("Start date", "2025-01-01"); // the file's own first day leaves nothing out
    expect(warning().hidden).toBe(true);
  });

  it("refuses dates the wrong way round, half typed, or with nothing between them", async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    w.type("Start date", "2025-08-01");
    w.type("End date", "2025-07-01");
    w.press("Next");
    expect(w.said.at(-1)).toBe("The start date is after the end date");
    w.type("Start date", "2030-01-01");
    w.type("End date", "");
    w.press("Next");
    expect(w.said.at(-1)).toBe("No entries between those dates");
    w.type("Start date", "");
    w.box("Start date").validity.badInput = true;
    w.press("Next");
    expect(w.said.at(-1)).toBe("Finish the date, or clear it");
    expect(w.title()).toBe("Which dates?");
  });

  it("one day alone can be brought in", async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    w.type("Start date", "2025-07-01");
    w.type("End date", "2025-07-01");
    expect(w.text()).toContain("1 of 6 entries will come in; 5 are outside these dates.");
  });

  it("only what's between the dates reaches Money, with its names, and Undo takes it out", async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    w.type("Start date", "2025-06-01");
    w.type("End date", "2025-08-31");
    w.press("Next");
    w.press("Carry on without one");
    expect(w.title()).toBe("Which accounts?");
    expect(w.text()).toContain("3 entries read.");
    expect(w.text()).toContain("Categories: 2 in the file, 2 will be made new");
    expect(w.text()).toContain("Tags: 1 in the file, 1 will be made new");
    w.press("Next");
    await w.at("Ready to import");
    expect(w.text()).toContain("3 entries to add · 3 outside your dates");
    w.press("Import");
    await w.at("Imported");
    expect(w.text()).toContain("3 entries added");
    expect(w.text()).toContain("3 left out, outside your dates");
    const got = await entries(w);
    expect(got.map((t) => t.date).sort()).toEqual(["2025-06-01", "2025-07-01", "2025-08-31"]);
    const ov = w.K.data();
    const names = ov.categories.map((c: any) => c.name);
    expect(names).toEqual(expect.arrayContaining(["OldFun", "Mystery"]));
    expect(names).not.toContain("LateCat");
    expect(names).not.toContain("OldFood");
    expect(ov.tags.map((t: any) => t.name)).not.toContain("Early tag");
    expect(ov.accounts.find((a: any) => a.name === "Old Purse").balance_minor).toBe(-3300);
    w.press("Undo this import");
    await until("the undo", () => w.said.includes("screen: data"));
    expect(await entries(w)).toEqual([]);
  });

  it("asks a plain bank statement for dates too, but not for changed names", async () => {
    const w = await wizard(
      "bank.csv",
      "Date,Description,Amount\n2025-03-01,Zed one,-1.00\nnever,Zed lost,-3.00\n2025-03-20,Zed two,-2.00\nClosing balance,,97.00",
    );
    await w.at("Which column is which?");
    w.press("Next");
    await w.at("Which dates?");
    expect(w.text()).toContain("All 2 entries will come in."); // the unreadable one isn't counted
    w.type("End date", "2025-03-10");
    w.press("Next");
    await w.at("Ready to import");
    // The unreadable line is said; the bank's own footer isn't an entry at all.
    expect(w.text()).toContain("1 entries to add · 1 rows left out · 1 outside your dates");
    expect(w.text()).toContain("Line 3: no date");
  });

  it("asks a QIF file which way round its dates are before choosing between them", async () => {
    const w = await wizard(
      "q.qif",
      "!Type:Bank\nD03/02/2025\nT-5.00\nPZed Q\n^\nD04/05/2025\nT-6.00\nPZed R\n^",
    );
    await w.at("Which dates?");
    expect(w.text()).toContain("from 2 March 2025 to 5 April 2025");
    const order = w.body.querySelector("select");
    order.value = "dmy";
    fire(order, "change");
    expect(w.text()).toContain("from 3 February 2025 to 4 May 2025");
    w.type("Start date", "2025-05-01");
    w.press("Next");
    expect(w.title()).toBe("Into which account?");
    expect(w.text()).toContain("1 entries read.");
  });
});

describe("Migration import: the mapping file", () => {
  const MAP = [
    "What,Old name,New name",
    "category,OldFun,Leisure > Days out",
    "category,Mystery,",
    "tag,Trip,Holiday + Summer",
    "account,Old Purse,Joint",
    "payee,Mid Shop,Middle Store",
  ].join("\n");
  const toNames = async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    w.type("Start date", "2025-06-01");
    w.type("End date", "2025-08-31");
    w.press("Next");
    return w;
  };

  it("a file that isn't one says what it needs, and the step stays", async () => {
    const w = await toNames();
    w.give("Mapping file", "wrong.csv", "Date,Amount\n2025-01-01,5");
    await until("what's wrong", () => w.text().includes("That isn't a mapping file."));
    expect(w.title()).toBe("Have your names changed?");
  });

  it("old entries go under the new category, account, tags and payee, and a blank leaves one out", async () => {
    const w = await toNames();
    w.give("Mapping file", "map.csv", MAP);
    await w.at("Which accounts?");
    expect(w.text()).toContain("5 matched from map.csv.");
    expect(w.text()).toContain("New categories to be made: Leisure › Days out.");
    w.press("Next");
    await w.at("Ready to import");
    w.press("Import");
    await w.at("Imported");
    const ov = w.K.data();
    const id = (list: string, name: string) => ov[list].find((x: any) => x.name === name)?.id;
    const got = Object.fromEntries((await entries(w)).map((t) => [t.date, t]));
    const days = ov.categories.find((c: any) => c.name === "Days out");
    expect(days.parent_id).toBe(id("categories", "Leisure"));
    expect(got["2025-06-01"].category_id).toBe(days.id);
    expect(got["2025-08-31"].category_id).toBeNull();
    expect(got["2025-07-01"].payee_id).toBe(id("payees", "Middle Store"));
    expect(Object.values(got).every((t: any) => t.account_id === w.acc("Joint"))).toBe(true);
    for (const gone of ["OldFun", "Mystery"]) expect(id("categories", gone)).toBeUndefined();
    expect(id("accounts", "Old Purse")).toBeUndefined();
    expect(id("tags", "Holiday")).toBeTruthy();
    expect(id("tags", "Summer")).toBeTruthy();
    expect(id("tags", "Trip")).toBeUndefined();
  });

  it("names an account Money doesn't have, and leaves that choice to the person", async () => {
    const w = await toNames();
    w.give("Mapping file", "map.csv", "What,Old name,New name\naccount,Old Purse,No Such Account");
    await w.at("Which accounts?");
    expect(w.text()).toContain("Not in Money, so not matched: No Such Account.");
    expect(w.box("Account for Old Purse").value).toBe("");
  });

  it("a name that's only for money in isn't made a second time for money out", async () => {
    const w = await toNames();
    const income = w.K.data().categories.find((c: any) => c.kind === "income" && !c.parent_id);
    w.give("Mapping file", "m.csv", `What,Old name,New name\ncategory,OldFun,${income.name}`);
    await w.at("Which accounts?");
    expect(w.text()).toContain(`not matched: ${income.name} (money out).`);
  });
});

describe("Migration import: what goes wrong is said", () => {
  it.each([
    ["a settings file", "s.xml", '<map><string name="a">b</string></map>', /app's settings/],
    ["broken XML", "b.xml", "<a><b></a>", /cut short or damaged/],
    ["a damaged database", "d.db", "SQLite format 3\0" + "x".repeat(200), /can't be read/],
  ])("%s", async (_what, name, text, said) => {
    const w = await wizard(name, text);
    await until("the message", () => w.said.length);
    expect(w.said[0]).toMatch(said);
    expect(w.title()).toBeUndefined();
  });

  it("the setup workbook is sent to its own place", async () => {
    const w = await wizard("first.csv", EM);
    await w.at("Which dates?");
    w.press("Cancel");
    const d = (await w.alex("GET", "setup-data")).body;
    // @ts-expect-error the app's own page script
    const { importView } = await import("../public/money-import.js");
    w.body.replaceChildren();
    w.said.length = 0;
    await importView(w.K, w.body);
    w.give("File to import", "setup.xlsx", I.writeSetup(d, "2025-01-01"));
    await until("the message", () => w.said.length);
    expect(w.said[0]).toMatch(/setup workbook/);
  });

  it("a hub that can't be reached adds nothing and offers another go", async () => {
    const w = await wizard("old.csv", EM);
    await w.at("Which dates?");
    w.press("Next");
    w.press("Carry on without one");
    const real = w.K.mapi;
    w.K.mapi = async () => {
      throw new Error("No connection");
    };
    w.press("Next");
    await w.at("That didn't work");
    expect(w.text()).toContain("Nothing has been added yet.");
    w.K.mapi = real;
    w.press("Try again");
    await w.at("Ready to import");
    expect(await entries(w)).toEqual([]);
  });

  it("the same file twice: the second time everything is passed over", async () => {
    const w = await wizard("old.csv", EM);
    const through = async () => {
      await w.at("Which dates?");
      w.press("Next");
      w.press("Carry on without one");
      w.press("Next");
      await w.at("Ready to import");
    };
    await through();
    w.press("Import");
    await w.at("Imported");
    // @ts-expect-error the app's own page script
    const { importView } = await import("../public/money-import.js");
    w.body.replaceChildren();
    await importView(w.K, w.body);
    w.give("File to import", "old.csv", EM);
    await through();
    expect(w.text()).toContain("0 entries to add · 6 already in Money");
  });
});
