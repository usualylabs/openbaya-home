import { describe, expect, it } from "vitest";
import { call, setUpHome } from "./helpers";

type Item = {
  id: string;
  title: string;
  category: string | null;
  shop_id: string | null;
  last_bought: { on: string; shop: string | null } | null;
};

describe("shopping from the meal plan (#71)", () => {
  it("lists what the week's meals need, minus stock and the list, then adds it in one go", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    await call("POST", "/api/v0/meal-plans", {
      ...t,
      body: {
        meals: [
          { date: "2027-01-04", slot: "lunch", dish: "Jeera rice with paneer gravy and veg" },
          { date: "2027-01-05", slot: "lunch", dish: "Rice, sambar and egg whites" },
          { date: "2027-01-05", slot: "dinner", dish: "Fruit bowl" },
          { date: "2027-01-20", slot: "dinner", dish: "Fish curry" }, // outside the week
        ],
      },
    });
    await call("POST", "/api/v0/stock", { ...t, body: { name: "Rice" } });
    await call("POST", "/api/v0/chores", { ...t, body: { title: "paneer", list: "shopping" } });

    const preview = (await call("GET", "/api/v0/shopping/from-meals?from=2027-01-04&days=7", t))
      .body;
    const by = Object.fromEntries(preview.items.map((i: { name: string }) => [i.name, i]));
    expect(by.Rice).toMatchObject({ category: "groceries", meals: 2, have: "in_stock" });
    expect(by.Paneer.have).toBe("on_list");
    expect(by.Eggs).toMatchObject({ category: "dairy", have: null });
    expect(by.Fish).toBeUndefined();

    const toBuy = preview.items.filter((i: { have: string | null }) => !i.have);
    const added = await call("POST", "/api/v0/shopping/items", {
      ...t,
      body: {
        items: toBuy.map((i: { name: string; category: string }) => ({
          title: i.name,
          category: i.category,
        })),
      },
    });
    expect(added.body.added).toBe(toBuy.length);
    const again = await call("POST", "/api/v0/shopping/items", {
      ...t,
      body: { items: [{ title: "eggs" }] },
    });
    expect(again.body.added).toBe(0);

    const list = (await call("GET", "/api/v0/chores?list=shopping", t)).body as Item[];
    // Grouped by aisle; typed items get a guessed one.
    expect(list.map((i) => i.category)).toEqual(
      [...list.map((i) => i.category)].sort((a, b) => (a ?? "~").localeCompare(b ?? "~")),
    );
    expect(list.find((i) => i.title === "paneer")?.category).toBe("dairy");
  });
});

describe("shops, purchases and stock (#72-#74)", () => {
  it("ticking in a shop records the purchase and stocks the cupboard; running low re-lists it", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    const ms = (
      await call("POST", "/api/v0/shops", { ...t, body: { name: "M&S", usual_day: "sat" } })
    ).body;
    const lidl = (await call("POST", "/api/v0/shops", { ...t, body: { name: "Lidl" } })).body;
    const milk = (
      await call("POST", "/api/v0/chores", {
        ...t,
        body: { title: "Semi-skimmed milk", list: "shopping", shop_id: ms.id },
      })
    ).body;
    await call("POST", "/api/v0/chores", { ...t, body: { title: "Bread", list: "shopping" } });
    await call("POST", "/api/v0/chores", {
      ...t,
      body: { title: "Washing powder", list: "shopping", shop_id: lidl.id, category: "household" },
    });

    // The M&S view: its own items and the ones for any shop, not Lidl's.
    const atMs = (await call("GET", `/api/v0/chores?list=shopping&shop=${ms.id}`, t))
      .body as Item[];
    expect(atMs.map((i) => i.title).sort()).toEqual(["Bread", "Semi-skimmed milk"]);

    await call("POST", `/api/v0/chores/${milk.id}/complete`, t);
    const stock = (await call("GET", "/api/v0/stock", t)).body;
    expect(stock).toMatchObject([{ name: "Semi-skimmed milk", category: "dairy", status: "in" }]);

    // Next week's milk shows when it was last bought, and where.
    const next = (
      await call("POST", "/api/v0/chores", {
        ...t,
        body: { title: "semi-skimmed milk", list: "shopping" },
      })
    ).body;
    expect(next.last_bought).toMatchObject({ shop: "M&S" });
    expect(next.last_bought.on).toMatch(/^\d{4}-\d\d-\d\d$/);
    await call("DELETE", `/api/v0/chores/${next.id}`, t);

    // Used up, then running low: it goes back on the list.
    const low = await call("PATCH", `/api/v0/stock/${stock[0].id}`, {
      ...t,
      body: { status: "low" },
    });
    expect(low.body.added_to_shopping).toBe(true);
    const list = (await call("GET", "/api/v0/chores?list=shopping", t)).body as Item[];
    expect(list.map((i) => i.title)).toContain("Semi-skimmed milk");

    // An item for any shop, ticked in the M&S view, was bought at M&S.
    const eggs = (
      await call("POST", "/api/v0/chores", { ...t, body: { title: "Eggs", list: "shopping" } })
    ).body;
    await call("POST", `/api/v0/chores/${eggs.id}/complete?shop=${ms.id}`, t);
    const eggsAgain = (
      await call("POST", "/api/v0/chores", { ...t, body: { title: "eggs", list: "shopping" } })
    ).body;
    expect(eggsAgain.last_bought.shop).toBe("M&S");
    await call("DELETE", `/api/v0/chores/${eggsAgain.id}`, t);

    // Un-ticking a mistaken tick takes the purchase back.
    const bread = list.find((i) => i.title === "Bread")!;
    await call("POST", `/api/v0/chores/${bread.id}/complete`, t);
    await call("POST", `/api/v0/chores/${bread.id}/reopen`, t);
    const fresh = (
      await call("POST", "/api/v0/chores", { ...t, body: { title: "Bread", list: "shopping" } })
    ).body;
    expect(fresh.last_bought).toBeNull();

    // Deleting a shop keeps its items, for any shop.
    await call("DELETE", `/api/v0/shops/${lidl.id}`, t);
    const powder = ((await call("GET", "/api/v0/chores?list=shopping", t)).body as Item[]).find(
      (i) => i.title === "Washing powder",
    );
    expect(powder?.shop_id).toBeNull();
  });

  it("checks what it's given", async () => {
    const home = await setUpHome();
    const t = { token: home.token };
    expect(
      (await call("POST", "/api/v0/shops", { ...t, body: { name: "Tesco", usual_day: "someday" } }))
        .body.error,
    ).toBe("bad_usual_day");
    expect(
      (
        await call("POST", "/api/v0/chores", {
          ...t,
          body: { title: "x", list: "shopping", shop_id: "nope" },
        })
      ).body.error,
    ).toBe("bad_shop_id");
    expect(
      (await call("POST", "/api/v0/stock", { ...t, body: { name: "x", category: "toys" } })).body
        .error,
    ).toBe("bad_category");
  });
});
