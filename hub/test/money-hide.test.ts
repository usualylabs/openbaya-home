import { describe, expect, it } from "vitest";
// @ts-expect-error the app's own page script
import { learnSign, splitAmounts, starred } from "../public/money-hide.js";

describe("Money's hidden figures", () => {
  it("hides amounts and percentages, whatever the sentence around them", () => {
    expect(starred("£1,234.56")).toBe("****");
    expect(starred("-£20.00")).toBe("****");
    expect(starred("£45.10 left of £2,000.00")).toBe("**** left of ****");
    expect(starred("₹1,00,000.00 · US$3.50")).toBe("**** · ****");
    expect(starred("+12%")).toBe("****");
    expect(starred("Spent £4.")).toBe("Spent ****.");
    expect(starred("1.234,56 €")).toBe("****");
    expect(starred("£5.00 → £6.00/month")).toBe("**** → ****/month");
  });
  it("leaves dates, counts and names alone", () => {
    for (const t of ["3 Dec 2026", "5 payments left", "Card 1234", "Food", "2 over · 1 near"])
      expect(splitAmounts(t)).toBeNull();
    expect(starred("Due 5 £10.00")).toBe("Due 5 ****");
  });
  it("learns the sign of any currency Money writes", () => {
    expect(starred("CHF\u00a012.00")).toBe("CHF\u00a012.00");
    learnSign("CHF");
    learnSign("kr");
    expect(starred("CHF\u00a012.00")).toBe("****");
    expect(starred("12,50 kr spent")).toBe("**** spent");
  });
});
