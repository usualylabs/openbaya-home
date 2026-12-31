// OpenBaya phone app. Plain ES module, no build step. Talks to /api/v0 on the same origin.
// All text from the API is inserted with textContent (calendar feeds are untrusted).

const TOKEN_KEY = "openbaya.token";
const app = document.getElementById("app");

// Theme picker at the top: saved on this device.
const themeSelect = document.getElementById("theme");
if (themeSelect) {
  themeSelect.value = document.documentElement.dataset.theme;
  if (!themeSelect.value) themeSelect.value = document.documentElement.dataset.theme = "forest";
  // The browser's own bar takes the theme's colour, from the first screen on.
  const paintBar = () => {
    const css = getComputedStyle(document.documentElement);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        "content",
        (css.getPropertyValue("--bar") || css.getPropertyValue("--bg2")).trim(),
      );
  };
  if (document.readyState === "complete") paintBar();
  else window.addEventListener("load", paintBar);
  document.getElementById("refresh")?.addEventListener("click", hardRefresh);
  themeSelect.addEventListener("change", () => {
    document.documentElement.dataset.theme = themeSelect.value;
    localStorage.setItem("openbaya.theme", themeSelect.value);
    // Money draws its own copies of this picker.
    for (const s of document.querySelectorAll(".theme-pick select")) s.value = themeSelect.value;
    paintBar();
  });
}
/** The theme picker again, for Money's own header and menu: the same list, the same choice. */
function themePick(label) {
  const again = themeSelect.cloneNode(true);
  again.removeAttribute("id");
  again.value = themeSelect.value;
  again.setAttribute("aria-label", "Theme");
  again.addEventListener("change", () => {
    themeSelect.value = again.value;
    themeSelect.dispatchEvent(new Event("change"));
  });
  return h("label.theme-pick", h("span", { "aria-hidden": "true" }, "🎨"), label, again);
}
const tabs = document.getElementById("tabs");
const sheet = document.getElementById("sheet");
const sheetBody = sheet.querySelector(".sheet-body");
const toastEl = document.getElementById("toast");

const state = { tab: "today", household: null, me: null, refreshTimer: 0 };

// ---------- DOM helper ----------

/** h("div.item", {onclick}, child, "text") */
/** A form being saved ignores more taps on Save, so a double tap never adds a thing twice. */
function once(form, save) {
  let busy = false;
  return async (ev) => {
    ev.preventDefault();
    if (busy) return;
    busy = true;
    form.setAttribute("aria-busy", "true");
    try {
      await save(ev);
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
    }
  };
}

function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "onsubmit") el.addEventListener("submit", once(el, v));
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Attributes that make a row act as a button for mouse, keyboard and screen readers. */
function tappable(fn, label) {
  return {
    role: "button",
    tabindex: 0,
    "aria-label": label,
    style: { cursor: "pointer" },
    onclick: fn,
    onkeydown: (ev) => {
      if (ev.target !== ev.currentTarget) return; // a tick box or button inside the row
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        fn(ev);
      }
    },
  };
}

/** What a control is called, to find the same one again once a screen has been drawn afresh. */
const nameOf = (el) => `${el.tagName} ${el.getAttribute("aria-label") || el.textContent.trim()}`;
const PRESSABLE = 'button, a[href], summary, [role="button"]';

function render(...nodes) {
  const on = document.activeElement;
  const was = app.contains(on) && on.matches(PRESSABLE) ? nameOf(on) : null;
  app.replaceChildren(
    ...nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false),
  );
  // Keyboard and screen reader users stay on the button they pressed, not back at the top.
  if (was)
    (
      [...app.querySelectorAll(PRESSABLE)].find((x) => x.offsetParent && nameOf(x) === was) || app
    ).focus({ preventScroll: true });
}

/**
 * Names things for screen readers wherever they're drawn: a label belongs to the field after it
 * (or names the group of buttons after it), a list of rows that act as buttons is a group, and a
 * sheet is called what its heading says.
 */
let labelled = 0;
function nameParts(root) {
  for (const l of root.querySelectorAll("label:not([for]):not([data-named])")) {
    if (l.querySelector("input, select, textarea")) continue;
    const next = l.nextElementSibling;
    if (!next) continue;
    l.dataset.named = "";
    const field = "input:not([type=hidden]), select, textarea";
    const all = next.matches(field) ? [next] : [...next.querySelectorAll(field)];
    if (all.length === 1 && !next.querySelector("button, label")) {
      all[0].id ||= `f${++labelled}`;
      l.htmlFor = all[0].id;
    } else if (!next.matches(field) && !next.hasAttribute("role")) {
      l.id ||= `f${++labelled}`;
      next.setAttribute("role", "group");
      next.setAttribute("aria-labelledby", l.id);
    }
  }
  for (const row of root.querySelectorAll('ul > li[role="button"]')) {
    row.parentElement.setAttribute("role", "group");
    for (const li of row.parentElement.querySelectorAll(":scope > li:not([role])"))
      li.setAttribute("role", "none");
  }
  if (!sheet.hidden)
    sheetBody.setAttribute(
      "aria-label",
      sheetBody.querySelector("h1, h2, h3")?.textContent.trim() || "Details",
    );
}
for (const root of [app, sheetBody])
  new MutationObserver(() => nameParts(root)).observe(root, { childList: true, subtree: true });

/** A short message at the bottom; with `undo`, a button that takes the thing back. */
function toast(message, undo) {
  toastEl.hidden = false; // shown first: some screen readers only read what changes after that
  toastEl.textContent = message;
  if (undo)
    toastEl.append(
      " ",
      h(
        "button.link",
        {
          type: "button",
          onclick: async () => {
            toastEl.hidden = true;
            await undo();
          },
        },
        "Undo",
      ),
    );
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (toastEl.hidden = true), undo ? 6000 : 3000);
}

// ---------- API ----------

const token = () => localStorage.getItem(TOKEN_KEY);

async function api(method, path, body) {
  const headers = {};
  if (token()) headers.authorization = `Bearer ${token()}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`/api/v0/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    // Offline: say so, not "Failed to fetch".
    throw Object.assign(new Error("Couldn't reach the hub. Check your connection."), {
      hub: true,
    });
  });
  if (res.status === 401 && token()) {
    localStorage.removeItem(TOKEN_KEY);
    location.reload();
    throw new Error("Signed out");
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok)
    throw Object.assign(new Error(friendlyError(data)), { code: data?.error, hub: true });
  if (method === "POST" && ["events", "meal-plans", "school-menus"].includes(path))
    keepPendingPlan();
  return data;
}

/**
 * "Keep the original in Plans" (M10): the file read on the Photo or PDF screen goes to the
 * Library once what it became is saved; going Back or Cancel drops it, and so does time.
 */
var pendingPlan = null;
function keepPendingPlan() {
  const p = pendingPlan;
  pendingPlan = null;
  if (!p || Date.now() - p.at > 30 * 60_000) return;
  libSaveFile(
    { plan: true, title: p.title, note: `Kept from Photo or PDF on ${localDate()}` },
    p.file,
  )
    .then(() => toast("The original is kept in Library → Plans"))
    .catch((e) => toast(`Couldn't keep the original: ${e.message}`));
}

function friendlyError(data) {
  // Nothing readable came back: the hub was reached but broke off, so it isn't the connection.
  if (!data) return "The hub couldn't finish that. Try again in a moment.";
  const messages = {
    internal_error: "Something went wrong on the hub. Try again in a moment.",
    bad_code: "That code is wrong or has expired. Ask for a new one.",
    bad_setup_key: "That setup key doesn't match the one set on the hub.",
    already_set_up: "This hub is already set up. Join with a code instead.",
    setup_disabled: "Setup is switched off on the hub (SETUP_KEY isn't set).",
    config_key_missing: "Calendars need the CONFIG_KEY secret set on the hub.",
    adults_only: "Only an adult's phone can change the Library.",
    file_too_large: "Files can be up to 10 MB.",
    library_full: "The Library is full (150 MB). Remove something first.",
    playlist_blocked: data.message,
    youtube_not_embeddable: "YouTube doesn't allow this video to be shown outside YouTube.",
    youtube_not_found: "That YouTube video wasn't found.",
    bad_youtube: "That isn't a YouTube video link.",
    not_showing: "Nothing is on the TV now.",
  };
  return messages[data.error] || data.message || data.error || "Something went wrong.";
}

// ---------- Time (household timezone) ----------

const tz = () => state.household?.timezone || "Europe/London";

function localDate(instant = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz(),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(typeof instant === "string" ? new Date(instant) : instant);
}

function addDays(date, n) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** HH:MM (24-hour), for time inputs, which always take that form. */
function clock24(instant) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz(),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(instant));
}

/** A time of day, as 2:30 pm or 14:30 depending on the household's setting (12-hour by default). */
function clock(instant) {
  const twelve = state.household?.clock !== "24h";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz(),
    hour: "numeric",
    minute: "2-digit",
    hourCycle: twelve ? "h12" : "h23",
  })
    .format(new Date(instant))
    .replace(/\s?([ap])\.?m\.?$/i, (_, x) => ` ${x.toLowerCase()}m`);
}

/** An event's title, with the age for a birthday when we know the birth year. */
function named(e) {
  return e.turns != null ? `${e.title} (turns ${e.turns})` : e.title;
}

function dayLabel(date, style = "long") {
  const today = localDate();
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: style,
    day: "numeric",
    month: style === "long" ? "long" : "short",
    timeZone: "UTC",
  }).format(new Date(date + "T00:00:00Z"));
}

function offsetMinutes(ms, zone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** "2026-12-05" + "08:15" in the household zone -> ISO UTC instant. */
function zonedInstant(date, time) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let result = guess - offsetMinutes(guess, tz()) * 60000;
  const second = guess - offsetMinutes(result, tz()) * 60000;
  if (second !== result) result = second;
  return new Date(result).toISOString();
}

// ---------- Shared bits ----------

const peopleById = () => new Map((state.household?.people || []).map((p) => [p.id, p]));

/** Who an event is for, by name: "Alex", "Alex & Sam", "Alex, Sam & Jo". */
function forNames(e) {
  const people = peopleById();
  const names = (e.for_ids?.length ? e.for_ids : e.owner ? [e.owner.id] : [])
    .map((id) => people.get(id)?.display_name)
    .filter(Boolean);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} & ${names.at(-1)}` : names[0];
}

/** The people an event is for, as ids. */
const forIds = (e) => (e.for_ids?.length ? e.for_ids : e.owner ? [e.owner.id] : []);

/** A coloured dot for each person an event is for. */
function whoDots(e) {
  const people = peopleById();
  const dots = forIds(e)
    .map((id) => people.get(id))
    .filter(Boolean)
    .map((p) => h("span.dot", { style: { background: p.colour }, title: p.display_name }));
  return dots.length ? h("span.dots", { "aria-hidden": "true" }, dots) : null;
}

const eventKey = (e) => `${e.id}@${e.starts_at}`;
const endOf = (e) => (e.ends_at ? Date.parse(e.ends_at) : Date.parse(e.starts_at) + 3600e3);

/**
 * Today's timed events: "past" once over, "now" while on, "next" for the first still to start
 * (several when they start together). All-day events have none.
 */
function eventStatuses(events, now = Date.now()) {
  const out = new Map();
  const timed = events.filter((e) => !e.all_day);
  for (const e of timed) {
    if (endOf(e) <= now) out.set(eventKey(e), "past");
    else if (Date.parse(e.starts_at) <= now) out.set(eventKey(e), "now");
  }
  const later = timed.filter((e) => Date.parse(e.starts_at) > now);
  const first = Math.min(...later.map((e) => Date.parse(e.starts_at)));
  for (const e of later) if (Date.parse(e.starts_at) === first) out.set(eventKey(e), "next");
  return out;
}
const STATUS_LABEL = { past: "Done", now: "Now", next: "Next" };

function eventItem(e, status = null) {
  const colour = e.owner?.colour || "var(--muted)";
  const time = e.all_day ? "All day" : clock(e.starts_at);
  const meta = [forNames(e), e.location, e.source !== "native" ? sourceLabel(e.source) : null]
    .filter(Boolean)
    .join(" · ");
  return h(
    `li.item${status ? `.is-${status}` : ""}`,
    e.editable || amAdult()
      ? tappable(
          () => openEvent(e),
          `${status ? `${STATUS_LABEL[status]}: ` : ""}${time}, ${named(e)}${meta ? `, ${meta}` : ""}${e.payment ? `, payment, ${e.payment.paid_at ? "paid" : "to pay"}` : ""}. ${e.editable ? "Edit" : "Open"}`,
        )
      : null,
    h("span.bar", { style: { background: colour } }),
    h("span.time", time, status ? h("span.status", STATUS_LABEL[status]) : null),
    h(
      "div.main",
      h("div.title", e.meta?.critical ? "‼️ " : "", named(e), payTag(e)),
      meta ? h("div.meta", meta) : null,
    ),
    whoDots(e),
  );
}

const amAdult = () => peopleById().get(state.me?.person_id)?.role !== "child";

/** Your own events open to edit; a linked calendar's only for marking as a payment. */
function openEvent(e) {
  if (e.editable) openEventSheet(e);
  else if (amAdult()) openLinkedSheet(e);
}

const payTag = (e) =>
  e.payment
    ? h(
        e.payment.paid_at ? "span.pay-tag.paid" : "span.pay-tag",
        e.payment.paid_at ? "Paid" : "To pay",
      )
    : null;

function sourceLabel(kind) {
  return { google: "Google", caldav: "iCloud", ics: "Feed" }[kind] || kind;
}

function choreItem(c) {
  const due =
    c.due_on && c.due_on < localDate() ? `Overdue · ${dayLabel(c.due_on, "short")}` : null;
  const repeat = c.recurrence ? repeatLabel(c.recurrence) : null;
  const meta = [c.assignee?.display_name, due, repeat].filter(Boolean).join(" · ");
  const tick = h(
    "button.tick",
    {
      "aria-label": `Done: ${c.title}`,
      onclick: async (ev) => {
        ev.stopPropagation();
        tick.disabled = true;
        try {
          // In a shop's view, an item for any shop counts as bought there (#73).
          const at =
            c.list === "shopping" && currentList() === "shopping" && localStorage.getItem(SHOP_KEY);
          // The date it was ticked for: a second phone ticking the same one changes nothing.
          const q = new URLSearchParams();
          if (at) q.set("shop", at);
          if (c.recurrence && c.due_on) q.set("due", c.due_on);
          await api("POST", `chores/${c.id}/complete${String(q) && `?${q}`}`);
          toast(c.recurrence ? "Done. See you next time." : "Done!", async () => {
            const back = c.recurrence && c.due_on ? `?due=${c.due_on}` : "";
            await api("POST", `chores/${c.id}/reopen${back}`);
            refresh();
          });
          refresh();
        } catch (err) {
          tick.disabled = false;
          toast(err.message);
        }
      },
    },
    "✓",
  );
  return h(
    "li.item",
    tick,
    h(
      "div.main",
      h("div.title", c.critical ? "‼️ " : "", c.title),
      meta ? h("div.meta", meta) : null,
    ),
    h("span.dot", { style: { background: c.assignee?.colour || "transparent" } }),
  );
}

function repeatLabel(rrule) {
  const days = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };
  const freq = /FREQ=(\w+)/.exec(rrule)?.[1];
  const interval = Number(/INTERVAL=(\d+)/.exec(rrule)?.[1] || 1);
  const byday = /BYDAY=([\w,]+)/
    .exec(rrule)?.[1]
    ?.split(",")
    .map((d) => days[d.slice(-2)] || d)
    .join(", ");
  if (freq === "DAILY") return interval === 1 ? "Every day" : `Every ${interval} days`;
  if (freq === "WEEKLY") return `${interval === 2 ? "Every other" : "Every"} ${byday || "week"}`;
  if (freq === "MONTHLY") return "Every month";
  if (freq === "YEARLY") return "Every year";
  return "Repeats";
}

/** Gets the newest app straight away: no need to close and reopen it. */
async function hardRefresh() {
  toast("Refreshing…");
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
    // The photo and PDF readers stay: they're big, and they don't change between versions.
    if (window.caches)
      for (const k of await caches.keys())
        if (!k.startsWith("openbaya-readers")) await caches.delete(k);
  } catch {
    // Reload anyway.
  }
  location.reload();
}

// ---------- Screens: first run ----------

async function boot() {
  // The LG TV gets the 10-foot TV mode (M7); ?phone keeps the phone layout.
  if (platform() === "webos" && !location.search.includes("phone")) return location.replace("/tv");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (!token()) return showWelcome();
  try {
    await loadHousehold();
  } catch (err) {
    return render(
      h("h1", "OpenBaya"),
      h("p.error", err.message),
      h("button.primary", { onclick: () => location.reload() }, "Try again"),
    );
  }
  if (!state.me.person_id) return showWhoAreYou();
  showApp();
  const q = new URLSearchParams(location.search);
  if (q.has("shared")) takeShared();
  else if (q.has("capture")) {
    history.replaceState(null, "", "/");
    openCaptureSheet();
  } else if (q.has("money"))
    openMoneyFrom({ [q.get("money") === "scan" ? "scan" : "type"]: q.get("money") || "expense" });
  else checkInbox();
}

async function loadHousehold() {
  const data = await api("GET", "household");
  state.household = data;
  state.me = data.me;
}

async function showWelcome() {
  tabs.hidden = true;
  let status = { set_up: true, setup_enabled: false };
  try {
    status = await api("GET", "status");
  } catch (e) {
    // Just installed from the package: /start gets it ready, then comes back here.
    if (e.code === "getting_ready" || e.code === "not_ready") return location.replace("/start");
    // offline: show join screen
  }
  const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  const installHint = standalone
    ? null
    : h(
        "p.card",
        "Tip: add OpenBaya to your Home Screen first, so reminders can reach you. iPhone: Share, then Add to Home Screen. Android: menu, then Install app.",
      );
  render(
    h("div.welcome-mark", { "aria-hidden": "true" }),
    h("h1", "OpenBaya"),
    h("p.sub", "Your family's day, on the devices you already own."),
    installHint,
    status.set_up
      ? joinForm()
      : status.setup_enabled
        ? setupForm()
        : h(
            "p",
            "This hub isn't set up yet, and setup is switched off. Set the SETUP_KEY secret on the hub, then reload.",
          ),
  );
}

function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Web0S|webOS/.test(ua)) return "webos";
  return "other";
}

function defaultDeviceName() {
  return { ios: "iPhone", android: "Android phone", webos: "LG TV", other: "Browser" }[platform()];
}

function joinForm() {
  const code = h("input", {
    inputmode: "numeric",
    autocomplete: "one-time-code",
    maxlength: 6,
    pattern: "[0-9]{6}",
    placeholder: "123456",
    required: true,
    id: "code",
  });
  // A scanned QR code opens #join=123456 and fills the code in.
  const fromLink = /^#join=(\d{6})$/.exec(location.hash);
  if (fromLink) {
    code.value = fromLink[1];
    history.replaceState(null, "", location.pathname);
  }
  const name = h("input", {
    value: defaultDeviceName(),
    maxlength: 60,
    required: true,
    id: "dname",
  });
  const err = h("p.error");
  const form = h(
    "form",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        err.textContent = "";
        try {
          const res = await api("POST", "pair", {
            code: code.value.trim(),
            device: { kind: "phone", platform: platform(), name: name.value },
          });
          localStorage.setItem(TOKEN_KEY, res.token);
          boot();
        } catch (e) {
          err.textContent = e.message;
        }
      },
    },
    h("h2", "Join your family"),
    h(
      "p",
      "On a phone that's already set up, open Family and tap Add a device. Enter the 6-digit code here.",
    ),
    h("label", { for: "code" }, "Code"),
    code,
    h("label", { for: "dname" }, "Name this device"),
    name,
    err,
    h("button.primary", { type: "submit" }, "Join"),
    h(
      "button.link",
      { type: "button", onclick: () => form.replaceWith(recoverForm()) },
      "Lost the primary phone?",
    ),
  );
  return form;
}

/** The primary phone was lost: the setup key makes this phone the primary one. */
function recoverForm() {
  const key = h("input", { type: "password", autocomplete: "off", required: true, id: "rkey" });
  const name = h("input", {
    value: defaultDeviceName(),
    maxlength: 60,
    required: true,
    id: "rname",
  });
  const err = h("p.error");
  const form = h(
    "form",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        err.textContent = "";
        try {
          const res = await api("POST", "recover", {
            setup_key: key.value,
            device: { kind: "phone", platform: platform(), name: name.value },
          });
          localStorage.setItem(TOKEN_KEY, res.token);
          boot();
        } catch (e) {
          err.textContent = e.message;
        }
      },
    },
    h("h2", "Lost the primary phone?"),
    h(
      "p",
      "Enter the setup key you used when you first set up the family. This phone becomes the primary phone and the lost one is removed. Everything else stays.",
    ),
    h("label", { for: "rkey" }, "Setup key"),
    key,
    h("label", { for: "rname" }, "Name this phone"),
    name,
    err,
    h("button.primary", { type: "submit" }, "Make this the primary phone"),
    h("button.link", { type: "button", onclick: () => form.replaceWith(joinForm()) }, "Back"),
  );
  return form;
}

function setupForm() {
  const key = h("input", { type: "password", autocomplete: "off", required: true, id: "skey" });
  const home = h("input", { value: "Home", maxlength: 60, required: true, id: "hname" });
  const peopleBox = h("div");
  const addRow = (name = "", child = false) => {
    const input = h("input", { value: name, placeholder: "Name", maxlength: 40 });
    const kid = h("input", { type: "checkbox", checked: child });
    const row = h(
      "div.row",
      { style: { margin: "6px 0" } },
      input,
      h("label.check", { style: { flex: "0 0 auto", margin: 0 } }, kid, "Child"),
    );
    row.read = () => ({ display_name: input.value.trim(), role: kid.checked ? "child" : "adult" });
    peopleBox.append(row);
    return input;
  };
  addRow();
  addRow();
  const err = h("p.error");
  return h(
    "form",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        err.textContent = "";
        const people = [...peopleBox.children].map((r) => r.read()).filter((p) => p.display_name);
        if (!people.length) return (err.textContent = "Add at least one person.");
        try {
          const res = await api("POST", "setup", {
            setup_key: key.value,
            name: home.value,
            people,
            me: 0,
            device: { kind: "phone", platform: platform(), name: defaultDeviceName() },
          });
          localStorage.setItem(TOKEN_KEY, res.token);
          toast(`Welcome to ${res.household.name}!`);
          boot();
        } catch (e) {
          err.textContent = e.message;
        }
      },
    },
    h("h2", "Set up your family"),
    h(
      "p",
      "This is the first device, so it creates your household. You'll need your setup key: the setup password you saved when you installed OpenBaya. (Installed from a computer? It's in openbaya-keys.txt there.)",
    ),
    h("label", { for: "skey" }, "Setup key"),
    key,
    h("label", { for: "hname" }, "Household name"),
    home,
    h("label", "Who's in the family? You first."),
    peopleBox,
    h("button.link", { type: "button", onclick: () => addRow().focus() }, "+ Add another person"),
    err,
    h("button.primary", { type: "submit" }, "Create household"),
  );
}

function showWhoAreYou() {
  tabs.hidden = true;
  render(
    h("h1", "Whose phone is this?"),
    h("p.sub", "Reminders for that person will come here."),
    h(
      "ul.list",
      state.household.people.map((p) =>
        h(
          "li.item",
          tappable(
            async () => {
              await api("PATCH", `devices/${state.me.device_id}`, { person_id: p.id });
              await loadHousehold();
              showApp();
            },
            `${p.display_name}, ${p.role === "child" ? "child" : "adult"}`,
          ),
          h("span.dot", { style: { background: p.colour } }),
          h(
            "div.main",
            h("div.title", p.display_name),
            h("div.meta", p.role === "child" ? "Child" : "Adult"),
          ),
        ),
      ),
    ),
    h("button.link", { onclick: () => showApp() }, "Skip: this is a shared device"),
  );
}

// ---------- Main app ----------

/** The tab in the address ("#week"), if this phone may open it. */
function tabFromHash() {
  const name = location.hash.slice(1).replace(/^lists$/, "chores");
  const button = [...tabs.querySelectorAll("[data-tab]")].find((b) => b.dataset.tab === name);
  return button && !button.hidden ? name : null;
}

function showApp() {
  tabs.hidden = false;
  // Money is only for the adults' own phones: children never see the tab (the hub refuses too).
  const adult = peopleById().get(state.me?.person_id)?.role === "adult";
  tabs.querySelector('[data-tab="money"]').hidden = !adult;
  state.tab = tabFromHash() || state.tab;
  refresh();
  openPayFromHash();
  clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(
    () => document.visibilityState === "visible" && !sheetOpen() && quietRefresh(),
    60_000,
  );
}

tabs.addEventListener("click", async (ev) => {
  const button = ev.target.closest("button[data-tab]");
  if (!button) return;
  state.tab = button.dataset.tab;
  // A tab always opens at its start: the Library's cards, not the card you were last in.
  if (state.tab === "library") sessionStorage.removeItem(LIB_CARD_KEY);
  history.replaceState(null, "", `#${state.tab}`);
  window.scrollTo(0, 0);
  await refresh();
  window.scrollTo(0, 0); // again once it's drawn, in case the old page was longer
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && token() && !tabs.hidden && !sheetOpen()) {
    quietRefresh();
    checkInbox();
  }
});

/**
 * What was changed on a form, and only that: someone else may have changed the rest while it was
 * open, and saving it all would quietly put theirs back. A day and its times go together.
 */
function changedOnly(was, now) {
  const same = (k) => JSON.stringify(was[k] ?? null) === JSON.stringify(now[k] ?? null);
  const when = ["all_day", "starts_at", "ends_at"];
  const moved = when.some((k) => !same(k));
  return Object.fromEntries(
    Object.entries(now).filter(([k]) => (when.includes(k) ? moved : !same(k))),
  );
}

/** A refresh you didn't ask for (every minute, back to the app): stay where you were on the page. */
async function quietRefresh() {
  // Money looks for changes by itself (money.js) and redraws only when there are some.
  // Family is settings and tests: it's redrawn when opened, not while it's being used.
  if (state.tab === "money" || state.tab === "family") return;
  // Never redraw under someone's fingers: a half-typed item or an open picker would go.
  const at = document.activeElement;
  if (app.contains(at) && at.matches("input:not([type=checkbox]), textarea, select")) return;
  if ([...app.querySelectorAll(".quick-add input:not([type=checkbox])")].some((i) => i.value))
    return;
  const y = window.scrollY;
  await refresh();
  if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
}

// Something asked of the hub outside a form's own Save failed: say so, never just do nothing.
window.addEventListener("unhandledrejection", (e) => {
  if (e.reason?.hub && !tabs.hidden) toast(e.reason.message);
});

let refreshes = 0;
let drawn = null; // the tab on the screen now
async function refresh() {
  const mine = ++refreshes;
  const tab = state.tab;
  for (const b of tabs.querySelectorAll("button")) {
    b.toggleAttribute("aria-current", b.dataset.tab === state.tab);
    if (b.dataset.tab === state.tab) b.setAttribute("aria-current", "page");
  }
  const screen = {
    today: renderToday,
    week: renderWeek,
    chores: renderChores,
    library: renderLibrary,
    money: renderMoneyTab,
    family: renderFamily,
  }[tab];
  // On a slow connection the last page stays until the new one is ready: show it's coming.
  const slow =
    drawn && drawn !== tab
      ? setTimeout(() => {
          if (mine === refreshes) document.body.classList.add("waiting");
        }, 350)
      : 0;
  try {
    await screen();
    drawn = tab;
    // Another tab was opened while this one was still loading, and this drew over it.
    if (mine !== refreshes && state.tab !== tab && !sheetOpen()) await refresh();
  } catch (err) {
    if (state.tab === tab && err.message !== "Signed out")
      render(
        // Week, Times and Month stay in reach: one that won't load mustn't hide the others.
        tab === "week" ? h("div.month-head", h("h1", "Calendar"), weekToggle()) : null,
        h("p.error", err.message),
        h("button.primary", { onclick: refresh }, "Try again"),
      );
  } finally {
    clearTimeout(slow);
    if (mine === refreshes) document.body.classList.remove("waiting");
  }
}

/** The Money tab's code loads only when an adult opens it. */
/** A Home Screen shortcut or a shared receipt: opens Money's quick add (after unlocking). */
async function openMoneyFrom(preset) {
  history.replaceState(null, "", "/#money");
  if (peopleById().get(state.me?.person_id)?.role !== "adult")
    return toast("Money is only on the adults' own phones.");
  state.tab = "money";
  await refresh();
  const { quickAddFrom } = await import("/money.js");
  quickAddFrom(preset);
}

async function renderMoneyTab() {
  const { renderMoney } = await import("/money.js");
  await renderMoney({
    h,
    render,
    toast,
    openSheet,
    closeSheet,
    token,
    tappable,
    touched,
    themePick,
    hardRefresh,
  });
}

/**
 * The + button opens a menu of every way to add something: this page's own action first,
 * then an event, a photo or PDF, a pasted message, speaking it, or a to-do.
 */
function fab(onclick, label) {
  const actions = [
    [label.replace(/^Add an? /, "").replace(/^./, (x) => x.toUpperCase()), "➕", onclick],
    ...(label === "Add an event" ? [] : [["Event", "📅", () => openEventSheet()]]),
    ["Photo or PDF", "📷", () => openCaptureSheet({}, { mode: "file" })],
    ["Paste a message", "📋", () => openCaptureSheet({}, { mode: "paste" })],
    ["Speak it", "🎤", () => openCaptureSheet({}, { mode: "speak" })],
    ...(label === "Add a chore" ? [] : [["To-do", "✓", () => openChoreSheet()]]),
  ].sort((a, b) => a[0].length - b[0].length); // shortest at the top, longest by the +
  const wrap = h("div.speed-dial");
  const toggle = (open) => {
    wrap.classList.toggle("open", open);
    main.setAttribute("aria-expanded", String(open));
    main.textContent = open ? "×" : "+";
  };
  const main = h(
    "button.fab",
    {
      type: "button",
      "aria-label": "Add",
      "aria-expanded": "false",
      onclick: () => toggle(!wrap.classList.contains("open")),
    },
    "+",
  );
  wrap.append(
    h("div.dial-scrim", { onclick: () => toggle(false) }),
    h(
      "div.dial-menu",
      { role: "menu" },
      actions.map(([text, icon, act]) =>
        h(
          "button.dial-item",
          {
            type: "button",
            role: "menuitem",
            onclick: () => {
              toggle(false);
              act();
            },
          },
          h("span.dial-label", text),
          h("span.dial-icon", { "aria-hidden": "true" }, icon),
        ),
      ),
    ),
    main,
  );
  return wrap;
}

/**
 * "Spent this month" on Today: only an adult's own phone, and only while Money is unlocked on
 * it (a locked phone, or anyone else's screen, shows nothing). Tapping opens Money.
 */
async function spentLine(box) {
  const session = sessionStorage.getItem("openbaya.money.session");
  if (!session) return;
  try {
    const res = await fetch("/api/v0/money/pulse", {
      headers: { authorization: `Bearer ${token()}`, "x-money-session": session },
    });
    if (!res.ok) return;
    const p = await res.json();
    const f = (m) =>
      new Intl.NumberFormat(undefined, { style: "currency", currency: p.currency }).format(m / 100);
    box.replaceChildren(
      h(
        "button.card.today-money",
        {
          type: "button",
          onclick: () => tabs.querySelector('[data-tab="money"]')?.click(),
        },
        h("span.muted", "Spent this month "),
        h("b", f(p.spent_minor)),
        p.plan
          ? h(
              "span.muted",
              p.plan.left_minor < 0
                ? ` · ${f(-p.plan.left_minor)} over the plan`
                : ` · ${f(p.plan.left_minor)} left`,
            )
          : null,
      ),
    );
  } catch {
    /* Money unreachable: Today carries on without it */
  }
}

async function renderToday() {
  const [agenda, coming, running, bills, daily] = await Promise.all([
    api("GET", `agenda?from=${localDate()}&days=1`),
    api("GET", "coming-up").catch(() => ({ items: [] })),
    api("GET", "alerts").catch(() => ({ alerts: [] })),
    api("GET", "payments").catch(() => ({ payments: [] })),
    api("GET", "library/daily").catch(() => ({ items: [] })),
  ]);
  const day = agenda.days[0];
  const now = Date.now();
  const greeting =
    new Date().getHours() < 12
      ? "Good morning"
      : new Date().getHours() < 18
        ? "Good afternoon"
        : "Good evening";
  const me = peopleById().get(state.me.person_id);
  const status = eventStatuses(day.events, now);
  const moneyLine = h("div");
  if (me?.role === "adult") spentLine(moneyLine);

  render(
    h("h1", `${greeting}${me ? `, ${me.display_name}` : ""}`),
    h(
      "p.sub",
      new Intl.DateTimeFormat("en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: tz(),
      }).format(new Date()),
    ),
    running.alerts.length
      ? h(
          "div.alert-banner",
          { role: "alert" },
          running.alerts.map((a) =>
            h(
              "div.alert-row",
              h(
                "div",
                h("b", `‼️ ${a.title}`),
                a.sent_to ? h("small.alert-to", `Alerting ${a.sent_to}'s phone`) : null,
              ),
              h(
                "button.primary",
                {
                  type: "button",
                  onclick: async () => {
                    await api("POST", `alerts/${a.id}/ack`).catch((e) => toast(e.message));
                    refresh();
                  },
                },
                "Got it",
              ),
            ),
          ),
        )
      : null,
    paymentsCard(bills.payments),
    moneyLine,
    personCards(day, now),
    h(
      "div.cards",
      card(
        h("h2", "Calendar"),
        kindFilter(),
        shown(day.events).length
          ? h(
              "ul.list",
              shown(day.events).map((e) => eventItem(e, status.get(eventKey(e)))),
            )
          : h("p.empty", "Nothing in the calendar today."),
      ),
      card(practiceSection(daily)),
      card(mealsSection(day.meals)),
      card(comingUpSection(coming.items)),
      card(
        h("h2", "Chores"),
        day.chores.length
          ? h("ul.list", day.chores.map(choreItem))
          : h("p.empty", "No chores due. Nice."),
      ),
    ),
    fab(() => openEventSheet(), "Add an event"),
  );
}

/** A glass card around a section; nothing when the section is empty. */
function card(...nodes) {
  const kids = nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false);
  return kids.length ? h("section.card", ...kids) : null;
}

/** One card per person: what they're doing now, then their events and chores today. */
function personCards(day, now) {
  const status = eventStatuses(day.events, now);
  return h(
    "div.person-cards",
    state.household.people.map((p) => {
      const events = day.events.filter((e) => (e.for_ids ?? [e.owner_id]).includes(p.id));
      const chores = day.chores.filter((c) => c.assignee_id === p.id || c.assignee?.id === p.id);
      const current = events.find(
        (e) =>
          !e.all_day &&
          Date.parse(e.starts_at) <= now &&
          (e.ends_at ? Date.parse(e.ends_at) : Date.parse(e.starts_at) + 3600e3) > now,
      );
      const rows = [
        ...events.map((e) =>
          h(
            `li${status.get(eventKey(e)) ? `.is-${status.get(eventKey(e))}` : ""}`,
            { onclick: () => openEvent(e) },
            h("span.time", e.all_day ? "All day" : clock(e.starts_at)),
            h(
              "div",
              named(e),
              e.location || e.ends_at
                ? h(
                    "small",
                    [
                      e.location && `📍 ${e.location}`,
                      !e.all_day && e.ends_at && `until ${clock(e.ends_at)}`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  )
                : null,
            ),
          ),
        ),
        ...chores.map((c) => h("li", h("span.time", "To do"), h("div", c.title))),
      ];
      return h(
        "article.person-card",
        { style: { borderTopColor: p.colour } },
        h(
          "header",
          h("span.avatar", { style: { background: p.colour } }, p.display_name.slice(0, 1)),
          h("div", h("b", p.display_name), h("div.now", current ? `Now: ${current.title}` : "")),
        ),
        rows.length ? h("ul", rows) : h("p.free", "Nothing planned today."),
      );
    }),
  );
}
function weekToggle() {
  const mode = localStorage.getItem("openbaya.weekmode") || "week";
  return h(
    "div.segmented",
    { role: "group", "aria-label": "Week or month" },
    ...[
      ["week", "Week"],
      ["times", "Times"],
      ["month", "Month"],
    ].map(([v, l]) =>
      h(
        "button",
        {
          type: "button",
          "aria-pressed": String(mode === v),
          onclick: () => {
            localStorage.setItem("openbaya.weekmode", v);
            refresh();
          },
        },
        l,
      ),
    ),
  );
}

async function renderWeek() {
  const mode = localStorage.getItem("openbaya.weekmode") || "week";
  const toggle = weekToggle();
  if (mode === "month") return renderMonth(toggle);
  if (mode === "times") return renderWeekTimes(toggle);
  const today = localDate();
  const agenda = await api("GET", `agenda?from=${today}&days=7`);
  render(
    h("div.month-head", h("h1", "This week"), toggle),
    kindFilter(),
    h(
      "div.cards",
      agenda.days.map((d) =>
        h(
          `section.card.day${d.date === today ? ".today" : ""}`,
          h("h2", dayLabel(d.date)),
          mealsLine(d.meals),
          shown(d.events).length || d.chores.length
            ? h(
                "ul.list",
                shown(d.events).map((e) => eventItem(e)),
                d.chores.map(choreItem),
              )
            : h("p.empty", "Free"),
        ),
      ),
    ),
    fab(() => openEventSheet(), "Add an event"),
  );
}

let timesOffset = 0;
const HOUR_PX = 48;

/**
 * The week as a timetable, like Outlook: a column per day, a row per hour. Events sit at their
 * times in their person's colour; tap an empty slot to add something then.
 */
async function renderWeekTimes(toggle) {
  const today = localDate();
  const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  const start = addDays(monday, timesOffset * 7);
  const agenda = await api("GET", `agenda?from=${start}&days=7`);
  const timedOf = (d) => shown(d.events).filter((e) => !e.all_day);
  // Hours shown: 7 am to 9 pm, stretched to fit anything earlier or later.
  const hourOf = (iso) => Number(clock24(iso).slice(0, 2));
  let from = 7;
  let to = 21;
  for (const d of agenda.days)
    for (const e of timedOf(d)) {
      from = Math.min(from, hourOf(e.starts_at));
      // To the hour it ends in, or midnight when it runs into the next day.
      const last = endOf(e) - 60000;
      const sameDay = localDate(new Date(last)) === d.date;
      to = Math.max(to, sameDay ? hourOf(last) + 1 : 24);
    }
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const label = (hr) => `${((hr + 11) % 12) + 1} ${hr < 12 ? "am" : "pm"}`;
  const nowMins = (() => {
    const t = clock24(new Date().toISOString()).split(":").map(Number);
    return t[0] * 60 + t[1];
  })();

  const column = (d) => {
    const events = timedOf(d).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
    // Side by side when they overlap: each takes the first free lane.
    const lanes = [];
    const placed = events.map((e) => {
      let lane = lanes.findIndex((end) => end <= Date.parse(e.starts_at));
      if (lane < 0) lane = lanes.push(0) - 1;
      lanes[lane] = endOf(e);
      return { e, lane };
    });
    return h(
      `div.tt-day${d.date === today ? ".today" : ""}`,
      {
        style: { height: `${hours.length * HOUR_PX}px` },
        onclick: (ev) => {
          if (ev.target !== ev.currentTarget) return;
          const y = ev.offsetY;
          const mins = from * 60 + Math.floor(y / (HOUR_PX / 2)) * 30;
          const hh = String(Math.floor(mins / 60)).padStart(2, "0");
          const mm = String(mins % 60).padStart(2, "0");
          openEventSheet(null, { date: d.date, start_time: `${hh}:${mm}`, slot: true });
        },
      },
      d.date === today && nowMins >= from * 60 && nowMins < to * 60
        ? h("div.tt-now", { style: { top: `${((nowMins - from * 60) / 60) * HOUR_PX}px` } })
        : null,
      placed.map(({ e, lane }) => {
        const [hh, mm] = clock24(e.starts_at).split(":").map(Number);
        const top = ((hh - from) * 60 + mm) * (HOUR_PX / 60);
        const height = Math.min(
          hours.length * HOUR_PX - top,
          Math.max(22, ((endOf(e) - Date.parse(e.starts_at)) / 60000) * (HOUR_PX / 60) - 2),
        );
        const width = 100 / lanes.length;
        return h(
          "button.tt-event",
          {
            type: "button",
            style: {
              top: `${top}px`,
              height: `${height}px`,
              left: `${lane * width}%`,
              width: `calc(${width}% - 2px)`,
              borderLeftColor: e.owner?.colour || "var(--muted)",
            },
            onclick: () => openEvent(e),
          },
          h("b", named(e)),
          h("small", [clock(e.starts_at), e.location].filter(Boolean).join(" · ")),
        );
      }),
    );
  };

  const shortDate = (date) =>
    new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(
      new Date(`${date}T12:00:00Z`),
    );
  const move = (n) => {
    timesOffset = n === 0 ? 0 : timesOffset + n;
    refresh();
  };
  render(
    h(
      "div.month-head",
      h("h1", timesOffset ? `Week of ${dayLabel(start, "short")}` : "This week"),
      toggle,
    ),
    h(
      "div.month-nav",
      h("button", { type: "button", "aria-label": "Previous week", onclick: () => move(-1) }, "‹"),
      timesOffset ? h("button", { type: "button", onclick: () => move(0) }, "This week") : null,
      h("button", { type: "button", "aria-label": "Next week", onclick: () => move(1) }, "›"),
    ),
    kindFilter(),
    h(
      "div.timetable",
      h("div.tt-corner"),
      agenda.days.map((d) =>
        h(`div.tt-head${d.date === today ? ".today" : ""}`, shortDate(d.date)),
      ),
      h("div.tt-corner.tt-allday-label", "All day"),
      agenda.days.map((d, i) =>
        h(
          "div.tt-allday",
          {
            "data-day": String(i),
            "data-date": d.date,
            title: "Drag across days to add an all-day event",
            onpointerdown: (ev) => {
              if (ev.target !== ev.currentTarget) return; // a pill: open it instead
              ev.preventDefault();
              allDayDrag = { from: i, to: i };
              markAllDay();
            },
          },
          shown(d.events)
            .filter((e) => e.all_day)
            .map((e) =>
              h(
                "button.tt-pill",
                {
                  type: "button",
                  style: { borderLeftColor: e.owner?.colour || "var(--muted)" },
                  onclick: () => openEvent(e),
                },
                named(e),
              ),
            ),
        ),
      ),
      h(
        "div.tt-hours",
        hours.map((hr) => h("div.tt-hour", { style: { height: `${HOUR_PX}px` } }, label(hr))),
      ),
      agenda.days.map(column),
    ),
    fab(() => openEventSheet(), "Add an event"),
  );
}

/** The days being dragged across in the Times all-day row. */
let allDayDrag = null;
function markAllDay() {
  for (const cell of document.querySelectorAll(".tt-allday")) {
    const n = Number(cell.dataset.day);
    const on =
      allDayDrag &&
      n >= Math.min(allDayDrag.from, allDayDrag.to) &&
      n <= Math.max(allDayDrag.from, allDayDrag.to);
    cell.classList.toggle("picking", Boolean(on));
  }
}
document.addEventListener("pointermove", (ev) => {
  if (!allDayDrag) return;
  const cell = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".tt-allday");
  if (cell && cell.dataset.day !== undefined && Number(cell.dataset.day) !== allDayDrag.to) {
    allDayDrag.to = Number(cell.dataset.day);
    markAllDay();
  }
});
document.addEventListener("pointerup", () => {
  if (!allDayDrag) return;
  const days = [...document.querySelectorAll(".tt-allday")].map((c) => c.dataset.date);
  const a = Math.min(allDayDrag.from, allDayDrag.to);
  const b = Math.max(allDayDrag.from, allDayDrag.to);
  allDayDrag = null;
  markAllDay();
  if (days[a])
    openEventSheet(null, { date: days[a], end_date: days[b], all_day: true, slot: true });
});

let monthOffset = 0;
let monthPicked = null;

/** A month at a glance: each event a pill in its person's colour; tap a day for its list. */
async function renderMonth(toggle) {
  const today = localDate();
  const [y, m] = today.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + monthOffset, 1));
  const monthKey = first.toISOString().slice(0, 7);
  // Start the grid on the Monday on or before the 1st; always six weeks.
  const lead = (first.getUTCDay() + 6) % 7;
  const start = addDays(first.toISOString().slice(0, 10), -lead);
  const asked = monthOffset;
  const agenda = await api("GET", `agenda?from=${start}&days=42`);
  if (asked !== monthOffset) return; // tapped on to another month meanwhile: that one draws
  const picked = monthPicked && monthPicked.startsWith(monthKey) ? monthPicked : null;
  const title = new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(first);
  const move = (n) => {
    monthOffset += n;
    monthPicked = null;
    refresh();
  };
  const cells = agenda.days.map((d) => {
    const events = shown(d.events);
    return h(
      `button.cell${d.date.startsWith(monthKey) ? "" : ".other"}${d.date === today ? ".today" : ""}`,
      {
        type: "button",
        "aria-pressed": String(d.date === picked),
        "aria-label": `${dayLabel(d.date)}: ${events.length} ${events.length === 1 ? "event" : "events"}`,
        onclick: () => {
          monthPicked = d.date;
          refresh();
        },
      },
      h("span.num", String(Number(d.date.slice(8)))),
      events
        .slice(0, 3)
        .map((e) =>
          h("span.pill", { style: { background: e.owner?.colour || "#a7b5a8" } }, named(e)),
        ),
      events.length > 3 ? h("span.more", `+${events.length - 3}`) : null,
    );
  });
  const day = picked && agenda.days.find((d) => d.date === picked);
  render(
    h("div.month-head", h("h1", "Calendar"), toggle),
    card(
      h(
        "div.month-head",
        h("button", { type: "button", onclick: () => move(-1), "aria-label": "Last month" }, "‹"),
        h("h2", { style: { margin: "8px 0" } }, title),
        h("button", { type: "button", onclick: () => move(1), "aria-label": "Next month" }, "›"),
      ),
      h(
        "div.month",
        ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((n) => h("span.dow", n)),
        cells,
      ),
      h(
        "div.legend",
        state.household.people.map((p) => h("span", { style: `--c: ${p.colour}` }, p.display_name)),
      ),
    ),
    day
      ? card(
          h("h2", dayLabel(day.date)),
          shown(day.events).length
            ? h(
                "ul.list",
                shown(day.events).map((e) => eventItem(e)),
              )
            : h("p.empty", "Free"),
        )
      : null,
    fab(() => openEventSheet(), "Add an event"),
  );
}
// ---------- Plan ahead (M4) ----------

/** Week ahead (#60) and how far ahead each kind shows in Coming up (#61). */
function lookaheadItem(rule, save) {
  const t = rule.trigger;
  const LIMITS = { days: 90, hours: 72, minutes: 1440 };
  /** "6, 5,1" → [6, 5, 1]; null when something isn't a whole number in range. */
  const parse = (text, max) => {
    const parts = text.split(/[,.;\s]+/).filter(Boolean);
    const nums = parts.map(Number);
    if (parts.length > 6 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > max)) return null;
    return [...new Set(nums)].sort((a, b) => b - a);
  };
  const leads = Object.entries(KIND_PLURALS).map(([kind, label]) => {
    const n = t.nudges?.[kind] ?? {
      days: t.lead_days?.[kind] ? [t.lead_days[kind]] : [],
      hours: [],
      minutes: [],
    };
    const boxes = {};
    const send = () => {
      const out = {};
      for (const unit of Object.keys(LIMITS)) {
        const v = parse(boxes[unit].value, LIMITS[unit]);
        boxes[unit].classList.toggle("bad", v === null);
        if (v === null)
          return toast(`${label} ${unit}: whole numbers 0–${LIMITS[unit]}, commas between`);
        out[unit] = v;
      }
      save({ nudges: { [kind]: out } });
    };
    for (const unit of Object.keys(LIMITS))
      boxes[unit] = h("input", {
        type: "text",
        inputmode: "decimal",
        value: n[unit].join(", "),
        placeholder: "–",
        "aria-label": `${label}: ${unit} before, commas between`,
        onchange: send,
      });
    return h("div.lead-row", h("span", label), boxes.days, boxes.hours, boxes.minutes);
  });
  return h(
    "li.item.lookahead",
    h("input", {
      type: "checkbox",
      checked: rule.enabled,
      "aria-label": `${rule.name} on`,
      onchange: (ev) => save({ enabled: ev.target.checked }),
    }),
    h(
      "div.main",
      h("div.title", rule.name),
      h("div.meta", "What's coming up next week, to everyone"),
      h(
        "span.rule-when",
        h("input", {
          type: "time",
          value: t.time,
          "aria-label": "Time",
          onchange: (ev) => ev.target.value && save({ time: ev.target.value }),
        }),
        h(
          "select",
          {
            "aria-label": "Which day",
            onchange: (ev) => save({ days: ev.target.value.split(",") }),
          },
          [
            ["fri", "Fridays"],
            ["sat", "Saturdays"],
            ["sun", "Sundays"],
            ["fri,sat", "Fri and Sat"],
          ].map(([v, label]) => h("option", { value: v, selected: t.days.join(",") === v }, label)),
        ),
      ),
      h(
        "details.leads",
        h("summary", "How far ahead things show in Coming up"),
        h(
          "p.sub",
          "Type one or more numbers, like 6, 5, 1 (a dot or space between them works too). You get a notification at each one, and it shows in Coming up from the earliest. Empty means only when it has prep still to do.",
        ),
        h(
          "div.lead-table",
          h(
            "div.lead-row.head",
            h("span"),
            h("span", "Days"),
            h("span", "Hours"),
            h("span", "Minutes"),
          ),
          leads,
        ),
      ),
    ),
  );
}

const KIND_PLURALS = {
  birthday: "Birthdays",
  appointment: "Appointments",
  school: "School",
  social: "Social",
  bin: "Bins",
  observance: "Festivals",
  renewal: "Renewals",
  club: "Kids clubs",
  vacation: "Vacations",
  packed: "Packed lunch",
  lunch: "School menu",
  term: "Term dates",
  other: "Other",
};
const HIDDEN_KEY = "openbaya.hidden-kinds";
/** Kept for looking up, not for seeing every day: hidden until switched on. */
const HIDDEN_AT_FIRST = ["lunch", "term"];
const DEFAULTED_KEY = "openbaya.kinds-defaulted";

/** Kinds hidden on this phone only (#65). */
function hiddenKinds() {
  let hidden;
  try {
    hidden = new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]"));
  } catch {
    hidden = new Set();
  }
  // A kind that starts hidden is hidden once, the first time this phone sees it, and then
  // stays however it's switched.
  try {
    const done = new Set(JSON.parse(localStorage.getItem(DEFAULTED_KEY) || "[]"));
    const fresh = HIDDEN_AT_FIRST.filter((k) => !done.has(k));
    if (fresh.length) {
      fresh.forEach((k) => (hidden.add(k), done.add(k)));
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
      localStorage.setItem(DEFAULTED_KEY, JSON.stringify([...done]));
    }
  } catch {
    // private mode: nothing to remember
  }
  return hidden;
}

/** Which "Show" chip an event belongs to: term closures have their own. */
function filterKind(e) {
  if (e.kind === "school" && e.meta?.term && e.meta?.closed) return "term";
  return e.kind ?? "other";
}

function shown(events) {
  const hidden = hiddenKinds();
  return events.filter((e) => !hidden.has(filterKind(e)));
}

/** Whether the "Show" chips are open: they stay as they were left while the app is open. */
let kindsOpen = false;

/** "Show" chips: tap a kind to hide it on this phone. */
function kindFilter() {
  const hidden = hiddenKinds();
  // Meals are a layer of their own (#70), switched on and off with the kinds.
  const chips = Object.entries({ ...KIND_PLURALS, meals: "Meals" }).map(([kind, label]) =>
    h(
      `button.chip${hidden.has(kind) ? ".off" : ""}`,
      {
        type: "button",
        "aria-pressed": String(!hidden.has(kind)),
        onclick: () => {
          const now = hiddenKinds();
          now.has(kind) ? now.delete(kind) : now.add(kind);
          localStorage.setItem(HIDDEN_KEY, JSON.stringify([...now]));
          refresh();
        },
      },
      label,
    ),
  );
  return h(
    "details.kind-filter",
    { open: kindsOpen, ontoggle: (ev) => (kindsOpen = ev.target.open) },
    h("summary", hidden.size ? `Show or hide kinds · ${hidden.size} hidden` : "Show or hide kinds"),
    h("div.chips", chips),
  );
}

/** Coming up (#66): events within their lead time, with prep progress. */
function comingUpSection(items) {
  const list = items.filter((i) => !hiddenKinds().has(filterKind(i.event)));
  if (!list.length) return null;
  return [
    h("h2", "Coming up"),
    h(
      "ul.list.coming",
      list.map((i) =>
        h(
          "li.item",
          {
            role: "button",
            tabIndex: 0,
            onclick: () => openEventSheet(i.event),
          },
          h("span.when", dayLabel(i.date, "short")),
          h(
            "div.main",
            h("div.title", i.event.title),
            h(
              "div.meta",
              [
                i.days === 1 ? "tomorrow" : `in ${i.days} days`,
                !i.event.all_day && clock(i.event.starts_at),
                i.event.location && `📍 ${i.event.location}`,
                i.prep.total ? `${i.prep.done} of ${i.prep.total} ready` : null,
                i.event.notes,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
          whoDots(i.event),
        ),
      ),
    ),
  ];
}

// ---------- Lists: chores, car park, shopping, thinking leaf (M2.5) ----------

const LISTS = [
  { id: "chores", label: "Chores" },
  { id: "carpark", label: "Car park" },
  { id: "shopping", label: "Shopping" },
  { id: "stock", label: "Fridge & cupboard" },
  { id: "thinking", label: "Thinking leaf" },
  { id: "gifts", label: "Gifts" },
];
const LIST_KEY = "openbaya.list";

function currentList() {
  const saved = localStorage.getItem(LIST_KEY);
  return LISTS.some((l) => l.id === saved) ? saved : "chores";
}

function deleteButton(c) {
  return h(
    "button.icon-btn",
    {
      "aria-label": `Delete ${c.title}`,
      onclick: async (ev) => {
        ev.stopPropagation();
        if (!confirm(`Delete "${c.title}"?`)) return;
        await api("DELETE", `chores/${c.id}`);
        refresh();
      },
    },
    "🗑",
  );
}

/** A list row: tick, title, details; tap to edit. */
function listRow(c) {
  const li = choreItem(c);
  const meta = [];
  if (c.visibility === "private") meta.push("Just me");
  if (c.due_on && c.due_on >= localDate()) meta.push(dayLabel(c.due_on, "short"));
  if (c.event) meta.push(`for ${c.event.title}`);
  if (c.last_bought)
    meta.push(
      `Last time: ${dayLabel(c.last_bought.on, "short")}${c.last_bought.shop ? ` at ${c.last_bought.shop}` : ""}`,
    );
  if (meta.length) {
    const box = li.querySelector(".meta") || li.querySelector(".main").appendChild(h("div.meta"));
    box.append(`${box.textContent ? " · " : ""}${meta.join(" · ")}`);
  }
  const main = li.querySelector(".main");
  main.setAttribute("role", "button");
  main.tabIndex = 0;
  main.addEventListener("click", () => openItemSheet(c));
  li.append(deleteButton(c));
  return li;
}

/** One-line add box for the quick lists. */
function quickAdd(list, extra = {}, hint) {
  const input = h("input", {
    maxlength: 120,
    placeholder:
      hint ??
      {
        carpark: "Park something…",
        shopping: "Add an item…",
        thinking: "An idea to weigh up…",
      }[list],
    "aria-label": "New item",
  });
  const privateBox = h("input", { type: "checkbox", id: "qa-private" });
  const form = h(
    "form.quick-add",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!input.value.trim()) return;
        try {
          await api("POST", "chores", {
            title: input.value,
            list,
            visibility: list === "carpark" && privateBox.checked ? "private" : "family",
            ...extra,
          });
          input.value = "";
          await refresh();
          document.querySelector(".quick-add input")?.focus();
        } catch (err) {
          toast(err.message);
        }
      },
    },
    h("div.row", input, h("button.primary", { type: "submit" }, "Add")),
    list === "carpark" ? h("label.inline", privateBox, " Just me (only my phones see it)") : null,
  );
  return form;
}

/** Shares a list with the phone's share sheet (WhatsApp, Messages…), or opens WhatsApp. */
async function shareList(title, items) {
  const text = `${title}\n${items.map((c) => `• ${c.title}`).join("\n")}`;
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      return;
    } catch (err) {
      if (err.name === "AbortError") return;
    }
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
}

// ---------- Gifts received (M10) ----------

/** Gifts the family has been given, so we remember to give something back. */
async function renderGifts(tabsRow) {
  const [gifts, ideas, budgets] = await Promise.all([
    api("GET", "gifts"),
    api("GET", "gift-ideas"),
    api("GET", "gift-budgets"),
  ]);
  const people = peopleById();
  const open = gifts.filter((g) => !g.given_back);
  const done = gifts.filter((g) => g.given_back);
  const item = (g) =>
    h(
      "li.item.tappable",
      { onclick: () => openGiftSheet(g), role: "button", tabindex: 0 },
      h("span", { "aria-hidden": "true" }, g.given_back ? "💝" : "🎁"),
      h(
        "div.main",
        h("div.title", `${g.what} from ${g.from_name}`),
        h(
          "div.meta",
          [
            g.to_person_id
              ? `to ${people.get(g.to_person_id)?.display_name ?? "?"}`
              : "to the family",
            g.occasion,
            dayLabel(g.received_on, "short"),
            g.given_back ? `we gave: ${g.given_back}` : null,
            g.thanked_on || g.given_back ? null : "say thank you",
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
    );
  render(
    h("h1", "Lists"),
    tabsRow,
    h("p.sub", "Gifts we've been given, and ideas for the ones we give."),
    card(
      h("h2", "To give back"),
      open.length ? h("ul.list", open.map(item)) : h("p.empty", "Nothing waiting. Lovely."),
    ),
    ideasCard(ideas, budgets),
    done.length ? card(h("h2", "Given back"), h("ul.list", done.map(item))) : null,
    fab(() => openGiftSheet(), "Add a gift"),
  );
}

/** On a birthday: gifts from that person we haven't given back yet. Fills in when loaded. */
function owedGifts(title) {
  const name = /^(.+?)(?:'s|’s|s')?\s+birthday\b/i.exec(title.trim())?.[1]?.trim().toLowerCase();
  const box = h("div");
  if (!name) return box;
  api("GET", "gifts?open=1")
    .then((gifts) => {
      const mine = gifts.filter((g) => {
        const from = g.from_name.toLowerCase();
        return from === name || from.startsWith(name + " ") || from.startsWith(name + "'s");
      });
      if (mine.length)
        box.append(
          h("label", "They gave you"),
          h(
            "ul.list",
            mine.map((g) =>
              h(
                "li.item",
                h("span", { "aria-hidden": "true" }, "🎁"),
                h(
                  "div.main",
                  h("div.title", g.what),
                  h(
                    "div.meta",
                    [g.occasion, dayLabel(g.received_on, "short")].filter(Boolean).join(" · "),
                  ),
                ),
              ),
            ),
          ),
          h("p.sub", "Time to give back the love. Mark it in Lists → Gifts once you have."),
        );
    })
    .catch(() => {});
  api("GET", `gift-ideas?for=${encodeURIComponent(name)}`)
    .then((ideas) => {
      const open = ideas.filter((i) => !i.done_on);
      if (open.length) box.append(h("label", "Gift ideas"), h("ul.list", open.map(ideaItem)));
    })
    .catch(() => {});
  return box;
}

/** One gift idea: tick it off once bought, tap to edit. */
function ideaItem(i) {
  return h(
    "li.item",
    h(
      "button.icon-btn",
      {
        type: "button",
        "aria-label": i.done_on ? `Not bought: ${i.idea}` : `Bought: ${i.idea}`,
        onclick: async (ev) => {
          ev.stopPropagation();
          await api("PATCH", `gift-ideas/${i.id}`, { done: !i.done_on });
          toast(i.done_on ? "Back on the ideas" : "Ticked off");
          refresh();
        },
      },
      i.done_on ? "☑" : "☐",
    ),
    h(
      "div.main.tappable",
      { role: "button", tabindex: 0, onclick: () => openIdeaSheet(i) },
      h("div.title", i.idea),
      h("div.meta", [money(i.price), i.notes].filter(Boolean).join(" · ")),
    ),
  );
}

const money = (n) => (n == null ? null : `£${Number(n) % 1 ? Number(n).toFixed(2) : n}`);

/** Gift ideas, one group per person: their budget, and what the open ideas add up to. */
function ideasCard(ideas, budgets = []) {
  const budgetOf = new Map(budgets.map((b) => [b.name.toLowerCase(), b.amount]));
  const groups = new Map();
  for (const i of ideas) {
    const key = i.for_name.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, { name: i.for_name.trim(), items: [] });
    groups.get(key).items.push(i);
  }
  const group = ({ name, items }) => {
    const open = items.filter((i) => !i.done_on);
    const done = items.filter((i) => i.done_on);
    const budget = budgetOf.get(name.toLowerCase());
    const spent = done.reduce((s, i) => s + (i.price ?? 0), 0);
    const planned = open.reduce((s, i) => s + (i.price ?? 0), 0);
    const parts = [
      budget != null ? `budget ${money(budget)}` : null,
      spent ? `bought ${money(spent)}` : null,
      planned ? `ideas ${money(planned)}` : null,
    ].filter(Boolean);
    const over = budget != null && spent + planned > budget;
    return h(
      "div.idea-group",
      h(
        "div.row.idea-head",
        h("strong", `For ${name}`),
        h(
          "button.link",
          { type: "button", onclick: () => openBudgetSheet(name, budget) },
          parts.length ? parts.join(" · ") : "Set a budget",
        ),
      ),
      over ? h("p.sub.warn", `That's ${money(spent + planned - budget)} over budget.`) : null,
      open.length ? h("ul.list", open.map(ideaItem)) : null,
      done.length
        ? h("details", h("summary", `Bought (${done.length})`), h("ul.list", done.map(ideaItem)))
        : null,
    );
  };
  return card(
    h("h2", "Gift ideas"),
    groups.size
      ? [...groups.values()].map(group)
      : h("p.empty", "Heard someone say they'd love something? Note it here."),
    h("button", { type: "button", onclick: () => openIdeaSheet() }, "+ Add an idea"),
  );
}

function openBudgetSheet(name, current) {
  const amount = h("input", {
    id: "bamount",
    type: "number",
    inputmode: "decimal",
    min: 0,
    step: "any",
    value: current ?? "",
    placeholder: "30",
  });
  const err = h("p.error");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          try {
            await api("PUT", "gift-budgets", {
              name,
              amount: amount.value === "" ? null : Number(amount.value),
            });
            closeSheet();
            toast(amount.value === "" ? "Budget removed" : "Budget saved");
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", `Budget for ${name}`),
      h("p.sub", "Roughly how much we'd like to spend on them. Leave empty for no budget."),
      h("label", { for: "bamount" }, "Budget (£)"),
      amount,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, "Save"),
      ),
    ),
  );
}

function openIdeaSheet(i = null) {
  const editing = Boolean(i);
  const input = (id, value, attrs) => h("input", { id, value: value ?? "", ...attrs });
  const forName = input("ifor", i?.for_name, {
    required: true,
    maxlength: 80,
    placeholder: "Priya",
  });
  const idea = input("iidea", i?.idea, {
    required: true,
    maxlength: 200,
    placeholder: "Blue scarf",
  });
  const notes = input("inotes", i?.notes, { maxlength: 1000, placeholder: "Size, shop, link…" });
  const price = input("iprice", i?.price, {
    type: "number",
    inputmode: "decimal",
    min: 0,
    step: "any",
    placeholder: "Optional",
  });
  const err = h("p.error");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const body = {
            for_name: forName.value,
            idea: idea.value,
            notes: notes.value || null,
            price: price.value === "" ? null : Number(price.value),
          };
          try {
            if (editing) await api("PATCH", `gift-ideas/${i.id}`, body);
            else await api("POST", "gift-ideas", body);
            closeSheet();
            toast(editing ? "Saved" : "Idea noted");
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", editing ? "Gift idea" : "Add a gift idea"),
      h("label", { for: "ifor" }, "For"),
      forName,
      h("label", { for: "iidea" }, "Idea"),
      idea,
      h("label", { for: "inotes" }, "Notes"),
      notes,
      h("label", { for: "iprice" }, "Rough price (£)"),
      price,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        editing
          ? h(
              "button.danger",
              {
                type: "button",
                onclick: async () => {
                  if (!confirm(`Delete the idea "${i.idea}"?`)) return;
                  await api("DELETE", `gift-ideas/${i.id}`);
                  closeSheet();
                  refresh();
                },
              },
              "Delete",
            )
          : h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, editing ? "Save" : "Add"),
      ),
    ),
  );
}

function openGiftSheet(g = null) {
  const editing = Boolean(g);
  const field = (id, label, value, attrs = {}) => {
    const input = h("input", { id, value: value ?? "", ...attrs });
    return [h("label", { for: id }, label), input];
  };
  const [fromL, from] = field("gfrom", "From", g?.from_name, {
    required: true,
    maxlength: 80,
    placeholder: "Priya's family",
  });
  const [whatL, what] = field("gwhat", "What", g?.what, {
    required: true,
    maxlength: 200,
    placeholder: "Lego set",
  });
  const [occL, occ] = field("gocc", "Occasion", g?.occasion, {
    maxlength: 80,
    placeholder: "Birthday, Diwali, Christmas…",
  });
  const [onL, on] = field("gon", "When", g?.received_on || localDate(), {
    type: "date",
    required: true,
  });
  const who = personChips(g ? g.to_person_id : null, { allowNone: true });
  const thanked = h("input", { type: "checkbox", id: "gthanks", checked: Boolean(g?.thanked_on) });
  const [backL, back] = field("gback", "What we gave back", g?.given_back, {
    maxlength: 200,
    placeholder: "Leave empty until we have",
  });
  const err = h("p.error");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const body = {
            from_name: from.value,
            what: what.value,
            occasion: occ.value || null,
            received_on: on.value,
            to_person_id: who.value(),
            given_back: back.value || null,
            given_back_on: back.value ? (g?.given_back_on ?? localDate()) : null,
            thanked_on: thanked.checked ? (g?.thanked_on ?? localDate()) : null,
          };
          try {
            if (editing) await api("PATCH", `gifts/${g.id}`, body);
            else await api("POST", "gifts", body);
            closeSheet();
            toast(editing ? "Saved" : "Gift recorded");
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", editing ? "Gift" : "Record a gift"),
      whatL,
      what,
      fromL,
      from,
      h("label", "Given to"),
      who,
      occL,
      occ,
      onL,
      on,
      h("label.inline", { for: "gthanks" }, thanked, " Said thanks"),
      backL,
      back,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        editing
          ? h(
              "button.danger",
              {
                type: "button",
                onclick: async () => {
                  if (!confirm(`Delete "${g.what}" from ${g.from_name}?`)) return;
                  await api("DELETE", `gifts/${g.id}`);
                  closeSheet();
                  refresh();
                },
              },
              "Delete",
            )
          : h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, editing ? "Save" : "Add"),
      ),
    ),
  );
}

async function renderChores() {
  const list = currentList();
  const items = ["stock", "shopping", "gifts"].includes(list)
    ? []
    : await api("GET", `chores?status=open&list=${list}`);
  const today = localDate();
  const tabsRow = h(
    "div.chips.list-tabs",
    { role: "group", "aria-label": "Lists" },
    LISTS.map((l) =>
      h(
        "button.chip",
        {
          "aria-pressed": l.id === list ? "true" : "false",
          onclick: () => {
            localStorage.setItem(LIST_KEY, l.id);
            refresh();
          },
        },
        l.label,
      ),
    ),
  );

  if (list === "gifts") return renderGifts(tabsRow);
  if (list === "chores") {
    const due = items.filter((c) => !c.due_on || c.due_on <= today);
    const later = items.filter((c) => c.due_on && c.due_on > today);
    return render(
      h("h1", "Lists"),
      tabsRow,
      h("h2", "To do"),
      due.length ? h("ul.list", due.map(listRow)) : h("p.empty", "Nothing due."),
      later.length ? [h("h2", "Coming up"), h("ul.list", later.map(listRow))] : null,
      fab(() => openChoreSheet(), "Add a chore"),
    );
  }

  if (list === "carpark") {
    const mine = items.filter((c) => c.visibility === "private");
    const family = items.filter((c) => c.visibility === "family");
    return render(
      h("h1", "Lists"),
      tabsRow,
      h("p.sub", "Park anything to do. Add a date or a person later by tapping it."),
      quickAdd(list),
      h("h2", "Just me"),
      mine.length ? h("ul.list", mine.map(listRow)) : h("p.empty", "Nothing parked privately."),
      h("h2", "Family"),
      family.length ? h("ul.list", family.map(listRow)) : h("p.empty", "Nothing parked."),
    );
  }

  if (list === "shopping") return renderShopping(tabsRow);
  if (list === "stock") return renderStock(tabsRow);

  const title = list === "shopping" ? "Shopping list" : "Thinking leaf";
  return render(
    h("h1", "Lists"),
    tabsRow,
    h(
      "p.sub",
      list === "shopping"
        ? "Things we must buy. Tick them off in the shop."
        : "Ideas to weigh up later. Move one to the car park when it's decided.",
    ),
    quickAdd(list),
    items.length ? h("ul.list", items.map(listRow)) : h("p.empty", "Empty."),
    items.length
      ? h(
          "button.link",
          { onclick: () => shareList(title, items) },
          list === "shopping" ? "Share list (WhatsApp, Messages…)" : "Share",
        )
      : null,
    list === "shopping" ? await tickedSection(list) : null,
  );
}

// ---------- Shopping and stock (M5) ----------

const AISLES = {
  fruit: "Fruit",
  veg: "Veg",
  dairy: "Dairy & eggs",
  meat: "Meat & fish",
  groceries: "Groceries",
  frozen: "Frozen",
  snacks: "Snacks",
  household: "Household",
};
const SHOP_KEY = "openbaya.shop";
const SHOP_DAYS = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

/** Items in aisle order under small headings; ungrouped ones last. */
function byAisle(items, row) {
  const groups = new Map();
  for (const c of items) {
    const key = c.category ?? "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const order = [...Object.keys(AISLES), ""];
  return [...groups.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([key, group]) => [h("h3.aisle", AISLES[key] ?? "Other"), h("ul.list", group.map(row))]);
}

/**
 * Shopping (#71, #72, #73): the list grouped by aisle, a view per shop with big tick
 * targets ("I'm at M&S"), when each item was last bought, and a list built from meals.
 */
async function renderShopping(tabsRow) {
  state.shops = await api("GET", "shops");
  let shopId = localStorage.getItem(SHOP_KEY);
  if (!state.shops.some((s) => s.id === shopId)) shopId = null;
  const shop = state.shops.find((s) => s.id === shopId);
  const items = await api(
    "GET",
    `chores?status=open&list=shopping${shopId ? `&shop=${shopId}` : ""}`,
  );
  const pick = (id) => {
    id ? localStorage.setItem(SHOP_KEY, id) : localStorage.removeItem(SHOP_KEY);
    refresh();
  };
  const shopChips = h(
    "div.chips.shop-chips",
    h(
      "button.chip",
      { type: "button", "aria-pressed": String(!shop), onclick: () => pick(null) },
      "Whole list",
    ),
    state.shops.map((s) =>
      h(
        "button.chip",
        { type: "button", "aria-pressed": String(s.id === shopId), onclick: () => pick(s.id) },
        `At ${s.name}${s.usual_day ? ` · ${SHOP_DAYS[s.usual_day]}` : ""}`,
      ),
    ),
    h(
      "button.chip",
      { type: "button", onclick: openShopsSheet },
      state.shops.length ? "Shops…" : "+ Add a shop",
    ),
  );
  return render(
    h("h1", "Lists"),
    tabsRow,
    shopChips,
    h(
      "p.sub",
      shop
        ? `What to get at ${shop.name}: its items and the ones for any shop. Tick as you go.`
        : "Things we must buy, by aisle. Tick them off in the shop.",
    ),
    shop
      ? quickAdd("shopping", { shop_id: shop.id }, `Add to ${shop.name}…`)
      : quickAdd("shopping"),
    shop
      ? null
      : h(
          "button.capture-btn",
          { type: "button", onclick: openBuildFromMeals },
          h("span", { "aria-hidden": "true" }, "🥗"),
          " Add what the meal plan needs",
        ),
    items.length
      ? h(`div${shop ? ".at-shop" : ""}`, byAisle(items, listRow))
      : h("p.empty", shop ? `Nothing to get at ${shop.name}.` : "Empty."),
    items.length
      ? h(
          "button.link",
          { onclick: () => shareList(shop ? `${shop.name} list` : "Shopping list", items) },
          "Share list (WhatsApp, Messages…)",
        )
      : null,
    await tickedSection("shopping"),
  );
}

/** Add, rename or remove shops and their usual day. */
function openShopsSheet() {
  const name = h("input", {
    maxlength: 60,
    placeholder: "M&S, Lidl, the corner shop…",
    required: true,
  });
  const day = h(
    "select",
    h("option", { value: "" }, "Any day"),
    Object.entries(SHOP_DAYS).map(([v, l]) => h("option", { value: v }, l)),
  );
  const err = h("p.error");
  const rows = (state.shops ?? []).map((s) =>
    h(
      "li.item",
      h(
        "div.main",
        h("div.title", s.name),
        h("div.meta", s.usual_day ? `Usually ${SHOP_DAYS[s.usual_day]}` : "Any day"),
      ),
      h(
        "button.icon-btn",
        {
          type: "button",
          "aria-label": `Remove ${s.name}`,
          onclick: async () => {
            if (!confirm(`Remove ${s.name}? Its items stay on the list.`)) return;
            await api("DELETE", `shops/${s.id}`);
            closeSheet();
            refresh();
          },
        },
        "🗑",
      ),
    ),
  );
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          try {
            await api("POST", "shops", { name: name.value, usual_day: day.value || null });
            closeSheet();
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", "Shops"),
      rows.length
        ? h("ul.list", rows)
        : h("p.sub", "Add the shops you use; each gets its own view."),
      h("label", "New shop", name),
      h("label", "Usual day", day),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Done"),
        h("button.primary", { type: "submit" }, "Add shop"),
      ),
    ),
  );
}

/**
 * The week's meals as one list (#71): everything the dishes need, by aisle, with what's
 * already in the cupboard or on the list unticked. One tap adds the rest.
 */
async function openBuildFromMeals() {
  const from = h("input", { type: "date", value: localDate() });
  const body = h("div");
  const save = h("button.primary", { type: "submit", disabled: true }, "Add");
  const err = h("p.error");
  let boxes = [];
  const count = () => {
    const n = boxes.filter((b) => b.box.checked).length;
    save.textContent = `Add ${n} ${n === 1 ? "item" : "items"}`;
    save.disabled = n === 0;
  };
  const load = async () => {
    const preview = await api("GET", `shopping/from-meals?from=${from.value}&days=7`);
    boxes = preview.items.map((i) => ({
      item: i,
      box: h("input", { type: "checkbox", checked: !i.have, onchange: count }),
    }));
    body.replaceChildren(
      ...(boxes.length
        ? byAisle(
            boxes.map((b) => ({ ...b.item, category: b.item.category, b })),
            ({ b }) =>
              h(
                "li.item.pick",
                h(
                  "label.inline",
                  b.box,
                  ` ${b.item.name}`,
                  h(
                    "span.meta",
                    b.item.have === "in_stock"
                      ? " · in the cupboard"
                      : b.item.have === "on_list"
                        ? " · already on the list"
                        : b.item.meals > 1
                          ? ` · ${b.item.meals} meals`
                          : "",
                  ),
                ),
              ),
          ).flat()
        : [
            h("p.empty", "No meals planned for those 7 days. Import a meal plan from Today first."),
          ]),
    );
    count();
  };
  from.addEventListener("change", load);
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          save.disabled = true;
          try {
            const picked = boxes
              .filter((b) => b.box.checked)
              .map((b) => ({ title: b.item.name, category: b.item.category }));
            const { added } = await api("POST", "shopping/items", { items: picked });
            closeSheet();
            toast(`Added ${added} to the shopping list`);
            refresh();
          } catch (e) {
            err.textContent = e.message;
            save.disabled = false;
          }
        },
      },
      h("h1", "From the meal plan"),
      h("label", "7 days from", from),
      body,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
  await load();
}

/**
 * Fridge and cupboard (#74): what's in, by aisle. Tap to strike off when it's used;
 * "Low" puts it on the shopping list. Bought items arrive here when ticked in the shop.
 */
async function renderStock(tabsRow) {
  const stock = await api("GET", "stock");
  const input = h("input", {
    maxlength: 120,
    placeholder: "Add something we have…",
    "aria-label": "New stock item",
  });
  const set = async (s, status, done) => {
    const res = await api("PATCH", `stock/${s.id}`, { status });
    if (done) toast(res.added_to_shopping ? `${s.name} is on the shopping list` : done);
    refresh();
  };
  const row = (s) =>
    h(
      `li.item.stock-${s.status}`,
      h(
        "div.main",
        {
          role: "button",
          tabIndex: 0,
          onclick: () => set(s, s.status === "out" ? "in" : "out"),
        },
        h("div.title", s.name),
        h(
          "div.meta",
          { in: "In", low: "Running low", out: "Used up · tap if it's back" }[s.status],
        ),
      ),
      s.status === "in"
        ? h(
            "button.link",
            { type: "button", onclick: () => set(s, "low", "On the shopping list") },
            "Low",
          )
        : null,
      h(
        "button.icon-btn",
        {
          type: "button",
          "aria-label": `Stop keeping ${s.name}`,
          onclick: async () => {
            if (!confirm(`Stop keeping track of ${s.name}?`)) return;
            await api("DELETE", `stock/${s.id}`);
            refresh();
          },
        },
        "🗑",
      ),
    );
  return render(
    h("h1", "Lists"),
    tabsRow,
    h(
      "p.sub",
      "What's in. Bought items arrive here when ticked in the shop. Tap one when it's used up.",
    ),
    h(
      "form.quick-add",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          if (!input.value.trim()) return;
          try {
            await api("POST", "stock", { name: input.value });
            input.value = "";
            await refresh();
          } catch (e) {
            toast(e.message);
          }
        },
      },
      h("div.row", input, h("button.primary", { type: "submit" }, "Add")),
    ),
    stock.length ? byAisle(stock, row) : h("p.empty", "Nothing tracked yet."),
  );
}

/** Items ticked in the last 2 hours can be undone; all ticked items can be cleared. */
async function tickedSection(list) {
  const done = await api("GET", `chores?status=done&list=${list}`);
  if (!done.length) return null;
  const since = Date.now() - 2 * 3600 * 1000;
  const recent = done.filter((c) => Date.parse(c.done_at) >= since);
  return [
    recent.length ? h("h2", "Recently ticked") : null,
    recent.length
      ? h(
          "ul.list.ticked",
          recent.map((c) =>
            h(
              "li.item",
              h("div.main", h("div.title", c.title)),
              h(
                "button.link",
                {
                  "aria-label": `Undo: ${c.title}`,
                  onclick: async () => {
                    await api("POST", `chores/${c.id}/reopen`);
                    refresh();
                  },
                },
                "Undo",
              ),
            ),
          ),
        )
      : null,
    h(
      "button.link",
      {
        onclick: async () => {
          if (!confirm(`Remove ${done.length} ticked item${done.length === 1 ? "" : "s"}?`)) return;
          await api("POST", `chores/clear?list=${list}`);
          toast("Cleared");
          refresh();
        },
      },
      `Clear ticked (${done.length})`,
    ),
  ];
}

/** Edit any list item: title, date, who, which list, private or family. */
function openItemSheet(c) {
  const title = h("input", { maxlength: 120, required: true, value: c.title, id: "ititle" });
  const due = h("input", { type: "date", id: "idue", value: c.due_on || "" });
  const who = personChips(c.assignee_id, { allowNone: true });
  const critical = h("input", { type: "checkbox", checked: Boolean(c.critical) });
  const list = h(
    "select",
    { id: "ilist" },
    LISTS.filter((l) => !["stock", "gifts"].includes(l.id)).map((l) =>
      h("option", { value: l.id, selected: l.id === c.list }, l.label),
    ),
  );
  const mine = c.created_by && c.created_by === state.me.person_id;
  const priv = h("input", { type: "checkbox", id: "ipriv", checked: c.visibility === "private" });
  const repeat = c.list === "chores" ? repeatFields(c.recurrence, c.due_on, () => sync()) : null;
  const dueBox = h("div", h("label", { for: "idue" }, "Date (optional)"), due);
  const sync = () => (dueBox.hidden = Boolean(repeat?.value() ?? c.recurrence));
  sync();
  const err = h("p.error");
  const shopping = c.list === "shopping";
  const aisle = h(
    "select",
    { id: "iaisle" },
    h("option", { value: "" }, "Not sure"),
    Object.entries(AISLES).map(([v, l]) =>
      h("option", { value: v, selected: v === c.category }, l),
    ),
  );
  const shop = h(
    "select",
    { id: "ishop" },
    h("option", { value: "" }, "Any shop"),
    (state.shops ?? []).map((s) =>
      h("option", { value: s.id, selected: s.id === c.shop_id }, s.name),
    ),
  );
  const fields = () => ({
    title: title.value,
    list: list.value,
    due_on: dueBox.hidden ? undefined : due.value || null,
    assignee_id: who.value() || null,
    critical: critical.checked,
    ...(mine ? { visibility: priv.checked ? "private" : "family" } : {}),
    ...(shopping ? { category: aisle.value || null, shop_id: shop.value || null } : {}),
  });
  const was = fields();
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const body = changedOnly(was, fields());
          if (repeat && repeat.value() !== (c.recurrence || ""))
            body.recurrence = repeat.value() || null;
          if (!Object.keys(body).length) return closeSheet();
          try {
            await api("PATCH", `chores/${c.id}`, body);
            closeSheet();
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", "Edit"),
      h("label", { for: "ititle" }, "What"),
      title,
      repeat?.nodes,
      dueBox,
      h("label", "Who"),
      who,
      h("label", { for: "ilist" }, "List"),
      list,
      shopping
        ? [
            h("label", { for: "iaisle" }, "Aisle"),
            aisle,
            h("label", { for: "ishop" }, "Shop"),
            shop,
          ]
        : null,
      mine ? h("label.inline", priv, " Just me (only my phones see it)") : null,
      h("label.check.critical", critical, " ‼️ Critical: keep alerting until it's done"),
      criticalNote(critical, () => [who.value()].filter(Boolean)),
      c.event ? h("p.sub", `Prep for ${c.event.title}`) : null,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, "Save"),
      ),
      historySection("chore", c),
    ),
  );
}

// ---- Routines (M6, #76-#80) ----

const hoursText = (minutes) => {
  const hrs = minutes / 60;
  return hrs >= 1 ? `${Math.round(hrs * 10) / 10} h` : `${minutes} min`;
};

function routineItem(r, people) {
  const next = r.runs.find((x) => !x.done);
  const meta = [
    r.times_per_week === 1 ? "Once a week" : `${r.times_per_week}× a week`,
    r.ready_by_days?.length
      ? `ready by ${r.ready_by_days.map((d) => SHOP_DAYS[d]).join(", ")} ${r.ready_by_time}`
      : r.ready_by_day
        ? `ready by ${SHOP_DAYS[r.ready_by_day]} ${r.ready_by_time}`
        : null,
    `${hoursText(r.run_minutes)} a run`,
    next ? `next: ${dayLabel(next.start_on, "short")}` : null,
    people.get(r.owner_id)?.display_name,
  ];
  return h(
    "li.item",
    { onclick: () => openRoutineSheet(r) },
    h("div.main", h("div.title", r.name), h("div.meta", meta.filter(Boolean).join(" · "))),
  );
}

function openRoutineTemplates() {
  const pick = (body) => async () => {
    try {
      const r = await api("POST", "routines", body);
      closeSheet();
      toast(`${r.name} added`);
      refresh();
    } catch (e) {
      toast(e.message);
    }
  };
  api("GET", "routine-templates").then((templates) =>
    openSheet(
      h("h1", "Add a routine"),
      h("p.sub", "Pick one to start; you can change anything afterwards."),
      h(
        "ul.list",
        templates.map((t) =>
          h(
            "li.item",
            { onclick: pick({ template: t.id, owner_id: state.me.person_id ?? null }) },
            h(
              "div.main",
              h("div.title", t.name),
              h(
                "div.meta",
                [
                  t.times_per_week === 1 ? "Once a week" : `${t.times_per_week}× a week`,
                  t.ready_by_day
                    ? `ready by ${SHOP_DAYS[t.ready_by_day]} ${t.ready_by_time}`
                    : null,
                  t.steps.map((s) => s.name).join(", "),
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
            ),
          ),
        ),
      ),
      h("button", { type: "button", onclick: closeSheet }, "Cancel"),
    ),
  );
}

function openRoutineSheet(r) {
  const name = h("input", { maxlength: 60, value: r.name, required: true });
  const times = h(
    "select",
    [1, 2, 3, 4, 5, 6, 7].map((n) =>
      h("option", { value: n, selected: n === r.times_per_week }, n === 1 ? "Once" : `${n} times`),
    ),
  );
  const picked = new Set(r.ready_by_days ?? (r.ready_by_day ? [r.ready_by_day] : []));
  const dayNote = h("p.sub");
  const showDays = () => {
    const n = picked.size;
    times.closest("label").hidden = n > 1;
    dayNote.textContent =
      n > 1
        ? `One run is planned before each day: ${n} a week.`
        : n === 1
          ? "All the runs are planned in the week before that day."
          : "No day picked: the runs are spread over the week.";
  };
  const day = h(
    "div.day-picks",
    { role: "group", "aria-label": "Ready by which days" },
    Object.entries(SHOP_DAYS).map(([v, l]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": String(picked.has(v)),
          onclick: (ev) => {
            picked.has(v) ? picked.delete(v) : picked.add(v);
            ev.currentTarget.setAttribute("aria-pressed", String(picked.has(v)));
            showDays();
          },
        },
        l,
      ),
    ),
  );
  const time = h("input", { type: "time", value: r.ready_by_time });
  const owner = h(
    "select",
    h("option", { value: "" }, "Anyone"),
    state.household.people.map((p) =>
      h("option", { value: p.id, selected: p.id === r.owner_id }, p.display_name),
    ),
  );
  const stepRows = r.steps.map((s) => {
    const hours = h("input", {
      type: "number",
      min: 0.1,
      step: "any",
      inputmode: "decimal",
      value: s.minutes / 60,
    });
    const withRes =
      s.resource != null
        ? h("input", {
            type: "number",
            min: 0.1,
            step: "any",
            inputmode: "decimal",
            value: s.minutes_with / 60,
          })
        : null;
    return { s, hours, withRes };
  });
  const err = h("p.error");
  setTimeout(showDays);
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const mins = (input) => Math.max(1, Math.round(Number(input.value) * 60));
          try {
            await api("PATCH", `routines/${r.id}`, {
              name: name.value,
              times_per_week: Number(times.value),
              ready_by_days: Object.keys(SHOP_DAYS).filter((d) => picked.has(d)),
              ready_by_time: time.value || "18:00",
              owner_id: owner.value || null,
              steps: stepRows.map(({ s, hours, withRes }) =>
                withRes
                  ? {
                      name: s.name,
                      minutes: mins(hours),
                      resource: s.resource,
                      minutes_with: mins(withRes),
                    }
                  : { name: s.name, minutes: mins(hours) },
              ),
            });
            closeSheet();
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", r.name),
      h("label", "Name", name),
      h("label", "How often each week", times),
      h("div.field", h("span.label", "Ready by (tap one or more days)"), day, dayNote),
      h("label", "At", time),
      h("label", "Whose job", owner),
      h("h2", "Steps (hours)"),
      stepRows.map(({ s, hours, withRes }) =>
        h(
          "div.row",
          h("label", s.name, hours),
          withRes
            ? h("label", `with the ${s.resource === "dryer" ? "dryer" : s.resource}`, withRes)
            : null,
        ),
      ),
      h(
        "p.sub",
        "Runs are planned on quieter days so they finish in time, and move if the calendar fills up.",
      ),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h(
          "button.danger",
          {
            type: "button",
            onclick: async () => {
              if (!confirm(`Remove ${r.name} and its planned runs?`)) return;
              await api("DELETE", `routines/${r.id}`);
              closeSheet();
              refresh();
            },
          },
          "Remove",
        ),
        h("button.primary", { type: "submit" }, "Save"),
      ),
    ),
  );
}

/** Family → Home: equipment the plans depend on (#77). */
function homeEquipment({ resources, suggestions }) {
  return [
    resources.length
      ? h(
          "ul.list",
          resources.map((x) =>
            h(
              "li.item",
              h(
                "div.main",
                h("div.title", x.name),
                h("div.meta", x.available ? "Working" : "Off: plans allow for it"),
              ),
              h("input", {
                type: "checkbox",
                checked: x.available,
                "aria-label": `${x.name} available`,
                onchange: async (ev) => {
                  await api("PATCH", `resources/${x.id}`, { available: ev.target.checked });
                  refresh();
                },
              }),
            ),
          ),
        )
      : h("p.sub", "Say what equipment you have; a broken dryer means longer drying."),
    suggestions.map((s) =>
      h(
        "button.link",
        {
          onclick: async () => {
            await api("POST", "resources", s);
            refresh();
          },
        },
        `+ ${s.name}`,
      ),
    ),
  ];
}

/** Family → Add Alexa (M8): makes the address the Alexa skill sends requests to. */
async function openAlexaSheet() {
  if (!confirm("Make a new Alexa link? It works like a password: keep it to the skill console."))
    return;
  try {
    const { endpoint } = await api("POST", "alexa/link");
    const box = h("textarea", { rows: 3, readonly: true }, endpoint);
    openSheet(
      h("h1", "Add Alexa"),
      h(
        "p.sub",
        "In the Alexa Developer Console, set the skill's HTTPS endpoint to this address. It's shown only once. Remove Alexa from Devices to cut it off.",
      ),
      box,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(endpoint);
                toast("Copied");
              } catch {
                box.select();
              }
            },
          },
          "Copy",
        ),
        h(
          "button.primary",
          {
            type: "button",
            onclick: () => {
              closeSheet();
              refresh();
            },
          },
          "Done",
        ),
      ),
    );
  } catch (e) {
    toast(e.message);
  }
}

function guestEnd(iso) {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz(),
  }).format(new Date(iso));
}

/** Family → Add a TV (#23): the TV shows a code; type it here. */
function openTvPairSheet() {
  const code = h("input", {
    inputmode: "numeric",
    maxlength: 6,
    pattern: "[0-9]{6}",
    placeholder: "123456",
    required: true,
  });
  const name = h("input", { value: "Living room TV", maxlength: 60, required: true });
  // A guest TV (a holiday rental, a friend's house): shows only what's sent, until a set time.
  const pad = (n) => String(n).padStart(2, "0");
  const later = new Date(Date.now() + 7 * 864e5);
  const guestDate = h("input", {
    type: "date",
    value: `${later.getFullYear()}-${pad(later.getMonth() + 1)}-${pad(later.getDate())}`,
  });
  const guestTime = h("input", { type: "time", value: "11:00" });
  const guestBox = h(
    "div.guest-tv",
    { hidden: true },
    h("label", "Until", h("span.quiet-times", guestDate, guestTime)),
    h(
      "small.muted",
      "A guest TV sees nothing of your family: no calendar, names, lists or Library. It only shows what you send it from a phone, and at this time its key stops working and it's removed. You can change this time later: Family → Devices.",
    ),
  );
  const guest = h("input", {
    type: "checkbox",
    onchange: () => {
      guestBox.hidden = !guest.checked;
      if (guest.checked && name.value === "Living room TV") name.value = "Holiday TV";
    },
  });
  const err = h("p.error");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          try {
            let guestUntil;
            if (guest.checked) {
              if (!guestDate.value) throw new Error("Pick when it ends");
              guestUntil = zonedInstant(guestDate.value, guestTime.value || "11:00");
            }
            await api("POST", "pair/tv/confirm", {
              code: code.value.trim(),
              name: name.value,
              guest_until: guestUntil,
            });
            closeSheet();
            toast(
              guestUntil
                ? "Guest TV added. Send it something from the Library."
                : "TV added. It will show your day in a few seconds.",
            );
            setTimeout(refresh, 5000);
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", "Add a TV"),
      h(
        "p.sub",
        "On the TV, open OpenBaya (or the browser at this hub's address plus /tv). It shows a 6-digit code.",
      ),
      h("label", "Code on the TV", code),
      h("label", "Name", name),
      h("label.check", guest, " Guest TV (temporary, sees nothing of the family)"),
      guestBox,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, "Add TV"),
      ),
    ),
  );
}

/** Family → Rename: what the household is called. */
function openRenameSheet(current) {
  const name = h("input", { id: "hhname", value: current, maxlength: 60, required: true });
  const err = h("p.error");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          if (!name.value.trim()) return;
          try {
            await api("PATCH", "household", { name: name.value.trim() });
            closeSheet();
            toast("Renamed");
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", "The family's name"),
      h("label", { for: "hhname" }, "Name"),
      name,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, "Save"),
      ),
    ),
  );
}

async function renderFamily() {
  const [, sources, rules, routines, equipment] = await Promise.all([
    loadHousehold(),
    api("GET", "sources"),
    api("GET", "rules"),
    api("GET", "routines"),
    api("GET", "resources"),
  ]);
  const push = await pushStatus();
  const hh = state.household;
  const people = peopleById();
  render(
    h(
      "h1",
      hh.name,
      " ",
      h(
        "button.link.rename",
        {
          type: "button",
          "aria-label": "Rename the family",
          onclick: () => openRenameSheet(hh.name),
        },
        "Rename",
      ),
    ),
    h("p.sub", `Times shown in ${hh.timezone}`),
    h(
      "div.segmented",
      { role: "group", "aria-label": "Time format" },
      ...[
        ["12h", "2:30 pm"],
        ["24h", "14:30"],
      ].map(([value, label]) =>
        h(
          "button",
          {
            type: "button",
            "aria-pressed": String((hh.clock || "12h") === value),
            onclick: async () => {
              await api("PATCH", "household", { clock: value }).catch((e) => toast(e.message));
              refresh();
            },
          },
          label,
        ),
      ),
    ),
    hh.devices.some((d) => d.kind === "tv")
      ? h(
          "label.tv-theme",
          "TV theme ",
          h(
            "select",
            {
              onchange: async (ev) => {
                await api("PATCH", "household", { tv_theme: ev.target.value }).catch((e) =>
                  toast(e.message),
                );
                toast("The TV changes at its next refresh");
                refresh();
              },
            },
            [
              ["forest", "Forest"],
              ["ocean", "Ocean"],
              ["sunset", "Sunset"],
              ["blossom", "Blossom (light)"],
              ["meadow", "Meadow (light)"],
              ["midnight", "Midnight"],
              ["money", "Money (green)"],
              ["emerald", "Emerald (light)"],
              ["graphite", "Graphite (dark)"],
              ["editorial", "Editorial (light)"],
              ["editorial-night", "Editorial night (dark)"],
            ].map(([v, l]) =>
              h("option", { value: v, selected: (hh.tv_theme || "forest") === v }, l),
            ),
          ),
        )
      : null,
    h("h2", "People"),
    h(
      "ul.list",
      hh.people.map((p) =>
        h(
          "li.item.tappable",
          { onclick: () => openPersonSheet(p), role: "button", tabindex: 0 },
          h("span.dot", { style: { background: p.colour } }),
          h(
            "div.main",
            h("div.title", p.display_name),
            h("div.meta", p.role === "child" ? "Child" : "Adult"),
          ),
          h("span.chev", { "aria-hidden": "true" }, "›"),
        ),
      ),
    ),
    h("button.link", { onclick: () => openPersonSheet() }, "+ Add a person"),
    h("h2", "Devices"),
    h(
      "ul.list",
      hh.devices.map((d) =>
        h(
          "li.item.tappable",
          { onclick: () => openDeviceSheet(d), role: "button", tabindex: 0 },
          h(
            "span",
            { "aria-hidden": "true" },
            { phone: "📱", tv: "📺", speaker: "🔊" }[d.kind] || "•",
          ),
          h(
            "div.main",
            h(
              "div.title",
              d.name,
              d.id === state.me.device_id ? " (this one)" : "",
              d.is_primary ? h("span.badge", "Primary") : null,
            ),
            h(
              "div.meta",
              [
                d.guest ? `guest until ${guestEnd(d.expires_at)}` : null,
                d.guest ? null : people.get(d.person_id)?.display_name || "Shared",
                d.notifications ? "notifications on" : null,
                d.last_seen_at
                  ? `seen ${dayLabel(localDate(d.last_seen_at), "short").toLowerCase()}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        ),
      ),
    ),
    h("button.link", { onclick: openPairSheet }, "+ Add a device"),
    h("button.link", { onclick: openTvPairSheet }, "+ Add a TV"),
    h("button.link", { onclick: openAlexaSheet }, "+ Add Alexa"),
    /iPhone|iPad/.test(navigator.userAgent) || location.search.includes("ios")
      ? h("button.link", { onclick: openShareLinkSheet }, "+ iPhone Share menu")
      : null,
    h("h2", "Calendars"),
    sources.length
      ? h(
          "ul.list",
          sources.map((s) =>
            h(
              "li.item",
              h(
                "div.main",
                h("div.title", s.name),
                h(
                  "div.meta",
                  s.last_error
                    ? `Problem: ${s.last_error}`
                    : s.last_synced_at
                      ? `Synced ${clock(s.last_synced_at)} ${dayLabel(localDate(s.last_synced_at), "short").toLowerCase()}`
                      : "Not synced yet",
                  people.get(s.person_id) ? ` · ${people.get(s.person_id).display_name}` : "",
                ),
              ),
              h(
                "button.icon-btn",
                {
                  "aria-label": `Sync ${s.name} now`,
                  onclick: async (ev) => {
                    ev.target.disabled = true;
                    await api("POST", `sources/${s.id}/sync`).catch((e) => toast(e.message));
                    refresh();
                  },
                },
                "↻",
              ),
              h(
                "button.icon-btn",
                {
                  "aria-label": `Remove ${s.name}`,
                  onclick: async () => {
                    if (confirm(`Remove "${s.name}" and its events?`)) {
                      await api("DELETE", `sources/${s.id}`);
                      refresh();
                    }
                  },
                },
                "🗑",
              ),
            ),
          ),
        )
      : h(
          "p.empty",
          "No calendars yet. Add a school, bin collection or holiday feed (an .ics link).",
        ),
    h("button.link", { onclick: openIcloudSheet }, "+ Add iCloud calendars"),
    h("button.link", { onclick: openSourceSheet }, "+ Add a calendar link"),
    h("h2", "School lunches"),
    menusSection(),
    h("h2", "Routines"),
    routines.length
      ? h(
          "ul.list",
          routines.map((r) => routineItem(r, people)),
        )
      : h("p.empty", "Wash, uniforms, bedding: planned backwards so they're ready in time."),
    h("button.link", { onclick: openRoutineTemplates }, "+ Add a routine"),
    h("h2", "Home"),
    homeEquipment(equipment),
    h("h2", "Reminders"),
    h("ul.list", rules.map(ruleItem)),
    paymentSettings(),
    criticalSettings(),
    h(
      "p.sub",
      push === "on"
        ? "Reminders go to the phones that have notifications on."
        : "Turn on notifications below to get these on this phone.",
    ),
    h("h2", "This device"),
    notificationControls(push),
    h(
      "button.danger",
      {
        onclick: async () => {
          if (!confirm("Unpair this device? You'll need a code to join again.")) return;
          await (await browserSubscription())?.unsubscribe().catch(() => {});
          await api("DELETE", `devices/${state.me.device_id}`).catch(() => {});
          localStorage.removeItem(TOKEN_KEY);
          location.hash = "";
          location.reload();
        },
      },
      "Unpair this device",
    ),
    testingSection(hh),
    hh.devices?.find((d) => d.id === state.me.device_id)?.is_primary ? factoryResetBox(hh) : null,
  );
}

const MENU_DAYS = [
  ["mon", "Monday"],
  ["tue", "Tuesday"],
  ["wed", "Wednesday"],
  ["thu", "Thursday"],
  ["fri", "Friday"],
];

/** Family → School lunches: each menu, how many packed lunches it plans, edit or remove. */
function menusSection() {
  const box = h("div.menus");
  const draw = (menus) =>
    box.replaceChildren(
      menus.length
        ? h(
            "ul.list",
            menus.map((m) =>
              h(
                "li.item",
                h(
                  "div.main",
                  h("div.title", m.name),
                  h(
                    "div.meta",
                    `${m.weeks.length} week${m.weeks.length === 1 ? "" : "s"} · ${m.schedule.length} weeks planned · packed lunch on ${
                      m.weeks.map((w) => w.packed.length).reduce((a, b) => a + b, 0) || "no"
                    } day${m.weeks.map((w) => w.packed.length).reduce((a, b) => a + b, 0) === 1 ? "" : "s"} a cycle`,
                  ),
                ),
                h("button", { type: "button", onclick: () => openMenuSheet(m) }, "Edit"),
              ),
            ),
          )
        : h(
            "p.empty",
            "Open the school's lunch menu PDF with + then Photo or PDF, then tick the days that need a packed lunch.",
          ),
      h(
        "button.link",
        {
          onclick: () =>
            openMenuSheet({
              name: "School lunch",
              weeks: [1, 2].map((n) => ({
                label: `Week ${n}`,
                days: Object.fromEntries(MENU_DAYS.map(([d]) => [d, []])),
                packed: [],
              })),
              schedule: [],
              specials: [],
              for_ids: null,
            }),
        },
        "+ Add a menu by hand",
      ),
    );
  api("GET", "school-menus")
    .then(draw)
    .catch(() => box.replaceChildren(h("p.empty", "Couldn't load the menus.")));
  return box;
}

/**
 * A school lunch menu: each week's dishes by day with a Packed lunch tick, which week runs
 * from which Monday (swap two weeks by changing them here), and special days that replace
 * the usual menu. Saving puts the packed lunches on the calendar; the menu itself goes under
 * its own kind, "School menu", which is hidden until switched on.
 */
function openMenuSheet(menu) {
  const isEdit = Boolean(menu.id);
  const kids = state.household.people.filter((p) => p.role === "child").map((p) => p.id);
  const who = personChips(menu.for_ids ?? (kids.length ? kids : []), { multi: true });
  const name = h("input", { value: menu.name, maxlength: 80, id: "mname" });
  const err = h("p.error");

  const weeks = menu.weeks.map((w) => ({
    label: h("input.menu-week-label", { value: w.label, maxlength: 40, "aria-label": "Week name" }),
    days: MENU_DAYS.map(([d, dayName]) => ({
      d,
      dishes: h(
        "textarea.menu-dishes",
        {
          rows: 2,
          "aria-label": `${w.label} ${dayName}`,
          placeholder: "One dish a line",
        },
        (w.days[d] ?? []).join("\n"),
      ),
      packed: h("input", { type: "checkbox", checked: w.packed.includes(d) }),
      dayName,
    })),
  }));
  const weekOptions = (sel) =>
    weeks.map((w, i) => h("option", { value: String(i), selected: i === sel }, w.label.value));

  // Which week runs from which Monday.
  const runs = h("ul.menu-runs");
  const runRow = (start, week, warn) => {
    const date = h("input", { type: "date", value: start, "aria-label": "Week starting" });
    const pick = h("select", { "aria-label": "Which menu week" }, weekOptions(week));
    const note = h("span.sub.warn", warn || "");
    const check = () => {
      const d = date.value && new Date(`${date.value}T12:00:00Z`).getUTCDay();
      note.textContent = date.value && d !== 1 ? "Not a Monday: check this date" : warn || "";
    };
    date.onchange = check;
    check();
    const row = h(
      "li.menu-run",
      date,
      pick,
      h(
        "button.icon",
        { type: "button", "aria-label": "Remove this week", onclick: () => row.remove() },
        "✕",
      ),
      note,
    );
    row.read = () => (date.value ? { start: date.value, week: Number(pick.value) } : null);
    return row;
  };
  for (const r of menu.schedule)
    runs.append(
      runRow(
        r.start,
        r.week,
        r.not_monday ? `Printed as ${r.printed}, not a Monday: check it` : "",
      ),
    );
  const until = h("input", { type: "date", "aria-label": "Repeat until" });
  const fill = () => {
    const rows = [...runs.children].map((r) => r.read()).filter(Boolean);
    const last = rows.sort((a, b) => a.start.localeCompare(b.start)).pop();
    if (!last || !until.value) return toast("Add the first week and an end date");
    let start = addDays(last.start, 7);
    let week = (last.week + 1) % weeks.length;
    for (let n = 0; start <= until.value && n < 52; n++) {
      runs.append(runRow(start, week));
      start = addDays(start, 7);
      week = (week + 1) % weeks.length;
    }
  };

  // Special days: their own dishes, and their own packed lunch tick.
  const specials = h("ul.menu-specials");
  const specialRow = (sp) => {
    const date = h("input", { type: "date", value: sp.date ?? "", "aria-label": "Special day" });
    const dishes = h(
      "textarea.menu-dishes",
      {
        rows: 2,
        placeholder: "The special menu, one dish a line",
      },
      (sp.dishes ?? []).join("\n"),
    );
    const packed = h("input", { type: "checkbox", checked: Boolean(sp.packed) });
    const row = h(
      "li.menu-special",
      date,
      dishes,
      h("label.inline", packed, " Packed lunch"),
      h(
        "button.icon",
        { type: "button", "aria-label": "Remove this day", onclick: () => row.remove() },
        "✕",
      ),
    );
    row.read = () =>
      date.value ? { date: date.value, dishes: lines(dishes.value), packed: packed.checked } : null;
    return row;
  };
  const lines = (v) =>
    v
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
  for (const sp of menu.specials ?? []) specials.append(specialRow(sp));

  const save = h("button.primary", { type: "submit" }, isEdit ? "Save" : "Save the menu");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          const body = {
            name: name.value,
            for_ids: who.value(),
            weeks: weeks.map((w) => ({
              label: w.label.value || "Week",
              days: Object.fromEntries(w.days.map((x) => [x.d, lines(x.dishes.value)])),
              packed: w.days.filter((x) => x.packed.checked).map((x) => x.d),
            })),
            schedule: [...runs.children].map((r) => r.read()).filter(Boolean),
            specials: [...specials.children].map((r) => r.read()).filter(Boolean),
          };
          save.disabled = true;
          try {
            const r = await api(
              isEdit ? "PATCH" : "POST",
              isEdit ? `school-menus/${menu.id}` : "school-menus",
              body,
            );
            closeSheet();
            toast(
              r.planned.packed
                ? `Saved: ${r.planned.packed} packed lunch${r.planned.packed === 1 ? "" : "es"} on the calendar`
                : "Saved. No packed lunches ticked yet",
            );
            refresh();
          } catch (e) {
            err.textContent = e.message;
            save.disabled = false;
          }
        },
      },
      h("h1", isEdit ? "School lunch menu" : "Check the lunch menu"),
      h(
        "p.sub",
        "Tick the days that need a packed lunch. Those go on the calendar, with a reminder the evening before (Family → Reminders → Packed lunch tomorrow). The menu itself is kept under School menu, hidden until you switch it on in Show or hide kinds.",
      ),
      h("label", { for: "mname" }, "Name"),
      name,
      h("label", "Packed lunches are for"),
      who,
      weeks.map((w) =>
        h(
          "fieldset.menu-week",
          h("legend", w.label),
          w.days.map((x) =>
            h(
              "div.menu-day",
              h(
                "div.menu-day-head",
                h("b", x.dayName),
                h("label.inline", x.packed, " Packed lunch"),
              ),
              x.dishes,
            ),
          ),
        ),
      ),
      h("h2", "Which week runs when"),
      h(
        "p.sub",
        "Each Monday and the menu week it runs. If the school swaps two weeks, change them here. Term holidays from your term dates are skipped.",
      ),
      runs,
      h(
        "div.row",
        h("button", { type: "button", onclick: () => runs.append(runRow("", 0)) }, "+ Add a week"),
      ),
      h("label", "Repeat the weeks in turn until"),
      h("div.row", until, h("button", { type: "button", onclick: fill }, "Fill in")),
      h("h2", "Special days"),
      h(
        "p.sub",
        "A day the school changes the menu, such as Christmas lunch. It replaces that day's usual menu.",
      ),
      specials,
      h(
        "button.link",
        { type: "button", onclick: () => specials.append(specialRow({})) },
        "+ Add a special day",
      ),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        isEdit
          ? h(
              "button.danger",
              {
                type: "button",
                onclick: async () => {
                  if (!confirm(`Remove "${menu.name}" and its packed lunches from the calendar?`))
                    return;
                  await api("DELETE", `school-menus/${menu.id}`);
                  closeSheet();
                  refresh();
                },
              },
              "Remove",
            )
          : h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
}

/**
 * Family → Testing: harmless test messages anyone can send to check every part works:
 * each phone, each person, a critical alert, the Echos, the TV and the hub itself.
 */
function testingSection(hh) {
  const people = peopleById();
  /** A button that runs a test and shows ✅ or ❌ with a plain-English result beside it. */
  const testButton = (label, run) => {
    const out = h("span.test-result", { role: "status" });
    const btn = h(
      "button.test-btn",
      {
        type: "button",
        onclick: async () => {
          btn.disabled = true;
          out.className = "test-result";
          out.textContent = "Sending…";
          try {
            out.textContent = `✅ ${await run()}`;
            out.classList.add("ok");
          } catch (e) {
            out.textContent = `❌ ${e.message}`;
            out.classList.add("bad");
          } finally {
            btn.disabled = false;
          }
        },
      },
      label,
    );
    return h("div.test-row", btn, out);
  };
  const ago = (iso) => {
    if (!iso) return "never";
    const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (mins < 2) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    return hrs < 48 ? `${hrs} h ago` : `${Math.round(hrs / 24)} days ago`;
  };
  const phones = hh.devices.filter((d) => d.kind === "phone");
  const others = hh.devices.filter((d) => d.kind !== "phone");
  const pickPerson = h(
    "select",
    { "aria-label": "Who to send the test alert to" },
    h("option", { value: "" }, "The adults"),
    hh.people.map((p) => h("option", { value: p.id }, p.display_name)),
  );
  const block = (icon, title, sub, ...body) =>
    h("div.test-block", h("h3", `${icon} ${title}`), sub ? h("p.sub", sub) : null, ...body);

  return h(
    "section.testing",
    h("h2", "Testing"),
    h(
      "p.sub",
      "Send harmless test messages to check everything works. Nothing is added to your calendar or lists.",
    ),
    block(
      "🌐",
      "The hub",
      "Checks the hub and its database are up.",
      testButton("Check the hub", async () => {
        const r = await fetch("/health").then((x) => x.json());
        if (r.status !== "ok" || r.db !== "ok")
          throw new Error("The hub or its database isn't answering");
        return "The hub and its database are working";
      }),
    ),
    block(
      "📱",
      "Each phone",
      "Sends a test notification to one phone. If it doesn't arrive, turn notifications on from that phone: Family → This device.",
      phones.length
        ? phones.map((d) =>
            h(
              "div.test-device",
              h(
                "div",
                h("b", d.name, d.id === state.me.device_id ? " (this one)" : ""),
                h(
                  "small",
                  [
                    people.get(d.person_id)?.display_name ?? "Shared",
                    d.notifications ? "🔔 notifications on" : "🔕 notifications off",
                    `last used ${ago(d.last_seen_at)}`,
                  ].join(" · "),
                ),
              ),
              testButton("Send a test", async () => {
                const r = await api("POST", `devices/${d.id}/test`);
                if (!r.sent)
                  throw new Error(
                    "It didn't go through. Turn notifications off and on again on that phone",
                  );
                return `Sent. Check ${d.name}`;
              }),
            ),
          )
        : h("p.empty", "No phones paired yet."),
    ),
    block(
      "👤",
      "Each person",
      "Sends a test to every phone that belongs to that person, the way their reminders travel.",
      hh.people.map((p) =>
        h(
          "div.test-device",
          h("div", h("b", p.display_name), h("small", p.role === "child" ? "Child" : "Adult")),
          testButton(`Send to ${p.display_name}`, async () => {
            const r = await api("POST", `people/${p.id}/test`);
            return `Sent to ${r.sent} phone${r.sent === 1 ? "" : "s"}`;
          }),
        ),
      ),
    ),
    block(
      "‼️",
      "A critical alert",
      `A real critical alert, marked as a test. It repeats up to ${hh.alert_repeats ?? 10} times, every ${(hh.alert_gap ?? 30) < 60 ? `${hh.alert_gap ?? 30} seconds` : `${(hh.alert_gap ?? 30) / 60} min`}, until someone taps Got it.`,
      h("label", "Send it to ", pickPerson),
      testButton("Start a test alert", async () => {
        const r = await api("POST", "alerts/test", { person_id: pickPerson.value || undefined });
        if (!r.to.length || !r.sent)
          throw new Error(
            "No phone got it: nobody it went to has notifications on. Tap Got it on Today to clear it",
          );
        return `Alerting ${r.to.join(" and ")}. Tap Got it to stop`;
      }),
    ),
    block(
      "🔊",
      "The Echos",
      "Lights up the yellow ring and says a test sentence out loud, if Alexa is set up.",
      testButton("Test the Echos", async () => {
        const r = await api("POST", "voice/test");
        const parts = [
          r.yellow === "ok" ? "yellow light sent" : `yellow light: ${r.yellow}`,
          r.voice === "ok" ? "spoken out loud" : `spoken: ${r.voice}`,
        ];
        if (r.yellow !== "ok" && r.voice !== "ok") throw new Error(parts.join(", "));
        return parts.join(", ");
      }),
    ),
    block(
      "📺",
      "TV and speakers",
      "A TV checks in by itself every few minutes. If it says more than 15 min, reload the page on the TV.",
      others.length
        ? others.map((d) => {
            const fresh = d.last_seen_at && Date.now() - Date.parse(d.last_seen_at) < 15 * 60000;
            return h(
              "div.test-device",
              h(
                "div",
                h("b", `${{ tv: "📺", speaker: "🔊" }[d.kind] || "•"} ${d.name}`),
                h("small", `${fresh ? "✅" : "⚠️"} last checked in ${ago(d.last_seen_at)}`),
              ),
            );
          })
        : h("p.empty", "No TV or speaker paired."),
    ),
  );
}

/**
 * Reset, two ways: clear the family's data but keep the setup and pairings, or a factory reset
 * that deletes everything on the hub and every pairing, back to first-run setup.
 */
function factoryResetBox(hh) {
  return h(
    "details.danger-zone",
    h("summary", "Reset"),
    h("h3", "Clear family data"),
    h(
      "p.sub",
      "Deletes events, chores, the car park, shopping, fridge and cupboard, the thinking leaf, gifts, meals, routines and past notifications. Keeps the family, every paired phone, TV and Alexa, calendar links (they load again), reminder settings and shops. This can't be undone.",
    ),
    h(
      "button.danger",
      {
        type: "button",
        onclick: async () => {
          const said = prompt(`To clear the family's data, type the household's name: ${hh.name}`);
          if (said === null) return;
          if (said.trim().toLowerCase() !== hh.name.trim().toLowerCase())
            return toast("The name didn't match. Nothing was deleted.");
          try {
            await api("POST", "household/clear", { confirm: said });
            toast("Family data cleared. Setup and devices are kept.");
            refresh();
          } catch (e) {
            toast(e.message);
          }
        },
      },
      "Clear family data",
    ),
    h("h3", "Factory reset"),
    h(
      "p.sub",
      "Deletes everything: people, events, lists, meals, gifts, calendars, reminders, and every paired phone, TV and Alexa. You start again from setup, with the setup key. Settings kept by Cloudflare (Alexa and Voice Monkey keys) stay. This can't be undone.",
    ),
    h(
      "button.danger",
      {
        type: "button",
        onclick: async () => {
          const said = prompt(`To delete everything, type the household's name: ${hh.name}`);
          if (said === null) return;
          if (said.trim().toLowerCase() !== hh.name.trim().toLowerCase())
            return toast("The name didn't match. Nothing was deleted.");
          try {
            await api("DELETE", "household", { confirm: said });
            await (await browserSubscription())?.unsubscribe().catch(() => {});
            localStorage.clear();
            location.hash = "";
            location.reload();
          } catch (e) {
            toast(e.message);
          }
        },
      },
      "Delete everything and start again",
    ),
  );
}

// ---------- Reminder rules (issue #18) ----------

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"];
const ALL_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

function daysLabel(days) {
  const set = new Set(days);
  if (ALL_DAYS.every((d) => set.has(d))) return "every day";
  if (set.size === 5 && WEEKDAYS.every((d) => set.has(d))) return "weekdays";
  if (set.size === 2 && set.has("sat") && set.has("sun")) return "weekends";
  return ALL_DAYS.filter((d) => set.has(d))
    .map((d) => d[0].toUpperCase() + d.slice(1))
    .join(", ");
}

/**
 * A reminder rule in Family. Changes save quietly in place: the page is never redrawn, so an
 * open time picker, an open panel and the scroll position all stay put. Times and numbers wait
 * until you stop changing them (some phones report every step of a scrolling picker).
 * Turning a rule on or off redraws just that row, as it shows or hides its settings.
 */
function ruleItem(rule) {
  let el;
  let pending = {};
  let timer = null;
  const flush = async () => {
    const patch = pending;
    pending = {};
    if (!Object.keys(patch).length) return;
    try {
      const updated = await api("PATCH", `rules/${rule.id}`, patch);
      if ("enabled" in patch) {
        const open = el.querySelector("details")?.open;
        const fresh = ruleItem(updated);
        const details = fresh.querySelector("details");
        if (open && details) details.open = true;
        el.replaceWith(fresh);
        el = fresh;
      } else Object.assign(rule, updated);
      toast("Saved");
    } catch (err) {
      toast(err.message);
    }
  };
  const save = (patch) => {
    for (const [k, v] of Object.entries(patch))
      pending[k] =
        v && typeof v === "object" && !Array.isArray(v) ? { ...(pending[k] || {}), ...v } : v;
    clearTimeout(timer);
    if ("enabled" in patch) flush();
    else timer = setTimeout(flush, 900);
  };
  el = ruleRow(rule, save);
  return el;
}

function ruleRow(rule, save) {
  const t = rule.trigger;
  if (t.when === "lookahead") return lookaheadItem(rule, save);
  if (t.when === "school.pickup")
    return h(
      "li.item",
      h("input", {
        type: "checkbox",
        checked: rule.enabled,
        "aria-label": `${rule.name} on`,
        onchange: (ev) => save({ enabled: ev.target.checked }),
      }),
      h(
        "div.main",
        h("div.title", rule.name),
        h("div.meta", "On school days from the term dates (not holidays), to the adults"),
        rule.enabled
          ? h(
              "span.rule-when",
              h("input", {
                type: "time",
                value: t.time,
                "aria-label": "Pick-up time",
                onchange: (ev) => ev.target.value && save({ time: ev.target.value }),
              }),
              h(
                "select",
                {
                  "aria-label": "How long before",
                  onchange: (ev) => save({ minutes: Number(ev.target.value) }),
                },
                [0, 15, 30, 60].map((m) =>
                  h(
                    "option",
                    { value: String(m), selected: m === t.minutes },
                    m ? (m === 60 ? "1 hour before" : `${m} min before`) : "At pick-up",
                  ),
                ),
              ),
            )
          : null,
      ),
    );
  const detail =
    t.when === "event.before"
      ? h(
          "select",
          {
            "aria-label": "How long before",
            onchange: (ev) => save({ minutes: Number(ev.target.value) }),
          },
          [5, 10, 15, 30, 60, 120].map((m) =>
            h(
              "option",
              { value: String(m), selected: m === t.minutes },
              m >= 60 ? `${m / 60} hour${m === 60 ? "" : "s"} before` : `${m} min before`,
            ),
          ),
        )
      : h(
          "span.rule-when",
          h("input", {
            type: "time",
            value: t.time,
            "aria-label": "Time",
            onchange: (ev) => ev.target.value && save({ time: ev.target.value }),
          }),
          t.days &&
            h(
              "select",
              {
                "aria-label": "Which days",
                onchange: (ev) =>
                  save({ days: ev.target.value === "weekdays" ? WEEKDAYS : ALL_DAYS }),
              },
              h(
                "option",
                { value: "weekdays", selected: daysLabel(t.days) === "weekdays" },
                "Weekdays",
              ),
              h(
                "option",
                { value: "every", selected: daysLabel(t.days) === "every day" },
                "Every day",
              ),
            ),
        );
  const meta = {
    "event.before": "To whoever the event is for (adults for shared and children's events)",
    daily: `Today's plan for everyone, ${t.days && daysLabel(t.days)}`,
    "bins.evening": "The evening before a collection: which bins go out",
    "packed.evening":
      "The evening before a packed-lunch day from the school menu, to the adults (and the Echo)",
    renewal: `Renewals ${(t.days_before ?? []).join(", ")} days ahead, to the adults`,
    "prep.due": "Prep and car park items due that day, to whoever they're for",
    "calendar.ending": "When the bin or festival calendar is running out, to the adults",
    "school.pickup": "On school days from the term dates (not holidays), to the adults",
  }[t.when];
  return h(
    "li.item",
    h("input", {
      type: "checkbox",
      checked: rule.enabled,
      "aria-label": `${rule.name} on`,
      onchange: (ev) => save({ enabled: ev.target.checked }),
    }),
    h("div.main", h("div.title", rule.name), h("div.meta", meta), rule.enabled ? detail : null),
  );
}

// ---------- Notifications (Web Push, issue #17) ----------

const isStandalone = () =>
  navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

async function browserSubscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** "install" (iPhone needs the Home Screen app), "unsupported", "blocked", "on" or "off". */
async function pushStatus() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
    return /iPhone|iPad|iPod/.test(navigator.userAgent) && !isStandalone()
      ? "install"
      : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const mine = state.household.devices.find((d) => d.id === state.me.device_id);
  const sub = await browserSubscription().catch(() => null);
  return sub && mine?.notifications ? "on" : "off";
}

function base64UrlToBytes(value) {
  const bin = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function turnOnNotifications() {
  const { key } = await api("GET", "push/vapid-key");
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error(`Notifications weren't allowed. ${allowHelp()}`);
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const serverKey = base64UrlToBytes(key);
  const sameKey = (s) =>
    s.options.applicationServerKey &&
    new Uint8Array(s.options.applicationServerKey).every((b, i) => b === serverKey[i]);
  if (sub && !sameKey(sub)) {
    await sub.unsubscribe(); // the hub's keys changed; old subscriptions can't be used
    sub = null;
  }
  if (!sub)
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: serverKey,
    });
  await api("POST", "push/subscriptions", sub.toJSON());
}

/** Where to allow them: Android's browser keeps its own list of blocked addresses. */
const allowHelp = () =>
  /Android/.test(navigator.userAgent)
    ? "Open this address in your browser (not Incognito), tap the icon at the left of the address bar, then Permissions, and allow Notifications. Then close OpenBaya fully and open it again."
    : /iPhone|iPad|iPod/.test(navigator.userAgent)
      ? "In your iPhone's Settings, open Notifications, then OpenBaya, and allow them. Then come back here."
      : "Use the icon at the left of the address bar to allow them, then refresh this page.";

function notificationControls(status) {
  const busy = (fn) => async (ev) => {
    ev.target.disabled = true;
    try {
      await fn();
    } catch (err) {
      toast(err.message);
    }
    refresh();
  };
  if (status === "install")
    return h(
      "p.sub",
      "To get notifications on iPhone, add OpenBaya to your Home Screen (Share, then Add to Home Screen) and open it from there.",
    );
  if (status === "unsupported") return h("p.sub", "This browser can't show notifications.");
  if (status === "blocked")
    return h("p.sub", `Notifications are blocked for OpenBaya. ${allowHelp()}`);
  if (status === "off")
    return h(
      "button.primary",
      { onclick: busy(async () => (await turnOnNotifications(), toast("Notifications on"))) },
      "Turn on notifications",
    );
  return h(
    "div",
    h("p.sub", "Notifications are on for this device."),
    h(
      "div.row",
      h(
        "button.primary",
        {
          onclick: busy(async () => {
            await api("POST", "push/test");
            toast("Test sent. It can take a minute to arrive.");
          }),
        },
        "Send a test",
      ),
      h(
        "button",
        {
          onclick: busy(async () => {
            await (await browserSubscription())?.unsubscribe();
            await api("DELETE", "push/subscriptions");
            toast("Notifications off");
          }),
        },
        "Turn off",
      ),
    ),
  );
}

// Paid or Snooze pressed on a notification while the app is open: show it.
navigator.serviceWorker?.addEventListener("message", (ev) => {
  if (ev.data === "payments" && !tabs.hidden && !sheetOpen()) quietRefresh();
});

// Tapping a notification opens a link like /#today; switch to that tab if the app is already open.
window.addEventListener("hashchange", () => {
  if (openPayFromHash()) return;
  const tab = tabFromHash();
  if (!tabs.hidden && tab && tab !== state.tab) {
    state.tab = tab;
    refresh();
  }
});

// ---------- Sheets ----------

const sheetOpen = () => !sheet.hidden;

/**
 * Every screen opens with a Back button at the top, and the phone's own back gesture
 * (or Android's back button) closes it too: opening a screen adds a history step.
 */
function openSheet(...all) {
  const nodes = all.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false);
  const back = h(
    "button.sheet-back",
    {
      type: "button",
      onclick: () => leaveSheet(),
      "aria-label": "Back, without saving",
    },
    "‹ Back",
  );
  typed = false;
  sheetBody.replaceChildren(back, ...nodes);
  // A screen that closes and opens the next one keeps the same history step.
  if (pendingBack) {
    clearTimeout(pendingBack);
    pendingBack = null;
  } else if (sheet.hidden) history.pushState({ sheet: true }, "");
  if (sheet.hidden) opener = document.activeElement;
  sheet.hidden = false;
  document.body.classList.add("sheet-open");
  sheetBody.scrollTop = 0;
  // The keyboard stays inside the sheet. The sheet itself gets the focus, never a field: on
  // phones that pops the keyboard and can zoom the page.
  for (const el of behind) el.inert = true;
  sheetBody.tabIndex = -1;
  sheetBody.focus({ preventScroll: true });
}
let opener = null; // what opened the sheet, to go back to
const behind = [app, tabs, document.getElementById("topbar")];

function closeSheet({ fromHistory = false, cancel = false } = {}) {
  if (sheet.hidden) return;
  if (fromHistory || cancel) pendingPlan = null;
  typed = false;
  sheet.hidden = true;
  document.body.classList.remove("sheet-open");
  sheetBody.replaceChildren();
  for (const el of behind) el.inert = false;
  (opener?.isConnected && opener !== document.body ? opener : app).focus({ preventScroll: true });
  opener = null;
  if (!fromHistory && history.state?.sheet)
    pendingBack = setTimeout(() => {
      pendingBack = null;
      history.back();
    }, 0);
}
let pendingBack = null;

window.addEventListener("popstate", () => {
  if (!sheetOpen() || history.state?.sheet) return;
  if (typed && !confirm("Close without saving?")) return history.pushState({ sheet: true }, "");
  closeSheet({ fromHistory: true });
});

// Something typed isn't lost to a stray tap outside it, the Escape key or going back. Money's
// screens aren't <form>s, so there any field counts; a search box never does.
let typed = false;
const touched = () => {
  if (sheetOpen()) typed = true;
};
sheetBody.addEventListener("input", (ev) => {
  if (
    ev.isTrusted &&
    (ev.target.form || document.querySelector(".money")) &&
    ev.target.matches("textarea, input:not([type=checkbox], [type=search], [data-look])")
  )
    touched();
});
const leaveSheet = () => {
  if (typed && !confirm("Close without saving?")) return;
  closeSheet({ cancel: true });
};
sheet.addEventListener("click", (ev) => ev.target === sheet && leaveSheet());
document.addEventListener("keydown", (ev) => {
  if (ev.defaultPrevented) return;
  if (ev.key === "Escape" && sheetOpen() && !document.querySelector(".lib-viewer")) leaveSheet();
  // Rows that act as buttons work from the keyboard too.
  if (
    (ev.key === "Enter" || ev.key === " ") &&
    ev.target.matches?.('[role="button"]:not(button)')
  ) {
    ev.preventDefault();
    ev.target.click();
  }
});

function personChips(selected, { allowNone = false, multi = false } = {}) {
  if (multi) return peopleMulti(selected);
  let value = selected ?? null;
  const box = h("div.chips");
  const options = [
    ...(allowNone ? [{ id: null, display_name: "Anyone", colour: null }] : []),
    ...state.household.people,
  ];
  for (const p of options) {
    const chip = h(
      "button.chip",
      {
        type: "button",
        "aria-pressed": String(p.id === value),
        style: p.colour ? { borderColor: p.colour } : undefined,
        onclick: () => {
          value = p.id;
          for (const c of box.children) c.setAttribute("aria-pressed", String(c === chip));
        },
      },
      p.display_name,
    );
    box.append(chip);
  }
  box.value = () => value;
  return box;
}

/** Person chips where several can be on; at least one stays on. value() is a list of ids. */
function peopleMulti(selected) {
  const chosen = new Set(selected ?? []);
  const box = h("div.chips");
  for (const p of state.household.people) {
    const chip = h(
      "button.chip",
      {
        type: "button",
        "aria-pressed": String(chosen.has(p.id)),
        style: p.colour ? { borderColor: p.colour } : undefined,
        onclick: () => {
          if (chosen.has(p.id)) {
            if (chosen.size > 1) chosen.delete(p.id);
          } else chosen.add(p.id);
          chip.setAttribute("aria-pressed", String(chosen.has(p.id)));
        },
      },
      p.display_name,
    );
    box.append(chip);
  }
  // In the order the family is listed, so the first is the main one.
  box.value = () => state.household.people.map((p) => p.id).filter((id) => chosen.has(id));
  return box;
}

// ---------- Smart capture (M3): paste a message, get a draft event ----------

/** Minutes from "14:00" to "16:00"; an end before the start runs past midnight. */
function minutesBetween(a, b) {
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const diff = m(b) - m(a);
  return diff > 0 ? diff : diff + 1440;
}

const KIND_LABELS = {
  other: "Other",
  birthday: "Birthday",
  appointment: "Appointment",
  school: "School",
  social: "Social",
  bin: "Bins",
  observance: "Observance",
  renewal: "Renewal",
  club: "Kids clubs / classes",
  vacation: "Vacation plan",
  packed: "Packed lunch",
  lunch: "School menu",
};

let parserModule = null;
/** The parser is ~50 KB, so it only loads the first time someone captures. */
async function loadParser() {
  parserModule ??= await import("/vendor/capture.js");
  return parserModule;
}

/**
 * A small JPEG of a photo or of a PDF's first page, kept with the event it became, so the
 * family can see the original. About 1400 px across, under 1 MB.
 */
async function sourceSnapshot(f, across = 1400) {
  const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
  let canvas;
  if (isPdf) {
    const pdfjs = await import("/vendor/pdf/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf/pdf.worker.min.mjs";
    const doc = await pdfjs.getDocument({ data: await f.arrayBuffer() }).promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: across / page.getViewport({ scale: 1 }).width });
    canvas = Object.assign(document.createElement("canvas"), {
      width: Math.round(viewport.width),
      height: Math.round(viewport.height),
    });
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  } else {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, across / Math.max(bmp.width, bmp.height));
    canvas = Object.assign(document.createElement("canvas"), {
      width: Math.round(bmp.width * k),
      height: Math.round(bmp.height * k),
    });
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  }
  for (const q of [0.7, 0.5, 0.35]) {
    const url = canvas.toDataURL("image/jpeg", q);
    if (url.length < 1_400_000) return url;
  }
  return null;
}

/** The people (by id) with no phone that has notifications and critical alerts on. */
function unreachable(ids) {
  const devices = state.household.devices || [];
  return ids.filter(
    (id) =>
      !devices.some(
        (d) =>
          d.person_id === id &&
          d.kind === "phone" &&
          d.notifications &&
          d.critical_alerts !== false,
      ),
  );
}

/**
 * In a person's sheet: every phone and browser in the family, ticked if it's theirs, with
 * whether its notifications are on and whether it rings for critical alerts.
 */
function personDevices(person) {
  const people = peopleById();
  const rows = (state.household.devices || [])
    .filter((d) => d.kind === "phone")
    .map((d) => {
      const mine = h("input", { type: "checkbox", checked: d.person_id === person.id });
      const critical = h("input", { type: "checkbox", checked: d.critical_alerts !== false });
      const owner = people.get(d.person_id)?.display_name;
      const sync = () => (critical.disabled = !mine.checked);
      mine.addEventListener("change", sync);
      sync();
      return {
        d,
        mine,
        critical,
        el: h(
          "li.device-pick",
          h(
            "label.check",
            mine,
            ` 📱 ${d.name}${d.id === state.me.device_id ? " (this one)" : ""}`,
            h(
              "small",
              [
                d.person_id && d.person_id !== person.id ? `now ${owner}'s` : null,
                d.notifications ? "🔔 notifications on" : "🔕 notifications off",
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
          h("label.check.critical.sub-check", critical, " ‼️ Rings for critical alerts"),
        ),
      };
    });
  const box = h(
    "div.person-devices",
    h("h2", `${person.display_name}'s phones`),
    h(
      "p.sub",
      "Tick the phones that are theirs. Their reminders and critical alerts go to these. A phone with notifications off can only turn them on from itself: Family → This device.",
    ),
    rows.length
      ? h(
          "ul.plain",
          rows.map((r) => r.el),
        )
      : h("p.empty", "No phones are paired yet. Add one from Family → Add a device."),
  );
  return {
    box,
    async save() {
      for (const { d, mine, critical } of rows) {
        const body = {};
        const was = d.person_id === person.id;
        if (mine.checked !== was) body.person_id = mine.checked ? person.id : null;
        if (mine.checked && critical.checked !== (d.critical_alerts !== false))
          body.critical_alerts = critical.checked;
        if (Object.keys(body).length) await api("PATCH", `devices/${d.id}`, body);
      }
    },
  };
}

/**
 * Under a Critical tick box: says whose phones will ring, and warns when someone it's for has
 * no phone with notifications on (the adults get it instead).
 */
function criticalNote(box, whoIds) {
  const note = h("p.sub.critical-note");
  const update = () => {
    note.hidden = !box.checked;
    if (!box.checked) return;
    const people = peopleById();
    const ids = whoIds();
    const missing = unreachable(ids);
    const names = (list) => list.map((id) => people.get(id)?.display_name).filter(Boolean);
    note.textContent = !ids.length
      ? "It will alert the adults' phones."
      : missing.length
        ? `⚠️ ${names(missing).join(" and ")} ${missing.length > 1 ? "have" : "has"} no phone set up for critical alerts, so the adults will be alerted instead. In Family, tap their name and tick their phone.`
        : `It will alert ${names(ids).join(" and ")}'s phone.`;
  };
  box.addEventListener("change", update);
  // Who it's for can change with any tap in the form; stop listening once the form has gone.
  const watch = () =>
    setTimeout(() => {
      if (note.isConnected) update();
      else document.removeEventListener("click", watch, { capture: true });
    });
  setTimeout(() => document.addEventListener("click", watch, { capture: true }));
  update();
  return note;
}

/** Family → Reminders: how critical alerts repeat. */
/** Do not disturb for the Echos: only critical alerts reach Alexa between these times. */
// Do not disturb for the Echos: one time every day, weekdays and weekend, or each day.
const QUIET_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function quietSettings() {
  const hh = state.household;
  const sched = hh.quiet_days;
  let mode = sched ? sched.mode : "same";
  const on = h("input", { type: "checkbox", checked: Boolean(hh.quiet_from || sched) });
  const from = h("input", { type: "time", value: hh.quiet_from || "21:00", "aria-label": "From" });
  const to = h("input", { type: "time", value: hh.quiet_to || "07:00", "aria-label": "Until" });
  // One row per group of days: a tick to have a quiet time that night, and its times.
  const row = (label, day) => {
    const d = day === undefined ? [from.value, to.value] : day;
    const tick = h("input", { type: "checkbox", checked: d !== null, "aria-label": label });
    const f = h("input", {
      type: "time",
      value: (d || [from.value])[0],
      "aria-label": label + " from",
    });
    const t = h("input", {
      type: "time",
      value: (d || [, to.value])[1],
      "aria-label": label + " until",
    });
    const times = h("span.quiet-times", { hidden: d === null }, f, " until ", t);
    tick.onchange = () => {
      times.hidden = !tick.checked;
      save();
    };
    f.onchange = save;
    t.onchange = save;
    return {
      el: h("div.quiet-day", h("label.check", tick, " " + label), times),
      value: () =>
        tick.checked && f.value && t.value && f.value !== t.value ? [f.value, t.value] : null,
    };
  };
  const days = sched ? sched.days : null;
  const weekRows = [
    row("Mon to Fri nights", days ? days[0] : undefined),
    row("Sat and Sun nights", days ? days[5] : undefined),
  ];
  const eachRows = QUIET_DAYS.map((d, i) => row(d + " night", days ? days[i] : undefined));
  const sameBox = h("div.row", h("label", "From ", from), h("label", " until ", to));
  const weekBox = h(
    "div.quiet-days",
    weekRows.map((r) => r.el),
  );
  const eachBox = h(
    "div.quiet-days",
    eachRows.map((r) => r.el),
  );
  const modes = { same: "Every day", weekend: "Weekdays and weekend", each: "Each day" };
  const chips = h(
    "div.chips",
    Object.entries(modes).map(([m, label]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": m === mode ? "true" : "false",
          onclick: (ev) => {
            mode = m;
            for (const b of chips.children) b.setAttribute("aria-pressed", "false");
            ev.currentTarget.setAttribute("aria-pressed", "true");
            save();
          },
        },
        label,
      ),
    ),
  );
  const box = h("div", chips, sameBox, weekBox, eachBox);
  const show = () => {
    box.hidden = !on.checked;
    sameBox.hidden = mode !== "same";
    weekBox.hidden = mode !== "weekend";
    eachBox.hidden = mode !== "each";
  };
  async function save() {
    show();
    let body;
    if (!on.checked) body = { quiet_from: null, quiet_to: null, quiet_days: null };
    else if (mode === "same")
      body = { quiet_from: from.value, quiet_to: to.value, quiet_days: null };
    else {
      const list =
        mode === "weekend"
          ? [0, 0, 0, 0, 0, 1, 1].map((i) => weekRows[i].value())
          : eachRows.map((r) => r.value());
      body = { quiet_days: { mode, days: list } };
      // Keep a daily time too, so switching back to Every day has something to show.
      if (!hh.quiet_from) Object.assign(body, { quiet_from: from.value, quiet_to: to.value });
    }
    try {
      Object.assign(state.household, await api("PATCH", "household", body));
      toast("Saved");
    } catch (e) {
      toast(e.message);
    }
  }
  on.onchange = save;
  from.onchange = save;
  to.onchange = save;
  show();
  return h(
    "div.critical-settings",
    h("h3", "🌙 Do not disturb (Alexa)"),
    h("label.check", on, " Keep the Echos quiet"),
    box,
    h(
      "p.sub",
      "In these times nothing is announced on the Echos and they don't light up, except critical alerts. A night's time runs on into the next morning (Fri night 22:30 until 08:00 is Saturday morning). Phones still get everything, and Alexa can still tell you what you missed.",
    ),
  );
}

function criticalSettings() {
  const hh = state.household;
  const save = async (body) => {
    try {
      Object.assign(state.household, await api("PATCH", "household", body));
      toast("Saved");
    } catch (e) {
      toast(e.message);
    }
  };
  return h(
    "div.critical-settings",
    h("h3", "‼️ Critical alerts"),
    h(
      "p.sub",
      "Items marked critical keep alerting the people they're for until someone taps Got it.",
    ),
    h(
      "div.row",
      h(
        "label",
        "Up to ",
        h(
          "select",
          {
            "aria-label": "How many times",
            onchange: (ev) => save({ alert_repeats: Number(ev.target.value) }),
          },
          Array.from({ length: 10 }, (_, i) => i + 1).map((n) =>
            h(
              "option",
              { value: String(n), selected: n === (hh.alert_repeats ?? 10) },
              n === 1 ? "1 time" : `${n} times`,
            ),
          ),
        ),
      ),
      h(
        "label",
        " every ",
        h(
          "select",
          {
            "aria-label": "How often",
            onchange: (ev) => save({ alert_gap: Number(ev.target.value) }),
          },
          [
            [30, "30 seconds"],
            [60, "1 minute"],
            [120, "2 minutes"],
            [300, "5 minutes"],
          ].map(([v, l]) =>
            h("option", { value: String(v), selected: v === (hh.alert_gap ?? 30) }, l),
          ),
        ),
      ),
    ),
  );
}

const HOUR_WORDS = {
  15: "15 minutes",
  30: "30 minutes",
  60: "1 hour",
  120: "2 hours",
  180: "3 hours",
};
const timesWords = (n) => (n === 1 ? "once a day" : `${n} times a day`);

/** Family → Reminders → Payments: how often they remind until they're marked paid. */
function paymentSettings() {
  const hh = state.household;
  const shown = h("p.sub", { role: "status" });
  const say = () => {
    const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const [a, b] = [mins(hh.pay_from), mins(hh.pay_to)];
    const at = Array.from({ length: hh.pay_times }, (_, i) => {
      const m = Math.round(a + (hh.pay_times > 1 ? ((b - a) / (hh.pay_times - 1)) * i : 0));
      return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    });
    shown.textContent = `Reminds at ${at.length > 1 ? `${at.slice(0, -1).join(", ")} and ${at.at(-1)}` : at[0]}.`;
  };
  const save = async (body, el) => {
    try {
      Object.assign(hh, await api("PATCH", "household", body));
      say();
      toast("Saved");
    } catch (e) {
      toast(e.message);
      const k = Object.keys(body)[0];
      el.value = String(hh[k]); // back to what's kept
    }
  };
  const pick = (key, label, options) =>
    h(
      "select",
      {
        "aria-label": label,
        onchange: (ev) => save({ [key]: Number(ev.target.value) }, ev.target),
      },
      options.map(([v, l]) => h("option", { value: String(v), selected: v === hh[key] }, l)),
    );
  const time = (key, label) =>
    h("input", {
      type: "time",
      value: hh[key],
      "aria-label": label,
      onchange: (ev) => save({ [key]: ev.target.value }, ev.target),
    });
  say();
  return h(
    "div.critical-settings",
    h("h3", "💳 Payments"),
    h(
      "p.sub",
      "Events ticked as a payment keep reminding the adults they're for, every day, until someone marks them paid. On Android the notification has Paid and Snooze buttons; on an iPhone, tap it to choose.",
    ),
    h(
      "div.row",
      h(
        "label",
        "Remind ",
        pick(
          "pay_times",
          "Reminders a day",
          [1, 2, 3, 4, 5, 6].map((n) => [n, timesWords(n)]),
        ),
      ),
      h(
        "label",
        "Starting ",
        pick("pay_before", "When they start", [
          [0, "the day it's due"],
          [1, "a day before"],
          [2, "2 days before"],
          [3, "3 days before"],
          [7, "a week before"],
        ]),
      ),
    ),
    h(
      "div.row",
      h("label", "First at ", time("pay_from", "First reminder")),
      h("label", "Last at ", time("pay_to", "Last reminder")),
      h(
        "label",
        "Snooze button ",
        pick(
          "pay_snooze",
          "How long Snooze waits",
          Object.entries(HOUR_WORDS).map(([v, l]) => [Number(v), l]),
        ),
      ),
    ),
    shown,
  );
}

const payAct = (item, what, minutes) => api("POST", "payments", { item, do: what, minutes });

/** Today: what's still to pay, with Paid beside each. Tapping one offers the rest. */
function paymentsCard(list) {
  if (!list.length) return null;
  return card(
    h("h2", "To pay"),
    h(
      "ul.list",
      list.map((p) =>
        h(
          "li.item.pay-row",
          h(
            "div.main",
            tappable(() => openPaymentSheet(p.item), `${p.title}. ${payState(p)}. Snooze and more`),
            h("div.title", `💳 ${p.title}`),
            h(p.overdue ? "div.meta.overdue" : "div.meta", payState(p)),
          ),
          h(
            "button.primary",
            {
              type: "button",
              "aria-label": `Mark ${p.title} paid`,
              onclick: async (ev) => {
                ev.currentTarget.disabled = true;
                await markPaid(p);
              },
            },
            "Paid",
          ),
        ),
      ),
    ),
  );
}

const payState = (p) =>
  [
    p.due,
    p.snoozed_until ? `snoozed until ${historyWhen(p.snoozed_until)}` : null,
    p.stopped ? "reminders stopped for you" : null,
  ]
    .filter(Boolean)
    .join(" · ");

async function markPaid(p) {
  try {
    await payAct(p.item, "paid");
    toast(`${p.title}: paid`, () =>
      payAct(p.item, "unpaid").then(refresh, (e) => toast(e.message)),
    );
  } catch (e) {
    toast(e.message);
  }
  refresh();
}

/** Tapping a payment's notification opens /#pay=…: the choices an iPhone can't show on it. */
function openPayFromHash() {
  const m = /^#pay=(.+)$/.exec(location.hash);
  if (!m || tabs.hidden) return false;
  // Something half typed isn't lost to a notification without asking.
  if (sheetOpen() && typed && !confirm("Close without saving?")) return true;
  history.replaceState(null, "", "/#today");
  state.tab = "today";
  refresh();
  openPaymentSheet(decodeURIComponent(m[1]));
  return true;
}

async function openPaymentSheet(item) {
  let p;
  try {
    p = (await api("GET", "payments")).payments.find((x) => x.item === item);
  } catch (e) {
    return toast(e.message);
  }
  if (!p) return toast("That one is already paid, or it isn't there any more");
  const go = (what, minutes, said) => async () => {
    try {
      const r = await payAct(item, what, minutes);
      closeSheet();
      toast(r.snoozed_until ? `Snoozed until ${historyWhen(r.snoozed_until)}` : said);
      refresh();
    } catch (e) {
      toast(e.message);
    }
  };
  openSheet(
    h("h1", `💳 ${p.title}`),
    h("p.sub", payState(p)),
    h(
      "button.primary.wide",
      { type: "button", onclick: () => (closeSheet(), markPaid(p)) },
      "Paid",
    ),
    h("h2", "Snooze"),
    h(
      "div.chips",
      [
        [30, "30 minutes"],
        [60, "1 hour"],
        [180, "3 hours"],
        ["tomorrow", "Until tomorrow"],
      ].map(([v, l]) => h("button.chip", { type: "button", onclick: go("snooze", v) }, l)),
    ),
    p.stopped
      ? null
      : h(
          "button.wide",
          { type: "button", onclick: go("stop", undefined, "No more reminders for you") },
          "Got it, stop reminding me",
        ),
    h(
      "p.sub",
      "Paid stops it for everyone. Snooze and Got it are only for you, and it stays under To pay until it's paid.",
    ),
  );
}

/** The payment tick box, with how often it reminds, for the event form and linked events. */
function paymentFields(on, times) {
  const hh = state.household;
  const box = h("input", { type: "checkbox", id: "epay", checked: on });
  const often = h(
    "select",
    { id: "epaytimes" },
    h("option", { value: "" }, `The family's setting (${timesWords(hh.pay_times ?? 3)})`),
    [1, 2, 3, 4, 5, 6].map((n) =>
      h("option", { value: String(n), selected: n === times }, timesWords(n)),
    ),
  );
  const more = h(
    "div.pay-more",
    h("label", { for: "epaytimes" }, "Payment reminders"),
    often,
    h(
      "p.sub",
      `Between ${hh.pay_from ?? "09:00"} and ${hh.pay_to ?? "20:00"}, every day until it's paid. Change the times in Family → Reminders → Payments.`,
    ),
  );
  const sync = () => (more.hidden = !box.checked);
  box.addEventListener("change", sync);
  sync();
  return {
    box,
    nodes: [
      h("label.check.payment", { for: "epay" }, box, " 💳 Payment: keep reminding until it's paid"),
      more,
    ],
    times: () => Number(often.value) || null,
  };
}

/** Under a payment that's saved: whether it's paid, and changing that. */
function paidRow(e) {
  if (!e.payment) return null;
  const { item, paid_at: at, paid_by: by } = e.payment;
  return h(
    "div.row.paid-row",
    h("span", at ? `✅ Paid${by ? ` by ${by}` : ""}, ${historyWhen(at)}` : "Not paid yet"),
    h(
      "button",
      {
        type: "button",
        onclick: async () => {
          closeSheet();
          if (!at) return markPaid({ item, title: e.title });
          await payAct(item, "unpaid").then(
            () => toast("Marked as not paid"),
            (err) => toast(err.message),
          );
          refresh();
        },
      },
      at ? "Not paid after all" : "Mark as paid",
    ),
  );
}

/** An event from a linked calendar can't be changed here, but it can be marked as a payment. */
function openLinkedSheet(e) {
  const pay = paymentFields(Boolean(e.payment), e.payment?.times);
  const all = h("input", { type: "checkbox", id: "epayall", checked: Boolean(e.payment?.all) });
  const allRow = h(
    "label.check",
    { for: "epayall" },
    all,
    ` Every later "${e.title}" in the calendar too`,
  );
  const sync = () => (allRow.hidden = !pay.box.checked);
  pay.box.addEventListener("change", sync);
  sync();
  const err = h("p.error");
  const day = e.all_day ? e.starts_at.slice(0, 10) : localDate(e.starts_at);
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          try {
            await api("PUT", "payments/mark", {
              title: e.title,
              starts_at: e.starts_at,
              on: pay.box.checked,
              times: pay.times(),
              all: all.checked,
            });
            closeSheet();
            toast("Saved");
            refresh();
          } catch (x) {
            err.textContent = x.message;
          }
        },
      },
      h("h1", e.title),
      h(
        "p.sub",
        [dayLabel(day), e.all_day ? "All day" : clock(e.starts_at), forNames(e), e.location]
          .filter(Boolean)
          .join(" · "),
      ),
      h(
        "p.sub",
        `From your ${sourceLabel(e.source)} calendar, so its name and time are changed there.`,
      ),
      paidRow(e),
      pay.nodes,
      allRow,
      err,
      h("button.primary.wide", { type: "submit" }, "Save"),
    ),
  );
}

const HISTORY_VERBS = {
  added: "Added",
  changed: "Changed",
  source: "Kept the original",
  done: "Ticked off",
  reopened: "Un-ticked",
};
const CAPTURED = {
  photo: "from a photo",
  pdf: "from a PDF",
  paste: "from a pasted message",
  share: "shared from another app",
  voice: "by voice",
  manual: "by hand",
  menu: "from the school lunch menu",
};
const PLATFORMS = { ios: "iPhone", android: "Android", webos: "LG TV", alexa: "Alexa", other: "" };

function historyWhen(iso) {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Who added or changed it, from which device, and when: closed until tapped. */
function historySection(kind, item) {
  const box = h("details.history", h("summary", "History"));
  api("GET", `${kind === "event" ? "events" : "chores"}/${item.id}/history`)
    .then((r) => {
      const rows = r.entries.map((x) => {
        const what =
          x.action === "added" && CAPTURED[x.detail]
            ? `Added ${CAPTURED[x.detail]}`
            : x.action === "changed" && x.detail
              ? `Changed ${x.detail}`
              : HISTORY_VERBS[x.action] || x.action;
        const device = [x.device_name || "a removed device", PLATFORMS[x.platform]]
          .filter(Boolean)
          .join(", ");
        return h(
          "li",
          h("b", what),
          h("span.sub", x.person_name ? ` by ${x.person_name} on ${device}` : ` on ${device}`),
          h("div.sub", historyWhen(x.at)),
        );
      });
      const first = r.entries[r.entries.length - 1];
      const origin = r.calendar
        ? `From the linked calendar "${r.calendar}"`
        : r.routine
          ? "Planned by a routine"
          : null;
      const hint = first
        ? `added by ${first.person_name || first.device_name || "someone"}, ${historyWhen(first.at)}`
        : origin
          ? origin.toLowerCase()
          : "";
      const parts = [
        h("summary", "History", hint ? h("span.sub", ` · ${hint}`) : null),
        origin ? h("p.sub", origin) : null,
        rows.length ? h("ul.history-list", rows) : null,
        !rows.length && !origin ? h("p.sub", "Added before OpenBaya kept a history.") : null,
      ];
      box.replaceChildren(...parts.filter(Boolean));
    })
    .catch(() => box.remove());
  return box;
}

/** What an event was read from: the message and the picture, at the bottom of the sheet. */
function sourceSection(e) {
  const box = h("div.source-box");
  api("GET", `events/${e.id}/source`)
    .then((src) => box.replaceChildren(sourceView(src.text, src.image)))
    .catch(() => {});
  return box;
}

function sourceView(text, image) {
  if (!text && !image) return null;
  return h(
    "details.source",
    { open: Boolean(image) },
    h("summary", "Source: what this was read from"),
    image
      ? h(
          "a",
          { href: image, target: "_blank", rel: "noopener", title: "Open full size" },
          h("img.source-img", { src: image, alt: "The original photo or page" }),
        )
      : null,
    text ? h("p.source-text", text) : null,
  );
}

/** { text, plan } from a PDF. Scanned PDFs have no text layer, so page 1 is read as a photo. */
async function readPdf(file, onStatus) {
  const pdfjs = await import("/vendor/pdf/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf/pdf.worker.min.mjs";
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 5); i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => it.str + (it.hasEOL ? "\n" : " ")).join(""));
  }
  const text = pages
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (text.length > 20) {
    const cap = await loadParser();
    // A school lunch menu: a Monday-to-Friday table a page, read with the words' positions.
    if (cap.looksLikeSchoolMenu(text)) {
      const menu = await readPdfMenu(doc, cap).catch(() => null);
      if (menu) return { text, plan: null, menu };
    }
    // School term dates as coloured month grids: which days are shut is only in the colours.
    if (
      /term|half term|inset|training day|school/i.test(text) &&
      !/recycl|\bbins?\b|waste/i.test(text)
    ) {
      const term = await readPdfTermGrid(doc, cap).catch(() => null);
      if (term) return { text, plan: null, term };
    }
    // A council calendar drawn as month grids with coloured ticks: the text has the days
    // but not which bins, so the page is drawn and the ticks' colours are read too.
    if (/recycl|\bbins?\b|waste|rubbish/i.test(text)) {
      const bins = await readPdfBinGrid(doc, cap).catch(() => null);
      if (bins) {
        const listed = cap.parseBinCalendar(text);
        if (listed?.put_out_by) bins.put_out_by = listed.put_out_by;
        return { text, plan: null, bins };
      }
    }
    const table = cap.namesMeals(text) ? null : await readPdfTable(doc, cap).catch(() => null);
    return { text, plan: table ? null : cap.parseMealPlan(text), table };
  }
  onStatus("No text in this PDF, reading it as a picture…");
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 2 });
  const canvas = Object.assign(document.createElement("canvas"), {
    width: viewport.width,
    height: viewport.height,
  });
  await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  return readImage(canvas, onStatus);
}

/**
 * Bin days from a PDF's first page: word boxes from its text (exact, no OCR needed) and
 * colours from the page drawn about 1600px wide, the size the grid reader expects.
 */
async function readPdfBinGrid(doc, cap) {
  const { words, px, width, height } = await drawPdfPage(doc);
  const map = cap.colourMap(px.data, width, height, 4);
  return cap.parseBinPdfGrid(words, map.at, 4);
}

/** A table of dates in a PDF's text, from the first pages that have one. */
async function readPdfTable(doc, cap) {
  const tables = [];
  for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
    const { words } = await drawPdfPage(doc, i);
    const rows = cap.wordRows(
      words.map((w) => ({
        text: w.text,
        corners: [w.x0, w.y0, w.x1, w.y0, w.x1, w.y1, w.x0, w.y1],
      })),
    );
    const table = cap.parseTimetable(rows, { today: localDate() });
    if (table) tables.push(table);
  }
  if (!tables.length) return null;
  return {
    heading: tables[0].heading,
    rows: tables.flatMap((t) => t.rows),
    groups: [...new Set(tables.flatMap((t) => t.groups))],
  };
}

/** Each page's words with where they sit, for the school menu's table. */
async function readPdfMenu(doc, cap) {
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 6); i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(
      content.items
        .filter((it) => it.str.trim())
        .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width })),
    );
  }
  const menu = cap.parseSchoolMenu(pages);
  if (!menu) return null;
  // The phone's own record: which weeks, and which Mondays; packed days are picked next.
  return {
    name: "School lunch",
    weeks: menu.weeks.map((w) => ({ ...w, packed: [] })),
    schedule: menu.schedule,
    specials: [],
    for_ids: null,
  };
}

/** School term dates drawn as coloured month grids: closures read from each day's colour. */
async function readPdfTermGrid(doc, cap) {
  const { words, px, width, height } = await drawPdfPage(doc);
  const at = (x, y) => {
    const xi = Math.min(width - 1, Math.max(0, Math.round(x)));
    const yi = Math.min(height - 1, Math.max(0, Math.round(y)));
    const i = (yi * width + xi) * 4;
    return [px.data[i], px.data[i + 1], px.data[i + 2]];
  };
  return cap.parseTermGrid(words, at);
}

/** A page drawn about 1600px wide, with its words placed on it. */
async function drawPdfPage(doc, number = 1) {
  const page = await doc.getPage(number);
  const scale = 1600 / page.getViewport({ scale: 1 }).width;
  const viewport = page.getViewport({ scale });
  const canvas = Object.assign(document.createElement("canvas"), {
    width: Math.round(viewport.width),
    height: Math.round(viewport.height),
  });
  const g = canvas.getContext("2d", { willReadFrequently: true });
  await page.render({ canvasContext: g, viewport }).promise;
  const words = [];
  for (const it of (await page.getTextContent()).items) {
    const str = it.str ?? "";
    if (!str.trim()) continue;
    const [x, y] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
    const h = Math.hypot(it.transform[2], it.transform[3]) * scale;
    const w = it.width * scale;
    // One text run can hold several words ("December 2026"): split it by letters.
    for (const m of str.matchAll(/\S+/g)) {
      const x0 = x + (w * m.index) / str.length;
      words.push({
        text: m[0],
        conf: 95,
        x0,
        x1: x0 + (w * m[0].length) / str.length,
        y0: y - h,
        y1: y,
      });
    }
  }
  const px = g.getImageData(0, 0, canvas.width, canvas.height);
  return { words, px, width: canvas.width, height: canvas.height };
}

/**
 * Small screenshots read badly ("23 Mar" came out as "33 Mar"), and big phone photos
 * split words, so images are scaled to about 1600px wide and turned grey before reading.
 */
async function enlarge(image, filter = "grayscale(1) contrast(1.2)") {
  const bitmap = image instanceof HTMLCanvasElement ? image : await createImageBitmap(image);
  // About 1600px wide reads best: small screenshots go up, big phone photos come down.
  const scale = Math.min(3, Math.max(0.3, 1600 / bitmap.width));
  const canvas = Object.assign(document.createElement("canvas"), {
    width: Math.round(bitmap.width * scale),
    height: Math.round(bitmap.height * scale),
  });
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.filter = filter;
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Word boxes from a Tesseract result, for laying out photos with columns. */
function wordsOf(data) {
  const words = [];
  for (const b of data.blocks ?? [])
    for (const p of b.paragraphs)
      for (const l of p.lines)
        for (const w of l.words) words.push({ text: w.text, conf: w.confidence, ...w.bbox });
  return words;
}

/** What a photo has to say, and where, from the better reader; null when this phone can't run it. */
async function readPrint(image, cap, onStatus) {
  try {
    const { readWords } = await import("/reader.js");
    const read = async (canvas) => {
      const { words } = await readWords(canvas, onStatus, { cut: cap.cutAtRules });
      const said = words.filter((w) => w.text.trim());
      const letters = said.reduce((n, w) => n + w.text.length, 0);
      const sure = said.reduce((n, w) => n + w.confidence * w.text.length, 0);
      return { words: said, sure, average: letters ? sure / letters : 0 };
    };
    let got = await read(await enlarge(image, "none"));
    if (got.average < 0.85) {
      // Faint or shadowed: once more with the print made darker, and the surer one wins.
      onStatus("Faint print: trying again…");
      const dark = await enlarge(image, "none");
      const g = dark.getContext("2d", { willReadFrequently: true });
      const px = g.getImageData(0, 0, dark.width, dark.height);
      cap.darkenReceiptPixels(px.data, dark.width, dark.height);
      g.putImageData(px, 0, 0);
      const again = await read(dark);
      if (again.sure > got.sure) got = again;
    }
    return got.words.length ? got.words : null;
  } catch (e) {
    console.warn("The better reader isn't available, using Tesseract", e);
    return null;
  }
}

/** The older reader, still best at some coloured calendars and there for phones without the other. */
async function tesseract(onStatus) {
  const mod = await import("/vendor/ocr/tesseract.esm.min.js");
  const { createWorker } = mod.default ?? mod;
  const say = { pass: "Reading" };
  const worker = await createWorker("eng", 1, {
    workerPath: "/vendor/ocr/worker.min.js",
    corePath: "/vendor/ocr",
    langPath: "/vendor/ocr",
    logger: (m) => {
      if (m.status === "recognizing text")
        onStatus(`${say.pass}… ${Math.round(m.progress * 100)}%`);
    },
  });
  return { worker, say };
}

/**
 * Reads a photo on this phone; nothing is uploaded. A table of dates comes back as `table`, a
 * weekly meal plan as `plan` (M5, #69), a council calendar as `bins`, a temple's as `festivals`,
 * and anything else as `text`. Calendars and meal plans are read both ways and the fuller kept.
 */
async function readImage(image, onStatus) {
  const cap = await loadParser();
  const print = await readPrint(image, cap, onStatus);
  const words = print ? cap.photoWords(print) : null;
  let old = null;
  let plain = null;
  const oldRead = async (canvas, pass, options = null) => {
    old ??= await tesseract(onStatus);
    old.say.pass = pass;
    if (options) await old.worker.setParameters(options);
    const { data } = await old.worker.recognize(canvas, {}, { blocks: true, text: true });
    return data;
  };
  const oldPlain = async (pass = "Reading") =>
    (plain ??= await oldRead(await enlarge(image), pass));
  try {
    const text = print ? cap.photoText(print) : (await oldPlain()).text.trim();
    // A table of dates names weekdays too, so it's looked for before a week of meals.
    const table =
      print && !cap.namesMeals(text)
        ? cap.parseTimetable(cap.wordRows(print), { today: localDate() })
        : null;
    const mealLike = !table && cap.looksLikeMealPlan(text);
    const binLike = /recycl|\bbins?\b|waste|collection|rubbish/i.test(text);
    if (!mealLike && binLike) {
      const colour = await enlarge(image, "none");
      const px = colour
        .getContext("2d", { willReadFrequently: true })
        .getImageData(0, 0, colour.width, colour.height);
      const map = cap.colourMap(px.data, colour.width, colour.height, 4);
      const grids = [words && cap.parseBinGrid(words, map.at, 4)];
      // A council calendar as month grids with coloured ticks: read the day numbers
      // from a softened copy (photos of screens shimmer) and the bins from the colours.
      const soft = await enlarge(image);
      const sg = soft.getContext("2d", { willReadFrequently: true });
      const sp = sg.getImageData(0, 0, soft.width, soft.height);
      cap.softenForOcr(sp.data, soft.width, soft.height);
      sg.putImageData(sp, 0, 0);
      const grid = await oldRead(soft, "Reading the bin calendar", {
        tessedit_pageseg_mode: "11",
      });
      grids.push(cap.parseBinGrid(wordsOf(grid), map.at, 4));
      const bins = fullest(grids, (b) => b.dates.length);
      if (bins) {
        const listed = cap.parseBinCalendar(text);
        if (listed?.put_out_by) bins.put_out_by = listed.put_out_by;
        return { text, plan: null, bins };
      }
    }
    if (!mealLike) {
      // A temple calendar laid out as a grid of dates (observances by month).
      const grids = [words && cap.parseObservanceGrid(cap.mergeReadings([words]))];
      if (!print || /ekada|purnima|amavas|festival|temple|mandir|utsav|navrat|diwali/i.test(text))
        grids.push(cap.parseObservanceGrid(cap.mergeReadings([wordsOf(await oldPlain())])));
      const festivals = fullest(grids, (f) => f.length);
      return { text, plan: null, festivals, binLike, table };
    }

    const colour = await enlarge(image, "none");
    const g = colour.getContext("2d", { willReadFrequently: true });
    const pixels = g.getImageData(0, 0, colour.width, colour.height);
    cap.lightTextMask(pixels.data);
    g.putImageData(pixels, 0, 0);
    const dark = wordsOf(await oldPlain());
    const light = wordsOf(await oldRead(colour, "Reading the coloured boxes"));
    const plan = fullest(
      [words && [words], [dark, light], [dark]]
        .filter(Boolean)
        .map((readings) => cap.parseMealPlan(cap.layoutText(cap.mergeReadings(readings)))),
      cap.mealCount,
    );
    return { text, plan };
  } finally {
    await old?.worker.terminate();
  }
}

/** Of several readings of one page, the one that found most (the first, when they tie). */
function fullest(readings, count) {
  let best = null;
  for (const r of readings) if (r && (!best || count(r) > count(best))) best = r;
  return best;
}

/** Opens capture; shared = { text, file } when another app shared something to OpenBaya. */
function openCaptureSheet(shared = {}, { mode } = {}) {
  let via = shared.text || shared.file ? "share" : mode === "speak" ? "voice" : "paste";
  const text = h("textarea", {
    id: "ctext",
    rows: 8,
    maxlength: 20000,
    placeholder: "Paste a WhatsApp message, an email or a text…",
  });
  const err = h("p.error");
  const status = h("p.sub");
  const file = h("input", {
    type: "file",
    accept: "image/*,application/pdf",
    hidden: true,
    onchange: () => readFile(file.files[0]),
  });
  let sourceImage = null;
  const isAdult = peopleById().get(state.me?.person_id)?.role === "adult";
  const keep = h("input", {
    type: "checkbox",
    checked: localStorage.getItem("openbaya.keep-plans") !== "0",
    onchange: () => localStorage.setItem("openbaya.keep-plans", keep.checked ? "1" : "0"),
  });
  async function readFile(f) {
    if (!f) return;
    err.textContent = "";
    sourceImage = null;
    pendingPlan =
      isAdult && keep.checked
        ? {
            file: f,
            title: f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ") || "Original",
            at: Date.now(),
          }
        : null;
    sourceSnapshot(f)
      .then((img) => (sourceImage = img))
      .catch(() => {});
    const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
    status.textContent = isPdf ? "Opening the PDF…" : "Getting the reader ready…";
    try {
      const read = isPdf
        ? await readPdf(f, (s) => (status.textContent = s))
        : await readImage(f, (s) => (status.textContent = s));
      if (!form.isConnected) return; // closed while it was being read
      const got = read.text;
      if (!got) throw new Error("no words found");
      const { cleanScanned, parseBinCalendar } = await loadParser();
      if (!form.isConnected) return;
      // A week of meals from a diet sheet (#69).
      if (read.menu) {
        closeSheet();
        openMenuSheet(read.menu);
        return;
      }
      if (read.plan) {
        closeSheet();
        openMealImport(read.plan, isPdf ? "pdf" : "photo");
        return;
      }
      if (read.bins) {
        closeSheet();
        openBinImport(read.bins, "photo");
        return;
      }
      if (read.term) {
        closeSheet();
        openTermImport(read.term, "pdf");
        return;
      }
      if (read.festivals) {
        closeSheet();
        openObservanceImport(read.festivals, "photo");
        return;
      }
      // A council collection timetable is a year of bin days, not one event.
      const bins = parseBinCalendar(got);
      if (bins) {
        closeSheet();
        openBinImport(bins, isPdf ? "pdf" : "photo");
        return;
      }
      if (await openListIfFestivals(got, isPdf ? "pdf" : "photo")) return;
      if (read.table) {
        closeSheet();
        openTableImport(read.table, isPdf ? "pdf" : "photo", f);
        return;
      }
      if (read.binLike && !read.festivals?.length) {
        // A collection timetable we couldn't lay out: one garbled event would be worse.
        status.textContent = "";
        err.textContent =
          "That looks like a bin collection calendar, but the days couldn't be read. Try a straight-on photo of the whole calendar, or a screenshot or PDF of it.";
        return;
      }
      text.value = cleanScanned(got);
      if (via !== "share") via = isPdf ? "pdf" : "photo";
      status.textContent = "Check the words below, fix anything odd, then tap Read it.";
    } catch (e) {
      status.textContent = "";
      err.textContent = `Couldn't read that file: ${e.message}`;
    } finally {
      file.value = "";
    }
  }
  text.addEventListener("input", () => {
    if (!text.value) via = "paste";
  });
  const form = h(
    "form",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!text.value.trim()) return;
        try {
          if (await openListIfFestivals(text.value, via)) return;
          const { namesMeals, parseCapture, parseMealPlan, parseTimetableText } =
            await loadParser();
          const table = namesMeals(text.value)
            ? null
            : parseTimetableText(text.value, { today: localDate() });
          if (table) {
            closeSheet();
            openTableImport(table, via);
            return;
          }
          const plan = parseMealPlan(text.value);
          if (plan) {
            closeSheet();
            openMealImport(plan, via);
            return;
          }
          const draft = parseCapture(text.value, {
            people: state.household.people.map((p) => p.display_name),
          });
          closeSheet();
          openEventSheet(null, {
            ...draft,
            captured_via: via,
            source_text: text.value,
            source_image: sourceImage,
          });
        } catch (e) {
          err.textContent = `Couldn't read that: ${e.message}`;
        }
      },
    },
    h("h1", "Capture"),
    h(
      "p.sub",
      "Paste a message, or pick a photo or PDF of a letter. OpenBaya fills in an event for you to check. It's read on this phone; nothing is saved until you tap Add. The original is then kept with the event, on your family's hub. ",
      h("a", { href: "/privacy.html" }, "What's read, and where"),
    ),
    file,
    h(
      "button.capture-btn",
      { type: "button", onclick: () => file.click() },
      "Photo or PDF of a letter",
    ),
    isAdult
      ? h(
          "label.check",
          keep,
          " Keep the original in Library → Plans (a menu, diet plan or term calendar to open in full later)",
        )
      : null,
    status,
    h(
      "div.label-row",
      h("label", { for: "ctext" }, "Message"),
      navigator.clipboard?.readText
        ? h(
            "button.link",
            {
              type: "button",
              onclick: async () => {
                try {
                  text.value = await navigator.clipboard.readText();
                  via = "paste";
                } catch {
                  err.textContent = "Couldn't open the clipboard. Long-press the box and Paste.";
                }
              },
            },
            "Paste",
          )
        : null,
    ),
    text,
    err,
    shareTip(),
    h(
      "div.row",
      { style: { marginTop: "16px" } },
      h("button", { type: "button", onclick: () => closeSheet({ cancel: true }) }, "Cancel"),
      h("button.primary", { type: "submit" }, "Read it"),
    ),
  );
  openSheet(form);
  if (shared.file) readFile(shared.file);
  else if (shared.text) {
    text.value = shared.text;
    form.requestSubmit();
  } else if (mode === "file") file.click();
  else if (mode === "paste" && navigator.clipboard?.readText)
    navigator.clipboard
      .readText()
      .then((t) => {
        if (!t.trim()) return;
        text.value = t;
        form.requestSubmit();
      })
      .catch(() => text.focus());
  else if (mode === "speak") listen(text, status);
  else setTimeout(() => text.focus(), 50);
}

/**
 * Speak it: the browser's own speech recognition where there is one (Chrome, Safari),
 * otherwise the keyboard's microphone key does the same job.
 */
function listen(text, status) {
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec) {
    status.textContent = "Tap the microphone on your keyboard and say what's happening.";
    text.focus();
    return;
  }
  const rec = new Rec();
  rec.lang = navigator.language || "en-GB";
  rec.interimResults = true;
  rec.continuous = false;
  status.textContent = "Listening… say something like “Swimming on Saturday at 10”.";
  rec.onresult = (ev) => {
    text.value = [...ev.results].map((r) => r[0].transcript).join(" ");
  };
  rec.onerror = () => {
    status.textContent = "Couldn't hear that. Tap the microphone on your keyboard instead.";
    text.focus();
  };
  rec.onend = () => {
    if (text.value.trim()) {
      status.textContent = "Check the words, then tap Read it.";
    }
  };
  try {
    rec.start();
  } catch {
    rec.onerror();
  }
}

/** How to get things from other apps into OpenBaya, for this kind of phone. */
function shareTip() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  let tip;
  if (ios)
    tip =
      "iPhone can't share straight into a home screen app. In WhatsApp, Messages or Mail, long-press the message, tap Copy, then come here and tap Paste. For a paper letter, tap Photo or PDF and take a picture.";
  else if (!installed)
    tip =
      "Install OpenBaya (browser menu, then Install app) and it appears in the Share menu of WhatsApp, Gmail and Files.";
  else
    tip =
      "You can also share to OpenBaya: in WhatsApp, Gmail or Files tap Share and pick OpenBaya.";
  return h(
    "details.tip",
    h("summary", "Sharing from other apps"),
    h("p", tip),
    ios
      ? h("p", h("a", { href: "/iphone.html" }, "iPhone guide, with an optional Share shortcut"))
      : null,
  );
}

/**
 * Bin calendar import (#53). The person ticks which bins go out on the first
 * collection; fortnightly bins alternate from there. Each future collection
 * becomes an all-day "bin" event, so it shows on Today, the week and the TV.
 */
async function openBinImport(cal, via) {
  const { binSchedule } = await loadParser();
  const today = localDate();
  const upcoming = { ...cal, dates: cal.dates.filter((d) => d.date >= today) };
  const fortnightly = cal.streams.filter((s) => s.every === 2);
  const weekly = cal.streams.filter((s) => s.every === 1);
  const first = upcoming.dates[0]?.date;
  // Read from the calendar's colours, so there's nothing to pick.
  const known = upcoming.dates.length > 0 && upcoming.dates.every((d) => d.bins);
  const picks = fortnightly.map((s, i) =>
    h("input", { type: "checkbox", id: `bin${i}`, value: s.name, checked: i === 0 }),
  );
  // Councils tell bins apart by colour; the person names each one once (#53).
  const COLOURS = [
    "",
    "black",
    "grey",
    "green",
    "blue",
    "brown",
    "purple",
    "red",
    "yellow",
    "white",
  ];
  const colourPicks = cal.streams.map((s) =>
    h(
      "select",
      { "aria-label": `${s.name} bin colour`, onchange: () => showPreview() },
      ...COLOURS.map((c) =>
        h("option", { value: c }, c ? c[0].toUpperCase() + c.slice(1) : "Colour?"),
      ),
    ),
  );
  const SWATCH = {
    brown: "#7a4a24",
    green: "#2e8b57",
    blue: "#2f6fd1",
    grey: "#8a8f98",
    yellow: "#e6c229",
    purple: "#7d4fc9",
    red: "#d64545",
  };
  const colourOf = (name) => colourPicks[cal.streams.findIndex((s) => s.name === name)]?.value;
  const binLabel = (name) => (colourOf(name) ? `${name} (${colourOf(name)})` : name);
  const dot = (name) =>
    colourOf(name)
      ? h("span.bin-dot", { style: { background: SWATCH[colourOf(name)] ?? colourOf(name) } })
      : null;
  const preview = h("ul.bin-preview");
  const chosen = () => picks.filter((p) => p.checked).map((p) => p.value);
  const plan = () => binSchedule(upcoming, chosen());
  const showPreview = () =>
    preview.replaceChildren(
      ...plan()
        .slice(0, 4)
        .map((d) =>
          h(
            "li",
            h("strong", dayLabel(d.date, "short")),
            " ",
            ...d.bins.flatMap((b, i) => [i ? ", " : null, dot(b), b]),
            d.revised ? h("span.sub", " (moved)") : null,
          ),
        ),
    );
  picks.forEach((p) => p.addEventListener("change", showPreview));
  showPreview();
  const err = h("p.error");
  const save = h("button.primary", { type: "submit" }, `Add ${upcoming.dates.length} bin days`);
  let remaining = null; // after a failure, only the days not yet added
  if (!first) {
    toast("Every date in that timetable has passed.");
    return;
  }
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          save.disabled = true;
          const days = remaining ?? plan();
          let added = 0;
          try {
            for (const d of days) {
              await api("POST", "events", {
                title: `Bins: ${d.bins.map(binLabel).join(", ")}`,
                starts_at: d.date,
                all_day: true,
                kind: "bin",
                captured_via: via,
                notes:
                  [
                    cal.put_out_by && `Out by ${cal.put_out_by}`,
                    d.revised && "Day moved by the council",
                  ]
                    .filter(Boolean)
                    .join(". ") || null,
                meta: {
                  bins: d.bins.join(", "),
                  colours: d.bins.map((b) => colourOf(b) || "?").join(", "),
                },
              });
              added++;
              save.textContent = `Adding… ${added} of ${days.length}`;
            }
            closeSheet();
            toast(`Added ${added} bin days`);
            showApp();
          } catch (e) {
            err.textContent = `Stopped after ${added} of ${days.length}: ${e.message}`;
            save.disabled = false;
            save.textContent = "Try the rest again";
            remaining = days.slice(added);
            [...picks, ...colourPicks].forEach((p) => (p.disabled = true));
          }
        },
      },
      h("h1", "Bin calendar"),
      h(
        "p.sub",
        `${upcoming.dates.length} collections${cal.collection_day ? ` on ${cal.collection_day}s` : ""}, ` +
          `${dayLabel(first, "short")} to ${dayLabel(upcoming.dates.at(-1).date, "short")}` +
          (cal.put_out_by ? `. Bins out by ${cal.put_out_by}.` : "."),
      ),
      weekly.length ? h("p", `Every week: ${weekly.map((s) => s.name).join(", ")}.`) : null,
      fortnightly.length && !known
        ? h(
            "fieldset.bin-picks",
            h(
              "legend",
              `Which bins go out ${/^To/.test(dayLabel(first)) ? dayLabel(first).toLowerCase() : `on ${dayLabel(first)}`}? Check the colours on the calendar.`,
            ),
            ...fortnightly.map((s, i) =>
              h("label.check", { for: `bin${i}` }, picks[i], ` ${s.name}`),
            ),
            h("p.sub", "The others go out the week after, and they swap each week from then on."),
          )
        : null,
      h("h2", "Bin colours"),
      h("div.bin-colours", ...cal.streams.flatMap((s, i) => [h("span", s.name), colourPicks[i]])),
      h("h2", "Coming up"),
      preview,
      ...cal.notes.map((n) => h("p.sub", n)),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
}

/**
 * School term dates (closures only): each holiday, bank holiday and training day becomes an
 * all-day "school" event for the children picked, and each early finish an all-day note with
 * its time. Optionally turns on the school pick-up reminder, which skips the closed days.
 */
async function openTermImport(cal, via) {
  const term = { term: true, term_from: cal.first, term_to: cal.last, school: cal.school ?? "" };
  const kids = state.household.people.filter((p) => p.role === "child").map((p) => p.id);
  const who = personChips(kids.length ? kids : [state.me.person_id].filter(Boolean), {
    multi: true,
  });
  const span = (c) =>
    c.from === c.to
      ? dayLabel(c.from, "short")
      : `${dayLabel(c.from, "short")} to ${dayLabel(c.to, "short")}`;
  const boxes = cal.closures.map((c, i) =>
    h("input", { type: "checkbox", id: `tc${i}`, checked: c.to >= localDate() }),
  );
  const earlyTime = h("input", { type: "time", value: cal.early_time ?? "13:30", id: "tearly" });
  const rules = await api("GET", "rules").catch(() => []);
  const pickupRule = rules.find((r) => r.trigger.when === "school.pickup");
  const pickupOn = h("input", { type: "checkbox", id: "tpick", checked: true });
  const pickupTime = h("input", {
    type: "time",
    value: pickupRule?.trigger.time ?? "15:15",
    id: "tpicktime",
  });
  const pickupLead = h(
    "select",
    { id: "tpicklead", "aria-label": "How long before" },
    [0, 15, 30, 60].map((m) =>
      h(
        "option",
        { value: String(m), selected: m === (pickupRule?.trigger.minutes ?? 30) },
        m ? (m === 60 ? "1 hour before" : `${m} min before`) : "At pick-up time",
      ),
    ),
  );
  const err = h("p.error");
  const save = h("button.primary", { type: "submit" }, "Add to the calendar");
  const done = new Set();
  const doneEarly = new Set();
  const upcomingEarly = cal.early.filter((d) => d >= localDate());
  const clock12 = (t) => {
    const [hh, mm] = t.split(":").map(Number);
    return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, "0")} ${hh < 12 ? "am" : "pm"}`;
  };

  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          save.disabled = true;
          const ids = who.value();
          const people = { owner_id: ids[0] ?? null, also_for: ids.slice(1) };
          const picked = cal.closures.filter((c, i) => boxes[i].checked && !done.has(i));
          const total = picked.length + upcomingEarly.length - doneEarly.size;
          let added = 0;
          try {
            for (const [i, c] of cal.closures.entries()) {
              if (!boxes[i].checked || done.has(i)) continue;
              await api("POST", "events", {
                title: c.title,
                starts_at: c.from,
                ends_at: addDays(c.to, 1),
                all_day: true,
                kind: "school",
                captured_via: via,
                ...people,
                meta: { ...term, closed: true },
              });
              done.add(i);
              save.textContent = `Adding… ${++added} of ${total}`;
            }
            const time = earlyTime.value || "13:30";
            for (const d of upcomingEarly) {
              if (doneEarly.has(d)) continue;
              await api("POST", "events", {
                title: `Early finish, school closes at ${clock12(time)}`,
                starts_at: d,
                all_day: true,
                kind: "school",
                captured_via: via,
                ...people,
                meta: { ...term, early: true, early_time: time },
              });
              doneEarly.add(d);
              save.textContent = `Adding… ${++added} of ${total}`;
            }
            if (pickupRule)
              await api("PATCH", `rules/${pickupRule.id}`, {
                enabled: pickupOn.checked,
                ...(pickupOn.checked
                  ? { time: pickupTime.value || "15:15", minutes: Number(pickupLead.value) }
                  : {}),
              });
            closeSheet();
            toast(`Added ${done.size + doneEarly.size} school dates`);
            showApp();
          } catch (e) {
            err.textContent = `Stopped after ${added}: ${e.message}`;
            save.disabled = false;
            save.textContent = "Try the rest again";
          }
        },
      },
      h("h1", "School term dates"),
      h(
        "p.sub",
        `${cal.school ? `${cal.school}, ` : ""}${dayLabel(cal.first, "short")} to ${dayLabel(cal.last, "short")}. ` +
          "The days the school is closed, read from the calendar's colours. Untick any that are wrong.",
      ),
      h("label", "Who's it for"),
      who,
      h("h2", "Closed"),
      h(
        "div.term-list",
        ...cal.closures.map((c, i) =>
          h("label.check", { for: `tc${i}` }, boxes[i], ` ${c.title} · ${span(c)}`),
        ),
      ),
      upcomingEarly.length
        ? [
            h("h2", "Early finishes"),
            h("p.sub", upcomingEarly.map((d) => dayLabel(d, "short")).join(" · ")),
            h("label", { for: "tearly" }, "School closes at (on all of these days)"),
            earlyTime,
          ]
        : null,
      pickupRule
        ? [
            h("h2", "Pick-up reminder"),
            h("label.check", { for: "tpick" }, pickupOn, " Remind the adults on school days"),
            h(
              "p.sub",
              "Only on days the school is open, and at the early-finish time on those days. Change the time here or in Family later.",
            ),
            h("label", { for: "tpicktime" }, "Usual pick-up time"),
            pickupTime,
            pickupLead,
          ]
        : null,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
}

/**
 * A table of dates (a rehearsal plan, fixtures, a club's term): one row, one event, each with a
 * tick box. The name is asked once, for the rows that don't have their own, and tapping a group
 * leaves out the other groups' rows.
 */
function openTableImport(table, via, file = null) {
  const today = localDate();
  const past = (r) => (r.end_date ?? r.date) < today;
  const rows = table.rows.map((r, i) => ({
    ...r,
    box: h("input", { type: "checkbox", id: `tt${i}`, checked: !past(r) }),
    done: false,
  }));
  const unnamed = rows.some((r) => !r.title);
  const name = h("input", {
    id: "ttname",
    maxlength: 100,
    value: table.heading ?? "",
    placeholder: "Dance rehearsal",
  });
  const who = personChips([state.me.person_id].filter(Boolean), { multi: true });
  const kind = h(
    "select",
    { id: "ttkind" },
    Object.entries(KIND_LABELS)
      .filter(([v]) => !["bin", "packed", "lunch", "observance", "renewal"].includes(v))
      .map(([v, l]) => h("option", { value: v }, l)),
  );
  const err = h("p.error");
  const save = h("button.primary", { type: "submit" });
  const picked = () => rows.filter((r) => r.box.checked && !r.done);
  const count = () => {
    const n = picked().length;
    save.textContent = `Add ${n} event${n === 1 ? "" : "s"}`;
    save.disabled = !n;
  };
  for (const r of rows) r.box.addEventListener("change", count);
  const titleOf = (r) => {
    const base = r.title || name.value.trim();
    return (r.group ? `${base} (${r.group})` : base).slice(0, 200);
  };
  const when = (r) =>
    [
      r.end_date
        ? `${dayLabel(r.date, "short")} to ${dayLabel(r.end_date, "short")}`
        : dayLabel(r.date, "short"),
      r.start_time
        ? [r.start_time, r.end_time]
            .filter(Boolean)
            .map((t) => clock(zonedInstant(r.date, t)))
            .join(" to ")
        : null,
    ]
      .filter(Boolean)
      .join(", ");

  let chosen = null; // null: every group
  const groups = h("div.chips");
  const drawGroups = () =>
    groups.replaceChildren(
      ...[null, ...table.groups].map((g) =>
        h(
          "button.chip",
          {
            type: "button",
            "aria-pressed": String(g === chosen),
            onclick: () => {
              chosen = g;
              for (const r of rows)
                r.box.checked = !past(r) && (!chosen || !r.group || r.group === chosen);
              drawGroups();
              count();
            },
          },
          g ?? "All of them",
        ),
      ),
    );
  if (table.groups.length > 1) drawGroups();
  count();

  const startsAt = (r) => (r.start_time ? zonedInstant(r.date, r.start_time) : r.date);
  let picture = null;
  const small = file
    ? sourceSnapshot(file, 900)
        .then((p) => (picture = p))
        .catch(() => {})
    : null;

  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          if (picked().some((r) => !r.title) && !name.value.trim()) {
            err.textContent = "Give them a name first, such as “Dance rehearsal”.";
            name.focus();
            return;
          }
          save.disabled = true;
          await small;
          const ids = who.value();
          const todo = picked();
          let added = 0;
          try {
            for (const r of todo) {
              const overnight = r.end_time && r.end_time <= r.start_time;
              const made = await api("POST", "events", {
                title: titleOf(r),
                starts_at: startsAt(r),
                ends_at: r.start_time
                  ? r.end_time
                    ? zonedInstant(overnight ? addDays(r.date, 1) : r.date, r.end_time)
                    : null
                  : r.end_date
                    ? addDays(r.end_date, 1)
                    : null,
                all_day: !r.start_time,
                location: r.location,
                notes: r.notes,
                kind: kind.value,
                captured_via: via,
                owner_id: ids[0] ?? null,
                also_for: ids.slice(1),
              });
              r.done = true;
              save.textContent = `Adding… ${++added} of ${todo.length}`;
              // What it was read from, kept with each; the event is there even if this isn't.
              await api("PUT", `events/${made.id}/source`, {
                text: r.text,
                ...(picture ? { image: picture } : {}),
              }).catch(() => {});
            }
            closeSheet();
            toast(`Added ${added} event${added === 1 ? "" : "s"}`);
            showApp();
          } catch (e) {
            err.textContent = `Stopped after ${added}: ${e.message}`;
            save.disabled = false;
            save.textContent = "Try the rest again";
          }
        },
      },
      h("h1", `${rows.length} dates found`),
      h("p.sub", "One event for each row. Untick any you don't want; check the days and times."),
      unnamed ? [h("label", { for: "ttname" }, "What are they?"), name] : null,
      table.groups.length > 1 ? [h("label", "Which group?"), groups] : null,
      h("label", "Who's it for"),
      who,
      h(
        "div.term-list",
        ...rows.map((r, i) =>
          h(
            "label.check",
            { for: `tt${i}` },
            r.box,
            h(
              "span",
              h("b", when(r)),
              [r.title, r.group].filter(Boolean).length
                ? ` · ${[r.title, r.group].filter(Boolean).join(" · ")}`
                : "",
              r.location || r.notes
                ? h("div.sub", [r.location, r.notes].filter(Boolean).join(" · "))
                : null,
              r.check ? h("div.error", r.check) : null,
              past(r) ? h("div.sub", "Already gone") : null,
            ),
          ),
        ),
      ),
      h("label", { for: "ttkind" }, "Kind"),
      kind,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
}

/** A temple's festival list opens the festival import instead of a single event. */
async function openListIfFestivals(text, via) {
  const { parseObservanceList } = await loadParser();
  const list = parseObservanceList(text);
  if (!list) return false;
  closeSheet();
  openObservanceImport(list, via);
  return true;
}

/**
 * Festival import (#55): the temple's dates for the year, each with a tick box.
 * Ticked ones become all-day "observance" events for the whole family.
 */
function openObservanceImport(list, via) {
  const today = localDate();
  const upcoming = list.filter((o) => o.date >= today);
  if (!upcoming.length) {
    toast("Every date in that calendar has passed.");
    return;
  }
  const boxes = upcoming.map((o, i) =>
    h("input", { type: "checkbox", id: `obs${i}`, checked: true, onchange: () => count() }),
  );
  const names = upcoming.map((o) => h("input.obs-name", { value: o.name, maxlength: 80 }));
  const save = h("button.primary", { type: "submit" });
  const count = () => {
    const n = boxes.filter((b) => b.checked).length;
    save.textContent = `Add ${n} ${n === 1 ? "festival" : "festivals"}`;
    save.disabled = n === 0;
  };
  count();
  const err = h("p.error");
  const done = new Set(); // indexes already added, so a retry doesn't add them twice
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          save.disabled = true;
          const picked = upcoming.map((o, i) => i).filter((i) => boxes[i].checked && !done.has(i));
          let added = 0;
          try {
            for (const i of picked) {
              await api("POST", "events", {
                title: names[i].value.trim() || upcoming[i].name,
                starts_at: upcoming[i].date,
                all_day: true,
                kind: "observance",
                captured_via: via,
              });
              done.add(i);
              save.textContent = `Adding… ${++added} of ${picked.length}`;
            }
            closeSheet();
            toast(`Added ${done.size} ${done.size === 1 ? "festival" : "festivals"}`);
            showApp();
          } catch (e) {
            err.textContent = `Stopped after ${done.size}: ${e.message}`;
            save.disabled = false;
            save.textContent = "Try the rest again";
          }
        },
      },
      h("h1", "Festivals"),
      h(
        "p.sub",
        `${upcoming.length} dates from ${dayLabel(upcoming[0].date, "short")} to ${dayLabel(upcoming.at(-1).date, "short")}. ` +
          "Untick any you don't keep, and fix a name if it reads oddly.",
      ),
      h(
        "ul.obs-list",
        ...upcoming.map((o, i) =>
          h("li", boxes[i], h("label", { for: `obs${i}` }, dayLabel(o.date, "short")), names[i]),
        ),
      ),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
}

// ---------- Meals (M5) ----------

const MEAL_SLOTS = [
  ["breakfast", "Breakfast"],
  ["lunch", "Lunch"],
  ["dinner", "Dinner"],
];
const SLOT_LABELS = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks" };
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The Monday after today (plans usually arrive before the week they're for). */
function nextMonday() {
  const today = localDate();
  const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 = Monday
  return addDays(today, 7 - dow);
}

/**
 * Meal plan import (#69): the week as read, one box per meal to fix before saving.
 * Saved for a chosen week and, for a diet, for one person.
 */
function openMealImport(plan, via) {
  const start = h("input", { type: "date", value: nextMonday(), required: true });
  const who = personChips(null, { allowNone: true });
  who.firstChild.textContent = "Family";
  const byDay = new Map(plan.days.map((d) => [d.day, d.meals]));
  const heads = [];
  const boxes = DAY_NAMES.map((name, day) => {
    const head = h("h3.meal-day", name);
    heads.push(head);
    return {
      head,
      inputs: MEAL_SLOTS.map(([slot, label]) =>
        h("input.meal-dish", {
          value: byDay.get(day)?.[slot] ?? "",
          maxlength: 200,
          placeholder: label,
          "aria-label": `${name} ${label.toLowerCase()}`,
        }),
      ),
    };
  });
  const snacks = h("input.meal-dish", {
    value: plan.snacks ?? "",
    maxlength: 200,
    placeholder: "Snacks for every day (optional)",
  });
  const label = () => {
    if (!start.value) return;
    boxes.forEach((b, i) => (b.head.textContent = dayLabel(addDays(start.value, i), "short")));
  };
  start.addEventListener("change", label);
  label();
  const found = plan.days.reduce((n, d) => n + Object.keys(d.meals).length, 0);
  const err = h("p.error");
  const save = h("button.primary", { type: "submit" }, "Save the week");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const meals = boxes.flatMap((b, i) => {
            const date = addDays(start.value, i);
            const rows = b.inputs
              .map((input, s) => ({ date, slot: MEAL_SLOTS[s][0], dish: input.value.trim() }))
              .filter((m) => m.dish);
            if (snacks.value.trim()) rows.push({ date, slot: "snack", dish: snacks.value.trim() });
            return rows;
          });
          if (!meals.length) {
            err.textContent = "Add at least one meal.";
            return;
          }
          save.disabled = true;
          try {
            await api("POST", "meal-plans", {
              title: plan.title || `Week of ${dayLabel(start.value, "short")}`,
              person_id: who.value(),
              meals,
            });
            closeSheet();
            toast(`Saved ${meals.length} meals`);
            showApp();
          } catch (e) {
            err.textContent = e.message;
            save.disabled = false;
          }
        },
      },
      h("h1", "Meal plan"),
      h(
        "p.sub",
        `Found ${found} of 21 meals${via === "photo" ? " in the photo" : ""}. ` +
          "Fix anything that reads oddly, fill any gaps, then save.",
      ),
      h("label", "Week starting", start),
      h("label", "Whose plan", who),
      ...boxes.map((b) => h("div.meal-day-box", b.head, ...b.inputs)),
      h("h3.meal-day", "Snacks"),
      snacks,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        save,
      ),
    ),
  );
}

/** Fix or remove one meal, or the whole plan it came from. */
function openMealSheet(meal) {
  const dish = h("input", { value: meal.dish, maxlength: 200, required: true });
  const err = h("p.error");
  const act = async (fn, done) => {
    try {
      await fn();
      closeSheet();
      toast(done);
      refresh();
    } catch (e) {
      err.textContent = e.message;
    }
  };
  openSheet(
    h(
      "form",
      {
        onsubmit: (ev) => {
          ev.preventDefault();
          act(() => api("PATCH", `meals/${meal.id}`, { dish: dish.value.trim() }), "Saved");
        },
      },
      h("h1", `${SLOT_LABELS[meal.slot]} · ${dayLabel(meal.date, "short")}`),
      h("label", "Dish", dish),
      meal.ingredients.length
        ? h("p.sub", `Needs: ${meal.ingredients.map((i) => i.name).join(", ")}`)
        : null,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h(
          "button",
          {
            type: "button",
            onclick: () => act(() => api("DELETE", `meals/${meal.id}`), "Removed"),
          },
          "Remove",
        ),
        h("button.primary", { type: "submit" }, "Save"),
      ),
      h(
        "button.link.danger",
        {
          type: "button",
          onclick: () =>
            confirm("Delete every meal from this plan?") &&
            act(() => api("DELETE", `meal-plans/${meal.plan_id}`), "Plan deleted"),
        },
        "Delete the whole plan",
      ),
    ),
  );
}

const showMeals = () => !hiddenKinds().has("meals");

/** Today's meals (#70), breakfast to snacks; tap one to fix it. */
function mealsSection(meals) {
  if (!showMeals() || !meals?.length) return null;
  const people = peopleById();
  return [
    h("h2", "Meals"),
    h(
      "ul.list.meals",
      meals.map((m) =>
        h(
          "li.item",
          {
            role: "button",
            tabIndex: 0,
            onclick: () => openMealSheet(m),
          },
          h("span.when", SLOT_LABELS[m.slot]),
          h(
            "div.main",
            h("div.title", m.dish),
            m.person_id
              ? h("div.meta", `${people.get(m.person_id)?.display_name ?? ""}'s plan`)
              : null,
          ),
        ),
      ),
    ),
  ];
}

/** A day's meals in one short line for the week view. */
function mealsLine(meals) {
  if (!showMeals() || !meals?.length) return null;
  const main = meals.filter((m) => m.slot !== "snack");
  if (!main.length) return null;
  return h(
    "p.meals-line",
    main.map((m) =>
      h(
        "button.meal-chip",
        { type: "button", onclick: () => openMealSheet(m) },
        h("b", `${SLOT_LABELS[m.slot]} `),
        m.dish,
      ),
    ),
  );
}

/** Something shared from another app waits in the service worker's cache. */
async function takeShared() {
  history.replaceState(null, "", "/");
  try {
    const cache = await caches.open("openbaya-share");
    const meta = await cache.match("/share/meta");
    if (!meta) return;
    const { text, file } = await meta.json();
    const blob = file ? await (await cache.match("/share/file"))?.blob() : null;
    await caches.delete("openbaya-share");
    const f = blob ? new File([blob], file.name, { type: file.type }) : null;
    // A photo could be a receipt: adults choose where it goes.
    if (f && f.type.startsWith("image/") && peopleById().get(state.me?.person_id)?.role === "adult")
      return openSheet(
        h("h1", "What is it?"),
        h(
          "button.primary",
          { type: "button", onclick: () => (closeSheet(), openCaptureSheet({ text, file: f })) },
          "📅 Something for the family's days",
        ),
        h(
          "button",
          { type: "button", onclick: () => (closeSheet(), openMoneyFrom({ scan: true, file: f })) },
          "🧾 A receipt for Money",
        ),
      );
    openCaptureSheet({ text, file: f });
  } catch {
    toast("Couldn't open what was shared. Try copy and paste.");
  }
}

/**
 * Something sent from the iPhone Share menu through the Shortcut waits on the hub for
 * an hour. It's taken (and deleted there) when this phone opens, then read here as usual.
 */
let inboxBusy = false;
async function checkInbox() {
  if (inboxBusy || sheetOpen() || !state.me?.person_id) return;
  inboxBusy = true;
  try {
    const { item, waiting } = await api("POST", "inbox/take");
    if (!item) return;
    let file = null;
    if (item.file) {
      const bytes = Uint8Array.from(atob(item.file), (ch) => ch.charCodeAt(0));
      file = new File([bytes], item.name || "shared", { type: item.mime || "" });
    }
    openCaptureSheet({ text: item.text, file });
    if (waiting)
      toast(
        `${waiting} more shared ${waiting === 1 ? "item waits" : "items wait"}: they open next.`,
      );
  } catch {
    // Offline or an older hub: nothing to pick up.
  } finally {
    inboxBusy = false;
  }
}

/** The Share menu Shortcut for iPhone: a send-only link for this person. */
async function openShareLinkSheet() {
  if (!confirm("Make a new Share menu link? Any older link you set up stops working.")) return;
  try {
    const { url } = await api("POST", "share-link");
    const box = h("textarea", { rows: 3, readonly: true }, url);
    // For "Describe a shortcut" in the Shortcuts app (Apple Intelligence).
    const prompt = [
      "Make a shortcut called Add to OpenBaya.",
      "It shows in the Share Sheet and accepts text, images, PDFs and files.",
      `It gets the contents of the URL ${url} with method POST and a Form request body that has one field named file, of type File, set to the Shortcut Input.`,
      "Then it shows a notification with the contents of that URL.",
      "Nothing else: do not open any URL or app.",
    ].join(" ");
    const promptBox = h("textarea", { rows: 7, readonly: true }, prompt);
    const copy = (text, area) => async () => {
      try {
        await navigator.clipboard.writeText(text);
        toast("Copied");
      } catch {
        area.select();
      }
    };
    openSheet(
      h("h1", "iPhone Share menu"),
      h(
        "p.sub",
        "This link lets your Shortcut send things to OpenBaya. It can only send, and only your phone picks them up. It's shown once.",
      ),
      box,
      h(
        "div.row",
        { style: { marginTop: "12px" } },
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(url);
                toast("Copied");
              } catch {
                box.select();
              }
            },
          },
          "Copy link",
        ),
      ),
      h("h2", "Quickest: let the iPhone build it"),
      h(
        "p.sub",
        "With Apple Intelligence: copy this, open Shortcuts, tap +, and paste it into Describe a shortcut. Then check it against the steps below.",
      ),
      promptBox,
      h(
        "div.row",
        { style: { marginTop: "12px" } },
        h(
          "button.primary",
          { type: "button", onclick: copy(prompt, promptBox) },
          "Copy prompt with link",
        ),
      ),
      h("h2", "Or make the Shortcut yourself (once)"),
      h(
        "ol",
        h("li", "Copy the link above, then open the Shortcuts app and tap +."),
        h(
          "li",
          "Name it Add to OpenBaya. Tap the ⓘ button, turn on Show in Share Sheet, and set it to receive Text, Images, PDFs and Files.",
        ),
        h(
          "li",
          "Add the action Get Contents of URL. Paste the link as the URL. Tap the arrow: Method POST, Request Body Form. Add a field of type File, called file, set to Shortcut Input.",
        ),
        h("li", "Add the action Show Notification with Contents of URL as the text. Tap Done."),
      ),
      h(
        "p.sub",
        "Then in Photos, Mail, Safari or Files: Share → Add to OpenBaya. An OpenBaya notification follows: tap it and OpenBaya opens with what you shared, ready to check (with notifications off, open OpenBaya from your Home Screen). For a WhatsApp message, tap and hold it, tap More, then the Share button at the bottom. ",
        h("a", { href: "/iphone.html" }, "Full guide"),
      ),
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button.primary", { type: "button", onclick: closeSheet }, "Done"),
      ),
    );
  } catch (e) {
    toast(e.message);
  }
}

/** Suggested prep items from a capture, each one can be unticked or renamed. */
function draftPrep(draft, dateInput) {
  const rows = (draft.prep || []).map((p) => {
    const on = h("input", { type: "checkbox", checked: true, "aria-label": `Add ${p.title}` });
    const title = h("input", { value: p.title, maxlength: 120, "aria-label": "Prep item" });
    const when = h("span.muted");
    const due = () => {
      if (!dateInput.value) return null;
      const d = addDays(dateInput.value, -p.days_before);
      return d < localDate() ? localDate() : d;
    };
    const show = () => (when.textContent = due() ? `by ${dayLabel(due(), "short")}` : "");
    dateInput.addEventListener("change", show);
    show();
    return { el: h("li.draft-prep", on, title, when), on, title, due };
  });
  const box = rows.length
    ? h(
        "div.prep",
        h("label", "Also add to the car park"),
        h(
          "ul.prep-list",
          rows.map((r) => r.el),
        ),
      )
    : null;
  return {
    box,
    chosen: () =>
      rows
        .filter((r) => r.on.checked && r.title.value.trim())
        .map((r) => ({ title: r.title.value, due_on: r.due() })),
  };
}

/** Prep items for an event ("buy a present"), kept on the car park list. */
function prepSection(event, eventDate) {
  const box = h("div.prep");
  const twoBefore = new Date(`${eventDate}T12:00:00`);
  twoBefore.setDate(twoBefore.getDate() - 2);
  const suggested = localDate(twoBefore.toISOString());
  const input = h("input", {
    maxlength: 120,
    placeholder: "Buy a present…",
    "aria-label": "New prep item",
  });
  const due = h("input", {
    type: "date",
    value: suggested < localDate() ? localDate() : suggested,
    "aria-label": "Prep item due date",
  });
  const listEl = h("ul.prep-list");
  const load = async () => {
    const items = await api("GET", `chores?status=all&event_id=${event.id}`);
    listEl.replaceChildren(
      ...items.map((c) => {
        const box = h("input", { type: "checkbox", checked: Boolean(c.done_at) });
        box.addEventListener("change", async () => {
          try {
            await api("POST", `chores/${c.id}/${box.checked ? "complete" : "reopen"}`);
          } catch (e) {
            box.checked = !box.checked;
            toast(e.message);
          }
        });
        const when = c.due_on ? ` · by ${dayLabel(c.due_on, "short")}` : "";
        return h("li", h("label.inline", box, ` ${c.title}`, h("span.muted", when)));
      }),
    );
    if (!items.length) listEl.append(h("li.muted", "Nothing to prepare yet."));
  };
  const add = async () => {
    if (!input.value.trim()) return;
    try {
      await api("POST", "chores", {
        title: input.value,
        list: "carpark",
        due_on: due.value || null,
        event_id: event.id,
      });
      input.value = "";
      await load();
      toast("Added to the car park");
    } catch (e) {
      toast(e.message);
    }
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      add();
    }
  });
  box.append(
    h("label", "To prepare"),
    listEl,
    h("div.row", input, due, h("button", { type: "button", onclick: add }, "Add")),
  );
  load().catch((e) => listEl.replaceChildren(h("li.muted", e.message)));
  return box;
}

/**
 * New or edit event. `draft` (from capture) pre-fills a new event; blanks the parser
 * couldn't fill are highlighted so they get checked.
 */
/** A new event filled in from an existing one: same title, time, place, people and kind. */
function copyDraft(e) {
  const allDay = Boolean(e.all_day);
  const first = allDay ? e.starts_at.slice(0, 10) : localDate(e.starts_at);
  return {
    title: e.title,
    date: first,
    all_day: allDay,
    end_date: allDay && e.ends_at ? addDays(e.ends_at.slice(0, 10), -1) : undefined,
    start_time: allDay ? undefined : clock24(e.starts_at),
    end_time: !allDay && e.ends_at ? clock24(e.ends_at) : undefined,
    location: e.location ?? "",
    kind: e.kind,
    owner_id: e.owner_id,
    for_ids: e.for_ids,
    notes: e.notes ?? "",
    remind: e.remind,
    meta: e.meta?.born ? { born: e.meta.born } : undefined,
    critical: e.meta?.critical === true,
    payment: e.meta?.payment === true,
    pay_times: e.meta?.pay_times,
    copy: true,
  };
}

function openEventSheet(existing, draft) {
  const isEdit = Boolean(existing);
  // A new event starts at the next full hour today, never at a time that has gone.
  const nextHour = Number(clock24(Date.now()).slice(0, 2)) + 1;
  const late = nextHour > 22;
  const usualStart = (day) =>
    day === localDate() && !late ? `${String(nextHour).padStart(2, "0")}:00` : "09:00";
  const startDate = existing
    ? existing.all_day
      ? existing.starts_at.slice(0, 10)
      : localDate(existing.starts_at)
    : draft?.date || (late ? addDays(localDate(), 1) : localDate());
  const title = h("input", {
    value: existing?.title || draft?.title || "",
    maxlength: 200,
    required: true,
    placeholder: "Swimming, dentist, school run…",
    id: "etitle",
  });
  const date = h("input", { type: "date", value: startDate, required: true, id: "edate" });
  const critical = h("input", {
    type: "checkbox",
    id: "ecritical",
    checked: existing?.meta?.critical === true || draft?.critical === true,
  });
  const pay = paymentFields(
    existing ? existing.meta?.payment === true : draft?.payment === true,
    existing?.meta?.pay_times ?? draft?.pay_times,
  );
  const allDay = h("input", {
    type: "checkbox",
    checked: existing?.all_day || draft?.all_day || false,
  });
  // The last day of an all-day event (its end is the morning after, so one day back).
  const lastDay =
    existing?.all_day && existing.ends_at
      ? addDays(existing.ends_at.slice(0, 10), -1)
      : draft?.end_date || startDate;
  const untilDay = h("input", {
    type: "date",
    value: lastDay > startDate ? lastDay : startDate,
    id: "euntilday",
  });
  const untilRow = h("div", h("label", { for: "euntilday" }, "Until (the last day)"), untilDay);
  date.addEventListener("change", () => {
    if (untilDay.value < date.value) untilDay.value = date.value;
  });
  const start = h("input", {
    type: "time",
    value:
      existing && !existing.all_day
        ? clock24(existing.starts_at)
        : draft?.start_time || usualStart(startDate),
    id: "estart",
  });
  const durations = [
    ["15", "15 min"],
    ["30", "30 min"],
    ["60", "1 hour"],
    ["90", "1½ hours"],
    ["120", "2 hours"],
    ["240", "4 hours"],
    ["0", "No end time"],
  ];
  const currentDuration =
    existing && !existing.all_day && existing.ends_at
      ? String(Math.round((Date.parse(existing.ends_at) - Date.parse(existing.starts_at)) / 60000))
      : existing
        ? "0"
        : draft?.start_time && draft?.end_time
          ? String(minutesBetween(draft.start_time, draft.end_time))
          : "60";
  const duration = h(
    "select",
    { id: "edur" },
    durations.map(([v, l]) => h("option", { value: v, selected: v === currentDuration }, l)),
  );
  if (![...duration.options].some((o) => o.selected))
    duration.append(
      h("option", { value: currentDuration, selected: true }, `${currentDuration} min`),
    );
  const location = h("input", {
    value: existing?.location || draft?.location || "",
    maxlength: 200,
    placeholder: "Optional",
    id: "eloc",
  });
  const named = state.household.people.find((p) => draft?.person_names?.includes(p.display_name));
  const who = personChips(
    existing
      ? existing.for_ids?.length
        ? existing.for_ids
        : [existing.owner_id].filter(Boolean)
      : draft?.for_ids?.length
        ? draft.for_ids
        : [named?.id ?? state.me.person_id].filter(Boolean),
    { multi: true },
  );
  const kind = h(
    "select",
    { id: "ekind" },
    Object.entries(KIND_LABELS).map(([v, l]) =>
      h("option", { value: v, selected: v === (existing?.kind || draft?.kind || "other") }, l),
    ),
  );
  // The weekday next to the date makes a misread date obvious.
  const weekday = h("span.muted.weekday");
  const showWeekday = () =>
    (weekday.textContent = date.value
      ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(
          new Date(date.value + "T00:00:00Z"),
        )
      : "");
  date.addEventListener("change", showWeekday);
  showWeekday();
  const read = Boolean(draft && !draft.slot && !draft.copy); // from a message, photo or voice
  const prep = read ? draftPrep(draft, date) : null;
  const notes = h(
    "textarea",
    { id: "enotes", rows: 2, maxlength: 2000, placeholder: "Optional" },
    existing?.notes || draft?.notes || "",
  );
  if (read) {
    if (!draft.title) title.classList.add("blank");
    if (!draft.date) date.classList.add("blank");
    if (!draft.all_day && !draft.start_time) start.classList.add("blank");
  }
  const timeRow = h(
    "div.row",
    h("div", h("label", { for: "estart" }, "Starts"), start),
    h("div", h("label", { for: "edur" }, "Lasts"), duration),
  );
  // Repeating: classes and clubs that happen every week.
  const repeat = h(
    "select",
    { id: "erepeat" },
    [
      ["none", "Doesn't repeat"],
      ["weekly", "Every week"],
      ["fortnightly", "Every 2 weeks"],
      ["daily", "Every day"],
      ["monthly", "Every month"],
      ["yearly", "Every year"],
    ].map(([v, l]) => h("option", { value: v }, l)),
  );
  const repeatUntil = h("input", { type: "date", id: "euntil" });
  const untilBox = h(
    "div",
    { hidden: true },
    h("label", { for: "euntil" }, "Until (optional)"),
    repeatUntil,
  );
  repeat.addEventListener("change", () => (untilBox.hidden = repeat.value === "none"));
  if (!existing && draft?.kind === "birthday") repeat.value = "yearly";
  untilBox.hidden = repeat.value === "none";
  let startChosen = Boolean(existing || draft?.start_time);
  const gone = h("p.warn", { role: "status" });
  const showGone = () =>
    (gone.textContent =
      !isEdit &&
      !pay.box.checked &&
      repeat.value === "none" &&
      date.value &&
      (allDay.checked
        ? untilDay.value < localDate()
        : start.value && Date.parse(zonedInstant(date.value, start.value)) < Date.now())
        ? "That time has already passed, so no reminder will come."
        : "");
  start.addEventListener("change", () => {
    startChosen = true;
    showGone();
  });
  date.addEventListener("change", () => {
    if (!startChosen && date.value) start.value = usualStart(date.value);
    showGone();
  });
  for (const box of [untilDay, allDay, repeat, pay.box]) box.addEventListener("change", showGone);
  showGone();
  // Remind me: any of these, per event.
  const remindPicked = new Set(
    existing?.remind ?? draft?.remind ?? (draft?.kind === "birthday" ? ["eve", "morning"] : []),
  );
  const remindBox = h(
    "div.chips.remind",
    [
      ["start", "When it starts"],
      ["15m", "15 min before"],
      ["1h", "1 hour before"],
      ["2h", "2 hours before"],
      ["4h", "4 hours before"],
      ["1d", "A day before"],
      ["eve", "Evening before"],
      ["morning", "Morning of"],
    ].map(([code, text]) => {
      const chip = h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": String(remindPicked.has(code)),
          onclick: () => {
            if (remindPicked.has(code)) remindPicked.delete(code);
            else remindPicked.add(code);
            chip.setAttribute("aria-pressed", String(remindPicked.has(code)));
          },
        },
        text,
      );
      chip.dataset.code = code;
      return chip;
    }),
  );
  const setRemind = (codes) => {
    remindPicked.clear();
    codes.forEach((x) => remindPicked.add(x));
    for (const chip of remindBox.children)
      chip.setAttribute("aria-pressed", String(remindPicked.has(chip.dataset.code)));
  };
  // Birthdays: the year they were born, to show the age they turn.
  const born = h("input", {
    id: "eborn",
    type: "number",
    inputmode: "numeric",
    min: 1900,
    max: new Date().getFullYear(),
    placeholder: "Optional, e.g. 2018",
    value: existing?.meta?.born ?? draft?.meta?.born ?? "",
  });
  const bornBox = h("div", h("label", { for: "eborn" }, "Born in (year)"), born);
  const showBorn = () => (bornBox.hidden = kind.value !== "birthday");
  kind.addEventListener("change", showBorn);
  showBorn();
  // Birthdays: all day, every year, reminders the evening before and that morning.
  kind.addEventListener("change", () => {
    if (kind.value !== "birthday") return;
    allDay.checked = true;
    allDay.dispatchEvent(new Event("change"));
    if (!isEdit) {
      repeat.value = "yearly";
      repeat.dispatchEvent(new Event("change"));
    }
    setRemind(["eve", "morning"]);
  });
  const scopeName = "escope";
  const scopeBox = existing?.series_id
    ? h(
        "fieldset.scope",
        h("legend", "This repeats. Change:"),
        h(
          "label.check",
          h("input", { type: "radio", name: scopeName, value: "one", checked: true }),
          " Only this one",
        ),
        h(
          "label.check",
          h("input", { type: "radio", name: scopeName, value: "following" }),
          " This and later ones",
        ),
      )
    : null;
  const syncTime = () => {
    timeRow.hidden = allDay.checked;
    untilRow.hidden = !allDay.checked;
  };
  allDay.addEventListener("change", syncTime);
  syncTime();
  const err = h("p.error");

  let made = null; // added already, when only its prep failed and Add is tapped again
  let prepLeft = null;
  const fields = () => {
    const body = {
      title: title.value,
      all_day: allDay.checked,
      location: location.value || null,
      owner_id: who.value()[0] ?? null,
      also_for: who.value().slice(1),
      kind: kind.value,
      notes: notes.value.trim() || null,
    };
    if (draft) {
      body.captured_via = draft.captured_via;
      if (kind.value === "renewal" && (draft.amount != null || draft.provider)) {
        // Who it's with and last year's price; never policy or account numbers (#54).
        body.meta = {
          ...(draft.amount != null ? { amount: draft.amount } : {}),
          ...(draft.provider ? { provider: draft.provider } : {}),
        };
        body.notes = [
          notes.value.trim(),
          draft.provider && `With ${draft.provider}`,
          draft.amount != null && `Last paid £${draft.amount.toFixed(2)}`,
        ]
          .filter(Boolean)
          .join(". ");
      }
    }
    if (allDay.checked) {
      body.starts_at = date.value;
      body.ends_at = untilDay.value > date.value ? addDays(untilDay.value, 1) : null;
    } else {
      body.starts_at = zonedInstant(date.value, start.value);
      const mins = Number(duration.value);
      body.ends_at = mins
        ? new Date(Date.parse(body.starts_at) + mins * 60000).toISOString()
        : null;
    }
    body.remind = [...remindPicked];
    if (kind.value === "birthday" || existing?.meta?.born) {
      const meta = { ...(existing?.meta ?? {}) };
      if (kind.value === "birthday" && born.value) meta.born = Number(born.value);
      else delete meta.born;
      body.meta = Object.keys(meta).length ? meta : null;
    }
    if (critical.checked || existing?.meta?.critical) {
      const meta = { ...(existing?.meta ?? {}), ...(body.meta ?? {}) };
      if (critical.checked) meta.critical = true;
      else delete meta.critical;
      body.meta = Object.keys(meta).length ? meta : null;
    }
    if (pay.box.checked || existing?.meta?.payment) {
      const meta = { ...(existing?.meta ?? {}), ...(body.meta ?? {}) };
      // A cleared critical tick stays cleared: the merge above starts from what was saved.
      if (!critical.checked) delete meta.critical;
      delete meta.pay_times;
      if (pay.box.checked) {
        meta.payment = true;
        if (pay.times()) meta.pay_times = pay.times();
      } else delete meta.payment;
      body.meta = Object.keys(meta).length ? meta : null;
    }
    if (!isEdit && repeat.value !== "none") {
      body.repeat = repeat.value;
      if (repeatUntil.value) body.repeat_until = repeatUntil.value;
    }
    return body;
  };
  const save = async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const scope = scopeBox?.querySelector("input:checked").value;
    // "This and later ones" gives them all what the form says, changed today or not.
    const body = isEdit && scope !== "following" ? changedOnly(was, fields()) : fields();
    if (isEdit && !Object.keys(body).length) return closeSheet();
    if (scope) body.scope = scope;
    // A birth year belongs to every year of the birthday, not just this one.
    if (scopeBox && String(existing?.meta?.born ?? "") !== born.value) body.scope = "following";
    try {
      if (isEdit) await api("PATCH", `events/${existing.id}`, body);
      else {
        const first = !made;
        made ??= await api("POST", "events", body);
        if (first && (draft?.source_text || draft?.source_image))
          await api("PUT", `events/${made.id}/source`, {
            text: draft.source_text || undefined,
            image: draft.source_image || undefined,
          }).catch(() => toast("Added, but the original couldn't be kept"));
        prepLeft ??= prep?.chosen() || [];
        while (prepLeft.length) {
          await api("POST", "chores", { ...prepLeft[0], list: "carpark", event_id: made.id });
          prepLeft.shift();
        }
      }
      closeSheet();
      toast(
        isEdit ? "Saved" : prep?.chosen().length ? "Added, with prep in the car park" : "Added",
      );
      refresh();
    } catch (e) {
      err.textContent = e.message;
    }
  };

  const was = fields();
  openSheet(
    h(
      "form",
      { onsubmit: save },
      h(
        "h1",
        isEdit
          ? "Edit event"
          : read
            ? "Check and add"
            : draft?.copy
              ? "Copy of an event"
              : "New event",
      ),
      read
        ? h("p.sub", "Read from your message. Check anything highlighted.")
        : isEdit || draft?.copy
          ? null
          : h(
              "button.link",
              { type: "button", onclick: () => (closeSheet(), openCaptureSheet()) },
              "Paste a message instead",
            ),
      h("label", { for: "etitle" }, "What"),
      title,
      h("label", { for: "edate" }, "When ", weekday),
      date,
      h("label.check", allDay, "All day"),
      untilRow,
      timeRow,
      gone,
      isEdit ? null : h("label", { for: "erepeat" }, "Repeats"),
      isEdit ? null : repeat,
      isEdit ? null : untilBox,
      h("label", "Remind me"),
      remindBox,
      h(
        "label.check.critical",
        { for: "ecritical" },
        critical,
        " ‼️ Critical: keep alerting until someone taps Got it",
      ),
      criticalNote(critical, () => who.value()),
      amAdult() ? pay.nodes : null,
      isEdit && amAdult() ? paidRow(existing) : null,
      h("label", "Who's it for (tap more than one if it's for several)"),
      who,
      h("label", { for: "eloc" }, "Where"),
      location,
      h("label", { for: "enotes" }, "Notes"),
      notes,
      h("label", { for: "ekind" }, "Kind"),
      kind,
      bornBox,
      prep?.box,
      draft ? sourceView(draft.source_text, draft.source_image) : null,
      isEdit ? prepSection(existing, startDate) : null,
      isEdit && existing.kind === "birthday" ? owedGifts(existing.title) : null,
      isEdit && existing.editable ? sourceSection(existing) : null,
      scopeBox,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        isEdit
          ? h(
              "button.danger",
              {
                type: "button",
                onclick: async () => {
                  if (existing.series_id) return openRepeatDeleteSheet(existing, startDate);
                  if (!confirm(`Delete "${existing.title}"?`)) return;
                  await api("DELETE", `events/${existing.id}`);
                  closeSheet();
                  toast("Deleted");
                  refresh();
                },
              },
              "Delete",
            )
          : h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, isEdit ? "Save" : "Add"),
      ),
      isEdit && existing.editable
        ? h(
            "button.link",
            {
              type: "button",
              onclick: () => {
                closeSheet();
                openEventSheet(null, copyDraft(existing));
                toast("Copy: pick the day and Add");
              },
            },
            "⧉ Copy this event",
          )
        : null,
      isEdit ? historySection("event", existing) : null,
    ),
  );
}

/** Deleting a repeating event: one date, a few weeks (holidays), or from here on. */
function openRepeatDeleteSheet(ev, day) {
  const until = h("input", { type: "date", value: addDays(day, 14), min: day, id: "skipuntil" });
  const err = h("p.error");
  const go = async (query, message) => {
    try {
      await api("DELETE", `events/${ev.id}${query}`);
      closeSheet();
      toast(message);
      refresh();
    } catch (e) {
      err.textContent = e.message;
    }
  };
  openSheet(
    h("h1", `Remove "${ev.title}"`),
    h("p.sub", `From ${dayLabel(day)}. It repeats, so choose how much to remove.`),
    h(
      "button.wide",
      { type: "button", onclick: () => go("", "Removed this one") },
      "Only this one",
    ),
    h("label", { for: "skipuntil" }, "Skip every one from this date up to"),
    until,
    h(
      "button.wide",
      {
        type: "button",
        onclick: () =>
          go(
            `?scope=until&until=${until.value}`,
            `Skipped until ${dayLabel(until.value, "short")}`,
          ),
      },
      "Skip these weeks (e.g. holidays)",
    ),
    h(
      "button.wide.danger",
      {
        type: "button",
        onclick: () => {
          if (confirm(`Stop "${ev.title}" from ${dayLabel(day)} onwards?`))
            go("?scope=following", "Stopped from here on");
        },
      },
      "This and every later one",
    ),
    err,
  );
}

/** How a to-do repeats: value() is its RRULE, or "" for just once. */
function repeatFields(current = "", dueOn = null, changed = () => {}) {
  const weekdays = [
    ["MO", "Mon"],
    ["TU", "Tue"],
    ["WE", "Wed"],
    ["TH", "Thu"],
    ["FR", "Fri"],
    ["SA", "Sat"],
    ["SU", "Sun"],
  ];
  const day0 = new Date((dueOn || localDate()) + "T00:00:00Z").getUTCDay();
  const weekly = /^FREQ=WEEKLY(;INTERVAL=2)?;BYDAY=(MO|TU|WE|TH|FR|SA|SU)$/.exec(current || "");
  const mode = weekly ? (weekly[1] ? "FORTNIGHT" : "WEEKLY") : current || "";
  const choices = [
    ["", "Just once"],
    ["FREQ=DAILY", "Every day"],
    ["WEEKLY", "Every week on…"],
    ["FORTNIGHT", "Every other week on…"],
    ["FREQ=MONTHLY", "Every month"],
  ];
  // One made another way (by voice, or an older version) is kept as it is.
  if (!choices.some(([v]) => v === mode)) choices.push([mode, repeatLabel(mode)]);
  const repeat = h(
    "select",
    { id: "crep" },
    choices.map(([v, l]) => h("option", { value: v, selected: v === mode }, l)),
  );
  const day = h(
    "select",
    { id: "cday" },
    weekdays.map(([v, l], i) =>
      h("option", { value: v, selected: weekly ? v === weekly[2] : i === (day0 + 6) % 7 }, l),
    ),
  );
  const dayRow = h("div", h("label", { for: "cday" }, "Day"), day);
  const sync = () => (dayRow.hidden = !["WEEKLY", "FORTNIGHT"].includes(repeat.value));
  repeat.addEventListener("change", () => (sync(), changed()));
  sync();
  return {
    nodes: [h("label", { for: "crep" }, "Repeats"), repeat, dayRow],
    value: () =>
      repeat.value === "WEEKLY"
        ? `FREQ=WEEKLY;BYDAY=${day.value}`
        : repeat.value === "FORTNIGHT"
          ? `FREQ=WEEKLY;INTERVAL=2;BYDAY=${day.value}`
          : repeat.value,
  };
}

function openChoreSheet() {
  const title = h("input", {
    maxlength: 120,
    required: true,
    placeholder: "Empty dishwasher, feed the cat…",
    id: "ctitle",
  });
  const who = personChips(null, { allowNone: true });
  const critical = h("input", { type: "checkbox" });
  const due = h("input", { type: "date", id: "cdue" });
  const dueRow = h("div", h("label", { for: "cdue" }, "Due (optional)"), due);
  const repeat = repeatFields("", null, () => (dueRow.hidden = Boolean(repeat.value())));
  const err = h("p.error");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const recurrence = repeat.value() || undefined;
          try {
            await api("POST", "chores", {
              title: title.value,
              assignee_id: who.value() || undefined,
              recurrence,
              due_on: !recurrence && due.value ? due.value : undefined,
              critical: critical.checked || undefined,
            });
            closeSheet();
            toast("Chore added");
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", "New chore"),
      h("label", { for: "ctitle" }, "What"),
      title,
      h("label", "Who"),
      who,
      repeat.nodes,
      dueRow,
      h(
        "label.check.critical",
        critical,
        " ‼️ Critical: alert them until it's done (on its due day, or now)",
      ),
      criticalNote(critical, () => [who.value()].filter(Boolean)),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, "Add"),
      ),
    ),
  );
}

/** People's colours: they mark each person's events on every screen and on the TV. */
const PERSON_COLOURS = [
  "#ff6a2b",
  "#e0457b",
  "#c77dff",
  "#7c6cf2",
  "#4f8cff",
  "#2bb3c0",
  "#4fd1a5",
  "#7cc35a",
  "#e6c229",
  "#ffb347",
  "#b08968",
  "#8a8f98",
];

/** Add a person, or change a person's name, colour or whether they're a child. */
function openPersonSheet(person = null) {
  const editing = Boolean(person);
  const name = h("input", {
    maxlength: 40,
    required: true,
    id: "pname",
    value: person?.display_name ?? "",
  });
  const child = h("input", { type: "checkbox", checked: person?.role === "child" });
  const used = new Set(state.household.people.map((p) => p.colour));
  let colour = person?.colour ?? PERSON_COLOURS.find((c) => !used.has(c)) ?? PERSON_COLOURS[0];
  const custom = h("input", {
    type: "color",
    value: colour,
    "aria-label": "Any other colour",
    oninput: () => pick(custom.value),
  });
  const swatches = PERSON_COLOURS.map((c) =>
    h("button.swatch", {
      type: "button",
      style: { background: c },
      "aria-label": `Colour ${c}`,
      onclick: () => pick(c),
    }),
  );
  const preview = h("span.dot.big");
  function pick(c) {
    colour = c;
    preview.style.background = c;
    for (const s of swatches)
      s.setAttribute("aria-pressed", String(s.style.background === preview.style.background));
  }
  pick(colour);
  const err = h("p.error");
  const devices = editing ? personDevices(person) : null;
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const body = {
            display_name: name.value,
            role: child.checked ? "child" : "adult",
            colour,
          };
          try {
            if (editing) {
              await api("PATCH", `people/${person.id}`, body);
              await devices.save();
            } else await api("POST", "people", body);
            closeSheet();
            refresh();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      },
      h("h1", editing ? `Edit ${person.display_name}` : "Add a person"),
      h("label", { for: "pname" }, "Name"),
      name,
      h("label.check", child, " Child"),
      h("label", "Colour ", preview),
      h("div.swatches", ...swatches, custom),
      h("p.sub", "Their events show in this colour on the phones and the TV."),
      devices?.box,
      err,
      h(
        "div.row",
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        h("button.primary", { type: "submit" }, editing ? "Save" : "Add"),
      ),
    ),
  );
}

/**
 * A device: the primary device can remove any device and hand its role to another phone;
 * any device can remove itself.
 */
/** Alexa's own settings, shown in the Alexa device's sheet. Other assistants would bring their own. */
function echoSettings(hh) {
  return [
    h(
      "label.tv-theme",
      "Echo announcements a day ",
      h("input", {
        type: "number",
        inputmode: "numeric",
        min: 0,
        max: 50,
        step: 1,
        value: hh.voice_daily_limit ?? 6,
        style: "width: 4.5em",
        onchange: async (ev) => {
          const n = Number(ev.target.value);
          try {
            await api("PATCH", "household", { voice_daily_limit: n });
            hh.voice_daily_limit = n;
            toast(
              n ? `The Echos speak up to ${n} a day` : "The Echos won't speak; they still light up",
            );
          } catch (e) {
            toast(e.message);
          }
        },
      }),
    ),
    h(
      "p.sub",
      "Spoken out loud with Voice Monkey (its free plan: 200 a month). 0 = never. The rest still light up yellow; ask Alexa what did I miss. To check the Echos, use Family → Testing.",
    ),
    quietSettings(),
  ];
}

/** Family → Devices → a guest TV: move its end time, sooner or later, while it's connected. */
function guestEndForm(d) {
  const at = new Date(
    Date.parse(d.expires_at) + offsetMinutes(Date.parse(d.expires_at), tz()) * 60000,
  );
  const date = h("input", {
    type: "date",
    required: true,
    value: at.toISOString().slice(0, 10),
    "aria-label": "Last day",
  });
  const time = h("input", {
    type: "time",
    required: true,
    value: at.toISOString().slice(11, 16),
    "aria-label": "Time it ends",
  });
  const err = h("p.error", { role: "alert" });
  return h(
    "form.guest-tv",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        err.textContent = "";
        try {
          const now = await api("PATCH", `devices/${d.id}`, {
            guest_until: zonedInstant(date.value, time.value),
          });
          toast(`Guest until ${guestEnd(now.expires_at)}`);
          closeSheet();
          refresh();
        } catch (e) {
          err.textContent = e.message;
        }
      },
    },
    h(
      "label",
      "Guest until",
      h("span.quiet-times", date, time, h("button", { type: "submit" }, "Save")),
    ),
    h("small.muted", "Up to 31 days from now. At this time the TV's key stops working."),
    err,
  );
}

function openDeviceSheet(d) {
  const hh = state.household;
  const meIsPrimary = hh.devices.some((x) => x.id === state.me.device_id && x.is_primary);
  const self = d.id === state.me.device_id;
  const canRemove = self || meIsPrimary;
  const err = h("p.error");
  const title = h("h1", d.name);
  const nameBox = h("input", { maxlength: 60, value: d.name, "aria-label": "Device name" });
  const rename = h(
    "form.rename",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        const name = nameBox.value.trim();
        if (!name || name === d.name) return;
        try {
          await api("PATCH", `devices/${d.id}`, { name });
          toast("Renamed");
          refresh();
          openDeviceSheet({ ...d, name });
        } catch (e) {
          err.textContent = e.message;
        }
      },
    },
    h("label", "Name", nameBox),
    h("button", { type: "submit" }, "Rename"),
  );
  openSheet(
    title,
    rename,
    d.guest ? guestEndForm(d) : null,
    d.kind === "speaker" ? echoSettings(hh) : null,
    h(
      "p.sub",
      d.is_primary
        ? "This is the primary device. It can remove other devices."
        : self
          ? "You can remove this phone from the family."
          : meIsPrimary
            ? "This phone is the primary device, so it can remove this one."
            : "Only the primary device can remove other devices.",
    ),
    meIsPrimary && !d.is_primary && d.kind === "phone"
      ? h(
          "button",
          {
            type: "button",
            onclick: async () => {
              if (!confirm(`Make ${d.name} the primary device? This phone stops being primary.`))
                return;
              try {
                await api("POST", `devices/${d.id}/primary`);
                closeSheet();
                refresh();
              } catch (e) {
                err.textContent = e.message;
              }
            },
          },
          "Make this the primary device",
        )
      : null,
    canRemove
      ? h(
          "button.danger",
          {
            type: "button",
            onclick: async () => {
              const what = self
                ? "Remove this phone? You'll need a code from another device to join again."
                : `Remove ${d.name}? It stops working until it's added again.`;
              if (!confirm(what)) return;
              try {
                await api("DELETE", `devices/${d.id}`);
                closeSheet();
                if (self) {
                  localStorage.removeItem(TOKEN_KEY);
                  location.reload();
                } else refresh();
              } catch (e) {
                err.textContent = e.message;
              }
            },
          },
          self ? "Remove this phone" : `Remove ${d.name}`,
        )
      : null,
    err,
  );
}
/** A QR code for a link, drawn by the vendored qrcode-generator (MIT) once it has loaded. */
function qrBox(link) {
  const box = h("div.qr", { role: "img", "aria-label": "QR code to join" });
  const draw = () => {
    const qr = window.qrcode(0, "M");
    qr.addData(link);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
  };
  if (window.qrcode) draw();
  else {
    const s = document.createElement("script");
    s.src = "/vendor/qr/qrcode.js";
    s.onload = draw;
    s.onerror = () => box.remove();
    document.head.append(s);
  }
  return box;
}

/**
 * Family → Add a device. A code lasts 30 seconds; while the sheet is open a fresh one takes its
 * place, for 3 minutes, so a code left on a screen soon stops working.
 */
async function openPairSheet() {
  const code = h("div.code", "······");
  const qr = h("div");
  const left = h("p.sub", { style: { textAlign: "center" } });
  const err = h("p.error", { role: "alert" });
  const more = h(
    "button",
    { type: "button", hidden: true, onclick: () => start() },
    "Show a new code",
  );
  const body = h(
    "div",
    h("h1", "Add a device"),
    h("p", "On the new phone, scan this with the camera:"),
    qr,
    h("p", `Or open ${location.host} on the new phone or laptop and enter this code:`),
    code,
    left,
    err,
    more,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          closeSheet();
          refresh();
        },
      },
      "Done",
    ),
  );
  const open = () => body.isConnected && !sheet.hidden;
  let timer;
  let stopAt = 0;
  const stop = (message) => {
    clearInterval(timer);
    code.textContent = "······";
    qr.replaceChildren();
    left.textContent = message;
    more.hidden = false;
  };
  const next = async () => {
    clearInterval(timer);
    left.textContent = "Getting a code…";
    try {
      const got = await api("POST", "pair/code");
      if (!open()) return;
      // Counted on this phone's own clock, in case it doesn't agree with the hub's.
      const until = Date.now() + got.seconds * 1000;
      code.textContent = got.code;
      qr.replaceChildren(qrBox(`${location.origin}/#join=${got.code}`));
      const tick = () => {
        if (!open()) return clearInterval(timer);
        const secs = Math.max(0, Math.ceil((until - Date.now()) / 1000));
        left.textContent = `A new code in ${secs} ${secs === 1 ? "second" : "seconds"}`;
        if (secs) return;
        if (Date.now() >= stopAt || document.hidden) stop("That code has expired.");
        else next();
      };
      timer = setInterval(tick, 1000);
      tick();
    } catch (e) {
      stop("");
      err.textContent = e.message;
    }
  };
  const start = () => {
    stopAt = Date.now() + 170_000;
    more.hidden = true;
    err.textContent = "";
    return next();
  };
  openSheet(body);
  await start();
}

function openSourceSheet() {
  const name = h("input", {
    maxlength: 60,
    required: true,
    placeholder: "Bin collections",
    id: "sname",
  });
  const url = h("input", {
    type: "url",
    required: true,
    placeholder: "https://… or webcal://…",
    id: "surl",
    autocomplete: "off",
  });
  const who = personChips(null, { allowNone: true });
  const err = h("p.error");
  const submit = h("button.primary", { type: "submit" }, "Add");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          submit.disabled = true;
          submit.textContent = "Checking the link…";
          try {
            const s = await api("POST", "sources", {
              kind: "ics",
              name: name.value,
              url: url.value.trim(),
              person_id: who.value() || undefined,
            });
            closeSheet();
            toast(s.last_error ? `Added, but: ${s.last_error}` : "Calendar added");
            refresh();
          } catch (e) {
            err.textContent = e.message;
            submit.disabled = false;
            submit.textContent = "Add";
          }
        },
      },
      h("h1", "Add a calendar link"),
      h(
        "p.sub",
        "Any .ics or webcal link: school term dates, council bin days, bank holidays, a shared calendar's public address. The link is stored encrypted.",
      ),
      h("label", { for: "sname" }, "Name"),
      name,
      h("label", { for: "surl" }, "Link"),
      url,
      h("label", "Whose events are these?"),
      who,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        submit,
      ),
    ),
  );
}

/**
 * iCloud calendars (#9): the person signs in with an app-specific password (never their
 * Apple ID password), picks calendars, and each one syncs every 15 minutes, read only.
 */
function openIcloudSheet() {
  const user = h("input", {
    type: "email",
    required: true,
    id: "aid",
    autocomplete: "username",
    placeholder: "name@icloud.com",
  });
  const pass = h("input", {
    type: "password",
    required: true,
    id: "apw",
    autocomplete: "off",
    placeholder: "xxxx-xxxx-xxxx-xxxx",
  });
  const err = h("p.error");
  const find = h("button.primary", { type: "submit" }, "Find my calendars");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = "";
          find.disabled = true;
          find.textContent = "Asking iCloud…";
          const login = { apple_id: user.value.trim(), password: pass.value };
          try {
            const calendars = await api("POST", "sources/icloud/calendars", login);
            if (!calendars.length)
              throw new Error("No calendars with events in that iCloud account");
            pickIcloudCalendars(login, calendars);
          } catch (e) {
            err.textContent = e.message;
            find.disabled = false;
            find.textContent = "Find my calendars";
          }
        },
      },
      h("h1", "Add iCloud calendars"),
      h(
        "p.sub",
        "OpenBaya reads your iPhone calendars and shows them here. It can't change them. It needs an app-specific password, not your Apple ID password:",
      ),
      h(
        "ol",
        h(
          "li",
          "Go to ",
          h(
            "a",
            { href: "https://account.apple.com", target: "_blank", rel: "noopener" },
            "account.apple.com",
          ),
          " and sign in.",
        ),
        h("li", "Open Sign-In and Security → App-Specific Passwords, and tap +."),
        h("li", "Call it OpenBaya. Copy the password it shows, and paste it below."),
      ),
      h("label", { for: "aid" }, "Apple ID email"),
      user,
      h("label", { for: "apw" }, "App-specific password"),
      pass,
      h(
        "p.sub",
        "It's stored encrypted on your hub. Remove the calendars here, or revoke the password at account.apple.com, to stop it.",
      ),
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        find,
      ),
    ),
  );
}

function pickIcloudCalendars(login, calendars) {
  const boxes = calendars.map((c, i) =>
    h("input", { type: "checkbox", id: `ical${i}`, checked: calendars.length === 1 }),
  );
  const who = personChips(state.me.person_id, { allowNone: true });
  const err = h("p.error");
  const add = h("button.primary", { type: "submit" }, "Add");
  openSheet(
    h(
      "form",
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          const chosen = calendars.filter((_, i) => boxes[i].checked);
          if (!chosen.length) return (err.textContent = "Pick at least one calendar.");
          add.disabled = true;
          err.textContent = "";
          let done = 0;
          const problems = [];
          for (const c of chosen) {
            add.textContent = `Adding ${done + 1} of ${chosen.length}…`;
            try {
              const s = await api("POST", "sources", {
                kind: "caldav",
                name: c.name,
                ...login,
                calendar_url: c.url,
                person_id: who.value() || undefined,
              });
              if (s.last_error) problems.push(`${c.name}: ${s.last_error}`);
              done++;
            } catch (e) {
              problems.push(`${c.name}: ${e.message}`);
            }
          }
          closeSheet();
          toast(
            problems.length
              ? `Added ${done}. ${problems.join(". ")}`
              : `Added ${done} iCloud calendar${done === 1 ? "" : "s"}`,
          );
          refresh();
        },
      },
      h("h1", "Which calendars?"),
      h("p.sub", "Pick the calendars to show in OpenBaya. Shared family calendars work too."),
      h(
        "div.checks",
        ...calendars.map((c, i) =>
          h(
            "label.check",
            { for: `ical${i}` },
            boxes[i],
            c.colour ? h("span.bin-dot", { style: { background: c.colour } }) : null,
            ` ${c.name}`,
          ),
        ),
      ),
      h("label", "Whose events are these?"),
      who,
      err,
      h(
        "div.row",
        { style: { marginTop: "16px" } },
        h("button", { type: "button", onclick: closeSheet }, "Cancel"),
        add,
      ),
    ),
  );
}

boot();

// ---------- Library ----------
// Cards of learning, practice and plans to open on the phone or show on the TV (M10).
// Files are sent in pieces of up to 1.5 MB; a PDF's pages are also sent as pictures, which
// any TV can show. HTML pages run sandboxed and keep their storage on the hub.

var LIB_CARD_KEY = "openbaya.library-card";
var LIB_MINUTES_KEY = "openbaya.tv-minutes";
var LIB_PIECE = 1_500_000;
var LIB_DAYS = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
];
var LIB_TYPES = {
  image: ["🖼️", "Picture"],
  pdf: ["📄", "PDF"],
  video: ["🎬", "Video"],
  html: ["🧩", "HTML page"],
  youtube: ["▶️", "YouTube"],
  playlist: ["🎞️", "Playlist"],
};
var LIB_AUDIENCE = {
  children: "Children",
  adults: "Adults",
  everyone: "Everyone",
  person: "One person",
};

function libSize(bytes) {
  return bytes >= 1024 * 1024
    ? `${Number((bytes / 1024 / 1024).toFixed(1))} MB`
    : bytes > 0
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : "0 KB";
}

function libAudience(c) {
  if (c.audience === "person") return peopleById().get(c.person_id)?.display_name ?? "One person";
  return LIB_AUDIENCE[c.audience] ?? "Everyone";
}

function libDaysLabel(days) {
  if (!days?.length) return "";
  if (days.length === 7) return "Every day";
  if (days.join() === "mon,tue,wed,thu,fri") return "Weekdays";
  return LIB_DAYS.filter(([d]) => days.includes(d))
    .map(([, l]) => l)
    .join(", ");
}

async function renderLibrary() {
  const [lib, cast] = await Promise.all([
    api("GET", "library"),
    api("GET", "library/cast").catch(() => ({ showing: null })),
  ]);
  state.libCast = cast;
  const open = lib.cards.find((c) => c.id === sessionStorage.getItem(LIB_CARD_KEY));
  if (open) return renderLibraryCard(lib, open, cast);
  const playingCards = new Set(castsNow(cast).map((x) => x.card_id));
  render(
    h("h1", "Library"),
    h("p.sub", "Learning, practice and plans: open them here, or show them on the TV."),
    nowOnTv(cast),
    h(
      "div.lib-grid",
      lib.cards.map((c) =>
        h(
          "button.lib-card",
          {
            type: "button",
            onclick: () => {
              sessionStorage.setItem(LIB_CARD_KEY, c.id);
              refresh();
            },
          },
          h("span.lib-emoji", { "aria-hidden": "true" }, c.emoji || "📁"),
          h("b", c.name),
          h(
            "small",
            `${c.items.length} ${c.items.length === 1 ? "item" : "items"} · ${libAudience(c)}`,
          ),
          playingCards.has(c.id) ? onTvBadge() : null,
        ),
      ),
    ),
    lib.can_edit
      ? h(
          "div.row.lib-foot",
          h(
            "button",
            { type: "button", onclick: () => openLibraryCardSheet(null) },
            "+ Add a card",
          ),
          h(
            "small.muted",
            `${libSize(lib.used_bytes)} of ${libSize(lib.limit_bytes)} used · files up to ${libSize(lib.file_limit_bytes)}`,
          ),
        )
      : null,
    lib.can_edit ? fab(() => openLibraryAdd(lib, null), "Add to the Library") : null,
  );
}

function renderLibraryCard(lib, c, cast) {
  const back = () => {
    sessionStorage.removeItem(LIB_CARD_KEY);
    refresh();
  };
  const playingItems = new Set(castsNow(cast).map((x) => x.item_id));
  render(
    h("button.link.lib-back", { type: "button", onclick: back }, "‹ Library"),
    h("h1", `${c.emoji || "📁"} ${c.name}`),
    h(
      "p.sub",
      `For ${libAudience(c).toLowerCase()}`,
      c.system === "plans" ? " · originals of menus, diet plans and term calendars" : "",
    ),
    nowOnTv(cast),
    c.items.length
      ? h(
          "ul.list.lib-items",
          c.items.map((it) =>
            h(
              "li.lib-item",
              tappable(() => openLibraryItem(lib, it), it.title),
              it.thumb
                ? h("img.lib-thumb", { src: it.thumb, alt: "", loading: "lazy" })
                : h("span.lib-thumb.lib-icon", { "aria-hidden": "true" }, LIB_TYPES[it.type][0]),
              h(
                "div.lib-text",
                h("b", it.title, playingItems.has(it.id) ? onTvBadge() : null),
                h(
                  "small",
                  [
                    LIB_TYPES[it.type][1],
                    it.pages ? `${it.pages} ${it.pages === 1 ? "page" : "pages"}` : "",
                    it.size ? libSize(it.size) : "",
                    libDaysLabel(it.days),
                  ]
                    .filter(Boolean)
                    .join(" · "),
                ),
              ),
            ),
          ),
        )
      : h(
          "p.empty",
          lib.can_edit
            ? "Nothing here yet. Tap + to add a picture, GIF, PDF, short video, HTML page or YouTube link."
            : "Nothing here yet.",
        ),
    lib.can_edit
      ? h(
          "div.row",
          h(
            "button",
            { type: "button", onclick: () => openLibraryCardSheet(c) },
            "Change this card",
          ),
        )
      : null,
    lib.can_edit ? fab(() => openLibraryAdd(lib, c.id), "Add to the Library") : null,
  );
}

/** "On the TV: …" with the remote and Stop. */
/** Everything playing on a TV now: [{tv, item_id, card_id, title}]. */
function castsNow(cast) {
  const all = [];
  if (cast?.showing)
    all.push({
      tv: "",
      item_id: cast.showing.id,
      card_id: cast.showing.card_id,
      title: cast.showing.title,
    });
  for (const o of cast?.elsewhere || []) all.push(o);
  return all;
}
const onTvBadge = () => h("span.lib-on-tv", "📺 On TV");

/** Inside an item's sheet: it's on a TV now, with its remote and Stop. */
function libNowStrip(list) {
  return list.map((x) =>
    h(
      "div.lib-now",
      h(
        "span",
        `📺 Playing on ${x.tv ? tvName(x.tv) : castTvs().length > 1 ? "the home TVs" : "the TV"}`,
      ),
      h(
        "button",
        {
          type: "button",
          onclick: async () => {
            const c = await api("GET", `library/cast?tv=${encodeURIComponent(x.tv)}`).catch(
              () => null,
            );
            closeSheet();
            if (c?.showing) openRemote(c);
            else refresh();
          },
        },
        "Remote",
      ),
      h(
        "button",
        {
          type: "button",
          onclick: async () => {
            await api("DELETE", `library/cast?tv=${encodeURIComponent(x.tv)}`).catch((e) =>
              toast(e.message),
            );
            closeSheet();
            refresh();
          },
        },
        "Stop",
      ),
    ),
  );
}

function nowOnTv(cast) {
  const banner = (label, title, tv, open) =>
    h(
      "div.lib-now",
      h("span", `📺 ${label}: `, h("b", title)),
      h("button", { type: "button", onclick: open }, "Remote"),
      h(
        "button",
        {
          type: "button",
          onclick: async () => {
            await api("DELETE", `library/cast?tv=${encodeURIComponent(tv)}`).catch((e) =>
              toast(e.message),
            );
            refresh();
          },
        },
        "Stop",
      ),
    );
  return [
    cast.showing
      ? banner(
          castTvs().length > 1 ? "On the home TVs" : "On the TV",
          cast.showing.playlist?.length
            ? `${cast.showing.title} · ${(cast.track || 0) + 1} of ${cast.showing.playlist.length}`
            : cast.showing.title,
          "",
          () => openRemote(cast),
        )
      : null,
    ...(cast.elsewhere || []).map((o) =>
      banner(`On ${o.tv_name}`, o.title, o.tv, async () => {
        const c = await api("GET", `library/cast?tv=${encodeURIComponent(o.tv)}`).catch(() => null);
        if (c?.showing) openRemote(c);
        else refresh();
      }),
    ),
  ];
}

const LIB_TV_KEY = "openbaya.libTv";

/** The paired TVs that can show things: home TVs, then guest TVs with their end time. */
function castTvs() {
  return (state.household?.devices || []).filter((d) => d.kind === "tv");
}
function tvName(id) {
  return castTvs().find((d) => d.id === id)?.name || "the TV";
}

/** Which TV to show on, when there's more than one: every home TV, one TV, or a guest TV. */
function libTvPicker() {
  const tvs = castTvs();
  let chosen = localStorage.getItem(LIB_TV_KEY) ?? "";
  if (chosen && !tvs.some((d) => d.id === chosen)) chosen = "";
  const choices = [["", "All home TVs"]].concat(
    tvs.map((d) => [d.id, d.guest ? `🧳 ${d.name}` : d.name]),
  );
  if (tvs.length < 2 && !tvs.some((d) => d.guest)) return { node: null, value: () => "" };
  const chips = h(
    "div.chips",
    choices.map(([id, label]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": id === chosen ? "true" : "false",
          onclick: (ev) => {
            chosen = id;
            localStorage.setItem(LIB_TV_KEY, id);
            for (const b of chips.children) b.setAttribute("aria-pressed", "false");
            ev.currentTarget.setAttribute("aria-pressed", "true");
          },
        },
        label,
      ),
    ),
  );
  return { node: h("div", h("label", "Show on"), chips), value: () => chosen };
}

function openLibraryItem(lib, it) {
  const tvPicker = libTvPicker();
  const minutes = localStorage.getItem(LIB_MINUTES_KEY) ?? "30";
  const minuteChips = h(
    "div.chips",
    [
      ["15", "15 min"],
      ["30", "30 min"],
      ["60", "1 hour"],
      ["0", "No limit"],
    ].map(([v, label]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": v === minutes ? "true" : "false",
          onclick: (ev) => {
            localStorage.setItem(LIB_MINUTES_KEY, v);
            for (const b of minuteChips.children) b.setAttribute("aria-pressed", "false");
            ev.currentTarget.setAttribute("aria-pressed", "true");
          },
        },
        label,
      ),
    ),
  );
  const onTv = castsNow(state.libCast).filter((x) => x.item_id === it.id);
  openSheet(
    h("h2", it.title),
    onTv.length ? libNowStrip(onTv) : null,
    it.thumb ? h("img.lib-preview", { src: it.thumb, alt: "" }) : null,
    h(
      "p.muted",
      [LIB_TYPES[it.type][1], it.pages ? `${it.pages} pages` : "", it.size ? libSize(it.size) : ""]
        .filter(Boolean)
        .join(" · "),
    ),
    it.playlist
      ? h(
          "ol.lib-tracks",
          it.playlist.map((v, n) => {
            const playingNow =
              state.libCast?.showing?.id === it.id && (state.libCast.track || 0) === n;
            const found = v.item
              ? lib.cards.flatMap((c) => c.items).find((x) => x.id === v.item)
              : { type: "youtube", youtube_id: v.id, title: v.title };
            return h(
              "li",
              found
                ? h(
                    "button.link",
                    { type: "button", onclick: () => viewLibraryItem(found) },
                    `${LIB_TYPES[found.type]?.[0] || ""} ${v.title}`,
                  )
                : v.title,
              playingNow ? h("span.lib-on-tv", "▶ Now") : null,
            );
          }),
        )
      : null,
    it.note ? h("p.lib-note", it.note) : null,
    it.days ? h("p.muted", `On Today: ${libDaysLabel(it.days)}`) : null,
    it.playlist
      ? h("small.muted", "Tap a step to open it on this phone.")
      : h(
          "div.row",
          h(
            "button.primary",
            { type: "button", onclick: () => viewLibraryItem(it) },
            "⛶ Open full screen",
          ),
        ),
    tvPicker.node,
    h("label", "On the TV for"),
    minuteChips,
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: async () => {
            try {
              const m = Number(localStorage.getItem(LIB_MINUTES_KEY) ?? "30");
              const cast = await api("PUT", "library/cast", {
                item_id: it.id,
                minutes: m || null,
                tv: tvPicker.value(),
              });
              toast(cast.tv ? `Showing on ${tvName(cast.tv)}` : "Showing on the TV");
              openRemote(cast);
            } catch (e) {
              toast(e.message);
            }
          },
        },
        "📺 Show on TV",
      ),
    ),
    it.url && it.type !== "html"
      ? h("p", h("a", { href: `${it.url}?download=1`, download: "" }, "⬇ Download the original"))
      : null,
    lib.can_edit
      ? h(
          "div.row",
          h("button", { type: "button", onclick: () => openLibraryEdit(lib, it) }, "Change"),
          h(
            "button.danger",
            {
              type: "button",
              onclick: async () => {
                if (!confirm(`Remove "${it.title}" from the Library? This can't be undone.`))
                  return;
                await api("DELETE", `library/items/${it.id}`);
                closeSheet();
                toast("Removed");
                refresh();
              },
            },
            "Remove",
          ),
        )
      : null,
  );
}

/** The phone as the TV's remote: pages, pause, scroll, Space, next and back in a playlist, Stop. */
function openRemote(cast) {
  const it = cast.showing;
  let now = cast;
  const path = `library/cast?tv=${encodeURIComponent(cast.tv || "")}`;
  const send = async (body) => {
    try {
      now = await api("PATCH", path, body);
      show();
    } catch (e) {
      toast(e.message);
    }
  };
  const pageText = h("b.lib-page");
  const trackText = h("span");
  const playBtn = h("button", { type: "button", onclick: () => send({ playing: !now.playing }) });
  const trackBox = h(
    "div.row.lib-remote",
    h("button", { type: "button", onclick: () => send({ track: (now.track || 0) - 1 }) }, "⏮ Back"),
    h(
      "button.primary",
      { type: "button", onclick: () => send({ track: (now.track || 0) + 1 }) },
      "Next ⏭",
    ),
  );
  const pageBox = h(
    "div.row.lib-remote",
    h("button", { type: "button", onclick: () => send({ page: now.page - 1 }) }, "‹ Page"),
    pageText,
    h("button", { type: "button", onclick: () => send({ page: now.page + 1 }) }, "Page ›"),
  );
  const playBox = h(
    "div.row.lib-remote",
    playBtn,
    h(
      "button",
      { type: "button", onclick: () => send({ command: "restart", playing: true }) },
      "⏮ Start again",
    ),
  );
  const htmlBox = h(
    "div.row.lib-remote",
    h("button", { type: "button", onclick: () => send({ command: "scroll-up" }) }, "▲ Up"),
    h("button", { type: "button", onclick: () => send({ command: "scroll-down" }) }, "▼ Down"),
    h(
      "button",
      { type: "button", onclick: () => send({ command: "space" }) },
      "␣ Space (start or pause)",
    ),
  );
  // What is on screen now: the item itself, or the playlist step the TV is on.
  const step = () => {
    if (!it.playlist) return { type: it.type, pages: it.pages };
    const s = it.playlist[now.track || 0] || it.playlist[0];
    return { type: s.show?.type || s.type || "youtube", pages: s.show?.pages || 0, title: s.title };
  };
  function show() {
    const s = step();
    trackBox.hidden = !it.playlist;
    if (it.playlist)
      trackText.textContent = `${(now.track || 0) + 1} of ${it.playlist.length}: ${s.title}`;
    pageBox.hidden = !s.pages;
    pageText.textContent = s.pages ? `Page ${now.page} of ${s.pages}` : "";
    playBox.hidden = s.type !== "video" && s.type !== "youtube";
    playBtn.textContent = now.playing ? "⏸ Pause" : "▶ Play";
    htmlBox.hidden = s.type !== "html";
  }
  show();
  openSheet(
    h("h2", cast.tv ? `📺 On ${tvName(cast.tv)}` : "📺 On the TV"),
    h("p", h("b", it.title)),
    it.playlist ? h("p", trackText) : null,
    trackBox,
    pageBox,
    playBox,
    htmlBox,
    it.playlist ? h("small.muted", "Pictures, PDFs and pages stay until you tap Next.") : null,
    cast.until ? h("p.muted", `Back to the calendar at ${clock(cast.until)}`) : null,
    h(
      "div.row",
      h(
        "button.danger",
        {
          type: "button",
          onclick: async () => {
            await api("DELETE", path).catch((e) => toast(e.message));
            closeSheet();
            refresh();
          },
        },
        "⏹ Stop showing",
      ),
    ),
  );
}

/** YouTube's privacy-enhanced player, with no related videos from other channels. */
function youtubeEmbed(id, autoplay) {
  const q = new URLSearchParams({
    rel: "0",
    modestbranding: "1",
    playsinline: "1",
    enablejsapi: "1",
    autoplay: autoplay ? "1" : "0",
    origin: location.origin,
  });
  return `https://www.youtube-nocookie.com/embed/${id}?${q}`;
}

/** Full screen on this phone: pictures, every PDF page, the video, the HTML page or the YouTube video. */
function viewLibraryItem(it) {
  const close = () => {
    removeEventListener("message", onMessage);
    removeEventListener("keydown", onKey);
    viewer.remove();
  };
  const onKey = (ev) => ev.key === "Escape" && close();
  let frame = null;
  let track = 0;
  const onMessage = (ev) => {
    if (!frame || ev.source !== frame.contentWindow) return;
    const d = ev.data;
    if (it.type === "html" && d && d.openbaya === "state" && typeof d.state === "string")
      api("PUT", `library/items/${it.id}/state`, { state: d.state }).catch(() => {});
    if (it.type === "youtube" || it.type === "playlist") {
      let msg = d;
      try {
        msg = typeof d === "string" ? JSON.parse(d) : d;
      } catch {
        return;
      }
      if (msg?.event === "infoDelivery" && msg.info?.playerState === 0) {
        // Ended: the next video of a playlist, or close.
        if (it.playlist && track + 1 < it.playlist.length) {
          track += 1;
          frame.src = youtubeEmbed(it.playlist[track].id, true);
        } else close();
      }
    }
  };
  let body;
  if (it.type === "image") body = h("img.lib-full", { src: it.url, alt: it.title });
  else if (it.type === "pdf")
    body = it.page_urls.length
      ? h(
          "div.lib-pages",
          it.page_urls.map((u, i) => h("img", { src: u, alt: `Page ${i + 1}`, loading: "lazy" })),
        )
      : h("p", h("a", { href: `${it.url}?download=1`, download: "" }, "Download the PDF"));
  else if (it.type === "video")
    body = h("video.lib-full", { src: it.url, controls: true, autoplay: true, playsinline: true });
  else if (it.type === "html")
    body = frame = h("iframe.lib-frame", {
      src: it.url,
      title: it.title,
      // Locked down by the page's own policy (CSP sandbox, sent by the hub): no origin, no
      // network, no access to OpenBaya. A sandbox attribute as well stops its scripts in some browsers.
    });
  else {
    body = frame = h("iframe.lib-frame", {
      src: youtubeEmbed(it.youtube_id, true),
      title: it.title,
      allow: "autoplay; encrypted-media; fullscreen; picture-in-picture",
      allowfullscreen: true,
      referrerpolicy: "strict-origin-when-cross-origin",
    });
    frame.addEventListener("load", () =>
      frame.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1 }), "*"),
    );
  }
  const viewer = h(
    "div.lib-viewer",
    { role: "dialog", "aria-label": it.title },
    h(
      "div.lib-viewer-bar",
      h("b", it.title),
      h("button", { type: "button", onclick: close }, "✕ Close"),
    ),
    body,
  );
  addEventListener("message", onMessage);
  addEventListener("keydown", onKey);
  document.body.append(viewer);
}

// ----- Adding and changing -----

/** Which Library type a picked file will become, for its icon. */
function libKind(f) {
  const m = libMime(f) || "";
  if (m.startsWith("image/")) return "image";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("video/")) return "video";
  if (m === "text/html") return "html";
  return "";
}

function libMime(f) {
  if (f.type) return f.type === "image/jpg" ? "image/jpeg" : f.type;
  const ext = (f.name.split(".").pop() || "").toLowerCase();
  return (
    {
      html: "text/html",
      htm: "text/html",
      pdf: "application/pdf",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      mp4: "video/mp4",
      webm: "video/webm",
    }[ext] ?? ""
  );
}

async function libCanvasBlob(canvas, quality = 0.82) {
  return new Promise((ok) => canvas.toBlob(ok, "image/jpeg", quality));
}

/** A small picture for the list: a photo or GIF's first frame, or a PDF's first page. */
async function libThumb(source) {
  const k = Math.min(1, 320 / Math.max(source.width, source.height));
  const c = Object.assign(document.createElement("canvas"), {
    width: Math.max(1, Math.round(source.width * k)),
    height: Math.max(1, Math.round(source.height * k)),
  });
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.75);
}

async function libUpload(id, part, blob, progress) {
  for (let seq = 0, at = 0; at < blob.size; seq++, at += LIB_PIECE) {
    const res = await fetch(`/api/v0/library/items/${id}/parts/${part}/${seq}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token()}`, "content-type": "application/octet-stream" },
      body: blob.slice(at, at + LIB_PIECE),
    });
    if (!res.ok) throw new Error(friendlyError(await res.json().catch(() => null)));
    progress?.();
  }
}

/**
 * Sends a file to the Library: makes the item, sends its pieces, and for a PDF draws each
 * page as a picture (about 1600 px across) for the TV. Returns the new item.
 */
async function libSaveFile(fields, file, progress = () => {}) {
  const mime = libMime(file);
  let thumb = null;
  let pdf = null;
  if (mime.startsWith("image/")) {
    try {
      thumb = await libThumb(await createImageBitmap(file));
    } catch {
      thumb = null;
    }
  } else if (mime === "application/pdf") {
    const pdfjs = await import("/vendor/pdf/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf/pdf.worker.min.mjs";
    pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  }
  const pages = pdf ? Math.min(pdf.numPages, 60) : 0;
  const drawPage = async (n, width) => {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = Object.assign(document.createElement("canvas"), {
      width: Math.round(viewport.width),
      height: Math.round(viewport.height),
    });
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    return canvas;
  };
  if (pdf) thumb = await libThumb(await drawPage(1, 320));
  const item = await api("POST", fields.plan ? "library/plans" : "library/items", {
    ...fields,
    plan: undefined,
    mime,
    thumb,
  });
  try {
    progress("Sending the file…");
    await libUpload(item.id, 0, file);
    for (let n = 1; n <= pages; n++) {
      progress(`Page ${n} of ${pages}…`);
      await libUpload(item.id, n, await libCanvasBlob(await drawPage(n, 1600)));
    }
  } catch (e) {
    await api("DELETE", `library/items/${item.id}`).catch(() => {});
    throw e;
  }
  return item;
}

function libDayChips(selected) {
  let value = new Set(selected ?? LIB_DAYS.map(([d]) => d));
  const box = h(
    "div.chips",
    LIB_DAYS.map(([d, label]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": value.has(d) ? "true" : "false",
          onclick: (ev) => {
            if (value.has(d)) value.delete(d);
            else value.add(d);
            ev.currentTarget.setAttribute("aria-pressed", value.has(d) ? "true" : "false");
          },
        },
        label,
      ),
    ),
  );
  box.value = () => LIB_DAYS.map(([d]) => d).filter((d) => value.has(d));
  return box;
}

/** "On Today" box, its days and who does it. */
function libDailyFields(item) {
  const on = h("input", { type: "checkbox", checked: Boolean(item?.days) });
  const days = libDayChips(item?.days);
  const who = personChips(
    item?.for_ids?.length ? item.for_ids : [state.me.person_id].filter(Boolean),
    { multi: true },
  );
  const more = h(
    "div.lib-daily",
    { hidden: !item?.days },
    h("label", "On these days"),
    days,
    h("label", "Who does it"),
    who,
  );
  on.onchange = () => (more.hidden = !on.checked);
  return {
    node: h(
      "div",
      h("label.check", on, " Practise it: show on Today with a tick and a streak"),
      more,
    ),
    value: () => ({
      days: on.checked && days.value().length ? days.value() : null,
      for_ids: on.checked ? who.value() : [],
    }),
  };
}

function libCardSelect(lib, selected) {
  return h(
    "select",
    lib.cards.map((c) =>
      h("option", { value: c.id, selected: c.id === selected }, `${c.emoji || "📁"} ${c.name}`),
    ),
  );
}

function openLibraryAdd(lib, cardId) {
  const cards = libCardSelect(lib, cardId ?? lib.cards[0]?.id);
  let mode = "file";
  const fileInput = h("input", {
    type: "file",
    multiple: true,
    accept:
      "image/*,application/pdf,video/mp4,video/webm,text/html,.html,.htm,.pdf,.gif,.mp4,.webm",
  });
  const link = h("input", { type: "url", placeholder: "https://www.youtube.com/watch?v=…" });
  const links = libLinkFields([], lib);
  const title = h("input", { type: "text", placeholder: "Title", maxlength: 120 });
  const note = h("textarea", { rows: 2, placeholder: "A note (optional)", maxlength: 2000 });
  const daily = libDailyFields(null);
  // Several files at once: one row each, with its own title and card.
  const batch = h("ul.lib-batch", { hidden: true });
  const fileBox = h(
    "div",
    h("label", "Files"),
    fileInput,
    h("small.muted", "Pick one file or several at once; you can choose a card for each."),
    batch,
  );
  const single = h("div");
  const linkBox = h(
    "div",
    { hidden: true },
    h("label", "YouTube link"),
    link,
    h(
      "small.muted",
      "Only this video plays: no search and no next video. YouTube sees that it was played.",
    ),
  );
  const listBox = h(
    "div",
    { hidden: true },
    h("label", "In the order to play them"),
    links.node,
    h(
      "small.muted",
      "2 to 50 YouTube links or things already in the Library. On the TV videos play one after another; pictures, PDFs and pages stay until you tap Next. After the last it goes back to the calendar.",
    ),
  );
  // With several files the card at the top follows the rows: it names their card when they
  // all share one, and says "Different cards" when they don't.
  const mixed = h(
    "option",
    { value: "", hidden: true, disabled: true },
    "Different cards (chosen below)",
  );
  cards.prepend(mixed);
  const cardLabel = h("label", "Card");
  const syncTop = () => {
    const used = new Set(rows.map((r) => r.card.value));
    if (used.size === 1) cards.value = [...used][0];
    else if (used.size > 1) mixed.selected = true;
  };
  const niceName = (f) =>
    f.name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim();
  let rows = [];
  const showBatch = () => {
    const many = mode === "file" && rows.length > 1;
    batch.hidden = !many;
    single.hidden = many;
    cardLabel.textContent = many ? "Card for all the files" : "Card";
    if (many) syncTop();
    else if (!cards.value) cards.value = rows[0]?.card.value || lib.cards[0]?.id;
    save.textContent = many ? `Add ${rows.length} files` : "Add";
  };
  fileInput.onchange = () => {
    const files = [...fileInput.files];
    rows = files.map((f) => {
      const t = h("input", {
        type: "text",
        value: niceName(f),
        maxlength: 120,
        "aria-label": "Title",
      });
      const c = libCardSelect(lib, cards.value || lib.cards[0]?.id);
      c.addEventListener("change", syncTop);
      const li = h(
        "li.lib-batch-row",
        h("small.muted", `${LIB_TYPES[libKind(f)]?.[0] || "📄"} ${f.name} · ${libSize(f.size)}`),
        t,
        c,
        h(
          "button.rm",
          {
            type: "button",
            "aria-label": `Leave out ${f.name}`,
            onclick: () => {
              rows = rows.filter((r) => r.li !== li);
              syncTop();
              li.remove();
              showBatch();
            },
          },
          "✕",
        ),
      );
      return { file: f, title: t, card: c, li };
    });
    batch.replaceChildren(...rows.map((r) => r.li));
    if (files.length === 1 && !title.value) title.value = niceName(files[0]);
    showBatch();
  };
  // Changing the card at the top moves every file to it; each row can still be changed after.
  cards.addEventListener("change", () => {
    if (cards.value) rows.forEach((r) => (r.card.value = cards.value));
  });
  const modeChips = h(
    "div.chips",
    [
      ["file", "A file"],
      ["youtube", "A YouTube link"],
      ["playlist", "A playlist"],
    ].map(([m, label]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": m === mode ? "true" : "false",
          onclick: (ev) => {
            mode = m;
            for (const b of modeChips.children) b.setAttribute("aria-pressed", "false");
            ev.currentTarget.setAttribute("aria-pressed", "true");
            fileBox.hidden = m !== "file";
            linkBox.hidden = m !== "youtube";
            listBox.hidden = m !== "playlist";
            showBatch();
          },
        },
        label,
      ),
    ),
  );
  const save = h("button.primary", { type: "button" }, "Add");
  const checkFile = (f) => {
    if (!libMime(f) || !/^(image\/|application\/pdf|video\/(mp4|webm)|text\/html)/.test(libMime(f)))
      throw new Error(`${f.name}: pictures, GIFs, PDFs, MP4 or WebM videos and HTML files only`);
    if (f.size > lib.file_limit_bytes)
      throw new Error(
        `${f.name} is ${libSize(f.size)}; files can be up to ${libSize(lib.file_limit_bytes)}`,
      );
  };
  const saveMany = async () => {
    rows.forEach((r) => checkFile(r.file));
    const extra = daily.value();
    const failed = [];
    for (const [i, r] of rows.entries()) {
      const label = `${i + 1} of ${rows.length}`;
      save.textContent = `Adding ${label}…`;
      try {
        await libSaveFile(
          {
            card_id: r.card.value,
            title: r.title.value.trim() || niceName(r.file),
            note: null,
            ...extra,
          },
          r.file,
          (text) => (save.textContent = `${label}: ${text}`),
        );
        r.li.classList.add("done");
      } catch (e) {
        failed.push(`${r.file.name} (${e.message})`);
      }
    }
    const added = rows.length - failed.length;
    if (failed.length) {
      toast(`Added ${added} of ${rows.length}. Not added: ${failed.join("; ")}`);
      rows = rows.filter((r) => !r.li.classList.contains("done"));
      batch.replaceChildren(...rows.map((r) => r.li));
      throw Object.assign(new Error(""), { shown: true, added });
    }
    return rows[0].card.value;
  };
  save.onclick = async () => {
    const fields = {
      card_id: cards.value,
      title: title.value.trim() || undefined,
      note: note.value.trim() || null,
      ...daily.value(),
    };
    save.disabled = true;
    try {
      if (mode === "playlist") {
        const list = links.values();
        if (list.length < 2) throw new Error("Add at least two videos or items");
        save.textContent = "Checking the videos…";
        await libPlaylistSave((extra) =>
          api("POST", "library/items", { ...fields, youtube_list: list, ...extra }),
        );
      } else if (mode === "youtube") {
        if (!link.value.trim()) throw new Error("Paste a YouTube link first");
        await api("POST", "library/items", { ...fields, youtube: link.value.trim() });
      } else if (rows.length > 1) {
        fields.card_id = await saveMany();
      } else {
        const f = fileInput.files[0];
        if (!f) throw new Error("Choose a file first");
        checkFile(f);
        if (!fields.title) fields.title = f.name.replace(/\.[^.]+$/, "");
        await libSaveFile(fields, f, (text) => (save.textContent = text));
      }
      closeSheet();
      toast(
        rows.length > 1 && mode === "file" ? `Added ${rows.length} files` : "Added to the Library",
      );
      sessionStorage.setItem(LIB_CARD_KEY, fields.card_id);
      refresh();
    } catch (e) {
      if (!e.shown) toast(e.message);
      save.disabled = false;
      showBatch();
    }
  };
  single.append(h("label", "Title"), title, note);
  openSheet(
    h("h2", "Add to the Library"),
    cardLabel,
    cards,
    modeChips,
    fileBox,
    linkBox,
    listBox,
    single,
    daily.node,
    h("div.row", save),
  );
}

/**
 * A playlist's steps: one YouTube link per box, or something already in the Library.
 * ↑ ↓ reorder, ✕ removes, + Add another video adds a box. Pasting several links splits them.
 */
function libLinkFields(initial, lib) {
  const list = h("ol.lib-links");
  const renumber = () => {
    [...list.children].forEach((li, i, all) => {
      li.querySelector(".up").disabled = i === 0;
      li.querySelector(".down").disabled = i === all.length - 1;
      li.querySelector(".rm").disabled = all.length <= 1;
    });
  };
  const move = (li, by) => {
    const sib = by < 0 ? li.previousElementSibling : li.nextElementSibling;
    if (!sib) return;
    if (by < 0) list.insertBefore(li, sib);
    else list.insertBefore(sib, li);
    renumber();
  };
  const controls = (li) => [
    h("button.up", { type: "button", "aria-label": "Move up", onclick: () => move(li, -1) }, "↑"),
    h(
      "button.down",
      { type: "button", "aria-label": "Move down", onclick: () => move(li, 1) },
      "↓",
    ),
    h(
      "button.rm",
      {
        type: "button",
        "aria-label": "Remove",
        onclick: () => {
          li.remove();
          renumber();
        },
      },
      "✕",
    ),
  ];
  const place = (li, after) => {
    if (after) after.after(li);
    else list.append(li);
    return li;
  };
  const addItemRow = (id, title, after = null) => {
    const li = h("li", { "data-item": id });
    li.append(h("div.lib-link-row", h("span.lib-link-item", title), ...controls(li)));
    return place(li, after);
  };
  const addRow = (url = "", title = "", after = null) => {
    const li = h("li");
    const input = h("input", {
      type: "url",
      value: url,
      placeholder: "https://youtu.be/…",
      "aria-label": "YouTube link",
    });
    input.addEventListener("paste", (ev) => {
      const many = (ev.clipboardData?.getData("text") || "").split(/\s+/).filter(Boolean);
      if (many.length < 2) return;
      ev.preventDefault();
      input.value = many[0];
      let at = li;
      for (const u of many.slice(1)) at = addRow(u, "", at);
      renumber();
    });
    li.append(h("div.lib-link-row", input, ...controls(li)));
    if (title) li.append(h("small.muted", title));
    return place(li, after);
  };
  if (initial.length)
    initial.forEach((e) => (e.item ? addItemRow(e.item, e.title) : addRow(e.url, e.title)));
  else [0, 1].forEach(() => addRow());
  renumber();
  const more = h(
    "button.link",
    {
      type: "button",
      onclick: () => {
        const li = addRow();
        renumber();
        li.querySelector("input").focus();
      },
    },
    "+ Add another video",
  );
  // Anything already in the Library (but another playlist), by card.
  const pick = h(
    "select.lib-pick",
    {
      "aria-label": "Add from the Library",
      onchange: () => {
        const opt = pick.selectedOptions[0];
        if (!opt?.value) return;
        // Take the place of empty link boxes rather than leave blanks above it.
        for (const li of [...list.children])
          if (!li.dataset.item && !li.querySelector("input").value.trim()) li.remove();
        addItemRow(opt.value, opt.dataset.title);
        renumber();
        pick.value = "";
      },
    },
    h("option", { value: "" }, "+ Add from the Library…"),
    (lib?.cards || []).map((c) =>
      h(
        "optgroup",
        { label: `${c.emoji || ""} ${c.name}` },
        c.items
          .filter((i) => i.type !== "playlist")
          .map((i) =>
            h(
              "option",
              { value: i.id, "data-title": i.title },
              `${LIB_TYPES[i.type]?.[0] || ""} ${i.title}`,
            ),
          ),
      ),
    ),
  );
  return {
    node: h("div", list, h("div.row.lib-link-add", more, pick)),
    values: () =>
      [...list.children]
        .map((li) =>
          li.dataset.item ? { item: li.dataset.item } : li.querySelector("input").value.trim(),
        )
        .filter(Boolean),
  };
}

/** Saves a playlist; if YouTube blocks some videos, offers to keep it without them. */
async function libPlaylistSave(send) {
  try {
    return await send({});
  } catch (e) {
    if (e.code !== "playlist_blocked") throw e;
    if (!confirm(`${e.message}\n\nAdd the playlist without them?`)) throw new Error("Not added");
    return send({ skip_blocked: true });
  }
}

function openLibraryEdit(lib, it) {
  const cards = libCardSelect(lib, it.card_id);
  const title = h("input", { type: "text", value: it.title, maxlength: 120 });
  const note = h("textarea", { rows: 3, maxlength: 2000 }, it.note ?? "");
  const daily = libDailyFields(it);
  const links =
    it.type === "playlist"
      ? libLinkFields(
          it.playlist.map((v) =>
            v.item
              ? { item: v.item, title: v.title }
              : { url: `https://youtu.be/${v.id}`, title: v.title },
          ),
          lib,
        )
      : null;
  openSheet(
    h("h2", "Change"),
    h("label", "Title"),
    title,
    h("label", "Card"),
    cards,
    links ? h("label", "Videos, in the order they play") : null,
    links?.node,
    note,
    daily.node,
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: async () => {
            try {
              await api("PATCH", `library/items/${it.id}`, {
                title: title.value,
                card_id: cards.value,
                note: note.value.trim() || null,
                ...daily.value(),
              }).then(() =>
                links
                  ? libPlaylistSave((extra) =>
                      api("PATCH", `library/items/${it.id}`, {
                        youtube_list: links.values(),
                        ...extra,
                      }),
                    )
                  : null,
              );
              closeSheet();
              toast("Saved");
              refresh();
            } catch (e) {
              toast(e.message);
            }
          },
        },
        "Save",
      ),
    ),
  );
}

// Icons offered for Library cards; any other emoji can still be typed.
const LIB_ICONS = [
  "📁",
  "➗",
  "🔢",
  "🔬",
  "🧪",
  "🧬",
  "🌍",
  "🗺️",
  "🚀",
  "🪐",
  "🌙",
  "⭐",
  "🦕",
  "🐾",
  "🌱",
  "🌦️",
  "💡",
  "❓",
  "🧩",
  "📖",
  "✏️",
  "🔤",
  "🗣️",
  "🎨",
  "🎵",
  "🎹",
  "💃",
  "⚽",
  "🏊",
  "🏋️",
  "🧘",
  "🏃",
  "🍳",
  "🥗",
  "🧁",
  "💻",
  "🤖",
  "🧠",
  "🕰️",
  "🏛️",
  "🙏",
  "🪔",
  "🎉",
  "✈️",
  "🏠",
  "🧹",
  "💰",
  "❤️",
];

function openLibraryCardSheet(c) {
  const name = h("input", {
    type: "text",
    value: c?.name ?? "",
    placeholder: "Name, like Spelling",
    maxlength: 40,
  });
  const emoji = h("input.lib-emoji-input", {
    type: "text",
    value: c?.emoji ?? "",
    placeholder: "📁",
    maxlength: 8,
  });
  const icons = h(
    "div.lib-icons",
    { role: "group", "aria-label": "Pick an icon" },
    LIB_ICONS.map((e) =>
      h(
        "button.lib-icon",
        {
          type: "button",
          "aria-pressed": e === emoji.value ? "true" : "false",
          onclick: (ev) => {
            emoji.value = e;
            for (const b of icons.children) b.setAttribute("aria-pressed", "false");
            ev.currentTarget.setAttribute("aria-pressed", "true");
          },
        },
        e,
      ),
    ),
  );
  let audience = c?.audience ?? "children";
  const person = personChips(c?.person_id ?? state.household.people[0]?.id);
  const personBox = h("div", { hidden: audience !== "person" }, person);
  const chips = h(
    "div.chips",
    Object.entries(LIB_AUDIENCE).map(([a, label]) =>
      h(
        "button.chip",
        {
          type: "button",
          "aria-pressed": a === audience ? "true" : "false",
          onclick: (ev) => {
            audience = a;
            for (const b of chips.children) b.setAttribute("aria-pressed", "false");
            ev.currentTarget.setAttribute("aria-pressed", "true");
            personBox.hidden = a !== "person";
          },
        },
        label,
      ),
    ),
  );
  openSheet(
    h("h2", c ? "Change this card" : "Add a card"),
    h("label", "Name"),
    h("div.row", emoji, name),
    h("label", "Icon (pick one, or type any emoji)"),
    icons,
    h("label", "Who it's for"),
    chips,
    personBox,
    h(
      "small.muted",
      "Children's phones and the TV show the children's and everyone's cards; adults see every card.",
    ),
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: async () => {
            const body = {
              name: name.value,
              emoji: emoji.value || null,
              audience,
              person_id: audience === "person" ? person.value() : null,
            };
            try {
              if (c) await api("PATCH", `library/cards/${c.id}`, body);
              else {
                const made = await api("POST", "library/cards", body);
                sessionStorage.setItem(LIB_CARD_KEY, made.id);
              }
              closeSheet();
              refresh();
            } catch (e) {
              toast(e.message);
            }
          },
        },
        "Save",
      ),
      c && !c.system
        ? h(
            "button.danger",
            {
              type: "button",
              onclick: async () => {
                if (
                  !confirm(`Remove the ${c.name} card and everything in it? This can't be undone.`)
                )
                  return;
                await api("DELETE", `library/cards/${c.id}`);
                sessionStorage.removeItem(LIB_CARD_KEY);
                closeSheet();
                refresh();
              },
            },
            "Remove card",
          )
        : null,
    ),
  );
}

/** Today's practice from the Library: tick it, see the streak, tap to open it. */
function practiceSection(daily) {
  if (!daily?.items?.length) return null;
  return [
    h("h2", "Practice today"),
    h(
      "ul.list",
      daily.items.map((it) => {
        const box = h("input", {
          type: "checkbox",
          checked: it.done,
          "aria-label": `Done: ${it.title}`,
        });
        const streakEl = h("small.muted", it.streak ? `🔥 ${it.streak} in a row` : "");
        box.onchange = async () => {
          try {
            const r = await api("POST", `library/items/${it.id}/done`, { done: box.checked });
            streakEl.textContent = r.streak ? `🔥 ${r.streak} in a row` : "";
            if (r.done) toast("Done. Well done!");
          } catch (e) {
            box.checked = !box.checked;
            toast(e.message);
          }
        };
        return h(
          "li.lib-practice",
          box,
          h(
            "button.link",
            { type: "button", onclick: () => viewLibraryItem(it) },
            `${LIB_TYPES[it.type][0]} ${it.title}`,
          ),
          streakEl,
        );
      }),
    ),
  ];
}
