// Money's figures stay hidden (****) until they're touched; touched again, they hide again.
// Entries keep their amounts. One place does it for every screen: whatever Money draws inside a
// root given to hideAmounts() is looked over before it is painted, so a new card is covered too.

export const STARS = "****";
/** Rows and boxes that keep their figures: entries, and anything being typed. */
const SHOWN = ".money-entry, input, select, textarea, script, style";
const NS = "http://www.w3.org/2000/svg";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const signs = new Set(["£", "$", "€", "₹"]);
let finder = null;

/** Every currency Money writes teaches this file its sign ("kr", "CHF", "US$"). */
export function learnSign(sign) {
  if (!sign || signs.has(sign)) return;
  signs.add(sign);
  finder = null;
}

function pattern() {
  if (finder) return finder;
  const sign = [...signs]
    .sort((a, b) => b.length - a.length)
    .map(esc)
    .join("|");
  const num = String.raw`\p{Nd}(?:[\p{Nd}.,'’\u00a0\u202f]*\p{Nd})?`;
  return (finder = new RegExp(
    [
      String.raw`[-−+]?(?:(?<!\p{L})[A-Z]{1,3})?(?:${sign})\s?[-−]?${num}`,
      String.raw`[-−+]?${num}\s?(?:${sign})(?!\p{L}|\s?\p{Nd})`,
      String.raw`[-−+]?${num}\s?%`,
    ].join("|"),
    "gu",
  ));
}

/** "Spent £4 of £10" → ["Spent ", {n:"£4"}, " of ", {n:"£10"}]; null when there's no figure. */
export function splitAmounts(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(pattern())) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push({ n: m[0] });
    at = m.index + m[0].length;
  }
  if (!out.length) return null;
  if (at < text.length) out.push(text.slice(at));
  return out;
}
export const starred = (text) =>
  (splitAmounts(text) ?? [text]).map((x) => (x.n ? STARS : x)).join("");

/** What each hidden figure really says. Kept here, never in the page. */
const real = new WeakMap();
/** Places whose figure is showing: one redrawn as you type stays showing. */
const open = new WeakSet();
/** Every root still on screen, and those whose figures were all shown with one touch. */
const roots = new Set();
const allOpen = new WeakSet();
const inOpenRoot = (node) => [...roots].some((r) => allOpen.has(r) && r.contains(node));

/** This phone's choice (Money → Settings): one touch shows that figure, or the whole screen's. */
const ALL_KEY = "openbaya.money.show-all";
export const showsAll = () => localStorage.getItem(ALL_KEY) === "1";
export function setShowsAll(on) {
  if (on) localStorage.setItem(ALL_KEY, "1");
  else localStorage.removeItem(ALL_KEY);
}

function show(el, on) {
  const was = real.get(el);
  if (!was) return;
  el.replaceChildren(...(on ? was.map((n) => n.cloneNode(true)) : [STARS]));
  el.classList.toggle("on", on);
  el.setAttribute("aria-pressed", String(on));
  if (on) el.removeAttribute("aria-label");
  else el.setAttribute("aria-label", "Hidden amount. Show it");
}

function make(nodes, inSvg, focusable, on) {
  const el = inSvg ? document.createElementNS(NS, "tspan") : document.createElement("span");
  el.setAttribute("class", "money-num");
  el.setAttribute("role", "button");
  if (focusable) el.setAttribute("tabindex", "0");
  real.set(el, nodes);
  show(el, on);
  return el;
}

function hideText(node) {
  const parent = node.parentElement;
  if (!parent || parent.closest(".money-num") || parent.closest(SHOWN)) return;
  const parts = splitAmounts(node.data);
  if (!parts) return;
  // A chart's tooltip can't be touched: it only ever says ****.
  if (parent.localName === "title") {
    node.data = starred(node.data);
    return;
  }
  const inSvg = parent.namespaceURI === NS;
  const focusable = !parent.closest("button, summary, label");
  const on = open.has(parent) || inOpenRoot(parent);
  node.replaceWith(
    ...parts.map((x) => (x.n ? make([document.createTextNode(x.n)], inSvg, focusable, on) : x)),
  );
}

function hideIn(top) {
  if (top.nodeType === Node.TEXT_NODE) return hideText(top);
  if (top.nodeType !== Node.ELEMENT_NODE || top.closest(".money-num") || top.closest(SHOWN)) return;
  // One figure drawn in two sizes ("£1,234" and a small ".56") hides as one.
  const whole = [...top.querySelectorAll("[data-figure]")];
  if (top.matches("[data-figure]")) whole.push(top);
  for (const el of whole) {
    if (el.querySelector(":scope > .money-num")) continue;
    el.replaceChildren(make([...el.childNodes], false, true, open.has(el) || inOpenRoot(el)));
  }
  const walk = document.createTreeWalker(top, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.nodeType === Node.ELEMENT_NODE && n.matches(`.money-num, ${SHOWN}`)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  const texts = [];
  for (let n = top; n; n = walk.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) texts.push(n);
    else
      for (const a of ["aria-label", "aria-valuetext", "title"]) {
        const v = n.getAttribute(a);
        if (v && splitAmounts(v)) n.setAttribute(a, starred(v));
      }
  }
  texts.forEach(hideText);
}

function set(el, on) {
  if (on) open.add(el.parentElement);
  else open.delete(el.parentElement);
  show(el, on);
}

function toggle(el) {
  const on = !el.classList.contains("on");
  if (!showsAll()) return set(el, on);
  // A pop-up and the screen under it are two screens: only the touched one changes.
  const sheet = el.closest("#sheet");
  for (const r of roots) {
    if (!r.isConnected || r.closest("#sheet") !== sheet) continue;
    if (on) allOpen.add(r);
    else allOpen.delete(r);
    r.querySelectorAll(".money-num").forEach((x) => set(x, on));
  }
}

/** Hides every figure in root, now and whatever is drawn into it later. */
export function hideAmounts(root) {
  const hit = (e) => e.target.closest?.(".money-num");
  // Caught on the way down, so the row or card around a figure doesn't open as well.
  root.addEventListener(
    "click",
    (e) => {
      const el = hit(e);
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      toggle(el);
    },
    true,
  );
  root.addEventListener(
    "keydown",
    (e) => {
      const el = hit(e);
      if (!el || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      e.stopPropagation();
      toggle(el);
    },
    true,
  );
  hideIn(root);
  // Runs before the browser paints, so a figure is never seen on its way in.
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "characterData") hideText(m.target);
      else for (const n of m.addedNodes) if (n.isConnected || root.contains(n)) hideIn(n);
    }
  }).observe(root, { childList: true, subtree: true, characterData: true });
  roots.add(root);
  // Later, not now: another root may have been made a moment ago and not be on the page yet.
  setTimeout(() => {
    for (const r of roots) if (!r.isConnected) roots.delete(r);
  }, 5000);
  return root;
}

// A page you choose to print or save as PDF has its figures.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  let shown = [];
  window.addEventListener("beforeprint", () => {
    shown = [...roots].flatMap((r) => [...r.querySelectorAll(".money-num:not(.on)")]);
    shown.forEach((el) => show(el, true));
  });
  window.addEventListener("afterprint", () => {
    shown.forEach((el) => show(el, false));
    shown = [];
  });
}
