import { describe, expect, it } from "vitest";
import { layoutText, mergeReadings, type OcrWord } from "../src/capture/layout";
import { ingredientsOf, mealCount, parseMealPlan } from "../src/capture/meals";
import { cardGridPlan, colourGridPlan, tablePlan } from "./fixtures/meals-ocr";
import { call, setUpHome, testEnv } from "./helpers";
import type { MealView } from "../src/meals";

const read = (f: { dark: OcrWord[]; light: OcrWord[] }) =>
  parseMealPlan(layoutText(mergeReadings([f.dark, f.light])));
const grid = (plan: ReturnType<typeof parseMealPlan>) =>
  plan?.days.map((d) => [d.day, d.meals.breakfast, d.meals.lunch, d.meals.dinner]);

describe("meal plan import", () => {
  it("reads a table planner photo: every meal, Monday to Sunday", () => {
    const plan = read(tablePlan);
    expect(mealCount(plan)).toBe(21);
    expect(grid(plan)?.[0]).toEqual([
      0,
      "Water melon or blueberry mojito",
      "Millet chilla, veg, egg whites or sprouts salad",
      "Badam milkshake",
    ]);
    expect(grid(plan)?.[5]?.[3]).toBe("Paneer salad");
    expect(grid(plan)?.[6]?.[2]).toBe(
      "Grilled chicken with rice and veg or capsicum rice with egg whites or sprouts curry",
    );
  });

  it("reads a planner of cards in three columns in the right order", () => {
    const plan = read(cardGridPlan);
    expect(mealCount(plan)).toBe(21);
    expect(grid(plan)?.map((d) => d[1])).toEqual([
      "Jowar Poha",
      "Cucumber and celery juice",
      "Overnight oats with blueberries",
      "Curd salad",
      "Melon juice",
      "Banana stem juice",
      "Oats pancake",
    ]);
    // Wednesday's "Lunch:" label is lost in the photo; the dish still lands on lunch.
    expect(grid(plan)?.[2]?.[2]).toMatch(/^Chapathi with mushroom gravy/);
    expect(plan?.snacks).toMatch(/egg whites per day.*Amla.*Cucumber/);
  });

  it("reads white text on coloured cards, using the day headings for order", () => {
    const plan = read(colourGridPlan);
    expect(mealCount(plan)).toBeGreaterThanOrEqual(12);
    const byDay = new Map(plan?.days.map((d) => [d.day, d.meals]));
    expect(byDay.get(0)?.breakfast).toBe("Oats Upma");
    expect(byDay.get(2)?.lunch).toMatch(/^Moongdal dosa/);
    expect(byDay.get(4)?.dinner).toBe("Fruit bowl");
    // Reading only the dark text finds nothing here, so both readings are needed.
    expect(parseMealPlan(layoutText(mergeReadings([colourGridPlan.dark])))).toBeNull();
  });

  it("reads pasted text, and isn't fooled by ordinary messages", () => {
    const pasted = [
      "Monday",
      "Breakfast: Porridge with berries",
      "Lunch: Jacket potato and beans",
      "Dinner: Chicken curry with rice",
      "Tuesday",
      "Breakfast: Toast and eggs",
      "Lunch: Soup",
      "Dinner: Fish pie",
      "Wednesday",
      "Breakfast: Yoghurt and banana",
      "Dinner: Pasta with tomato sauce",
    ].join("\n");
    expect(grid(parseMealPlan(pasted))).toEqual([
      [0, "Porridge with berries", "Jacket potato and beans", "Chicken curry with rice"],
      [1, "Toast and eggs", "Soup", "Fish pie"],
      [2, "Yoghurt and banana", undefined, "Pasta with tomato sauce"],
    ]);
    expect(parseMealPlan("Dinner at ours on Saturday 7pm? Lunch Monday works too")).toBeNull();
  });

  it("works out what to buy for a dish", () => {
    const names = (dish: string) => ingredientsOf(dish).map((i) => `${i.name}/${i.category}`);
    expect(names("Jeera rice, kala chickpea curry, egg whites and veg")).toEqual([
      "Eggs/dairy",
      "Cumin seeds/groceries",
      "Rice/groceries",
      "Chickpeas/groceries",
      "Seasonal veg/veg",
    ]);
    expect(names("Banana stem juice")).toEqual(["Banana stem/veg"]);
    expect(names("Red rice with chicken breast or dal makhani (no cream) and veg")).toEqual([
      "Red rice/groceries",
      "Lentils/groceries",
      "Chicken/meat",
      "Seasonal veg/veg",
    ]);
  });
});

describe("meal plans API", () => {
  const week = (from: string, dishes: string[]) =>
    dishes.map((dish, i) => ({
      date: `${from.slice(0, 8)}${String(Number(from.slice(8)) + i).padStart(2, "0")}`,
      slot: "dinner",
      dish,
    }));

  it("saves a week, shows it on the agenda with ingredients, and deletes it whole", async () => {
    const home = await setUpHome();
    const made = await call("POST", "/api/v0/meal-plans", {
      token: home.token,
      body: {
        title: "Diet P1",
        meals: [
          { date: "2027-01-04", slot: "breakfast", dish: "Oats upma" },
          ...week("2027-01-04", ["Dosa with tomato chutney", "Fruit bowl", "Paneer salad"]),
        ],
      },
    });
    expect(made.status).toBe(201);

    const meals = (await call("GET", "/api/v0/meals?from=2027-01-04&days=7", { token: home.token }))
      .body;
    expect(meals.map((m: { slot: string; dish: string }) => `${m.slot} ${m.dish}`)).toEqual([
      "breakfast Oats upma",
      "dinner Dosa with tomato chutney",
      "dinner Fruit bowl",
      "dinner Paneer salad",
    ]);
    expect(meals[1].ingredients).toEqual([
      { name: "Dosa batter", category: "groceries" },
      { name: "Tomatoes", category: "veg" },
    ]);

    const agenda = (
      await call("GET", "/api/v0/agenda?from=2027-01-05&days=1", { token: home.token })
    ).body;
    expect(agenda.days[0].meals.map((m: { dish: string }) => m.dish)).toEqual(["Fruit bowl"]);

    const plans = (await call("GET", "/api/v0/meal-plans", { token: home.token })).body;
    expect(plans).toMatchObject([
      { title: "Diet P1", first: "2027-01-04", last: "2027-01-06", meals: 4 },
    ]);

    expect(
      (await call("DELETE", `/api/v0/meal-plans/${made.body.id}`, { token: home.token })).status,
    ).toBe(204);
    expect(
      (await call("GET", "/api/v0/meals?from=2027-01-04&days=7", { token: home.token })).body,
    ).toEqual([]);
    const left = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM meal_ingredient").first<{
      n: number;
    }>();
    expect(left!.n).toBe(0);
  });

  it("replaces the same person's meals on re-import, and fixes a dish", async () => {
    const home = await setUpHome();
    const first = await call("POST", "/api/v0/meal-plans", {
      token: home.token,
      body: { person_id: home.me, meals: week("2027-01-04", ["Rice kanji", "Ragi soup"]) },
    });
    await call("POST", "/api/v0/meal-plans", {
      token: home.token,
      body: { meals: week("2027-01-04", ["Family curry"]) },
    });
    await call("POST", "/api/v0/meal-plans", {
      token: home.token,
      body: { person_id: home.me, meals: week("2027-01-05", ["Ragi soup with veg"]) },
    });
    const meals = (await call("GET", "/api/v0/meals?from=2027-01-04&days=2", { token: home.token }))
      .body as { id: string; dish: string; person_id: string | null }[];
    expect(meals.map((m) => m.dish).sort()).toEqual(
      ["Family curry", "Rice kanji", "Ragi soup with veg"].sort(),
    );
    // The first plan still has its Monday, so it stays.
    const plans = (await call("GET", "/api/v0/meal-plans", { token: home.token })).body;
    expect(plans.map((p: { id: string }) => p.id)).toContain(first.body.id);

    const kanji = meals.find((m) => m.dish === "Rice kanji")!;
    const fixed = await call("PATCH", `/api/v0/meals/${kanji.id}`, {
      token: home.token,
      body: { dish: "Oats with milk" },
    });
    expect(fixed.body.ingredients.map((i: { name: string }) => i.name)).toEqual(["Oats", "Milk"]);

    const brief = (await call("GET", "/api/v0/brief/morning", { token: home.token })).body;
    expect(brief.meals).toEqual([]);
  });

  it("checks what it's given", async () => {
    const home = await setUpHome();
    const post = (body: unknown) => call("POST", "/api/v0/meal-plans", { token: home.token, body });
    expect((await post({ meals: [] })).body.error).toBe("missing_meals");
    expect((await post({ meals: [{ date: "4 Jan", slot: "dinner", dish: "x" }] })).body.error).toBe(
      "bad_date",
    );
    expect(
      (await post({ meals: [{ date: "2027-01-04", slot: "tea", dish: "x" }] })).body.error,
    ).toBe("bad_slot");
    expect((await post({ person_id: "nobody", meals: week("2027-01-04", ["x"]) })).status).toBe(
      400,
    );
  });
});

describe("dinner in the morning summary", () => {
  it("says the family's dinner, or whose plan it is", async () => {
    const { dinnerLine } = await import("../src/meals");
    const names = new Map([["p1", "Asha"]]);
    const m = (dish: string, person_id: string | null) =>
      ({
        id: "x",
        plan_id: "p",
        person_id,
        date: "2027-01-04",
        slot: "dinner",
        dish,
        ingredients: [],
      }) as MealView;
    expect(dinnerLine([m("Dosa with chutney", null)], names)).toBe("Dinner is dosa with chutney.");
    expect(dinnerLine([m("Paneer salad", "p1")], names)).toBe("Asha's dinner is paneer salad.");
    expect(dinnerLine([], names)).toBeNull();
  });
});

describe("when to read a photo again for meals", () => {
  it("is cheap to decide and catches plans with little dark text", async () => {
    const { looksLikeMealPlan } = await import("../src/capture/meals");
    expect(looksLikeMealPlan("SNACKS: TWO AMLAS A DAY, CUCUMBER, CARROT STICKS & EGG WHITES")).toBe(
      true,
    );
    expect(looksLikeMealPlan("SUGGESTED WEEKLY PLANNER")).toBe(true);
    const letter =
      "Dear Parents and Carers, please find attached letters about Christmas events and Nativity " +
      "performances. Please use the Teachers2Parents form that will be emailed to you shortly to " +
      "specify which date you would like to attend for your child's year group. Kind regards.";
    expect(looksLikeMealPlan(letter)).toBe(false);
  });
});
