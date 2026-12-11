import { describe, expect, it } from "vitest";
import { call, setUpHome } from "./helpers";

describe("gifts received", () => {
  it("records a gift, marks it given back, and lists the open ones", async () => {
    const home = await setUpHome();
    const made = await call("POST", "/api/v0/gifts", {
      token: home.token,
      body: { from_name: "Priya", what: "Lego set", to_person_id: home.kid, occasion: "Birthday" },
    });
    expect(made.status).toBe(201);
    expect((await call("GET", "/api/v0/gifts?open=1", { token: home.token })).body).toHaveLength(1);
    const back = await call("PATCH", `/api/v0/gifts/${made.body.id}`, {
      token: home.token,
      body: { given_back: "Art set for her birthday", given_back_on: "2027-03-04" },
    });
    expect(back.body).toMatchObject({ from_name: "Priya", given_back: "Art set for her birthday" });
    expect((await call("GET", "/api/v0/gifts?open=1", { token: home.token })).body).toHaveLength(0);
    expect((await call("GET", "/api/v0/gifts", { token: home.token })).body).toHaveLength(1);
  });

  it("needs who it's from and what it was", async () => {
    const home = await setUpHome();
    const res = await call("POST", "/api/v0/gifts", {
      token: home.token,
      body: { what: "Flowers" },
    });
    expect(res.status).toBe(400);
  });
});

describe("gift ideas", () => {
  it("notes, filters by name, ticks off and deletes", async () => {
    const home = await setUpHome();
    const a = await call("POST", "/api/v0/gift-ideas", {
      token: home.token,
      body: { for_name: "Priya", idea: "Blue scarf" },
    });
    expect(a.status).toBe(201);
    await call("POST", "/api/v0/gift-ideas", {
      token: home.token,
      body: { for_name: "Priyanka", idea: "Book" },
    });
    const mine = (await call("GET", "/api/v0/gift-ideas?for=Priya", { token: home.token })).body;
    expect(mine.map((i: { idea: string }) => i.idea)).toEqual(["Blue scarf"]);
    const done = await call("PATCH", `/api/v0/gift-ideas/${a.body.id}`, {
      token: home.token,
      body: { done: true },
    });
    expect(done.body.done_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(
      (await call("DELETE", `/api/v0/gift-ideas/${a.body.id}`, { token: home.token })).status,
    ).toBe(204);
    expect((await call("GET", "/api/v0/gift-ideas", { token: home.token })).body).toHaveLength(1);
  });
});

describe("gift budget", () => {
  it("keeps a price on ideas and a budget per person", async () => {
    const home = await setUpHome();
    const idea = await call("POST", "/api/v0/gift-ideas", {
      token: home.token,
      body: { for_name: "Priya", idea: "Scarf", price: "24.5" },
    });
    expect(idea.body.price).toBe(24.5);
    const bad = await call("POST", "/api/v0/gift-ideas", {
      token: home.token,
      body: { for_name: "Priya", idea: "Moon", price: -1 },
    });
    expect(bad.status).toBe(400);
    await call("PUT", "/api/v0/gift-budgets", {
      token: home.token,
      body: { name: "Priya", amount: 30 },
    });
    await call("PUT", "/api/v0/gift-budgets", {
      token: home.token,
      body: { name: "priya", amount: 40 },
    });
    expect((await call("GET", "/api/v0/gift-budgets", { token: home.token })).body).toEqual([
      { name: "priya", amount: 40 },
    ]);
    await call("PUT", "/api/v0/gift-budgets", {
      token: home.token,
      body: { name: "Priya", amount: null },
    });
    expect((await call("GET", "/api/v0/gift-budgets", { token: home.token })).body).toEqual([]);
  });
});
