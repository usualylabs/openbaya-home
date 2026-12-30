import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { THEMES } from "../src/household";

const pages = (env as unknown as { TEST_PAGES: Record<string, string> }).TEST_PAGES;
const page = (f: string) => pages[f] ?? "";
const tvCss = page("tv.css");

/** The colours a selector ends up with, reading the files in order. */
function tokens(css: string, matches: (selector: string) => boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, sel = "", body = ""] of css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // ":is(a, b) c" counts as "a c" and "b c".
    const all = sel.trim().replace(/^:is\(([^()]*)\)([^,]*)$/, (_, list: string, rest: string) =>
      list
        .split(",")
        .map((x) => x.trim() + rest.replace(/\s+/g, " "))
        .join(","),
    );
    if (!all.split(",").some((s) => matches(s.trim()))) continue;
    for (const [, k = "", v = ""] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[k] = v.trim();
  }
  return out;
}
const light = (hex = "") => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`not a plain colour: ${hex}`);
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a?: string, b?: string) => {
  const [x = 0, y = 0] = [light(a), light(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const css = `${page("app.css")}\n${page("themes.css")}`;

describe("themes", () => {
  it.each([...THEMES])("%s is offered everywhere and has its files", (t) => {
    expect(page("index.html")).toContain(`<option value="${t}">`);
    expect(page("app.js")).toContain(`["${t}", "`);
    expect(page("sw.js")).toContain(`"/brand/logo-${t}.svg"`);
    expect(css).toContain(`[data-theme="${t}"]`);
    expect(tvCss).toContain(`[data-theme="${t}"]`);
  });

  it.each([...THEMES])("%s can be read in the app", (t) => {
    const c = tokens(css, (s) => s === ":root" || s === `[data-theme="${t}"]`);
    for (const bg of [c["--bg1"], c["--bg2"], c["--sheet"]])
      for (const k of ["--paper", "--muted", "--sig", "--ok", "--bad", "--warn-text"])
        expect(contrast(c[k], bg), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c["--on"], c["--sig"]), "text on the accent").toBeGreaterThanOrEqual(4.5);
  });

  it.each([...THEMES])("%s can be read on the TV", (t) => {
    const c = tokens(tvCss, (s) => s === ":root" || s === `[data-theme="${t}"]`);
    for (const bg of [c["--bg1"], c["--bg2"]])
      for (const k of ["--text", "--muted", "--sig", "--ok"])
        expect(contrast(c[k], bg), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c["--on"], c["--sig"]), "text on the accent").toBeGreaterThanOrEqual(4.5);
  });

  it.each([...THEMES])("Money can be read with %s", (t) => {
    const c = tokens(
      css,
      (s) => s === "body:has(.mx)" || s === `[data-theme="${t}"] body:has(.mx)`,
    );
    // "inherit" is the app's own colour in that theme.
    const own = tokens(css, (s) => s === ":root" || s === `[data-theme="${t}"]`);
    for (const k in c) if (c[k] === "inherit") c[k] = own[k] ?? "";
    for (const bg of [c["--mx-surface"], c["--mx-tint"]])
      for (const k of [
        "--paper",
        "--muted",
        "--mx-g2",
        "--mx-neg",
        "--mx-warn",
        "--mx-pos",
        "--bad",
      ])
        expect(contrast(c[k], bg), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const k of ["--mx-g1", "--mx-g2"])
      expect(contrast(c["--mx-on"], c[k]), `text on ${k}`).toBeGreaterThanOrEqual(4.5);
  });
});

describe("The key under a report's chart", () => {
  it("only the colour dot is dot-sized, so a percentage beside it stays on one line", () => {
    const app = page("app.css").replace(/\s+/g, " ");
    expect(app).toMatch(/\.money-rp-legend li > span:first-child \{[^}]*width: 10px;/);
    expect(app).not.toMatch(/\.money-rp-legend span/);
  });
  it("the family summary's boxes never break an amount across two lines", () => {
    const app = page("app.css").replace(/\s+/g, " ");
    expect(app).toMatch(/\.money-summary-grid strong \{[^}]*white-space: nowrap;/);
    expect(app).toMatch(/\.money-summary-grid > div \{ min-width: max-content;/);
  });
});

describe("The bar of tabs", () => {
  const app = page("app.css").replace(/\s+/g, " ");
  const [phone, laptop] = [
    / #tabs \{ position: fixed;[^}]*\}/,
    / #tabs \{ inset: 0 auto 0 0;[^}]*\}/,
  ].map((r) => r.exec(app)?.[0] ?? "");
  it("floats on a phone with a border all round, clear of an iPhone's home line", () => {
    expect(phone).toMatch(
      /bottom: var\(--tabs-gap\);.*border: 1px solid [^;]+; border-radius: 999px;/,
    );
    expect(app).toContain("--tabs-gap: max(10px, calc(env(safe-area-inset-bottom) - 12px));");
  });
  it("on a laptop it stays down the left side, with no gap kept below the page", () => {
    expect(laptop).toMatch(/border-radius: 0;.*border: 0; border-right: 1px/);
    expect(app).toMatch(/--tabs: 0px; --dock: 0px;/);
  });
  it("what sits above it starts from the room it takes", () => {
    for (const what of ["\\.fab", "#toast", "\\.money-weekly-go", "\\.money-bulkbar"])
      expect(app, what).toMatch(new RegExp(` ${what} \\{[^}]*bottom: calc\\(var\\(--dock\\) \\+`));
    expect(app).not.toMatch(/var\(--tabs\) \+ env/);
  });
});
