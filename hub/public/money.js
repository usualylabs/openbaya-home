// Money (M11, M12): loaded only when an adult opens the Money tab. Talks to /api/v0/money/*.
// Money has its own lock: a passkey (or a PIN) gives a session kept only in this tab
// (sessionStorage), sent as x-money-session. All text from the API goes in as textContent.

import { hideAmounts, learnSign, setShowsAll, showsAll } from "./money-hide.js";

const SESSION_KEY = "openbaya.money.session";
const VIEW_KEY = "openbaya.money.view";

let ui; // helpers from app.js: h, render, toast, openSheet, closeSheet, token, tappable
let data = null; // the last money/overview
let view = sessionStorage.getItem(VIEW_KEY) || "accounts";

// ---------- API ----------

class Locked extends Error {}

async function mapi(method, path, body) {
  const headers = { authorization: `Bearer ${ui.token()}` };
  const s = sessionStorage.getItem(SESSION_KEY);
  if (s) headers["x-money-session"] = s;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`/api/v0/money/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw Object.assign(new Error("Couldn't reach the hub. Check your connection."), { hub: true });
  });
  const out = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && out?.error === "money_locked") {
    sessionStorage.removeItem(SESSION_KEY);
    throw new Locked(out.message || "Money is locked");
  }
  if (!res.ok)
    throw Object.assign(new Error(out?.message || errorText(out?.error)), {
      code: out?.error,
      data: out,
      hub: true,
    });
  return out;
}

function errorText(code) {
  return (
    {
      adults_only: "Money is only for the adults' own phones.",
      bad_pin: "Use 6 to 12 digits.",
      weak_pin: "That PIN is too easy to guess. Try another.",
      pin_locked: "Too many wrong tries. Wait 15 minutes, or use a passkey.",
      in_use: "It's used by entries. Hide it instead.",
      changed_since: "Someone changed it since. Open it to see the latest.",
      not_found: "It isn't there any more. Another device may have removed it.",
      not_balanced: "The ticked entries don't add up to the statement yet.",
      reconciled: "It's reconciled with a statement. Set it to Cleared first to change it.",
      receipts_full: "Receipt photos have reached their space limit (see Settings).",
      rates_offline: "Online rates are off. Turn them on first.",
      no_rate: "There's no rate for that currency yet.",
      too_many: "That's too many at once.",
      already_undone: "That was undone already.",
      bad_splits: "The parts must add up to the amount.",
    }[code] || "Something went wrong."
  );
}

// ---------- money formatting ----------

const writers = new Map();
function fmt(minor, currency) {
  try {
    if (!writers.has(currency)) {
      const f = new Intl.NumberFormat(undefined, { style: "currency", currency });
      learnSign(
        f
          .formatToParts(1)
          .find((p) => p.type === "currency")
          ?.value.trim(),
      );
      writers.set(currency, f);
    }
    return writers.get(currency).format(minor / 100);
  } catch {
    learnSign(currency);
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}
/** "12.30" or "-4" → minor units; null if it isn't a number. */
function toMinor(text) {
  const t = String(text).replace(/[,\s£$€]/g, "");
  if (!/^-?\d+(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const base = () => data?.settings?.base_currency || "GBP";
const byId = (list, id) => list.find((x) => x.id === id);

// ---------- the everyday screens (money-more.js) ----------

let moreModule = null;
async function more() {
  moreModule ??= await import("/money-more.js");
  return moreModule;
}
let parser = null;
/** The toolbox money-more.js works with. */
function K() {
  return {
    ui,
    mapi,
    data: () => data,
    act,
    unlocked,
    touched: () => ui.touched?.(),
    edit,
    keep: () => keep,
    reload,
    refreshData: async () => {
      data = await mapi("GET", "overview");
    },
    fmt,
    toMinor,
    today,
    day: shortDate,
    ask,
    base,
    byId,
    calc: (expr) => moreModule.calc(expr),
    put,
    txnRow,
    hideAmounts,
    catOptions,
    accountOptions,
    icon,
    setView,
    openAccountForm,
    openGroups,
    typeLabel,
    isLocked: (e) => e instanceof Locked,
    startAgain: () => renderMoney(ui),
    /** The screen to be on once what's running now is done. */
    leave: (v) => {
      view = v;
      sessionStorage.setItem(VIEW_KEY, v);
    },
    passkey: {
      prepare: () => prefetchPasskey("unlock"),
      button: passkeyButton,
      prove: () =>
        provePasskey().catch((e) => {
          prefetchPasskey("unlock");
          throw new Error(passkeyError(e, "unlock", e?.fresh));
        }),
    },
    loadParser: async () => (parser ??= await import("/vendor/capture.js")),
    upload: async (path, blob) => {
      const res = await fetch(`/api/v0/money/${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ui.token()}`,
          "x-money-session": sessionStorage.getItem(SESSION_KEY) || "",
          "content-type": blob.type || "image/jpeg",
        },
        body: blob,
      });
      const out = await res.json().catch(() => null);
      if (!res.ok) throw new Error(out?.message || errorText(out?.error));
      return out;
    },
    blobUrl: async (path) => {
      const res = await fetch(`/api/v0/money/${path}`, {
        headers: {
          authorization: `Bearer ${ui.token()}`,
          "x-money-session": sessionStorage.getItem(SESSION_KEY) || "",
        },
      });
      if (!res.ok) throw new Error("Not found");
      return URL.createObjectURL(await res.blob());
    },
  };
}
function openTxn(t, preset = {}) {
  more().then((m) => m.openEntry(K(), t, preset));
}
/** Opens quick add from outside (a shortcut, a shared photo, Ctrl/Cmd+N). */
let pending = null;
export async function quickAddFrom(preset) {
  if (!data?.settings?.setup_done) {
    pending = preset; // opens once Money is unlocked
    return;
  }
  const m = await more();
  if (preset.scan) return m.scanReceipt(K(), preset.file);
  if (preset.type === "import") return setView("data");
  m.quickAdd(K(), preset);
}

// ---------- entry point ----------

let keysOn = false;
export async function renderMoney(helpers) {
  ui = helpers;
  if (!keysOn) {
    keysOn = true;
    setInterval(look, LOOK_EVERY);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    window.addEventListener("online", look);
    document.addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "n" || e.shiftKey) return;
      if (!document.querySelector(".money-main") || !document.getElementById("sheet")?.hidden)
        return;
      e.preventDefault();
      openTxn();
    });
  }
  const { h, render } = ui;
  render(h("p.loading", "Opening Money…"));
  try {
    data = await mapi("GET", "overview");
  } catch (e) {
    if (e instanceof Locked) return showLock(e.message);
    if (e.code === "adults_only")
      return render(h("section.card", h("h2", "Money"), h("p", e.message)));
    throw e;
  }
  if (!data.settings.setup_done) return showSetup();
  draw();
}

function setView(v) {
  if (v !== view) keep = {};
  view = v;
  sessionStorage.setItem(VIEW_KEY, v);
  draw();
}

async function reload() {
  try {
    data = await mapi("GET", "overview");
    // Reset on another device: back to the first screen here too.
    if (!data.settings.setup_done) return showSetup();
    draw();
  } catch (e) {
    if (e instanceof Locked) showLock(e.message);
    else ui.toast(e.message);
  }
}

/** What a screen wants to keep when it's drawn again (its search, filters and month). */
let keep = {};

// ---------- two adults at once ----------

class Dismissed extends Error {}

/**
 * Saves an edit with the values the form was opened with, so the hub can keep what the other
 * adult has changed meanwhile. What both changed is shown here, to choose from.
 */
async function edit(path, original, body) {
  const from = Object.fromEntries(Object.keys(body).map((k) => [k, original?.[k] ?? null]));
  const b = { ...body };
  for (let again = 0; ;) {
    try {
      return await mapi("PATCH", path, { ...b, base: from });
    } catch (e) {
      if (e.code === "changed_since" && again++ < 2) continue; // both saved in the same moment
      if (e.code !== "clash") throw e;
      const mine = await askClash(e.data);
      e.data.clashes.forEach((c, i) => {
        Object.assign(from, c.now);
        if (!mine[i]) Object.assign(b, c.now);
      });
    }
  }
}

const FIELD = {
  amount_minor: "Amount",
  received_minor: "Amount received",
  original_minor: "Amount abroad",
  original_currency: "Currency abroad",
  opening_minor: "Opening balance",
  opening_date: "Opening date",
  account_id: "Account",
  transfer_account_id: "To account",
  category_id: "Category",
  default_category_id: "Usual category",
  default_account_id: "Usual account",
  payee_id: "Payee",
  person_id: "Who spent it",
  parent_id: "Inside",
  type: "Type",
  date: "Date",
  note: "Note",
  description: "Bank wording",
  status: "Status",
  tags: "Tags",
  splits: "Parts",
  items: "Items",
  aliases: "Other names",
  members: "Accounts",
  to_finish: "To finish",
  shared_with: "Split with",
  return_by: "Return by",
  warranty_until: "Warranty until",
  updated_at: "",
  name: "Name",
  icon: "Icon",
  currency: "Currency",
  private: "Private",
  in_totals: "In net worth",
  round_ups: "Round-ups",
  hidden: "Hidden",
  archived: "Closed",
  sort: "Order",
  meta: "Terms",
  moved_minor: "",
};
const fieldName = (k) => FIELD[k] ?? k.replace(/_/g, " ");

/** A field's value in words, for a clash. */
function fieldValue(k, v, cur) {
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return "Empty";
  if (k.endsWith("_minor")) return fmt(v, cur);
  const named = (list, id) => byId(list, id)?.name || "Something new";
  if (k === "tags") return v.map((id) => named(data.tags, id)).join(", ");
  if (k === "members") return v.map((id) => named(data.accounts, id)).join(", ");
  if (k === "splits")
    return v
      .map((s) => `${named(data.categories, s.category_id)} ${fmt(s.amount_minor, cur)}`)
      .join(", ");
  if (k === "items") return v.map((i) => i.name).join(", ");
  if (Array.isArray(v)) return v.join(", ");
  if (k.endsWith("account_id")) return named(data.accounts, v);
  if (k.endsWith("category_id") || k === "parent_id") return named(data.categories, v);
  if (k === "payee_id") return named(data.payees, v);
  if (k === "person_id") return byId(data.people || [], v)?.display_name || "Someone";
  if (["to_finish", "private", "in_totals", "round_ups", "hidden", "archived"].includes(k))
    return v ? "Yes" : "No";
  return String(v);
}

/** Puts both versions at the top of the open form; answers which to keep, one for each clash. */
function askClash({ clashes, by }) {
  const { h } = ui;
  const who = by?.person_name || by?.device_name || "Someone else";
  const mine = clashes.map(() => true);
  const sheetBody = document.querySelector("#sheet .sheet-body");
  document.querySelector(".money-clash")?.remove();
  return new Promise((resolve, reject) => {
    const panel = h(
      "section.money-clash",
      { role: "alertdialog", "aria-label": "Changed by someone else", tabindex: -1 },
      h("h2", `${who} changed this too`),
      h("p.muted", "Everything else is kept from both of you. Choose which to keep here:"),
      clashes.map((c, i) => {
        const row = h("div.money-clash-pick", { role: "radiogroup" });
        const side = (label, isMine, key) =>
          h(
            "button",
            {
              type: "button",
              role: "radio",
              "aria-checked": String(mine[i] === isMine),
              onclick: (e) => {
                mine[i] = isMine;
                for (const b of row.children)
                  b.setAttribute("aria-checked", String(b === e.currentTarget));
              },
            },
            h("small", label),
            c.fields.map((f) =>
              h(
                "span",
                c.fields.length > 1 ? `${fieldName(f.field)}: ` : "",
                fieldValue(
                  f.field,
                  f[key],
                  byId(data.accounts, c.now.account_id)?.currency || base(),
                ),
              ),
            ),
          );
        row.append(side("Yours", true, "yours"), side(who, false, "theirs"));
        return [h("strong", c.fields.map((f) => fieldName(f.field)).join(", ")), row];
      }),
      h(
        "button.primary",
        {
          type: "button",
          onclick: () => {
            gone.disconnect();
            panel.remove();
            resolve(mine);
          },
        },
        "Save these",
      ),
    );
    // Going back without choosing leaves what's saved as it is.
    const gone = new MutationObserver(() => {
      if (panel.isConnected) return;
      gone.disconnect();
      reject(new Dismissed("Not saved"));
    });
    sheetBody.querySelector(".sheet-back")?.after(panel);
    if (!panel.isConnected) sheetBody.prepend(panel);
    gone.observe(sheetBody, { childList: true });
    sheetBody.scrollTop = 0;
    panel.focus({ preventScroll: true });
  });
}

// Changes made on another device show here by themselves: a tiny question to the hub while Money
// is on screen, and at once when the page is come back to. It doesn't keep Money unlocked.
const LOOK_EVERY = 15_000;
const REDRAW = new Set([
  "accounts",
  "entries",
  "calendar",
  "categories",
  "payees",
  "history",
  "finish",
  "returns",
  "data",
  "accountlist",
]);
let looking = false;
async function look() {
  if (looking || document.hidden || !data?.settings?.setup_done) return;
  const main = document.querySelector(".money-main");
  if (!main || !document.getElementById("sheet").hidden) return;
  looking = true;
  try {
    const { latest } = await mapi("GET", "latest");
    if (latest === data.latest || !main.isConnected) return;
    if (!document.getElementById("sheet").hidden) return; // looked at again once it's closed
    const busy =
      main.querySelector(".money-select:checked, details[open]") ||
      (main.contains(document.activeElement) &&
        document.activeElement.matches("input, select, textarea"));
    if (REDRAW.has(view) && !busy) await reload();
    else if (!document.querySelector(".money-newer"))
      main.prepend(
        ui.h(
          "button.money-newer",
          { type: "button", onclick: () => reload() },
          "Something changed on another device. Show the latest",
        ),
      );
  } catch (e) {
    if (e instanceof Locked) showLock(e.message);
    // Offline for a moment: the next look tries again.
  } finally {
    looking = false;
  }
}

/**
 * Runs something from an open sheet. If Money has locked itself meanwhile, it asks to be unlocked
 * on top of what's been typed, then carries on: nothing has to be typed again.
 */
async function unlocked(fn) {
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof Locked) || document.getElementById("sheet").hidden) throw e;
      await unlockHere(e.message);
    }
  }
}

/** The lock, on top of the open sheet. Resolves once unlocked; leaving the sheet gives up. */
async function unlockHere(reason) {
  const { h } = ui;
  const status = await mapi("GET", "lock");
  if (status.unlocked) return;
  const byKey = status.passkeys && window.PublicKeyCredential;
  if (!byKey && !status.pin_set) throw new Locked(reason);
  const sheetBody = document.querySelector("#sheet .sheet-body");
  if (byKey) prefetchPasskey("unlock");
  await new Promise((resolve, reject) => {
    const pin = h("input", {
      type: "password",
      inputmode: "numeric",
      autocomplete: "off",
      maxlength: 12,
      "aria-label": "Money PIN",
      placeholder: "PIN",
      "data-look": "",
    });
    const done = () => {
      gone.disconnect();
      panel.remove();
      resolve();
    };
    const panel = h(
      "section.card.money-relock",
      { tabindex: "-1", role: "group", "aria-label": "Unlock Money" },
      h("h2", "🔒 Money locked itself"),
      h("p.muted", "Unlock it to save. What you typed is still here."),
      byKey
        ? h(
            "div",
            passkeyButton("button.primary", "Unlock with passkey", () => unlockPasskey(done)),
          )
        : null,
      status.pin_set
        ? h(
            "form",
            {
              onsubmit: async (ev) => {
                ev.preventDefault();
                try {
                  const r = await mapi("POST", "lock/pin", { pin: pin.value });
                  sessionStorage.setItem(SESSION_KEY, r.session);
                  done();
                } catch (e) {
                  pin.value = "";
                  ui.toast(e.message);
                }
              },
            },
            h("div.row", pin, h("button", { type: "submit" }, "Unlock")),
          )
        : null,
    );
    const gone = new MutationObserver(() => {
      if (panel.isConnected) return;
      gone.disconnect();
      reject(new Locked(reason));
    });
    sheetBody.querySelector(".sheet-back")?.after(panel);
    if (!panel.isConnected) sheetBody.prepend(panel);
    gone.observe(sheetBody, { childList: true });
    sheetBody.scrollTop = 0;
    panel.focus({ preventScroll: true });
  });
}

let acting = false;
/** Runs a change, then says so with an Undo button. */
async function act(fn, done) {
  // A second tap on Save while the first is still being saved isn't a second entry.
  const inSheet = !document.getElementById("sheet").hidden;
  if (inSheet && acting) return;
  acting = inSheet;
  try {
    const r = await unlocked(fn);
    ui.closeSheet();
    await reload();
    if (r?.batch_id) undoToast(done, r.batch_id);
    else if (done) ui.toast(done);
  } catch (e) {
    if (e instanceof Dismissed) return;
    if (e instanceof Locked) {
      ui.closeSheet();
      showLock(e.message);
    } else ui.toast(e.message);
  } finally {
    if (inSheet) acting = false;
  }
}

/** One short question in its own sheet: answers what was typed. Going back answers nothing. */
function ask(title, { label = title, value = "", hint = "", button = "Save", money = false } = {}) {
  const { h } = ui;
  return new Promise((done) => {
    const input = h("input", {
      value,
      "aria-label": label,
      inputmode: money ? "decimal" : null,
      enterkeyhint: "done",
    });
    const go = () => {
      const said = input.value.trim();
      if (!said || (money && !(toMinor(said) > 0)))
        return ui.toast(money ? "Give an amount" : "Type something first");
      ui.closeSheet();
      done(said);
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && go());
    ui.openSheet(
      h("h1", title),
      hint ? h("p.muted", hint) : null,
      h("label", label, input),
      h("button.primary", { type: "button", onclick: go }, button),
    );
    input.focus();
    input.select();
  });
}

function undoToast(message, batch) {
  ui.toast(message, () => act(() => mapi("POST", `history/${batch}/undo`), "Undone"));
}

// ---------- the lock ----------

const b64d = (s) =>
  Uint8Array.from(
    atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)),
    (c) => c.charCodeAt(0),
  );
const b64e = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function showLock(reason) {
  const { h, render } = ui;
  let status;
  try {
    status = await mapi("GET", "lock");
  } catch (e) {
    return render(h("section.card", h("h2", "Money"), h("p.error", e.message)));
  }
  if (status.unlocked) return renderMoney(ui);
  const hasPasskeyApi = !!window.PublicKeyCredential;
  if (!status.passkeys && !status.pin_set && status.passkeys_elsewhere)
    return showLockedElsewhere();
  if (!status.passkeys && !status.pin_set) return showFirstLock(hasPasskeyApi);
  if (status.passkeys && hasPasskeyApi) prefetchPasskey("unlock");
  const pin = h("input", {
    type: "password",
    inputmode: "numeric",
    autocomplete: "off",
    maxlength: 12,
    "aria-label": "Money PIN",
    placeholder: "PIN",
  });
  render(
    h(
      "div.mx.mx-locked",
      h("span.brand-mark", { "aria-hidden": "true" }),
      h(
        "section.card.money-lock",
        h("h2", "🔒 Money is locked"),
        reason && !/locked$/i.test(reason) ? h("p.muted", reason) : null,
        status.passkeys && hasPasskeyApi
          ? h(
              "div",
              passkeyButton("button.primary", "Unlock with passkey", () => unlockPasskey()),
            )
          : null,
        status.pin_set
          ? h(
              "form",
              {
                onsubmit: async (ev) => {
                  ev.preventDefault();
                  try {
                    const r = await mapi("POST", "lock/pin", { pin: pin.value });
                    sessionStorage.setItem(SESSION_KEY, r.session);
                    renderMoney(ui);
                  } catch (e) {
                    pin.value = "";
                    ui.toast(e.message);
                  }
                },
              },
              h("label", status.passkeys && hasPasskeyApi ? "Or your PIN" : "Your PIN"),
              h("div.row", pin, h("button", { type: "submit" }, "Unlock")),
            )
          : null,
        h("p.muted", `Money locks itself after ${status.lock_minutes} quiet minutes.`),
      ),
    ),
  );
}

/**
 * This adult locked Money with a passkey on another device and has no PIN: passkeys stay on the
 * device that made them, so nothing here can open Money yet. Adding a passkey here needs Money
 * unlocked (otherwise anyone holding this phone could), so the way in is a PIN set there.
 */
function showLockedElsewhere() {
  const { h, render } = ui;
  render(
    h(
      "div.mx.mx-locked",
      h("span.brand-mark", { "aria-hidden": "true" }),
      h(
        "section.card.money-lock",
        h("h2", "🔒 Money is locked on your other device"),
        h(
          "p",
          "Your Money passkey is on another device, and passkeys stay on the device that made them. To open Money on this phone:",
        ),
        h(
          "ol",
          h("li", "On that device, open Money, go to Settings and tap Set or change my PIN."),
          h("li", "Come back here, tap Check again, and unlock with the PIN."),
          h("li", "Then, in Money's Settings here, add this phone's passkey."),
        ),
        h("button.primary", { type: "button", onclick: () => renderMoney(ui) }, "Check again"),
      ),
    ),
  );
}

function showFirstLock(hasPasskeyApi) {
  const { h, render } = ui;
  if (hasPasskeyApi) prefetchPasskey("register");
  const pin = h("input", {
    type: "password",
    inputmode: "numeric",
    maxlength: 12,
    "aria-label": "New PIN",
  });
  const pin2 = h("input", {
    type: "password",
    inputmode: "numeric",
    maxlength: 12,
    "aria-label": "PIN again",
  });
  render(
    h(
      "div.mx.mx-locked",
      h("span.brand-mark", { "aria-hidden": "true" }),
      h(
        "section.card.money-lock",
        h("h2", "Lock Money first"),
        h(
          "p",
          "Money holds bank details, so it has its own lock on top of this phone's. Only the adults' own phones can open it; children, TVs and guests never see it.",
        ),
        hasPasskeyApi
          ? h(
              "div",
              passkeyButton(
                "button.primary",
                "Use this phone's fingerprint or face (passkey)",
                registerPasskey,
              ),
            )
          : null,
        h("label", "Or set a PIN: 6 to 12 digits"),
        pin,
        h("label", "The PIN again"),
        pin2,
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              if (pin.value !== pin2.value) return ui.toast("The two PINs don't match");
              try {
                const r = await mapi("PUT", "lock/pin", { pin: pin.value });
                sessionStorage.setItem(SESSION_KEY, r.session);
                renderMoney(ui);
              } catch (e) {
                ui.toast(e.message);
              }
            },
          },
          "Set PIN",
        ),
      ),
    ),
  );
}

// iPhones and iPads only let a page ask for a passkey straight from the tap: if the tap first waits
// for the hub, Safari refuses ("not allowed"). So a challenge is fetched as soon as a passkey
// button is shown, and the tap uses it at once. Challenges last 5 minutes on the hub; one older
// than 4 minutes is fetched again.
const ready = { register: null, unlock: null };
function prefetchPasskey(purpose) {
  if (!window.PublicKeyCredential) return;
  ready[purpose] = null;
  mapi("POST", "lock/options", { purpose })
    .then((o) => (ready[purpose] = { o, at: Date.now() }))
    .catch(() => null);
}
/** A challenge fetched earlier, taken without waiting (no `await`), or null. */
function takeReady(purpose) {
  const r = ready[purpose];
  ready[purpose] = null;
  return r && Date.now() - r.at < 4 * 60_000 ? { o: r.o, fresh: true } : null;
}
async function passkeyOptions(purpose) {
  return { o: await mapi("POST", "lock/options", { purpose }), fresh: false };
}
/** What to say when the browser says no. */
function passkeyError(e, purpose, fresh) {
  if (e?.name === "NotAllowedError")
    return fresh
      ? "Passkey cancelled"
      : "Your phone needs another tap to ask for the passkey. Tap the button again.";
  if (e?.name === "InvalidStateError") return "This phone already has a passkey for Money";
  if (e?.name === "SecurityError") return "Passkeys need the hub's own web address (https)";
  return e?.message || `Couldn't ${purpose === "register" ? "add" : "use"} the passkey`;
}

/**
 * A passkey button that says what is happening right under it: "Asking your phone…" at once,
 * the browser's own error if there is one, and a note if the phone never answers. The run
 * function is called in the same tap, with nothing awaited first (iPhones need that).
 */
function passkeyButton(cls, label, run) {
  const note = ui.h("p.muted.money-passkey-note", { role: "status" });
  const btn = ui.h(cls, { type: "button" }, label);
  btn.addEventListener("click", () => {
    if (btn.disabled) return;
    btn.disabled = true;
    note.textContent = "Asking your phone…";
    const slow = setTimeout(() => {
      note.textContent =
        "Your phone hasn't answered. Check that iCloud Keychain (Passwords) is on in Settings, then tap again.";
      btn.disabled = false;
    }, 15000);
    let p;
    try {
      p = Promise.resolve(run());
    } catch (e) {
      p = Promise.resolve(`Couldn't start (${e?.name}: ${e?.message})`);
    }
    p.then((msg) => {
      clearTimeout(slow);
      btn.disabled = false;
      note.textContent = typeof msg === "string" ? msg : "";
    });
  });
  return [btn, note];
}

async function registerPasskey() {
  let fresh = false;
  try {
    const got = takeReady("register") ?? (await passkeyOptions("register"));
    fresh = got.fresh;
    const o = got.o;
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: b64d(o.challenge),
        rp: { id: o.rp_id, name: "OpenBaya Money" },
        user: { id: b64d(o.user_id), name: o.user_name, displayName: o.user_name },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
        excludeCredentials: o.credential_ids.map((id) => ({ type: "public-key", id: b64d(id) })),
        attestation: "none",
        timeout: 60000,
      },
    });
    const r = await mapi("POST", "lock/register", {
      challenge_id: o.challenge_id,
      client_data_json: b64e(cred.response.clientDataJSON),
      attestation_object: b64e(cred.response.attestationObject),
    });
    sessionStorage.setItem(SESSION_KEY, r.session);
    ui.toast("Passkey added");
    renderMoney(ui);
  } catch (e) {
    prefetchPasskey("register"); // ready for another tap
    if (e instanceof Locked) {
      showLock(e.message);
      return e.message;
    }
    const msg = passkeyError(e, "register", fresh);
    ui.toast(msg);
    return `${msg} (${e?.name || "Error"}${e?.message ? `: ${e.message}` : ""})`;
  }
}

/** Asks for the passkey, and gives what the hub checks it by. */
async function provePasskey() {
  let fresh = false;
  try {
    const got = takeReady("unlock") ?? (await passkeyOptions("unlock"));
    fresh = got.fresh;
    const o = got.o;
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: b64d(o.challenge),
        rpId: o.rp_id,
        allowCredentials: o.credential_ids.map((id) => ({ type: "public-key", id: b64d(id) })),
        userVerification: "required",
        timeout: 60000,
      },
    });
    return {
      challenge_id: o.challenge_id,
      credential_id: b64e(cred.rawId),
      client_data_json: b64e(cred.response.clientDataJSON),
      authenticator_data: b64e(cred.response.authenticatorData),
      signature: b64e(cred.response.signature),
    };
  } catch (e) {
    e.fresh = fresh;
    throw e;
  }
}

async function unlockPasskey(then = () => renderMoney(ui)) {
  try {
    const r = await mapi("POST", "lock/unlock", await provePasskey());
    sessionStorage.setItem(SESSION_KEY, r.session);
    then();
  } catch (e) {
    prefetchPasskey("unlock");
    const msg = passkeyError(e, "unlock", e?.fresh);
    ui.toast(msg);
    return `${msg} (${e?.name || "Error"}${e?.message ? `: ${e.message}` : ""})`;
  }
}

async function lockNow() {
  try {
    await mapi("POST", "lock/end");
  } catch {
    // locked already
  }
  sessionStorage.removeItem(SESSION_KEY);
  showLock();
}

// ---------- setup journey ----------

async function showSetup() {
  const { h, render } = ui;
  const starters = await mapi("GET", "starters");
  const cur = h("input", {
    value: "GBP",
    maxlength: 3,
    "aria-label": "Main currency",
    style: { textTransform: "uppercase" },
  });
  const payDay = h("input", {
    type: "number",
    min: 1,
    max: 31,
    placeholder: "e.g. 25",
    "aria-label": "Pay day",
  });
  const accounts = [];
  const accList = h("div");
  const TYPES = [
    ["current", "Current account"],
    ["savings", "Savings"],
    ["credit_card", "Credit card"],
    ["cash", "Cash"],
    ["wallet", "Wallet or prepaid"],
    ["loan", "Loan"],
    ["mortgage", "Mortgage"],
  ];
  const addRow = (name = "", type = "current") => {
    const n = h("input", {
      value: name,
      placeholder: "Name, e.g. Joint current",
      "aria-label": "Account name",
    });
    const t = h(
      "select",
      { "aria-label": "Account type" },
      TYPES.map(([v, l]) => h("option", { value: v, selected: v === type }, l)),
    );
    const b = h("input", {
      inputmode: "decimal",
      placeholder: "Balance today",
      "aria-label": "Balance today",
    });
    const row = h("div.money-setup-acc", n, h("div.row", t, b));
    accounts.push({ n, t, b });
    accList.append(row);
  };
  addRow("Joint current", "current");
  addRow("Savings", "savings");
  const hidden = new Set();
  const chip = (name) =>
    h(
      "button.chip",
      {
        type: "button",
        "aria-pressed": "true",
        onclick: (ev) => {
          const on = ev.currentTarget.getAttribute("aria-pressed") === "true";
          ev.currentTarget.setAttribute("aria-pressed", String(!on));
          if (on) hidden.add(name);
          else hidden.delete(name);
        },
      },
      name,
    );
  render(
    h(
      "div.mx.mx-locked",
      h("span.brand-mark", { "aria-hidden": "true" }),
      h(
        "section.card.money-lock.money-setup",
        h("h2", "Set up Money"),
        h("p.muted", "Everything here can be changed later. Nothing leaves your own hub."),
        h("label", "Main currency"),
        cur,
        h("label", "Pay day (optional)"),
        payDay,
        h("h3", "Your accounts"),
        h("p.muted", "A credit card or loan you owe on: put the balance as a minus, e.g. -250."),
        accList,
        h("button.link", { type: "button", onclick: () => addRow() }, "+ Another account"),
        h("h3", "Categories"),
        h("p.muted", "Tap any you don't need to hide them. Each has its own sub-categories."),
        h(
          "div.chips",
          starters.expense.map((c) => chip(c.name)),
          starters.income.map((c) => chip(c.name)),
        ),
        h("h3", "Tags"),
        h(
          "div.chips",
          starters.tags.map((t) => chip(t)),
        ),
        h(
          "button.primary",
          {
            type: "button",
            onclick: async () => {
              const list = [];
              for (const a of accounts) {
                if (!a.n.value.trim()) continue;
                const m = a.b.value.trim() ? toMinor(a.b.value) : 0;
                if (m === null) return ui.toast(`Check the balance for ${a.n.value}`);
                list.push({
                  name: a.n.value.trim(),
                  type: a.t.value,
                  opening_minor: m,
                  currency: cur.value.toUpperCase(),
                });
              }
              const tagSet = new Set(starters.tags);
              try {
                data = await mapi("POST", "setup", {
                  base_currency: cur.value.toUpperCase(),
                  ...(payDay.value ? { pay_day: Number(payDay.value) } : {}),
                  accounts: list,
                  hide_categories: [...hidden].filter((x) => !tagSet.has(x)),
                  hide_tags: [...hidden].filter((x) => tagSet.has(x)),
                });
                ui.toast("Money is ready");
                draw();
              } catch (e) {
                if (e instanceof Locked) return showLock(e.message);
                ui.toast(e.message);
              }
            },
          },
          "Finish setup",
        ),
      ),
    ),
  );
}

// ---------- the main screens ----------

// [view, icon, label, group]: the rail on a laptop, the ☰ menu on a phone.
const VIEWS = [
  ["accounts", "home", "Home", "Overview"],
  ["entries", "list", "Entries", "Overview"],
  ["plan", "target", "Plan", "Overview"],
  ["reports", "chart", "Reports", "Overview"],
  ["calendar", "cal", "Calendar", "Overview"],
  ["owed", "users", "Owed", "Family money"],
  ["returns", "back", "Returns", "Family money"],
  ["history", "clock", "History", "Set up"],
  ["data", "upload", "Data", "Set up"],
  ["settings", "cog", "Settings", "Set up"],
];

// ---------- line icons (drawn here, no downloads) ----------
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  move: '<path d="M7 7h13l-4-4M17 17H4l4 4"/>',
  target:
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.8c1.6.8 2.6 2.6 3 5.2"/>',
  back: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-4"/>',
  wallet:
    '<path d="M3 7a2 2 0 0 1 2-2h13v4"/><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M16 13.5h2"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  tag: '<path d="M20 12 12 20l-9-9V3h8z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  upload: '<path d="M12 15V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  store: '<path d="M4 9h16l-1-5H5z"/><path d="M5 9v11h14V9M9 20v-6h6v6"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  leaf: '<path d="M5 19c0-9 6-14 15-14 0 9-5 15-14 15"/><path d="M5 19 13 11"/>',
  up: '<path d="M7 17 17 7M8 7h9v9"/>',
  down: '<path d="M17 7 7 17M16 17H7V8"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6 15h4"/>',
  bank: '<path d="m3 9 9-5 9 5M5 10v8M10 10v8M14 10v8M19 10v8M3 21h18"/>',
  piggy:
    '<path d="M5 11a7 6 0 0 1 12-2h2l-1 3 2 1v3h-2a7 6 0 0 1-3 3v2h-3v-1H9v1H6v-3a6 6 0 0 1-1-7z"/><path d="M15 11h.01"/>',
  cash: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9v.01M18 15v.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
};
/** A line icon as an element. */
export function icon(name, size = 20) {
  const t = document.createElement("span");
  t.className = "mx-i";
  t.setAttribute("aria-hidden", "true");
  t.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}">${ICONS[name] || ICONS.coin}</svg>`;
  return t;
}
const TITLES = {
  accounts: "Money",
  finish: "To finish",
  weekly: "Statement",
  setupfile: "Setup workbook",
  accountlist: "Accounts",
  categories: "Categories",
  payees: "Payees",
  rules: "Payee rules",
  currencies: "Currencies and rates",
  import: "Migration import",
};
// Screens kept under Data: the rail and menu show Data as current on them.
const UNDER = Object.fromEntries(
  [
    "weekly",
    "setupfile",
    "accountlist",
    "categories",
    "payees",
    "rules",
    "currencies",
    "import",
  ].map((v) => [v, "data"]),
);

/** Screens that are the entries themselves, or work on them: their amounts stay in view. */
const SHOWS_AMOUNTS = new Set([
  "entries",
  "finish",
  "history",
  "import",
  "weekly",
  "data",
  "setupfile",
]);

let drawn = null;
function closeMenu() {
  document.querySelector(".mx")?.classList.remove("mx-menu-open");
  document.querySelector(".mx-burger")?.focus({ preventScroll: true });
}

function draw() {
  const { h, render } = ui;
  const go = (v) => () => {
    document.querySelector(".mx")?.classList.remove("mx-menu-open");
    setView(v);
  };
  const current = VIEWS.find(([v]) => v === view);
  // Laptop: a slim rail of icons with a word under each.
  const rail = h(
    "nav.mx-rail",
    { "aria-label": "Money" },
    VIEWS.map(([v, ic, label]) =>
      h(
        "button",
        {
          type: "button",
          "aria-current": v === (UNDER[view] || view) ? "page" : null,
          onclick: go(v),
        },
        icon(ic),
        h("span", label),
      ),
    ),
    h("div.mx-grow"),
    h("button", { type: "button", onclick: lockNow }, icon("lock"), h("span", "Lock")),
  );
  // Phone: the same list behind ☰.
  const groups = [...new Set(VIEWS.map((x) => x[3]))];
  const drawer = h(
    "nav.mx-drawer",
    { "aria-label": "Money menu" },
    h(
      "div.mx-drawer-head",
      h("strong", "Money"),
      h(
        "button.mx-ib",
        {
          type: "button",
          "aria-label": "Close the menu",
          onclick: closeMenu,
        },
        icon("x"),
      ),
    ),
    groups.map((g) => [
      h("div.mx-grp", g),
      VIEWS.filter((x) => x[3] === g).map(([v, ic, label]) =>
        h(
          "button",
          {
            type: "button",
            "aria-current": v === (UNDER[view] || view) ? "page" : null,
            onclick: go(v),
          },
          icon(ic),
          h("span", label),
        ),
      ),
    ]),
    h("div.mx-grp", "Money"),
    h("button", { type: "button", onclick: lockNow }, icon("lock"), h("span", "Lock Money")),
    h("div.mx-grp", "The app"),
    ui.themePick(h("span", "Theme")),
  );
  const scrim = h("div.mx-scrim", { onclick: closeMenu });
  drawer.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    closeMenu();
  });
  const head = h(
    "header.mx-head",
    { class: view === "accounts" ? "mx-head mx-home" : "mx-head" },
    h(
      "div.mx-bar",
      h(
        "button.mx-ib.mx-burger",
        {
          type: "button",
          "aria-label": "Menu",
          onclick: () => {
            document.querySelector(".mx")?.classList.add("mx-menu-open");
            drawer.querySelector("button")?.focus({ preventScroll: true });
          },
        },
        icon("menu"),
      ),
      h("span.brand-mark", { "aria-hidden": "true" }),
      h("h1.mx-title", TITLES[view] || current?.[2] || "Money"),
      ui.themePick(),
      h(
        "button.mx-ib.mx-refresh",
        { type: "button", "aria-label": "Refresh", title: "Refresh", onclick: ui.hardRefresh },
        icon("refresh"),
      ),
      h(
        "button.mx-ib.mx-add",
        {
          type: "button",
          "aria-label": "Add an entry",
          title: "Add (Ctrl+N)",
          onclick: () => openTxn(),
        },
        icon("plus"),
      ),
      h(
        "button.mx-ib.mx-lock",
        { type: "button", "aria-label": "Lock Money", onclick: lockNow },
        icon("lock"),
      ),
    ),
  );
  const body = h("div.money-main");
  const back = UNDER[view]
    ? h("button.link.mx-back", { type: "button", onclick: go(UNDER[view]) }, "‹ Data")
    : null;
  const strip = view === "accounts" ? actionStrip() : null;
  const same =
    drawn === view
      ? { y: window.scrollY, tall: document.querySelector(".money-main")?.offsetHeight }
      : null;
  drawn = view;
  if (same?.tall) body.style.minHeight = `${same.tall}px`; // no jump while it's read again
  const all = h("div.money.mx", rail, h("div.mx-main", head, strip, back, body), scrim, drawer);
  if (!SHOWS_AMOUNTS.has(view)) hideAmounts(all);
  render(all);
  if (view === "accounts") homeHero(head);
  const later = (name) => (b) => more().then((m) => m[name](K(), b));
  const screen =
    {
      accounts,
      entries: later("entriesView"),
      calendar: later("calendarView"),
      currencies: later("currenciesView"),
      import: later("importView"),
      weekly: later("weeklyView"),
      data: later("dataView"),
      setupfile: later("setupFileView"),
      accountlist: later("accountList"),
      rules: later("rulesView"),
      plan: later("planView"),
      reports: later("reportsView"),
      owed: later("owedView"),
      returns: later("returnsView"),
      finish: later("finishView"),
      categories,
      payees,
      history,
      settings,
    }[view] || accounts;
  if (pending) {
    const p = pending;
    pending = null;
    quickAddFrom(p);
  }
  if (same) window.scrollTo(0, same.y);
  Promise.resolve(screen(body))
    .catch((e) => {
      if (e instanceof Locked) showLock(e.message);
      else fill(body, h("p.error", e.message));
    })
    .finally(() => {
      body.style.minHeight = "";
    });
}

/** Home: the icons under the header (an icon with a word underneath). */
function actionStrip() {
  const { h } = ui;
  const qa = (preset) => () =>
    more().then((m) => {
      m.quickAdd(K(), preset);
      if (preset.speak)
        setTimeout(() => document.querySelector('[aria-label="Speak an entry"]')?.click(), 150);
    });
  const acts = [
    ["plus", "Add", () => openTxn(), true],
    ["receipt", "Receipt", () => quickAddFrom({ scan: true })],
    ["mic", "Say it", qa({ speak: true })],
    ["move", "Move", qa({ type: "transfer" })],
    // On a laptop these four are already in the menu on the left.
    ["target", "Plan", () => setView("plan"), false, true],
    ["chart", "Reports", () => setView("reports"), false, true],
    ["users", "Owed", () => setView("owed"), false, true],
    ["list", "Entries", () => setView("entries"), false, true],
  ];
  return h(
    "div.mx-acts",
    acts.map(([ic, label, fn, lead, inMenu]) =>
      h(
        "button.mx-act",
        {
          type: "button",
          class: `mx-act${lead ? " lead" : ""}${inMenu ? " in-menu" : ""}`,
          onclick: fn,
        },
        h("span.mx-act-ic", icon(ic)),
        label,
      ),
    ),
  );
}

/** Home: the period's figures in the green header. */
async function homeHero(head) {
  const { h } = ui;
  let p;
  try {
    p = await mapi("GET", "pulse");
  } catch {
    return;
  }
  const f = (m) => fmt(m, p.currency);
  const [whole, pence] = f(p.spent_minor).split(".");
  const over = p.plan && p.plan.left_minor < 0;
  const used = p.plan ? Math.max(0, Math.min(100, p.plan.used_pct)) : 0;
  const nw = data.net_worth;
  head.append(
    h(
      "div.mx-hero",
      h(
        "div.mx-hero-main",
        h("div.mx-lbl", "Spent this period"),
        h("div.mx-big", { "data-figure": "" }, whole, pence ? h("small", `.${pence}`) : null),
        p.plan
          ? h(
              over ? "span.mx-chip.bad" : "span.mx-chip",
              icon(over ? "up" : "down", 14),
              over
                ? `${f(-p.plan.left_minor)} over the ${f(p.plan.planned_minor)} plan`
                : `${f(p.plan.left_minor)} left of ${f(p.plan.planned_minor)}`,
            )
          : h("span.mx-chip", "No plan this period"),
        p.plan
          ? h(
              "div.mx-pbar",
              { role: "img", "aria-label": `${p.plan.used_pct}% of the plan used` },
              h("i", { style: `width:${used}%`, class: over ? "over" : "" }),
            )
          : null,
      ),
      h(
        "div.mx-kv",
        p.pace_pct === null
          ? null
          : h("span", "vs last period", h("b", `${p.pace_pct > 0 ? "+" : ""}${p.pace_pct}%`)),
        p.plan?.safe_per_day ? h("span", "Safe a day", h("b", f(p.plan.safe_per_day))) : null,
        h("span", "Net worth", h("b", fmt(nw.minor, nw.currency))),
      ),
    ),
  );
}

/** Appends nodes, skipping empty ones and flattening lists. */
function put(el, ...nodes) {
  el.append(...nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
}

function addButton(label, fn) {
  return ui.h("button.primary.money-add", { type: "button", onclick: fn }, label);
}

/**
 * On a laptop, packs cards of different heights into the columns, so a tall card leaves no empty
 * space beside it. Each card takes as many 1px rows as it is tall; the order stays.
 */
function pack(main) {
  if (typeof ResizeObserver === "undefined") return;
  main.classList.add("money-pack");
  const fit = (el) => {
    const tall = Math.ceil(el.getBoundingClientRect().height);
    el.style.gridRowEnd = `span ${tall ? tall + 16 : 1}`;
  };
  const sizes = new ResizeObserver((list) => list.forEach((x) => fit(x.target)));
  const watch = () => {
    for (const el of main.children)
      for (const x of el.classList.contains("mx-col") ? el.children : [el]) sizes.observe(x);
  };
  new MutationObserver(watch).observe(main, { childList: true, subtree: true });
  watch();
}

// Accounts, grouped, with net worth

function accounts(body) {
  const { h } = ui;
  const nw = data.net_worth;
  const live = data.accounts.filter((a) => !a.archived);
  const grouped = new Set();
  const accRow = (a) => {
    grouped.add(a.id);
    return h(
      "li.item",
      ui.tappable(() => openAccount(a), `${a.name}, ${fmt(a.balance_minor, a.currency)}`),
      h(
        "div.main",
        h("div.title", a.name, a.owner_id ? h("span.money-private", " · private") : null),
        h("div.meta", typeLabel(a.type), a.in_totals ? null : " · not in totals"),
      ),
      h(
        "div.money-amt",
        { class: a.balance_minor < 0 ? "money-amt neg" : "money-amt" },
        fmt(a.balance_minor, a.currency),
      ),
    );
  };
  const groups = data.groups
    .map((g) => {
      const accs = g.members.map((id) => byId(live, id)).filter(Boolean);
      if (!accs.length) return null;
      const sums = {};
      for (const a of accs) sums[a.currency] = (sums[a.currency] || 0) + a.balance_minor;
      return h(
        "section.card",
        h(
          "h2.money-group",
          g.name,
          h(
            "span",
            Object.entries(sums)
              .map(([c, m]) => fmt(m, c))
              .join(" · "),
          ),
        ),
        h("ul.list", accs.map(accRow)),
      );
    })
    .filter(Boolean);
  const loose = live.filter((a) => !grouped.has(a.id));
  const due = h("div");
  if (data.due?.length || data.to_finish || data.waiting?.n)
    more().then((m) => put(due, m.dueCard(K())));
  const plan = h("div");
  const pinned = h("div");
  const worth = h("div");
  const remind = h("div");
  // The figures are in the header now; the home's first cards are the plan, recent and months.
  const pulse = h("div.mx-col");
  const recent = h("div");
  const months = h("div");
  const home = () => import(/* @vite-ignore */ "/money-home.js");
  home()
    .then((m) => m.planVsCard(K(), pulse))
    .catch(() => null);
  home()
    .then((m) => m.recentCard(K(), recent))
    .catch(() => null);
  home()
    .then((m) => m.monthsCard(K(), months))
    .catch(() => null);
  more()
    .then((m) => m.reminderCard(K(), remind))
    .catch(() => null);
  more()
    .then((m) => m.insightsCard(K(), worth))
    .catch(() => null);
  more()
    .then((m) => m.pinnedReports(K(), pinned))
    .catch(() => null);
  more()
    .then((m) => m.planHomeCard(K(), plan))
    .catch(() => null);
  const net = h(
    "section.card.money-net",
    // The header says it on a laptop; there the card is only for what the figure leaves out.
    { class: nw.unconverted.length ? "card money-net" : "card money-net said" },
    h("div.muted", "Net worth"),
    h("div.money-big", fmt(nw.minor, nw.currency)),
    nw.unconverted.length
      ? h(
          "button.link",
          { type: "button", onclick: () => setView("currencies") },
          `Leaves out ${nw.unconverted.length} account(s) in other currencies until there's a rate. Add one`,
        )
      : null,
  );
  // The home's cards, in the order this device keeps (and without the hidden ones).
  const cards = { pulse, recent, due, remind, worth, months, plan, pinned, net };
  const layout = homeLayout();
  put(
    body,
    layout.order.filter((k) => !layout.hidden.includes(k)).map((k) => cards[k]),
    groups,
    loose.length
      ? h("section.card", h("h2", "Other accounts"), h("ul.list", loose.map(accRow)))
      : null,
    h(
      "div.row.money-adds",
      addButton("+ Entry", () => openTxn()),
      // Accounts are added under Data; only a home with none yet is shown the way.
      live.length
        ? null
        : h(
            "button",
            { type: "button", onclick: () => setView("accountlist") },
            "Add your accounts",
          ),
    ),
    h("button.link", { type: "button", onclick: arrangeHome }, "Arrange this screen"),
    data.accounts.some((a) => a.archived)
      ? h(
          "details",
          h("summary", "Closed accounts"),
          h("ul.list", data.accounts.filter((a) => a.archived).map(accRow)),
        )
      : null,
  );
  pack(body);
}

// ---------- arranging Money's home (kept on this device) ----------

const HOME_CARDS = [
  ["pulse", "This period against the plan"],
  ["recent", "Recent entries"],
  ["due", "Due and To finish"],
  ["remind", "Don't forget (returns, owed)"],
  ["worth", "Worth knowing (insights)"],
  ["months", "Spending by month"],
  ["plan", "Plan: budget, bills, goals, round-ups, no-spend days"],
  ["pinned", "Pinned reports"],
  ["net", "Net worth"],
];
const HOME_KEY = "openbaya.money.home";

/** The saved order (new cards join at their usual place) and the hidden cards. */
export function homeLayout(saved = localStorage.getItem(HOME_KEY)) {
  const all = HOME_CARDS.map(([k]) => k);
  let v = {};
  try {
    v = JSON.parse(saved || "{}") || {};
  } catch {
    v = {};
  }
  const order = (Array.isArray(v.order) ? v.order : []).filter((k) => all.includes(k));
  for (const [i, k] of all.entries())
    if (!order.includes(k)) order.splice(Math.min(i, order.length), 0, k);
  const hidden = (Array.isArray(v.hidden) ? v.hidden : []).filter((k) => all.includes(k));
  return { order, hidden };
}

function arrangeHome() {
  const { h } = ui;
  const layout = homeLayout();
  const list = h("ul.list");
  const label = (k) => HOME_CARDS.find(([x]) => x === k)[1];
  const draw = () =>
    list.replaceChildren(
      ...layout.order.map((k, i) =>
        h(
          "li.item.money-arrange",
          h(
            "label.check",
            h("input", {
              type: "checkbox",
              checked: !layout.hidden.includes(k),
              "aria-label": `Show ${label(k)}`,
              onchange: (e) => {
                layout.hidden = e.target.checked
                  ? layout.hidden.filter((x) => x !== k)
                  : [...layout.hidden, k];
              },
            }),
            label(k),
          ),
          h(
            "button",
            {
              type: "button",
              disabled: i === 0,
              "aria-label": `Move ${label(k)} up`,
              onclick: () => {
                [layout.order[i - 1], layout.order[i]] = [layout.order[i], layout.order[i - 1]];
                draw();
              },
            },
            "↑",
          ),
          h(
            "button",
            {
              type: "button",
              disabled: i === layout.order.length - 1,
              "aria-label": `Move ${label(k)} down`,
              onclick: () => {
                [layout.order[i + 1], layout.order[i]] = [layout.order[i], layout.order[i + 1]];
                draw();
              },
            },
            "↓",
          ),
        ),
      ),
    );
  draw();
  ui.openSheet(
    h("h1", "Arrange this screen"),
    h("p.muted", "Untick a card to hide it. Kept on this device."),
    list,
    h(
      "button.link",
      {
        type: "button",
        onclick: () => {
          localStorage.setItem(HOME_KEY, JSON.stringify(layout));
          openGroups();
        },
      },
      "Groups of accounts ›",
    ),
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: () => {
            localStorage.setItem(HOME_KEY, JSON.stringify(layout));
            ui.closeSheet();
            setView("accounts");
          },
        },
        "Save",
      ),
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            localStorage.removeItem(HOME_KEY);
            ui.closeSheet();
            setView("accounts");
          },
        },
        "Back to the usual",
      ),
    ),
  );
}

function typeLabel(t) {
  return (
    {
      current: "Current",
      savings: "Savings",
      cash: "Cash",
      wallet: "Wallet",
      credit_card: "Credit card",
      loan: "Loan",
      mortgage: "Mortgage",
    }[t] || t
  );
}

function openAccount(a) {
  more().then((m) => m.accountView(K(), a));
}

function openAccountForm(a) {
  const { h } = ui;
  const name = h("input", { value: a?.name || "", "aria-label": "Name" });
  const type = h(
    "select",
    { "aria-label": "Type" },
    ["current", "savings", "credit_card", "cash", "wallet", "loan", "mortgage"].map((v) =>
      h("option", { value: v, selected: v === (a?.type || "current") }, typeLabel(v)),
    ),
  );
  const cur = h("input", { value: a?.currency || base(), maxlength: 3, "aria-label": "Currency" });
  const open = h("input", {
    inputmode: "decimal",
    value: a ? (a.opening_minor / 100).toFixed(2) : "",
    placeholder: "0.00",
    "aria-label": "Opening balance",
  });
  const openDate = h("input", {
    type: "date",
    value: a?.opening_date || today(),
    "aria-label": "Opening date",
  });
  const priv = h("input", { type: "checkbox", checked: !!a?.owner_id });
  const inTotals = h("input", { type: "checkbox", checked: a ? !!a.in_totals : true });
  const roundUps = h("input", { type: "checkbox", checked: !!a?.round_ups });
  ui.openSheet(
    h("h1", a ? "Edit account" : "New account"),
    h("label", "Name"),
    name,
    h("label", "Type"),
    type,
    h("label", "Currency"),
    cur,
    h("label", "Opening balance (a minus for money owed)"),
    open,
    h("label", "On"),
    openDate,
    h("label.check", priv, "Private: only I can see it"),
    h("label.check", inTotals, "Count it in net worth"),
    h("label.check", roundUps, "Round-ups (spare change to savings, from Plan → Saving)"),
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const m = open.value.trim() ? toMinor(open.value) : 0;
          if (m === null) return ui.toast("Check the opening balance");
          const body = {
            name: name.value.trim(),
            type: type.value,
            currency: cur.value.trim().toUpperCase(),
            opening_minor: m,
            opening_date: openDate.value,
            private: priv.checked,
            in_totals: inTotals.checked,
            round_ups: roundUps.checked,
          };
          act(
            () =>
              a
                ? edit(`accounts/${a.id}`, { ...a, private: !!a.owner_id }, body)
                : mapi("POST", "accounts", body),
            a ? "Account saved" : "Account added",
          );
        },
      },
      "Save",
    ),
    a
      ? h(
          "div.row",
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                act(
                  () => mapi("PATCH", `accounts/${a.id}`, { archived: !a.archived }),
                  a.archived ? "Reopened" : "Closed",
                ),
            },
            a.archived ? "Reopen account" : "Close account",
          ),
          h(
            "button.danger",
            {
              type: "button",
              onclick: () => act(() => mapi("DELETE", `accounts/${a.id}`), "Account removed"),
            },
            "Remove",
          ),
        )
      : null,
  );
}

function openGroups() {
  const { h } = ui;
  const live = data.accounts.filter((a) => !a.archived);
  ui.openSheet(
    h("h1", "Groups"),
    h("p.muted", "Groups arrange accounts and add them up. An account can be in more than one."),
    data.groups.map((g) => {
      const boxes = live.map((a) => {
        const c = h("input", { type: "checkbox", checked: g.members.includes(a.id), value: a.id });
        return h("label.check", c, a.name);
      });
      return h(
        "details",
        h("summary", g.name),
        boxes,
        h(
          "div.row",
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                act(
                  () =>
                    edit(`groups/${g.id}`, g, {
                      members: boxes
                        .map((b) => b.querySelector("input"))
                        .filter((i) => i.checked)
                        .map((i) => i.value),
                    }),
                  "Group saved",
                ),
            },
            "Save",
          ),
          h(
            "button.danger",
            {
              type: "button",
              onclick: () => act(() => mapi("DELETE", `groups/${g.id}`), "Group removed"),
            },
            "Remove",
          ),
        ),
      );
    }),
    h(
      "button.primary",
      {
        type: "button",
        onclick: (e) => {
          const name = h("input", { placeholder: "Name of the group", "aria-label": "Group name" });
          e.currentTarget.replaceWith(
            h(
              "form.row",
              {
                onsubmit: (ev) => {
                  ev.preventDefault();
                  if (name.value.trim())
                    act(() => mapi("POST", "groups", { name: name.value.trim() }), "Group added");
                },
              },
              name,
              h("button.primary", { type: "submit" }, "Add"),
            ),
          );
          name.focus();
        },
      },
      "+ New group",
    ),
  );
}

// Entries

/** "21 Dec", with the year when it isn't this one. */
function shortDate(d) {
  if (!d) return "";
  return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(d.slice(0, 4) === today().slice(0, 4) ? {} : { year: "2-digit" }),
    timeZone: "UTC",
  });
}

/** One entry. `dated` is false under a heading that already says the day. */
function txnRow(t, accountId, dated = true) {
  const { h } = ui;
  const acc = byId(data.accounts, t.account_id);
  const cur = acc?.currency || base();
  const cat = byId(data.categories, t.category_id);
  const payee = byId(data.payees, t.payee_id);
  let sign = t.type === "income" ? 1 : t.type === "adjustment" ? Math.sign(t.amount_minor) : -1;
  if (t.type === "transfer" && accountId && t.transfer_account_id === accountId) sign = 1;
  const amount = Math.abs(t.amount_minor) * sign;
  const title =
    t.type === "transfer"
      ? `Transfer ${sign > 0 ? "from " + (byId(data.accounts, t.account_id)?.name || "") : "to " + (byId(data.accounts, t.transfer_account_id)?.name || "")}`
      : payee?.name ||
        cat?.name ||
        (t.type === "adjustment"
          ? "Adjustment"
          : t.splits.length
            ? "Split"
            : t.type === "income"
              ? "Income"
              : "Expense");
  const tags = (t.tags || []).map((id) => byId(data.tags, id)?.name).filter(Boolean);
  const row = h(
    "li.item.money-entry",
    ui.tappable(() => {
      document
        .querySelectorAll(".money-entries li.item.on")
        .forEach((x) => x.classList.remove("on"));
      row.classList.add("on");
      openTxn(t);
    }),
    h(
      "div.main",
      // Table cells, shown only on a laptop (see the M15 styles)
      h("span.money-col", shortDate(t.date)),
      h("div.title", title),
      h(
        "span.money-col",
        cat && (payee || t.type === "transfer")
          ? cat.name
          : t.splits.length
            ? "Split"
            : cat
              ? ""
              : "—",
      ),
      h("span.money-col", acc && !accountId ? acc.name : ""),
      h(
        "span.money-col.muted",
        [
          t.note,
          tags.length ? tags.map((x) => `#${x}`).join(" ") : "",
          t.to_finish ? "to finish" : "",
          t.status === "pending" ? "pending" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
      h(
        "div.meta",
        [
          dated ? shortDate(t.date) : "",
          acc && !accountId ? acc.name : "",
          cat && payee ? cat.name : "",
          t.note,
          t.to_finish ? "to finish" : "",
          t.status === "pending" ? "pending" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    ),
    h("div", { class: amount < 0 ? "money-amt neg" : "money-amt" }, fmt(amount, cur)),
  );
  row.dataset.sort = JSON.stringify([
    t.date,
    title.toLowerCase(),
    (cat?.name || "").toLowerCase(),
    (acc?.name || "").toLowerCase(),
    amount,
  ]);
  return row;
}

function catOptions(kind, selected) {
  const { h } = ui;
  const tops = data.categories.filter(
    (c) => c.kind === kind && !c.parent_id && (!c.hidden || c.id === selected),
  );
  return [
    h("option", { value: "" }, "— none —"),
    tops.map((c) =>
      h(
        "optgroup",
        { label: `${c.icon || ""} ${c.name}`.trim() },
        h("option", { value: c.id, selected: c.id === selected }, c.name),
        data.categories
          .filter((s) => s.parent_id === c.id && (!s.hidden || s.id === selected))
          .map((s) =>
            h("option", { value: s.id, selected: s.id === selected }, `${c.name} › ${s.name}`),
          ),
      ),
    ),
  ];
}

function accountOptions(selected) {
  const { h } = ui;
  return data.accounts
    .filter((a) => !a.archived || a.id === selected)
    .map((a) =>
      h("option", { value: a.id, selected: a.id === selected }, `${a.name} (${a.currency})`),
    );
}

// Categories and tags

function categories(body) {
  const { h } = ui;
  const block = (kind, title) =>
    h(
      "section.card",
      h("h2", title),
      h(
        "ul.list",
        data.categories
          .filter((c) => c.kind === kind && !c.parent_id)
          .map((c) => [
            catRow(c),
            data.categories.filter((s) => s.parent_id === c.id).map((s) => catRow(s, true)),
          ]),
      ),
      h("button.link", { type: "button", onclick: () => openCategory(null, kind) }, "+ Category"),
    );
  put(
    body,
    block("expense", "Spending"),
    block("income", "Income"),
    h(
      "section.card",
      h("h2", "Tags"),
      h("p.muted", "Tags cut across categories, e.g. everything for one holiday."),
      h(
        "div.chips",
        data.tags.map((t) =>
          h(
            "button.chip",
            { type: "button", class: t.hidden ? "chip off" : "chip", onclick: () => openTag(t) },
            t.name,
          ),
        ),
      ),
      h("button.link", { type: "button", onclick: () => openTag() }, "+ Tag"),
    ),
  );
}

function catRow(c, sub) {
  const { h } = ui;
  return h(
    "li.item",
    {
      ...ui.tappable(() => openCategory(c), c.name),
      class: `item${sub ? " money-sub" : ""}${c.hidden ? " money-hidden" : ""}`,
    },
    h(
      "div.main",
      h("div.title", `${c.icon ? c.icon + " " : ""}${c.name}`),
      c.hidden ? h("div.meta", "Hidden") : null,
    ),
  );
}

function openCategory(c, kind) {
  const { h } = ui;
  const k = c?.kind || kind;
  const name = h("input", { value: c?.name || "", "aria-label": "Name" });
  const icon = h("input", {
    value: c?.icon || "",
    maxlength: 8,
    placeholder: "An emoji",
    "aria-label": "Icon",
  });
  const parent = h(
    "select",
    { "aria-label": "Inside" },
    h("option", { value: "" }, "— top level —"),
    data.categories
      .filter((p) => p.kind === k && !p.parent_id && p.id !== c?.id)
      .map((p) => h("option", { value: p.id, selected: p.id === c?.parent_id }, p.name)),
  );
  ui.openSheet(
    h("h1", c ? "Edit category" : "New category"),
    h("label", "Name"),
    name,
    h("label", "Icon"),
    icon,
    h("label", "Inside"),
    parent,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const b = {
            name: name.value.trim(),
            icon: icon.value.trim() || null,
            parent_id: parent.value || null,
          };
          act(
            () =>
              c ? edit(`categories/${c.id}`, c, b) : mapi("POST", "categories", { ...b, kind: k }),
            "Category saved",
          );
        },
      },
      "Save",
    ),
    c
      ? h(
          "div.row",
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                act(
                  () => mapi("PATCH", `categories/${c.id}`, { hidden: !c.hidden }),
                  c.hidden ? "Shown" : "Hidden",
                ),
            },
            c.hidden ? "Show it" : "Hide it",
          ),
          h(
            "button.danger",
            {
              type: "button",
              onclick: () => act(() => mapi("DELETE", `categories/${c.id}`), "Category removed"),
            },
            "Remove",
          ),
          h(
            "button",
            { type: "button", onclick: () => more().then((m) => m.mergeCategorySheet(K(), c)) },
            "Merge into another",
          ),
        )
      : null,
  );
}

function openTag(t) {
  const { h } = ui;
  const name = h("input", { value: t?.name || "", "aria-label": "Name" });
  ui.openSheet(
    h("h1", t ? "Edit tag" : "New tag"),
    h("label", "Name"),
    name,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () =>
          act(
            () =>
              t
                ? edit(`tags/${t.id}`, t, { name: name.value.trim() })
                : mapi("POST", "tags", { name: name.value.trim() }),
            "Tag saved",
          ),
      },
      "Save",
    ),
    t
      ? h(
          "div.row",
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                act(
                  () => mapi("PATCH", `tags/${t.id}`, { hidden: !t.hidden }),
                  t.hidden ? "Shown" : "Hidden",
                ),
            },
            t.hidden ? "Show it" : "Hide it",
          ),
          h(
            "button.danger",
            {
              type: "button",
              onclick: () => act(() => mapi("DELETE", `tags/${t.id}`), "Tag removed"),
            },
            "Remove",
          ),
        )
      : null,
  );
}

// Payees

function payees(body) {
  const { h } = ui;
  const list = h("ul.list");
  const search = h("input", {
    type: "search",
    value: (keep.payees ??= ""),
    placeholder: "Search payees",
    "aria-label": "Search payees",
    oninput: (e) => {
      keep.payees = e.target.value;
      drawList();
    },
  });
  const row = (p) =>
    h(
      "li.item",
      {
        ...ui.tappable(() => openPayee(p), p.name),
        class: p.hidden ? "item money-hidden" : "item",
      },
      h(
        "div.main",
        h("div.title", p.name),
        h(
          "div.meta",
          [
            byId(data.categories, p.default_category_id)?.name,
            p.aliases.length
              ? `${p.aliases.length} other name${p.aliases.length === 1 ? "" : "s"}`
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
    );
  const drawList = () => {
    const q = keep.payees.trim().toLowerCase();
    const hits = data.payees.filter((p) =>
      [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(q)),
    );
    fill(
      list,
      ...hits.map(row),
      hits.length
        ? null
        : h("li.empty", q ? "Nothing matches." : "Payees appear as you add entries."),
    );
  };
  put(
    body,
    h(
      "section.card",
      h("h2", "Payees and payers"),
      h(
        "p.muted",
        "Who you pay and who pays you. Other names on statements can point to the same one.",
      ),
      data.payees.length > 8 ? search : null,
      list,
      h("button.link", { type: "button", onclick: () => openPayee() }, "+ Payee"),
    ),
  );
  drawList();
}

async function openPayee(p) {
  const { h } = ui;
  const { categoryLookup } = await more();
  const name = h("input", { value: p?.name || "", "aria-label": "Name" });
  const aliases = h("textarea", {
    rows: 3,
    "aria-label": "Other names",
    placeholder: "One per line, as it shows on statements",
  });
  aliases.value = (p?.aliases || []).join("\n");
  let usual = p?.default_category_id || null;
  const cat = categoryLookup(K(), {
    kind: () => ["expense", "income"],
    get: () => usual,
    set: (id) => (usual = id),
    quick: 0,
  });
  cat.draw();
  const acc = h(
    "select",
    { "aria-label": "Usual account" },
    h("option", { value: "" }, "— none —"),
    accountOptions(p?.default_account_id),
  );
  if (!p?.default_account_id) acc.value = "";
  ui.openSheet(
    h("h1", p ? "Edit payee" : "New payee"),
    h("label", "Name"),
    name,
    h("label", "Other names"),
    aliases,
    h("label", "Usual category"),
    cat.el,
    h("label", "Usual account"),
    acc,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const b = {
            name: name.value.trim(),
            aliases: aliases.value
              .split("\n")
              .map((x) => x.trim())
              .filter(Boolean),
            default_category_id: usual,
            default_account_id: acc.value || null,
          };
          act(() => (p ? edit(`payees/${p.id}`, p, b) : mapi("POST", "payees", b)), "Payee saved");
        },
      },
      "Save",
    ),
    p
      ? h(
          "div.row",
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                act(
                  () => mapi("PATCH", `payees/${p.id}`, { hidden: !p.hidden }),
                  p.hidden ? "Shown" : "Hidden",
                ),
            },
            p.hidden ? "Show it" : "Hide it",
          ),
          h(
            "button.danger",
            {
              type: "button",
              onclick: () => act(() => mapi("DELETE", `payees/${p.id}`), "Payee removed"),
            },
            "Remove",
          ),
          h(
            "button",
            { type: "button", onclick: () => more().then((m) => m.mergePayeeSheet(K(), p)) },
            "Merge into another",
          ),
        )
      : null,
  );
}

// History with undo

async function history(body, older = null) {
  const { h } = ui;
  const show = (before) => {
    body.replaceChildren();
    window.scrollTo(0, 0);
    history(body, before).catch((e) => fill(body, h("p.error", e.message)));
  };
  const r = await mapi("GET", `history?limit=100${older ? `&before=${older}` : ""}`);
  const NAMES = {
    account: "Account",
    group: "Group",
    category: "Category",
    tag: "Tag",
    payee: "Payee",
    txn: "Entry",
    settings: "Settings",
    rule: "Payee rule",
    recurring: "Repeat",
    goal: "Goal",
    budget: "Budget",
    report: "Report",
    iou: "Owed",
    bulk: "Several entries",
    import: "Import",
    rate: "Exchange rate",
    waiting: "Waiting receipt",
    deleted: "Deleted items",
    reset: "Money",
  };
  const DID = { cleared: "removed for good", redone: "put back" };
  /** One line for each action, however many records it touched. */
  const steps = [];
  for (const x of r.history) {
    const last = steps.at(-1);
    if (last?.[0].batch_id === x.batch_id) last.push(x);
    else steps.push([x]);
  }
  const line = (batch) => {
    const x = batch[0];
    const rest = batch.length - 1;
    const fields = [...new Set(batch.flatMap((y) => y.fields))].map(fieldName).filter(Boolean);
    return h(
      "li.item",
      h(
        "div.main",
        h(
          "div.title",
          `${NAMES[x.entity] || x.entity} ${DID[x.action] || x.action}${x.summary ? `: ${x.summary}` : ""}${rest ? ` and ${rest} more` : ""}`,
        ),
        h(
          "div.meta",
          [
            x.person_name,
            x.device_name,
            new Date(x.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
            fields.length ? `changed ${fields.join(", ").toLowerCase()}` : null,
            x.undone_by ? "undone" : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
      x.can_undo && !x.undone_by && x.action !== "undone"
        ? h(
            "button",
            {
              type: "button",
              onclick: () => act(() => mapi("POST", `history/${x.batch_id}/undo`), "Undone"),
            },
            "Undo",
          )
        : null,
    );
  };
  put(
    body,
    h(
      "section.card",
      h("h2", "Every change"),
      h(
        "p.muted",
        "Who changed what, from which phone. Undo puts it back, unless someone changed it since.",
      ),
      h(
        "ul.list",
        steps.length
          ? steps.map(line)
          : h("li.empty", older ? "Nothing older." : "No changes yet."),
      ),
      r.next || older
        ? h(
            "div.row",
            older
              ? h("button.link", { type: "button", onclick: () => show(null) }, "‹ Latest")
              : null,
            r.next
              ? h("button.link", { type: "button", onclick: () => show(r.next) }, "Older changes ›")
              : null,
          )
        : null,
    ),
  );
}

/** Removing deleted items for good: a copy is downloaded first, then exactly those are removed. */
function housekeeping() {
  const { h } = ui;
  const box = h("div");
  const start = () =>
    fill(
      box,
      h(
        "button",
        {
          type: "button",
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              const all = [];
              for (let after = 0; after !== null;) {
                const r = await mapi("GET", `deleted?after=${after}`);
                all.push(...r.deleted);
                after = r.next;
              }
              if (!all.length) {
                ui.toast("There are no deleted items.");
                return start();
              }
              save(all);
              ready(all);
            } catch (err) {
              start();
              if (err instanceof Locked) showLock(err.message);
              else ui.toast(err.message);
            }
          },
        },
        "Download deleted items",
      ),
    );
  const save = (all) => {
    const a = h("a", {
      href: URL.createObjectURL(
        new Blob([JSON.stringify({ made: new Date().toISOString(), deleted: all }, null, 2)], {
          type: "application/json",
        }),
      ),
      download: `openbaya-deleted-${today()}.json`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const ready = (all) => {
    const n = new Set(all.map((x) => x.entity_id)).size;
    const what = `${n} deleted item${n === 1 ? "" : "s"}`;
    fill(
      box,
      h("p", `A copy of ${what} was downloaded. Check you have the file before going on.`),
      h(
        "div.row",
        h(
          "button.danger",
          {
            type: "button",
            onclick: () =>
              confirm(`Remove ${what} for good? They can't be put back after this.`) &&
              act(async () => {
                for (let i = 0; i < all.length; i += 500)
                  await mapi("POST", "deleted/remove", {
                    ids: all.slice(i, i + 500).map((x) => x.id),
                  });
                return null;
              }, `${what} removed`),
          },
          `Remove ${what} for good`,
        ),
        h("button.link", { type: "button", onclick: start }, "Keep them"),
      ),
    );
  };
  start();
  return h(
    "section.card",
    h("h2", "Housekeeping"),
    h(
      "p.muted",
      "Deleted items stay in the history so they can be put back. To remove them for good, download a copy first.",
    ),
    box,
    h(
      "button.link",
      {
        type: "button",
        onclick: () => act(() => mapi("POST", "rebuild"), "Balances worked out again"),
      },
      "Work out every balance again",
    ),
  );
}

// Settings

function openPin() {
  const { h } = ui;
  const field = (label) =>
    h("input", {
      type: "password",
      inputmode: "numeric",
      autocomplete: "new-password",
      maxlength: 12,
      "aria-label": label,
    });
  const pin = field("New PIN");
  const again = field("The PIN again");
  ui.openSheet(
    h("h1", "Money PIN"),
    h("label", "New PIN: 6 to 12 digits"),
    pin,
    h("label", "The PIN again"),
    again,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          if (pin.value !== again.value) return ui.toast("The two PINs don't match");
          act(async () => {
            const r = await mapi("PUT", "lock/pin", { pin: pin.value });
            if (r?.session) sessionStorage.setItem(SESSION_KEY, r.session);
            return null;
          }, "PIN changed");
        },
      },
      "Save PIN",
    ),
  );
}

async function settings(body) {
  prefetchPasskey("register"); // so "Add a passkey" works from the tap on iPhones
  const { h } = ui;
  // Two columns that each stack on their own, so a short card leaves no gap under it
  const left = h("div.money-side");
  const right = h("div.money-side");
  put(body, h("div.money-sides", left, right));
  put(
    left,
    h(
      "section.card.mx-setup",
      h("h2", "Setup and imports"),
      h(
        "button.mx-row",
        { type: "button", onclick: () => setView("data") },
        icon("upload"),
        h(
          "span",
          h("strong", "Data"),
          h("small", "Accounts, categories, payees, currencies, imports and reset are there now"),
        ),
        h("span.mx-chev", { "aria-hidden": "true" }, "›"),
      ),
    ),
  );
  const s = data.settings;
  const toggle = (key, label, hint) => {
    const c = h("input", {
      type: "checkbox",
      checked: !!s[key],
      onchange: (e) => act(() => mapi("PATCH", "settings", { [key]: e.target.checked }), "Saved"),
    });
    return [h("label.check", c, label), hint ? h("p.muted", hint) : null];
  };
  const mins = h(
    "select",
    {
      "aria-label": "Lock after",
      onchange: (e) =>
        act(() => mapi("PATCH", "settings", { lock_minutes: Number(e.target.value) }), "Saved"),
    },
    [1, 2, 5, 10, 15, 30].map((m) =>
      h("option", { value: m, selected: m === s.lock_minutes }, `${m} minute${m > 1 ? "s" : ""}`),
    ),
  );
  const nth = (n) => `${n}${n > 3 && n < 21 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
  const pay = h(
    "select",
    {
      "aria-label": "Pay day",
      onchange: (e) =>
        act(
          () =>
            mapi("PATCH", "settings", { pay_day: e.target.value ? Number(e.target.value) : null }),
          "Pay day changed",
        ),
    },
    h("option", { value: "", selected: !(s.pay_day > 1) }, "None: plan from the 1st"),
    Array.from({ length: 30 }, (_, i) => i + 2).map((n) =>
      h("option", { value: n, selected: n === s.pay_day }, `The ${nth(n)}`),
    ),
  );
  const keys = h("ul.list");
  const reminders = h("div");
  more()
    .then((m) => m.remindersCard(K(), reminders))
    .catch(() => null);
  put(
    left,
    h(
      "section.card",
      h("h2", "Pay day"),
      h("label", "Each month's plan starts on", pay),
      h(
        "p.muted",
        "In a month without that day it's the last day. Plans you've made move along. To change the dates of one period only, use Change dates in Plan.",
      ),
    ),
    h(
      "section.card",
      h("h2", "Lock"),
      h("label", "Lock Money after this long without use"),
      mins,
      h("h3", "My passkeys"),
      keys,
      window.PublicKeyCredential
        ? h("div", passkeyButton("button.link", "+ Add a passkey on this phone", registerPasskey))
        : null,
      h(
        "button.link",
        {
          type: "button",
          onclick: openPin,
        },
        "Set or change my PIN",
      ),
    ),
    h(
      "section.card",
      h("h2", "Hidden numbers"),
      h(
        "label.check",
        h("input", {
          type: "checkbox",
          checked: showsAll(),
          onchange: (e) => {
            setShowsAll(e.target.checked);
            ui.toast("Saved");
          },
        }),
        "One touch shows every number on the screen",
      ),
      h(
        "p.muted",
        "Touch any number again to hide them all. When this is off, a touch shows only the number you touch. For this phone only.",
      ),
    ),
    h(
      "section.card",
      h("h2", "Other screens"),
      toggle(
        "tv_spent",
        "Show “spent this month” on the home TVs",
        "One line in the morning view. Never on guest TVs, never balances.",
      ),
      toggle("alexa_money", "Alexa can say what we've spent this month"),
      toggle(
        "alexa_balances",
        "Alexa can read out shared account balances",
        "Anyone in the room can hear it. Private accounts are never read.",
      ),
    ),
  );
  put(right, reminders, housekeeping());
  try {
    const r = await mapi("GET", "lock/passkeys");
    fill(
      keys,
      ...(r.passkeys.length
        ? r.passkeys.map((k) =>
            h(
              "li.item",
              h(
                "div.main",
                h("div.title", k.device_name || "Passkey"),
                h("div.meta", `Added ${new Date(k.created_at).toLocaleDateString()}`),
              ),
              h(
                "button.danger",
                {
                  type: "button",
                  onclick: () =>
                    act(
                      () => mapi("DELETE", `lock/passkeys/${encodeURIComponent(k.id)}`),
                      "Passkey removed",
                    ),
                },
                "Remove",
              ),
            ),
          )
        : [h("li.empty", "None yet.")]),
    );
  } catch (e) {
    fill(keys, h("li.error", e.message));
  }
}

/** replaceChildren that skips null, undefined and false (otherwise they show as "null"). */
function fill(el, ...nodes) {
  el.replaceChildren(
    ...nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false),
  );
}
