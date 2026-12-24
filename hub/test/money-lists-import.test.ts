import { describe, expect, it } from "vitest";
// @ts-expect-error: a browser module without types
import { planLists, readCsv } from "../public/money-import.js";

const data = {
  categories: [
    { id: "c1", kind: "expense", name: "Food", parent_id: null },
    { id: "c2", kind: "expense", name: "Groceries", parent_id: "c1" },
  ],
  accounts: [{ id: "a1", name: "Joint current" }],
};

describe("Money: categories and accounts from a file", () => {
  it("reads quoted cells, commas or semicolons, and a header row", () => {
    const rows = readCsv('Category;Sub-category\n"Food; drink";"Tea"\n');
    expect(rows).toEqual([{ category: "Food; drink", subcategory: "Tea" }]);
    expect(readCsv('Account,Opening balance\n"Car, loan","1,000.50"')[0].openingbalance).toBe(
      "1,000.50",
    );
  });

  it("adds new categories and sub-categories, skipping ones Money has", () => {
    const p = planLists(
      readCsv(
        "Category,Sub-category,Kind\nFood,Groceries,expense\nFood,Eating out,\nSalary,,income\nsalary,,Income\n",
      ),
      data,
    );
    expect(p.categories).toEqual([
      { kind: "expense", name: "Eating out", parent: "Food" },
      { kind: "income", name: "Salary", icon: undefined },
    ]);
    expect(p.skipped).toBe(2);
  });

  it("adds accounts with type, opening balance and date; flags bad lines", () => {
    const p = planLists(
      readCsv(
        "Account,Type,Opening balance,Opening date\nJoint current,current,5,\nCar loan,Loan,-1250.50,2026-01-01\nSaver,savings,lots,\nCard,Credit card,,31/01/2026\n",
      ),
      data,
    );
    expect(p.accounts).toEqual([
      {
        name: "Car loan",
        type: "loan",
        currency: undefined,
        opening_minor: -125050,
        opening_date: "2026-01-01",
      },
    ]);
    expect(p.skipped).toBe(1);
    expect(p.problems).toHaveLength(2);
  });
});
