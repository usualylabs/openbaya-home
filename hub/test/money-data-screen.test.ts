import { describe, expect, it } from "vitest";
// @ts-expect-error: a browser module without types
import * as screen from "../public/money-data.js";

const imp = (id: string, more = {}) => ({
  id,
  file_name: id,
  state: "done",
  source: "CSV",
  ...more,
});

describe("Data screen", () => {
  it("undoes with everything after it, newest first, and redoes from the oldest", () => {
    const all = [
      imp("d", { state: "undone", can_redo: 1 }),
      imp("c", { state: "undone", can_redo: 1 }),
      imp("b"),
      imp("x", { state: "undone", can_redo: 0 }),
      imp("a"),
    ];
    expect(screen.undoesWith(all, "a").map((i: any) => i.id)).toEqual(["b", "a"]);
    expect(screen.undoesWith(all, "b").map((i: any) => i.id)).toEqual(["b"]);
    expect(screen.redoesWith(all, "d").map((i: any) => i.id)).toEqual(["c", "d"]);
    expect(screen.redoesWith(all, "c").map((i: any) => i.id)).toEqual(["c"]);
  });
  it("says what each import brought", () => {
    expect(screen.broughtBy(imp("a", { counts: { added: 1 } }))).toBe("1 entry");
    expect(
      screen.broughtBy(imp("a", { source: "Setup workbook", counts: { added: 2, removed: 1 } })),
    ).toBe("2 added, 1 removed");
    expect(
      screen.broughtBy(
        imp("a", { source: "Weekly statement", counts: { added: 3, joined: 1, filled: 0 } }),
      ),
    ).toBe("3 entries, 1 receipt");
    expect(screen.broughtBy(imp("a", { source: "Weekly statement", counts: {} }))).toBe(
      "Nothing new",
    );
    expect(screen.broughtBy(imp("a", { state: "open" }))).toBe("Stopped part-way");
  });
  it("ticks what a change needs, and unticks what needs it", () => {
    const c = [
      { key: "cat", needs: [] },
      { key: "sub", needs: ["cat"] },
      { key: "shop", needs: ["sub"] },
      { key: "other", needs: [] },
    ];
    expect([...screen.tick(c, new Set(["other"]), ["shop"], true)].sort()).toEqual([
      "cat",
      "other",
      "shop",
      "sub",
    ]);
    expect([...screen.tick(c, new Set(["cat", "sub", "shop", "other"]), ["cat"], false)]).toEqual([
      "other",
    ]);
  });
});
