import { beforeEach, describe, expect, it } from "vitest";
import { fire, h, openPage } from "./page";

// What a person sees and touches: every figure hidden, shown one at a time or all at once.

let doc: any;
let store: any;
let H: any;
beforeEach(async () => {
  ({ document: doc, store } = openPage());
  // @ts-expect-error the app's own page script
  H = await import("../public/money-hide.js");
});

const main = () => doc.querySelector("#app");
const sheet = () => doc.querySelector(".sheet-body");
const nums = (el: any) => [...el.querySelectorAll(".money-num")];
const shown = (el: any) => nums(el).map((n: any) => n.textContent);
const screen = (...content: any[]) => {
  const root = h("div.money", null, ...content);
  H.hideAmounts(root);
  main().append(root);
  return root;
};
const drawn = () => new Promise((r) => setTimeout(r, 10));

describe("Hidden figures: one touch, one number", () => {
  it("draws every figure as stars, and never keeps the real one in the page", () => {
    const root = screen(h("p", "Net worth £1,234.56"), h("p", "Up 12% on last month"));
    expect(shown(root)).toEqual(["****", "****"]);
    expect(root.outerHTML).not.toMatch(/1,234|12%/);
  });

  it("a touch shows that number alone, and the next touch hides it", () => {
    const root = screen(h("p", "In £10.00"), h("p", "Out £20.00"));
    fire(nums(root)[0], "click");
    expect(shown(root)).toEqual(["£10.00", "****"]);
    fire(nums(root)[0], "click");
    expect(shown(root)).toEqual(["****", "****"]);
  });

  it("touching a number inside a row doesn't open the row", () => {
    let opened = 0;
    const row = h("button", { onclick: () => opened++ }, "Saver £5.00");
    const root = screen(row);
    const e = fire(nums(root)[0], "click");
    expect(opened).toBe(0);
    expect(e.defaultPrevented).toBe(true);
    fire(row, "click");
    expect(opened).toBe(1);
  });

  it("works from the keyboard with Enter and Space, and no other key", () => {
    const root = screen(h("p", "£7.00"));
    fire(nums(root)[0], "keydown", { key: "a" });
    expect(shown(root)).toEqual(["****"]);
    fire(nums(root)[0], "keydown", { key: "Enter" });
    expect(shown(root)).toEqual(["£7.00"]);
    fire(nums(root)[0], "keydown", { key: " " });
    expect(shown(root)).toEqual(["****"]);
  });

  it("tells a screen reader whether it's showing, without saying the figure", () => {
    const root = screen(h("p", "£7.00"));
    const n = nums(root)[0];
    expect([n.getAttribute("role"), n.getAttribute("aria-pressed")]).toEqual(["button", "false"]);
    expect(n.getAttribute("aria-label")).not.toContain("7");
    fire(n, "click");
    expect(n.getAttribute("aria-pressed")).toBe("true");
    expect(n.hasAttribute("aria-label")).toBe(false);
  });

  it("stars the figures in labels and tooltips", () => {
    const root = screen(h("div", { title: "Food £40.00", "aria-label": "Spent £40.00, 20%" }, "x"));
    expect(root.firstElementChild.getAttribute("title")).toBe("Food ****");
    expect(root.firstElementChild.getAttribute("aria-label")).toBe("Spent ****, ****");
  });

  it("hides a figure drawn in two sizes as one", () => {
    const root = screen(h("b", { "data-figure": "" }, h("i", "£1,234"), h("small", ".56")));
    expect(shown(root)).toEqual(["****"]);
    fire(nums(root)[0], "click");
    expect(shown(root)).toEqual(["£1,234.56"]);
  });

  it("leaves entries, and anything being typed, in view", () => {
    const root = screen(
      h("li.money-entry", "Shop £12.00"),
      h("select", null, h("option", "£5 a week")),
      h("p", "£9.00"),
    );
    expect(root.querySelector(".money-entry").textContent).toBe("Shop £12.00");
    expect(root.querySelector("option").textContent).toBe("£5 a week");
    expect(nums(root)).toHaveLength(1);
  });

  it("hides what is drawn later, and keeps a shown total showing as it changes", async () => {
    const total = h("p", "£1.00");
    const root = screen(total);
    root.append(h("p", "Late £2.00"));
    await drawn();
    expect(shown(root)).toEqual(["****", "****"]);
    fire(nums(root)[0], "click");
    total.replaceChildren(doc.createTextNode("£3.00"));
    await drawn();
    expect(shown(root)).toEqual(["£3.00", "****"]);
  });
});

describe("Hidden figures: one touch for the whole screen", () => {
  beforeEach(() => H.setShowsAll(true));

  it("is off until it's chosen, and the choice stays on this phone", () => {
    expect(H.showsAll()).toBe(true);
    expect(store.getItem("openbaya.money.show-all")).toBe("1");
    H.setShowsAll(false);
    expect(H.showsAll()).toBe(false);
    expect(store.getItem("openbaya.money.show-all")).toBeNull();
  });

  it("one touch shows them all, and a touch on any of them hides them all", () => {
    const root = screen(h("p", "£1.00"), h("p", "£2.00"), h("p", "30%"));
    fire(nums(root)[1], "click");
    expect(shown(root)).toEqual(["£1.00", "£2.00", "30%"]);
    fire(nums(root)[2], "click");
    expect(shown(root)).toEqual(["****", "****", "****"]);
  });

  it("shows what is drawn while they're showing, and hides it once they're hidden", async () => {
    const root = screen(h("p", "£1.00"));
    fire(nums(root)[0], "click");
    root.append(h("p", "£2.00"));
    await drawn();
    expect(shown(root)).toEqual(["£1.00", "£2.00"]);
    fire(nums(root)[0], "click");
    root.append(h("p", "£3.00"));
    await drawn();
    expect(shown(root)).toEqual(["****", "****", "****"]);
  });

  it("starts hidden again on the next screen", () => {
    fire(nums(screen(h("p", "£1.00")))[0], "click");
    main().replaceChildren();
    expect(shown(screen(h("p", "£2.00")))).toEqual(["****"]);
  });

  // The balance and the card's panel are made one after the other, before either is on the page.
  it("works in an account's pop-up, made of two parts, and leaves the screen under it alone", () => {
    const under = screen(h("p", "£1.00"));
    const balance = H.hideAmounts(h("p", "£50.00"));
    const panel = H.hideAmounts(h("div", null, "Owed £60.00"));
    sheet().append(balance, panel);
    fire(nums(sheet())[0], "click");
    expect(shown(sheet())).toEqual(["£50.00", "£60.00"]);
    expect(shown(under)).toEqual(["****"]);
    fire(nums(sheet())[1], "click");
    expect(shown(sheet())).toEqual(["****", "****"]);
    fire(nums(under)[0], "click");
    expect(shown(under)).toEqual(["£1.00"]);
    expect(shown(sheet())).toEqual(["****", "****"]);
  });
});
