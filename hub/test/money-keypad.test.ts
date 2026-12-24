import { describe, expect, it } from "vitest";
// @ts-expect-error: a browser module without types
import { calc } from "../public/money-more.js";

describe("Money keypad sums", () => {
  it("works out sums, × and ÷ first, in pence", () => {
    expect(calc("")).toBe(0);
    expect(calc("12")).toBe(1200);
    expect(calc("12+3.5")).toBe(1550);
    expect(calc("12.30−2.30")).toBe(1000);
    expect(calc("2+3×4")).toBe(1400);
    expect(calc("10÷4")).toBe(250);
    expect(calc("19.99×3")).toBe(5997);
    expect(calc(".5")).toBe(50);
  });
  it("gives null for an unfinished or impossible sum", () => {
    expect(calc("12+")).toBeNull();
    expect(calc("5÷0")).toBeNull();
    expect(calc("abc")).toBeNull();
  });
});
