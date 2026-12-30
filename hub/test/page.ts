// A page for the screens' own scripts: a small DOM (linkedom), and the toolbox (`K`) that money.js
// hands every Money screen. The server behind it is the real one, so a test here goes the whole
// way from a tap to the database.
import { parseHTML } from "linkedom";
import { moneyImport } from "../src/capture";
import { fmtMoney } from "../src/money/insights";
import type { Money } from "./two-adults";

type Any = any;
const g = globalThis as Any;

/** Starts a clean page. Call it before importing a script from ../public. */
export function openPage() {
  const w = parseHTML(
    '<!doctype html><html><body><main id="app"></main><div id="sheet"><div class="sheet-body"></div></div></body></html>',
  ) as Any;
  const kept = new Map<string, string>();
  const store = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k),
  };
  Object.assign(g, {
    document: w.document,
    Node: w.Node,
    MutationObserver: w.MutationObserver,
    Event: w.Event,
    localStorage: store,
    NodeFilter: {
      SHOW_ELEMENT: 1,
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
      FILTER_SKIP: 3,
    },
  });
  return { document: w.document as Any, store };
}

/** The app's element maker (`h` in public/app.js), with what this small DOM lacks filled in. */
export function h(tag: string, attrs?: Any, ...children: Any[]): Any {
  const [name, ...classes] = tag.split(".");
  const el = g.document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  // This DOM has no way down to an element, only the way up: listeners asking for it are kept
  // here, and fire() runs them first, as a browser does.
  const add = el.addEventListener.bind(el);
  el.addEventListener = (type: string, fn: Any, how?: Any) =>
    how === true ? (el.onTheWayDown ??= []).push([type, fn]) : add(type, fn, how);
  if (attrs && (typeof attrs !== "object" || attrs instanceof g.Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v as Any);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity))
    if (c !== null && c !== undefined && c !== false)
      el.append(c instanceof g.Node ? c : g.document.createTextNode(String(c)));
  if (el.localName === "input") {
    el.validity = { badInput: false };
    let typed: string | null = null;
    Object.defineProperty(el, "value", {
      get: () => typed ?? el.getAttribute("value") ?? "",
      set: (v: string) => void (typed = String(v)),
    });
  }
  if (el.localName === "select") {
    let picked: string | null = null;
    const options = () => [...el.querySelectorAll("option")] as Any[];
    const valueOf = (o: Any) => (o ? (o.getAttribute("value") ?? o.textContent) : "");
    Object.defineProperty(el, "value", {
      get: () =>
        picked ?? valueOf(options().find((o) => o.hasAttribute("selected")) ?? options()[0]),
      set: (v: string) =>
        void (picked = options().some((o) => valueOf(o) === String(v)) ? String(v) : ""),
    });
  }
  return el;
}

/** money.js's toolbox, talking to the hub as one adult. */
export async function toolbox(money: Money) {
  const said: string[] = [];
  const mapi = async (method: string, path: string, body?: unknown) => {
    const r = await money(method, path, body);
    if (r.status >= 400) throw new Error(r.body?.message || r.body?.error || String(r.status));
    return r.body;
  };
  let data = await mapi("GET", "overview");
  const K = {
    ui: { h, toast: (m: string) => void said.push(m) },
    mapi,
    data: () => data,
    base: () => data.settings.base_currency,
    today: () => new Date().toISOString().slice(0, 10),
    day: (d: string) => d,
    fmt: (minor: number, cur: string) => fmtMoney(minor, cur),
    put: (el: Any, ...nodes: Any[]) => el.append(...nodes.flat(Infinity).filter(Boolean)),
    act: async (fn: () => Promise<unknown>) => fn(),
    setView: (v: string) => void said.push(`screen: ${v}`),
    leave: (v: string) => void said.push(`screen: ${v}`),
    loadParser: async () => ({ moneyImport }),
    refreshData: async () => void (data = await mapi("GET", "overview")),
    accountOptions: (selected?: string) =>
      data.accounts.map((a: Any) =>
        h("option", { value: a.id, selected: a.id === selected }, a.name),
      ),
    catOptions: (kind: string, selected?: string | null) => [
      h("option", { value: "" }, "— none —"),
      data.categories
        .filter((c: Any) => c.kind === kind)
        .map((c: Any) => h("option", { value: c.id, selected: c.id === selected }, c.name)),
    ],
  };
  return { K, said };
}

/** Waits until something is true, for the screens' own waiting on the server. */
export async function until<T>(what: string, find: () => T): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) {
    const v = find();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`waited too long for ${what}`);
}

export const fire = (el: Any, type: string, more: object = {}) => {
  const e = new g.Event(type, { bubbles: true, cancelable: true });
  Object.assign(e, more);
  let stopped = false;
  const stop = e.stopPropagation.bind(e);
  e.stopPropagation = () => {
    stopped = true;
    stop();
  };
  const above: Any[] = [];
  for (let n = el; n; n = n.parentElement) above.unshift(n);
  // Our own pass doesn't set the event's target, so it's given here.
  Object.defineProperty(e, "target", { configurable: true, value: el });
  for (const n of above)
    for (const [t, fn] of n.onTheWayDown ?? []) if (t === type && !stopped) fn(e);
  if (stopped) return e;
  delete e.target;
  el.dispatchEvent(e);
  return e;
};
