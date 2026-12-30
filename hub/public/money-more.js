// Money (M12): everyday entry and accounts. Loaded by money.js when first needed.
// Quick add (keypad, suggestions, speaking, scanning a receipt), the full entry form, transfer
// shortcuts, to finish later, the entries list with search and bulk edit, the money calendar,
// account detail and reconciling, merges, payee rules, and exchange rates.
// K is money.js's toolbox: ui (h, toast, openSheet…), mapi, data(), act, reload, fmt…

const LAST_ACCOUNT = "openbaya.money.lastAccount";

// ---------- small helpers ----------

/** "12+3.50×2" → minor units (sums done left to right, × and ÷ first); null if unfinished. */
const IMPORT_JS = "/money-import.js";
const WEEKLY_JS = "/money-weekly.js";
const DATA_JS = "/money-data.js";
const PLAN_JS = "/money-plan.js";
const REPORTS_JS = "/money-reports.js";
const FAMILY_JS = "/money-family.js";
/** Owed and owing, split a bill, work claims (M16), loaded when first used. */
export async function owedView(K, body) {
  const m = await import(/* @vite-ignore */ FAMILY_JS);
  return m.owedView(K, body);
}
export async function returnsView(K, body) {
  return (await family()).returnsView(K, body);
}
export async function remindersCard(K, box) {
  return (await family()).remindersCard(K, box);
}
export async function reminderCard(K, box) {
  return (await family()).reminderCard(K, box);
}
async function family() {
  return import(/* @vite-ignore */ FAMILY_JS);
}
/** Reports live in their own file (loaded when opened). */
export async function reportsView(K, body) {
  const m = await import(/* @vite-ignore */ REPORTS_JS);
  return m.reportsView(K, body);
}
export async function insightsCard(K, box) {
  const m = await import(/* @vite-ignore */ REPORTS_JS);
  return m.insightsCard(K, box);
}
export async function pinnedReports(K, box) {
  const m = await import(/* @vite-ignore */ REPORTS_JS);
  return m.pinnedCard(K, box);
}
/** The Plan screens live in their own file (loaded when opened). */
export async function planView(K, body) {
  const m = await import(/* @vite-ignore */ PLAN_JS);
  return m.planView(K, body);
}
/** The pulse at the top of Money's home: spent this period, what's left, and last period's pace. */
export async function pulseCard(K, box) {
  const { h } = K.ui;
  const p = await K.mapi("GET", "pulse");
  const f = (m) => K.fmt(m, p.currency);
  const pace =
    p.pace_pct === null
      ? null
      : p.pace_pct === 0
        ? "the same as this point last period"
        : `${Math.abs(p.pace_pct)}% ${p.pace_pct > 0 ? "more" : "less"} than this point last period (${f(p.last_minor)})`;
  const used = p.plan ? Math.max(0, Math.min(100, p.plan.used_pct)) : 0;
  K.put(
    box,
    h(
      "section.card.money-pulse",
      h(
        "div.money-pulse-row",
        h("div", h("div.muted", "Spent this period"), h("div.money-big", f(p.spent_minor))),
        p.plan
          ? h(
              "div",
              h("div.muted", p.plan.left_minor < 0 ? "Over the plan" : "Left"),
              h(
                p.plan.left_minor < 0 ? "div.money-big.neg" : "div.money-big",
                f(Math.abs(p.plan.left_minor)),
              ),
            )
          : null,
      ),
      p.plan
        ? h(
            "div.money-bar",
            { role: "img", "aria-label": `${p.plan.used_pct}% of the plan used` },
            h("span", { style: `width:${used}%`, class: p.plan.used_pct > 100 ? "over" : "" }),
          )
        : null,
      h(
        "p.muted",
        [
          p.plan
            ? `${p.plan.used_pct}% of ${f(p.plan.planned_minor)} planned`
            : "No plan this period",
          p.plan?.safe_per_day ? `${f(p.plan.safe_per_day)} a day` : null,
          pace,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    ),
  );
}
export async function planHomeCard(K, box) {
  const m = await import(/* @vite-ignore */ PLAN_JS);
  return m.homeCard(K, box);
}
/** The weekly statement and the receipts waiting for it (loaded when opened). */
export async function weeklyView(K, body) {
  const m = await import(/* @vite-ignore */ WEEKLY_JS);
  return m.weeklyView(K, body);
}
/** Data: imports, the setup and Reset, with the screens under it (loaded when opened). */
const fromData = (name) => async (K, body) =>
  (await import(/* @vite-ignore */ DATA_JS))[name](K, body);
export const dataView = fromData("dataView");
export const setupFileView = fromData("setupFileView");
export const accountList = fromData("accountList");
export async function rulesView(K, body) {
  body.append(await rulesCard(K));
}
/** The Import screen lives in its own file (loaded when opened). */
export async function importView(K, body) {
  const m = await import(/* @vite-ignore */ IMPORT_JS);
  return m.importView(K, body);
}

export function calc(expr) {
  const t = String(expr)
    .replace(/\s/g, "")
    .replace(/[*x]/g, "×")
    .replace(/\//g, "÷")
    .replace(/-/g, "−");
  if (!t) return 0;
  const parts = t.split(/([+−×÷])/);
  if (
    parts.length % 2 === 0 ||
    parts.some((x, i) => i % 2 === 0 && !/^\d+(\.\d*)?$|^\.\d+$/.test(x))
  )
    return null;
  const terms = [];
  let cur = Number(parts[0]);
  for (let i = 1; i < parts.length; i += 2) {
    const op = parts[i];
    const n = Number(parts[i + 1]);
    if (op === "×") cur *= n;
    else if (op === "÷") {
      if (!n) return null;
      cur /= n;
    } else {
      terms.push(cur);
      cur = op === "−" ? -n : n;
    }
  }
  terms.push(cur);
  return Math.round(terms.reduce((a, b) => a + b, 0) * 100);
}

function chipRow(K, items, selected, onPick, { allowNone = false } = {}) {
  const { h } = K.ui;
  const row = h("div.money-chips");
  const drawRow = (sel) => {
    fill(
      row,
      ...items.map(([value, label]) =>
        h(
          "button.chip",
          {
            type: "button",
            "aria-pressed": String(value === sel),
            onclick: () => {
              const next = allowNone && value === sel ? null : value;
              drawRow(next);
              onPick(next);
            },
          },
          label,
        ),
      ),
    );
  };
  drawRow(selected);
  row.set = drawRow;
  return row;
}

function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function addYears(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
}
const dayLabel = (d) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

function payeeByText(K, text) {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  return (
    K.data().payees.find((p) => p.name.toLowerCase() === t) ||
    K.data().payees.find((p) => (p.aliases || []).some((a) => a.toLowerCase() === t)) ||
    null
  );
}

/** Categories of a kind, most used first (sub-categories shown as Parent › Child). */
function rankedCategories(K, kind) {
  const d = K.data();
  const use = d.category_use || {};
  const name = (c) => {
    const p = c.parent_id && d.categories.find((x) => x.id === c.parent_id);
    return p ? `${p.name} › ${c.name}` : c.name;
  };
  return d.categories
    .filter((c) => c.kind === kind && !c.hidden)
    .map((c) => ({
      ...c,
      label: name(c),
      icon: c.icon || d.categories.find((x) => x.id === c.parent_id)?.icon || "",
    }))
    .sort((a, b) => (use[b.id] || 0) - (use[a.id] || 0) || a.label.localeCompare(b.label));
}

/** Makes a category from what was typed; "Food › Bakery" (or >) makes a sub-category. */
async function newCategoryOnTheSpot(K, kind, text) {
  const [a, b] = text.split(/\s*(?:›|>)\s*/);
  const d = K.data();
  let parent = null;
  if (b) {
    parent = d.categories.find(
      (c) => c.kind === kind && !c.parent_id && c.name.toLowerCase() === a.toLowerCase(),
    );
    if (!parent) parent = await K.mapi("POST", "categories", { kind, name: a.trim() });
  }
  const c = await K.mapi("POST", "categories", {
    kind,
    name: (b || a).trim(),
    parent_id: parent?.id ?? null,
  });
  await K.refreshData();
  return c.id;
}

// ---------- quick add ----------

/** The keypad: digits and + − × ÷, the system keyboard never pops up. */
function keypad(K, onKey) {
  const { h } = K.ui;
  const keys = ["7", "8", "9", "÷", "4", "5", "6", "×", "1", "2", "3", "−", ".", "0", "⌫", "+"];
  return h(
    "div.money-keypad",
    keys.map((k) =>
      h(
        "button",
        {
          type: "button",
          class: /[÷×−+⌫]/.test(k) ? "op" : "",
          onclick: () => onKey(k),
          "aria-label": k === "⌫" ? "Delete" : k,
        },
        k,
      ),
    ),
  );
}

export function openEntry(K, t, preset = {}) {
  if (t) return fullForm(K, t);
  return quickAdd(K, preset);
}

export function quickAdd(K, preset = {}) {
  const { h } = K.ui;
  const d = K.data();
  const live = d.accounts.filter((a) => !a.archived);
  if (!live.length) return K.ui.toast("Add an account first");
  const lastAcc = sessionStorage.getItem(LAST_ACCOUNT);
  const v = {
    type: preset.type || "expense",
    expr: preset.amount_minor ? (preset.amount_minor / 100).toFixed(2) : "",
    fresh: !!preset.amount_minor,
    payee: preset.payee_id ? K.byId(d.payees, preset.payee_id)?.name || "" : "",
    category_id: preset.category_id || null,
    account_id: preset.account_id || (live.some((a) => a.id === lastAcc) ? lastAcc : live[0].id),
    to_account: preset.transfer_account_id || null,
    date: preset.date || sessionStorage.getItem("openbaya.money.lastDate") || K.today(),
    note: preset.note || "",
    tags: preset.tags || [],
    repeat: null,
    shared: null,
    to_finish: false,
    items: [], // usual items picked from the shop's list (M16)
    interest: "",
    fee: "",
    received: "",
    description: preset.description || "",
  };
  const amountView = h("div.money-qa-amount", { "aria-live": "polite" });
  const calcLine = h("div.money-qa-calc");
  const drawAmount = () => {
    const m = K.calc(v.expr);
    amountView.textContent =
      v.expr === "" ? K.fmt(0, accCurrency()) : m === null ? v.expr : K.fmt(m, accCurrency());
    amountView.classList.toggle("fresh", v.fresh);
    calcLine.textContent = /[+−×÷]/.test(v.expr) ? v.expr : "";
  };
  const accCurrency = () => K.byId(d.accounts, v.account_id)?.currency || K.base();
  const onKey = (k) => {
    K.touched();
    if (v.fresh && /[\d.]/.test(k)) v.expr = "";
    v.fresh = false;
    if (k === "⌫") v.expr = v.expr.slice(0, -1);
    else if (/[+−×÷]/.test(k)) v.expr = v.expr.replace(/[+−×÷]$/, "") + (v.expr ? k : "");
    else if (k === ".") {
      const last = v.expr.split(/[+−×÷]/).pop();
      if (!last.includes(".")) v.expr += last === "" ? "0." : ".";
    } else {
      const last = v.expr.split(/[+−×÷]/).pop();
      if (!/\.\d\d$/.test(last)) v.expr += k;
    }
    drawAmount();
  };

  // Suggestions: tap one, then Save.
  const sugg = h("div.money-sugg", { "aria-label": "Suggestions" });
  const loadSugg = async (q = "") => {
    const m = K.calc(v.expr);
    const r = await K.mapi(
      "GET",
      `suggest?type=${v.type}&hour=${new Date().getHours()}&today=${K.today()}${m ? `&amount_minor=${m}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`,
    ).catch(() => ({ suggestions: [] }));
    fill(
      sugg,
      ...r.suggestions.slice(0, 6).map((s) => {
        const p = K.byId(d.payees, s.payee_id);
        const c = K.byId(d.categories, s.category_id);
        const a = K.byId(d.accounts, s.account_id);
        return h(
          "button.money-sugg-chip",
          {
            type: "button",
            onclick: () => {
              v.payee = p?.name || "";
              payeeIn.value = v.payee;
              if (p) loadUsual(p.id);
              v.category_id = s.category_id;
              v.account_id = s.account_id;
              v.tags = s.last_tags || [];
              // Last time's amount only fills in when none was typed.
              if (s.last_amount && (v.expr === "" || v.fresh)) {
                v.expr = (s.last_amount / 100).toFixed(2);
                v.fresh = true; // the next digit replaces it
              }
              drawAll();
            },
          },
          h("strong", p?.name || c?.name || "Entry"),
          h(
            "span",
            [
              c && p ? c.name : null,
              a?.name,
              s.last_amount ? K.fmt(s.last_amount, a?.currency || K.base()) : null,
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        );
      }),
    );
  };

  // Who was paid, with type-ahead, and that payee's past entries on one line.
  const payeeIn = h("input", {
    list: "money-qa-payees",
    value: v.payee,
    placeholder: "Who was paid",
    "aria-label": "Payee",
    autocomplete: "off",
  });
  const payeeList = h(
    "datalist",
    { id: "money-qa-payees" },
    d.payees
      .filter((p) => !p.hidden)
      .flatMap((p) => [
        h("option", { value: p.name }),
        ...(p.aliases || []).map((a) => h("option", { value: a })),
      ]),
  );
  const pastLine = h("div.money-past");
  // The shop's usual items (after two receipts with items): ticked ones go on the entry.
  const usualLine = h("div");
  const itemsLine = h("p.muted");
  const loadUsual = async (payeeId) => {
    v.items = [];
    itemsLine.textContent = "";
    if (v.type !== "expense") return usualLine.replaceChildren();
    (await family()).usualBox(K, usualLine, payeeId, (items) => {
      v.items = items;
      const total = items.reduce((a, it) => a + it.price_minor, 0);
      v.expr = (total / 100).toFixed(2);
      v.fresh = true;
      itemsLine.textContent = `${items.length} item${items.length === 1 ? "" : "s"}: ${items.map((it) => it.name).join(", ")}`;
      drawAll();
    });
  };
  let typeTimer = 0;
  payeeIn.addEventListener("input", () => {
    v.payee = payeeIn.value;
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => loadSugg(payeeIn.value.trim()), 200);
  });
  payeeIn.addEventListener("change", async () => {
    const p = payeeByText(K, payeeIn.value);
    pastLine.replaceChildren();
    if (!p) return;
    v.payee = p.name;
    payeeIn.value = p.name;
    loadUsual(p.id);
    if (p.default_category_id && !v.category_id) v.category_id = p.default_category_id;
    if (p.default_account_id) v.account_id = p.default_account_id;
    drawAll();
    const r = await K.mapi("GET", `payees/${p.id}/recent`).catch(() => ({ txns: [] }));
    fill(
      pastLine,
      ...r.txns.map((t) =>
        h(
          "button.chip",
          {
            type: "button",
            onclick: () => {
              v.expr = (t.amount_minor / 100).toFixed(2);
              v.fresh = true;
              v.category_id = t.category_id;
              v.account_id = t.account_id;
              drawAll();
            },
          },
          `${K.fmt(t.amount_minor, K.byId(d.accounts, t.account_id)?.currency || K.base())} · ${dayLabel(t.date)}`,
        ),
      ),
    );
  });

  // Category: type to find it; the most used are one tap away.
  const catGrid = h("div.money-lookupbox");
  const catLook = categoryLookup(K, {
    kind: () => (v.type === "income" ? "income" : "expense"),
    get: () => v.category_id,
    set: (id) => (v.category_id = id),
    quick: 6,
  });
  catGrid.append(catLook.el);
  const drawCats = () => catLook.draw();

  // Account and date chips.
  const accChips = accountPicker(K, "Account", live, v.account_id, (id) => {
    v.account_id = id;
    sessionStorage.setItem(LAST_ACCOUNT, id);
    drawAmount();
    drawTransfer();
  });
  const dateIn = h("input", {
    type: "date",
    value: v.date,
    "aria-label": "Date",
    onchange: () => ((v.date = dateIn.value), dateChips.set(chipFor(v.date))),
  });
  const chipFor = (dt) =>
    dt === K.today() ? "today" : dt === addDays(K.today(), -1) ? "yesterday" : "other";
  const dateChips = chipRow(
    K,
    [
      ["today", "Today"],
      ["yesterday", "Yesterday"],
    ],
    chipFor(v.date),
    (c) => {
      if (c === "today") v.date = K.today();
      else if (c === "yesterday") v.date = addDays(K.today(), -1);
      dateIn.value = v.date;
    },
  );

  // Transfers: to which account, shortcuts, fee, received amount.
  const transferBox = h("div.money-transfer");
  const drawTransfer = () => {
    if (v.type !== "transfer") return transferBox.replaceChildren();
    const others = live.filter((a) => a.id !== v.account_id);
    const card = others.find((a) => a.type === "credit_card");
    const loan = others.find((a) => a.type === "loan" || a.type === "mortgage");
    const cash = others.find((a) => a.type === "cash");
    const from = K.byId(d.accounts, v.account_id);
    const to = K.byId(d.accounts, v.to_account);
    const interest = h("input", {
      inputmode: "decimal",
      value: v.interest,
      placeholder: "0.00",
      "aria-label": "Interest part",
      oninput: (e) => (v.interest = e.target.value),
    });
    const fee = h("input", {
      inputmode: "decimal",
      value: v.fee,
      placeholder: "0.00",
      "aria-label": "Fee",
      oninput: (e) => (v.fee = e.target.value),
    });
    const received = h("input", {
      inputmode: "decimal",
      value: v.received,
      placeholder: "0.00",
      "aria-label": "Amount received",
      oninput: (e) => (v.received = e.target.value),
    });
    fill(
      transferBox,
      h(
        "div.money-chips",
        card
          ? h(
              "button.chip",
              {
                type: "button",
                onclick: () => {
                  v.to_account = card.id;
                  if (card.balance_minor < 0) {
                    v.expr = (-card.balance_minor / 100).toFixed(2);
                    v.fresh = true;
                  }
                  drawAll();
                },
              },
              "Pay credit card",
            )
          : null,
        loan
          ? h(
              "button.chip",
              {
                type: "button",
                onclick: () => {
                  v.to_account = loan.id;
                  v.loan = true;
                  drawAll();
                },
              },
              "Loan instalment",
            )
          : null,
        cash
          ? h(
              "button.chip",
              {
                type: "button",
                onclick: () => {
                  v.to_account = cash.id;
                  drawAll();
                },
              },
              "Withdraw cash",
            )
          : null,
      ),
      h("label", "To"),
      accountPicker(K, "To", others, v.to_account, (id) => ((v.to_account = id), drawTransfer())),
      to && (to.type === "loan" || to.type === "mortgage")
        ? [h("label", "Of which interest (an expense, not off the loan)"), interest]
        : null,
      from && to && from.currency !== to.currency
        ? [
            h("label", `Received in ${to.currency}`),
            received,
            h("p.muted", "The rate is worked out from the two amounts."),
          ]
        : null,
      h("label", "Fee (saved as a Bank fees expense)"),
      fee,
    );
  };

  // More: note, tags, repeat, split equally, finish later.
  const note = h("input", {
    value: v.note,
    placeholder: "Note",
    "aria-label": "Note",
    oninput: (e) => (v.note = e.target.value),
  });
  const tagLook = tagLookup(K, v);
  const tagChips = tagLook.el;
  const drawTags = () => tagLook.draw();
  const repeat = h(
    "select",
    { "aria-label": "Repeat", onchange: (e) => (v.repeat = e.target.value || null) },
    h("option", { value: "" }, "Doesn't repeat"),
    h("option", { value: "week" }, "Every week"),
    h("option", { value: "month" }, "Every month"),
    h("option", { value: "year" }, "Every year"),
  );
  const shared = h("input", {
    type: "number",
    min: 1,
    max: 20,
    placeholder: "No one",
    "aria-label": "Split equally with",
    oninput: (e) => (v.shared = e.target.value ? Number(e.target.value) : null),
  });
  const finish = h("input", {
    type: "checkbox",
    onchange: (e) => (v.to_finish = e.target.checked),
  });
  const sharedBox = h(
    "div",
    h("label", "Split equally with this many others (your share is worked out)"),
    shared,
  );
  const more = h(
    "details.money-more",
    h("summary", "Note, tags, repeat, split"),
    h("label", "Note"),
    note,
    h("label", "Tags"),
    tagChips,
    h("label", "Repeat"),
    repeat,
    sharedBox,
    h("label.check", finish, "Keep it to finish later (amount or details still to come)"),
  );

  const typeTabs = h(
    "div.money-types.three",
    ["expense", "income", "transfer"].map((k) =>
      h(
        "button",
        {
          type: "button",
          "aria-pressed": String(v.type === k),
          onclick: () => {
            v.type = k;
            v.category_id = null;
            drawAll();
            loadSugg();
          },
        },
        k[0].toUpperCase() + k.slice(1),
      ),
    ),
  );
  const payeeBox = h(
    "div",
    h("label", v.type === "income" ? "Who paid" : "Who was paid"),
    payeeIn,
    payeeList,
    pastLine,
    usualLine,
    itemsLine,
  );
  const catBox = h("div", h("label", "Category"), catGrid);
  const drawAll = () => {
    for (const b of typeTabs.children)
      b.setAttribute("aria-pressed", String(b.textContent.toLowerCase() === v.type));
    payeeBox.hidden = v.type === "transfer";
    catBox.hidden = v.type === "transfer";
    sharedBox.hidden = v.type === "transfer"; // moving your own money isn't shared with anyone
    accChips.set(v.account_id);
    drawAmount();
    drawCats();
    drawTags();
    drawTransfer();
  };

  async function save() {
    let m = K.calc(v.expr);
    if (m === null && v.expr) throw new Error("Finish the sum first");
    m = m || 0;
    if (m < 0) throw new Error("The amount can't be below zero");
    if (!m && !v.to_finish) throw new Error("Enter the amount, or tick Keep it to finish later");
    sessionStorage.setItem(LAST_ACCOUNT, v.account_id);
    sessionStorage.setItem("openbaya.money.lastDate", v.date);
    if (v.type === "transfer") {
      if (!v.to_account) throw new Error("Choose the account it went to");
      const interest = v.interest ? K.toMinor(v.interest) : 0;
      const fee = v.fee ? K.toMinor(v.fee) : 0;
      if (interest === null || fee === null) throw new Error("Check the interest and fee");
      const from = K.byId(d.accounts, v.account_id);
      const to = K.byId(d.accounts, v.to_account);
      const abroad = from && to && from.currency !== to.currency;
      const received = abroad && v.received ? K.toMinor(v.received) : null;
      if (abroad && m && !(received > 0)) throw new Error(`Enter what arrived, in ${to.currency}`);
      if (interest && m <= interest) throw new Error("The interest is more than the payment");
      const again = v.repeat ? { repeat: v.repeat } : {};
      const cat = (name) => d.categories.find((c) => c.name === name)?.id ?? null;
      const txns = [
        {
          type: "transfer",
          account_id: v.account_id,
          transfer_account_id: v.to_account,
          amount_minor: m - interest,
          received_minor: received,
          date: v.date,
          note: v.note || null,
          tags: v.tags,
          to_finish: v.to_finish,
          ...again,
        },
      ];
      if (interest)
        txns.push({
          type: "expense",
          account_id: v.account_id,
          amount_minor: interest,
          category_id: cat("Interest"),
          date: v.date,
          note: "Loan interest",
          ...again,
        });
      if (fee)
        txns.push({
          type: "expense",
          account_id: v.account_id,
          amount_minor: fee,
          category_id: cat("Bank fees"),
          date: v.date,
          note: "Transfer fee",
          ...again,
        });
      return K.mapi("POST", "txns/batch", { txns });
    }
    let payee_id = null;
    const pName = payeeIn.value.trim();
    if (pName) {
      const p = payeeByText(K, pName);
      payee_id = p
        ? p.id
        : (
            await K.mapi("POST", "payees", {
              name: pName,
              kind: v.type === "income" ? "payer" : "payee",
              ...(v.category_id ? { default_category_id: v.category_id } : {}),
            })
          ).id;
    }
    const r = await K.mapi("POST", "txns", {
      type: v.type,
      account_id: v.account_id,
      amount_minor: m,
      date: v.date,
      payee_id,
      category_id: v.category_id,
      note: v.note || null,
      tags: v.tags,
      to_finish: v.to_finish,
      shared_with: v.shared,
      ...(v.items.length ? { items: v.items } : {}),
      description: v.description || null,
      source: preset.source || "manual",
      ...(v.repeat ? { repeat: v.repeat } : {}),
    });
    if (r.possible_duplicate)
      setTimeout(
        () =>
          K.ui.toast(
            `Possible duplicate: ${K.fmt(r.possible_duplicate.amount_minor, accCurrency())} on ${dayLabel(r.possible_duplicate.date)}. Saved anyway.`,
          ),
        6200,
      );
    return r;
  }

  const speakBtn = h(
    "button.money-icon",
    {
      type: "button",
      "aria-label": "Speak an entry",
      onclick: () => speak(K, (e) => applySpoken(e)),
    },
    "🎤",
  );
  const scanBtn = h(
    "button.money-icon",
    { type: "button", "aria-label": "Scan a receipt", onclick: () => scanReceipt(K) },
    "🧾",
  );
  const heardLine = h("div.money-heard");
  function applySpoken(e) {
    if (e.type) v.type = e.type;
    if (e.amount_minor) {
      v.expr = (e.amount_minor / 100).toFixed(2);
      v.fresh = true;
    }
    if (e.payee_id) {
      v.payee = K.byId(d.payees, e.payee_id)?.name || "";
      payeeIn.value = v.payee;
      const p = K.byId(d.payees, e.payee_id);
      if (p?.default_category_id && !e.category_id) v.category_id = p.default_category_id;
    }
    if (e.category_id) v.category_id = e.category_id;
    if (e.account_id) v.account_id = e.account_id;
    if (e.tag_ids?.length) v.tags = [...new Set([...v.tags, ...e.tag_ids])];
    v.date = e.date;
    dateIn.value = v.date;
    dateChips.set(chipFor(v.date));
    fill(
      heardLine,
      h("span", `Heard: “${e.heard}”`),
      ...e.other_amounts.map((o) =>
        h(
          "button.chip",
          {
            type: "button",
            onclick: () => {
              v.expr = (o / 100).toFixed(2);
              v.fresh = true;
              drawAmount();
            },
          },
          `Use ${K.fmt(o, accCurrency())}`,
        ),
      ),
      h(
        "button.link",
        {
          type: "button",
          onclick: (e) => {
            // Fields in place, so what's been said so far isn't lost.
            const heard = h("input", { placeholder: "It heard…", "aria-label": "What it heard" });
            const means = h("input", { placeholder: "I meant…", "aria-label": "What it means" });
            const teach = async () => {
              if (!heard.value.trim() || !means.value.trim())
                return K.ui.toast("Fill in both words");
              await K.mapi("PUT", "words", {
                heard: heard.value.trim(),
                means: means.value.trim(),
              });
              row.remove();
              K.ui.toast("Learnt. It'll use that next time.");
            };
            const row = h(
              "div.row.money-teach",
              heard,
              means,
              h("button", { type: "button", onclick: teach }, "Teach"),
            );
            e.currentTarget.replaceWith(row);
            heard.focus();
          },
        },
        "Teach a word",
      ),
    );
    drawAll();
  }

  const saveBtn = h(
    "button.primary",
    { type: "button", onclick: () => K.act(save, "Saved") },
    "Save",
  );
  const againBtn = h(
    "button",
    {
      type: "button",
      onclick: async () => {
        againBtn.disabled = true;
        try {
          const r = await K.unlocked(save);
          await K.refreshData();
          K.ui.toast("Saved. Add the next one.");
          quickAdd(K, { type: v.type, account_id: v.account_id, date: v.date });
        } catch (e) {
          K.ui.toast(e.message);
        } finally {
          againBtn.disabled = false;
        }
      },
    },
    "Save and add another",
  );
  const sheetKeys = (ev) => {
    // The sheet outlives this form: once another is shown in it, these keys are over.
    if (!saveBtn.isConnected) return sheetEl.removeEventListener("keydown", sheetKeys);
    // Enter on a button presses that button. The number pad is the exception: Enter saves there.
    const onButton = ev.target.closest('button, summary, a, [role="button"]');
    if (ev.key === "Enter" && onButton && !onButton.closest(".money-keypad")) return;
    if (
      ev.target.tagName === "INPUT" ||
      ev.target.tagName === "TEXTAREA" ||
      ev.target.tagName === "SELECT"
    ) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) saveBtn.click();
      return;
    }
    const map = { "*": "×", x: "×", "/": "÷", "-": "−", "+": "+", Backspace: "⌫", ",": "." };
    if (/^[\d.]$/.test(ev.key)) onKey(ev.key);
    else if (map[ev.key]) onKey(map[ev.key]);
    else if (ev.key === "Enter") saveBtn.click();
    else return;
    ev.preventDefault();
  };
  K.ui.openSheet(
    h("div.money-qa-head", h("h1", "Add"), speakBtn, scanBtn),
    typeTabs,
    h(
      "div.money-qa-where",
      h("div", h("label", "Account"), accChips),
      h("div", h("label", "When"), dateChips, dateIn),
    ),
    transferBox,
    heardLine,
    h("div.money-qa-amountbox", amountView, calcLine),
    keypad(K, onKey),
    payeeBox,
    sugg,
    catBox,
    more,
    h("div.row.money-save", saveBtn, againBtn),
  );
  dateIn.classList.add("money-date");
  const sheetEl = document.querySelector("#sheet .sheet-body");
  sheetEl.addEventListener("keydown", sheetKeys);
  sheetEl.tabIndex = -1;
  sheetEl.focus({ preventScroll: true });
  drawAll();
  loadSugg();
  if (preset.speak) speak(K, (e) => applySpoken(e));
}

// ---------- speaking an entry ----------

export function speak(K, done) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR)
    return K.ui.toast("This browser can't listen. Use your keyboard's microphone, or type it.");
  const rec = new SR();
  rec.lang = navigator.language || "en-GB";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  K.ui.toast("Listening… say it like: twelve pounds fifty at the bakery for groceries");
  rec.onresult = async (ev) => {
    const said = ev.results[0][0].transcript;
    const cap = await K.loadParser();
    const d = K.data();
    const words = await K.mapi("GET", "words")
      .then((r) => r.words)
      .catch(() => []);
    const named = (list) => list.map((x) => ({ id: x.id, name: x.name, aliases: x.aliases || [] }));
    const accounts = d.accounts
      .filter((a) => !a.archived)
      .map((a) => ({
        id: a.id,
        name: a.name,
        aliases: [a.name.split(" ")[0]].filter((w) => w.length >= 4),
      }));
    done(
      cap.parseSpokenEntry(said, {
        payees: named(d.payees),
        categories: named(d.categories),
        accounts,
        tags: named(d.tags),
        words,
        today: K.today(),
      }),
    );
  };
  rec.onerror = (e) =>
    K.ui.toast(
      e.error === "not-allowed"
        ? "The microphone isn't allowed for this site."
        : "Didn't catch that. Try again.",
    );
  rec.start();
}

// ---------- scanning a receipt ----------

// The receipt reader (receipt-worker.js): about 7 MB of models and 4 MB of code the first time,
// then kept. Two workers share the reading, or one on a small phone. Any trouble (an old phone, no
// WebAssembly) falls back to Tesseract.
let readers = null;
function receiptReaders() {
  if (readers) return readers;
  const start = () => {
    const w = new Worker("/receipt-worker.js", { type: "module" });
    const waiting = new Map();
    let next = 1;
    const fail = (e) => {
      for (const x of waiting.values()) x.reject(new Error(e?.message || "The reader stopped"));
      waiting.clear();
      readers = null;
    };
    w.onerror = fail;
    w.onmessage = ({ data }) => {
      const x = waiting.get(data.id);
      if (!x) return;
      if (data.progress != null) return void x.onProgress?.(data.progress);
      waiting.delete(data.id);
      if (data.error) x.reject(new Error(data.error));
      else x.resolve(data.result);
    };
    return {
      ask: (op, data = {}, onProgress = null) =>
        new Promise((resolve, reject) => {
          const id = next++;
          waiting.set(id, { resolve, reject, onProgress });
          w.postMessage({ id, op, ...data });
        }),
      stop: () => {
        fail();
        w.terminate();
      },
    };
  };
  const cores = navigator.hardwareConcurrency || 2;
  readers = [start(), ...(cores >= 4 ? [start()] : [])];
  return readers;
}

// The readers hold a good deal of memory, so they go once nothing has been scanned for a while.
let readersRest = 0;
function restReaders() {
  clearTimeout(readersRest);
  readersRest = setTimeout(() => {
    readers?.forEach((r) => r.stop());
    readers = null;
  }, 120_000);
}

/** A canvas's words, and the quarter turns that put the photo upright. */
async function readWords(canvas, onStatus) {
  clearTimeout(readersRest);
  const [first, second] = receiptReaders();
  onStatus("Getting the receipt reader ready…");
  await Promise.all([first.ask("load", { find: true }), second?.ask("load")]);
  onStatus("Finding the lines…");
  const g = canvas.getContext("2d", { willReadFrequently: true });
  const { width, height, data } = g.getImageData(0, 0, canvas.width, canvas.height);
  const photo = { width, height, data: data.buffer };
  const { quarters, boxes } = await first.ask("find", photo);
  // Longest first, dealt out in turn, so both have the same amount to read.
  const dealt = [...boxes].sort((a, b) => b.width / b.height - a.width / a.height);
  const share = second ? [[], []] : [[]];
  dealt.forEach((b, i) => share[i % share.length].push(b));
  const done = share.map(() => 0);
  const say = (i) => (p) => {
    done[i] = p;
    onStatus(`Reading… ${Math.round((done.reduce((x, y) => x + y, 0) / done.length) * 100)}%`);
  };
  if (second) await second.ask("take", { ...photo, quarters });
  const parts = await Promise.all(
    [first, second]
      .filter(Boolean)
      .map((r, i) =>
        share[i].length ? r.ask("read", { boxes: share[i] }, say(i)) : { words: [] },
      ),
  );
  restReaders();
  return { quarters, words: parts.flatMap((p) => p.words) };
}

async function ocrLines(image, onStatus) {
  const ocrPath = "/vendor/ocr/tesseract.esm.min.js";
  const mod = await import(/* @vite-ignore */ ocrPath);
  const { createWorker } = mod.default ?? mod;
  const worker = await createWorker("eng", 1, {
    workerPath: "/vendor/ocr/worker.min.js",
    corePath: "/vendor/ocr",
    langPath: "/vendor/ocr",
    logger: (m) =>
      m.status === "recognizing text" && onStatus(`Reading… ${Math.round(m.progress * 100)}%`),
  });
  try {
    const { data } = await worker.recognize(image, {}, { blocks: true });
    const lines = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs)
        for (const l of p.lines) lines.push({ text: l.text.trim(), ...l.bbox });
    return lines.filter((l) => l.text);
  } finally {
    await worker.terminate();
  }
}

/** A photo as a canvas, at most `max` px across. */
async function canvasOf(file, max = 1600) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c;
}

/** A canvas turned: by quarter turns to put it upright, or a few degrees to straighten it. */
function turnedCanvas(from, degrees) {
  const c = document.createElement("canvas");
  const side = degrees % 180 === 90 || degrees % 180 === -90;
  c.width = side ? from.height : from.width;
  c.height = side ? from.width : from.height;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2);
  g.rotate((degrees * Math.PI) / 180);
  g.drawImage(from, -from.width / 2, -from.height / 2);
  return c;
}

/** A canvas put through one of the parser's pixel cleaners. */
function cleanedCanvas(from, clean) {
  const c = document.createElement("canvas");
  c.width = from.width;
  c.height = from.height;
  const img = from
    .getContext("2d", { willReadFrequently: true })
    .getImageData(0, 0, c.width, c.height);
  clean(img.data, c.width, c.height);
  c.getContext("2d", { willReadFrequently: true }).putImageData(img, 0, 0);
  return c;
}

/**
 * A receipt photo read on this phone: its lines, what they say, and the picture upright as black
 * ink on white (small to keep). When no total is found, it tries once more with the print made
 * darker and larger, and keeps the better of the two.
 */
async function readPhoto(K, file, parse, onStatus) {
  const cap = await K.loadParser();
  const photo = await canvasOf(file);
  try {
    const attempt = async (canvas) => {
      const { quarters, words } = await readWords(canvas, onStatus);
      const lines = cap.receiptLines(words);
      return { canvas, quarters, lines, read: parse(cap, lines) };
    };
    let got = await attempt(photo);
    if (!got.read.total_sure && !got.read.items_match) {
      onStatus("Faint print: trying again…");
      const darker = cleanedCanvas(await canvasOf(file, 2200), cap.darkenReceiptPixels);
      const again = await attempt(darker);
      if (again.read.total_sure || (got.read.total_minor == null && again.read.total_minor != null))
        got = again;
    }
    const upright = got.quarters ? turnedCanvas(got.canvas, got.quarters * 90) : got.canvas;
    return { canvas: cleanedCanvas(upright, cap.cleanReceiptPixels), lines: got.lines };
  } catch (e) {
    console.warn("Receipt reader unavailable, using Tesseract", e);
    let clean = cleanedCanvas(photo, cap.cleanReceiptPixels);
    const px = clean.getContext("2d").getImageData(0, 0, clean.width, clean.height);
    const skew = cap.receiptSkew(px.data, clean.width, clean.height);
    if (Math.abs(skew) >= 1)
      clean = cleanedCanvas(turnedCanvas(photo, -skew), cap.cleanReceiptPixels);
    return { canvas: clean, lines: await ocrLines(clean, onStatus) };
  }
}

/** The smaller of a PNG and a JPEG of a cleaned canvas (black and white PNGs are tiny). */
async function smallBlob(canvas) {
  const as = (type, q) => new Promise((res) => canvas.toBlob(res, type, q));
  const [png, jpg] = await Promise.all([as("image/png"), as("image/jpeg", 0.6)]);
  return [png, jpg].filter(Boolean).sort((a, b) => a.size - b.size)[0] || null;
}

const kb = (n) =>
  n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

/** A receipt record drawn as a small table: the shop, date, items and total, then every line. */
export function receiptRecordView(K, rec) {
  const { h } = K.ui;
  return h(
    "div.money-receipt-record",
    h("div.title", rec.shop || "Receipt"),
    rec.date ? h("div.muted", K.day(rec.date)) : null,
    rec.items.length
      ? h(
          "table",
          h(
            "tbody",
            rec.items.map((i) =>
              h("tr", h("td", i.name), h("td.money-amt", K.fmt(i.price_minor, K.base()))),
            ),
          ),
        )
      : null,
    rec.total_minor != null
      ? h(
          "div.money-receipt-total",
          h("span", "Total"),
          h("span.money-amt", K.fmt(rec.total_minor, K.base())),
        )
      : null,
    rec.lines.length
      ? h("details", h("summary", "Every line read"), h("pre", rec.lines.join("\n")))
      : null,
  );
}

/** The most photos picked at once: about as many as anyone checks in one sitting. */
const MOST_RECEIPTS = 30;

/** A receipt from the camera, or photos taken earlier, one or several at once. */
export function scanReceipt(K, file) {
  if (file) return readReceipt(K, batchOf([file]));
  const { h } = K.ui;
  const picker = (extra) => {
    const input = h("input", { type: "file", accept: "image/*", hidden: true, ...extra });
    input.onchange = () => {
      const files = [...input.files];
      if (!files.length) return;
      if (files.length > MOST_RECEIPTS)
        K.ui.toast(`Up to ${MOST_RECEIPTS} at once: the first ${MOST_RECEIPTS} are used`);
      const some = files.slice(0, MOST_RECEIPTS);
      if (localStorage.getItem(RECEIPTS_THEN) === "check") readReceipt(K, batchOf(some));
      else keepWaiting(K, some);
    };
    return input;
  };
  const keep = localStorage.getItem(RECEIPTS_THEN) !== "check";
  const then = (value, on, title, text) =>
    h(
      "label.money-then",
      h("input", {
        type: "radio",
        name: "money-then",
        checked: on,
        onchange: () => {
          localStorage.setItem(RECEIPTS_THEN, value);
          photosToo.hidden = mine.hidden = value === "check";
        },
      }),
      h("span", h("strong", title), h("span.muted", text)),
    );
  const photosToo = h(
    "label.check",
    h("input", {
      type: "checkbox",
      checked: localStorage.getItem(RECEIPT_PHOTOS) !== "no",
      onchange: (e) => localStorage.setItem(RECEIPT_PHOTOS, e.target.checked ? "yes" : "no"),
    }),
    " Keep the photos too (cleaned, black and white)",
  );
  photosToo.hidden = !keep;
  // Asked afresh each time, so one surprise present doesn't make every receipt private.
  onlyMine = false;
  const mine = h(
    "label.check",
    h("input", { type: "checkbox", onchange: (e) => (onlyMine = e.target.checked) }),
    " Only I see it (it then joins only my private accounts)",
  );
  mine.hidden = !keep;
  const camera = picker({ capture: "environment" });
  const photos = picker({ multiple: true });
  // A laptop has no camera to point at a receipt: only its files.
  const phone = matchMedia("(pointer: coarse)").matches;
  K.ui.openSheet(
    h("h1", "Add a receipt"),
    phone
      ? h("button.primary", { type: "button", onclick: () => camera.click() }, "📷 Take a photo")
      : null,
    h(
      phone ? "button" : "button.primary",
      { type: "button", onclick: () => photos.click() },
      "🖼️ Choose from your photos",
    ),
    h("p.muted", "Pick one or several. They're read on this device."),
    h(
      "fieldset.money-thens",
      h("legend", "Then"),
      then(
        "wait",
        keep,
        "Keep for the bank statement",
        "Nothing to fill in. Your weekly statement finds them by amount and date.",
      ),
      then("check", !keep, "Check and save now", "Go through them one by one, into an account."),
      photosToo,
      mine,
    ),
    camera,
    photos,
  );
}

/** Where the choice between waiting and checking is remembered, on this device. */
const RECEIPTS_THEN = "openbaya.money.receipts";
const RECEIPT_PHOTOS = "openbaya.money.receipt-photos";

/** Receipts shout: "CORNER NEWS" is kept as "Corner News". */
const calm = (s) => {
  const t = (s || "").slice(0, 120);
  return t === t.toUpperCase()
    ? t.toLowerCase().replace(/(^|[\s&/(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
    : t;
};

/** One photo read: its lines, what they say, whose shop it is and the picture to keep. */
async function readOne(K, file, say) {
  const d = K.data();
  const shops = d.payees.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases || [] }));
  const today = K.today();
  let payee = null;
  const parse = (cap, lines) => {
    const read = cap.parseReceipt(lines, { shops, today });
    payee = read.shop
      ? payeeByText(K, read.shop) || shops.find((s) => s.name === read.shop) || null
      : null;
    const hint = payee && K.byId(d.payees, payee.id)?.receipt_hint;
    return hint ? cap.parseReceipt(lines, { shops, today, hint }) : read;
  };
  let canvas, lines;
  try {
    ({ canvas, lines } = await readPhoto(K, file, parse, say));
  } catch (e) {
    console.warn("Receipt photo not read", e);
    throw new Error(
      e.name === "InvalidStateError" || e.name === "EncodingError"
        ? "This photo couldn't be opened. iPhone photos (HEIC) may not open on a laptop: add it from the phone instead."
        : `Couldn't read it: ${e.message}`,
    );
  }
  const cap = await K.loadParser();
  const read = parse(cap, lines);
  const photo = await smallBlob(canvas);
  const taken = read.date ? null : await dayOfPhoto(K, cap, file).catch(() => null);
  return { canvas, lines, read, photo, taken, cap, payee: payee && K.byId(d.payees, payee.id) };
}

/**
 * Photos straight into the pile that waits for the bank statement: read one after another, with
 * nothing to fill in. It carries on if the sheet is closed, and says when it's done.
 */
let onlyMine = false;
async function keepWaiting(K, files) {
  const { h } = K.ui;
  const hush = onlyMine; // as it was when they were added
  const rows = files.map((f, i) => ({
    file: f,
    title: h("div.title", files.length > 1 ? `Receipt ${i + 1}` : "Your receipt"),
    meta: h("div.meta", "Waiting its turn"),
    amount: h("div.money-amt"),
    act: h("span"),
  }));
  const head = h("p.muted", { role: "status" }, "Reading them on this device…");
  const done = h(
    "button.primary",
    { type: "button", onclick: () => K.ui.closeSheet() },
    "Carry on while they're read",
  );
  K.ui.openSheet(
    h("h1", files.length > 1 ? `${files.length} receipts` : "Receipt"),
    head,
    h(
      "ul.list.money-reading",
      rows.map((r) => h("li.item", h("div.main", r.title, r.meta), r.amount, r.act)),
    ),
    done,
  );
  const here = () => head.isConnected;
  const save = async (r, got) => {
    const { read, cap, lines, photo, payee, taken } = got;
    const date = read.date || taken || K.today();
    const send = (fn) => (here() ? K.unlocked(fn) : fn());
    const w = await send(() =>
      K.mapi("POST", "waiting", {
        date,
        amount_minor: read.total_minor > 0 ? read.total_minor : null,
        refund: !!read.refund,
        private: hush,
        shop: payee?.name || calm(read.shop) || null,
        payee_id: payee?.id ?? null,
        items: read.items
          .slice(0, 100)
          .map((it) => ({ name: it.name.slice(0, 120), price_minor: it.price_minor })),
        return_by: read.return_days ? addDays(date, read.return_days) : null,
      }),
    );
    const rec = new Blob([JSON.stringify(cap.receiptRecord(read, lines))], {
      type: "application/json",
    });
    let lost = "";
    const keepPhoto = localStorage.getItem(RECEIPT_PHOTOS) !== "no";
    for (const blob of [rec, keepPhoto && photo].filter(Boolean))
      await K.upload(`waiting/${w.id}/files`, blob).catch((e) => (lost = e.message));
    kept.push(w);
    r.title.textContent = w.shop || "Shop not read";
    r.amount.textContent = w.amount_minor ? K.fmt(w.amount_minor, K.base()) : "";
    fill(r.act);
    r.meta.textContent = lost
      ? `Kept, but not its photo: ${lost}`
      : !w.amount_minor
        ? "Kept, but its total couldn't be read: add it under Data"
        : read.date
          ? `Kept · ${K.day(date)}${read.total_sure || read.items_match ? "" : " · check the total under Data"}`
          : `Kept · no date read, so ${K.day(date)}`;
    r.meta.classList.toggle("money-warn", !!lost || !w.amount_minor);
  };
  let kept = [];
  let alike = 0;
  let failed = 0;
  try {
    kept = (await K.mapi("GET", "waiting")).waiting;
  } catch {
    // Offline or locked: saving the first one says so.
  }
  const before = kept.length;
  for (const r of rows) {
    r.meta.textContent = "Reading…";
    K.touched();
    try {
      const got = await readOne(K, r.file, (t) => (r.meta.textContent = t));
      const { read, payee, cap, taken } = got;
      const mine = {
        type: read.refund ? "income" : "expense",
        date: read.date || taken || K.today(),
        amount_minor: read.total_minor || 0,
        payee_id: payee?.id ?? null,
      };
      const twin =
        mine.amount_minor > 0 &&
        (cap.sameReceipt(
          kept.map((w) => ({
            ...w,
            type: w.refund ? "income" : "expense",
            amount_minor: w.amount_minor || 0,
          })),
          mine,
        ) ||
          cap.sameReceipt(
            (
              await K.mapi(
                "GET",
                `txns?from=${mine.date}&to=${mine.date}&type=${mine.type}&limit=200&q=${(mine.amount_minor / 100).toFixed(2)}`,
              )
            ).txns.filter((t) => t.source === "receipt" || t.items),
            mine,
          ));
      if (twin) {
        alike++;
        r.title.textContent = payee?.name || read.shop || "Receipt";
        r.amount.textContent = K.fmt(mine.amount_minor, K.base());
        r.meta.textContent = `Not kept: one like it from ${K.day(mine.date)} is there already`;
        fill(
          r.act,
          h(
            "button",
            {
              type: "button",
              onclick: async (e) => {
                e.target.disabled = true;
                try {
                  await save(r, got);
                  alike--;
                  tell();
                } catch (x) {
                  e.target.disabled = false;
                  K.ui.toast(x.message);
                }
              },
            },
            "Keep it too",
          ),
        );
      } else await save(r, got);
    } catch (e) {
      failed++;
      r.meta.textContent = `Not kept: ${e.message}`;
      r.meta.classList.add("money-warn");
    }
  }
  function words() {
    const n = kept.length - before;
    return [
      `${n} ${n === 1 ? "receipt is" : "receipts are"} waiting for the bank statement`,
      alike ? `${alike} there already` : "",
      failed ? `${failed} not kept` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  function tell() {
    head.textContent = `${words()}.`;
  }
  tell();
  if (!here()) {
    K.ui.toast(words());
    if (document.getElementById("sheet").hidden && document.querySelector(".money-main"))
      await K.reload();
    return;
  }
  done.textContent = "Done";
  done.onclick = async () => {
    K.ui.closeSheet();
    await K.reload();
  };
}

/** Receipts being gone through one after another. */
const batchOf = (files) => ({ files, at: 0, saved: 0, skipped: 0 });

/** "Receipt 2 of 5", or the plain title when there's only one. */
const batchTitle = (batch, title) =>
  batch.files.length > 1 ? `Receipt ${batch.at + 1} of ${batch.files.length}` : title;

/** On to the next receipt, or, after the last of several, how it went. */
function nextReceipt(K, batch) {
  batch.at++;
  if (batch.at < batch.files.length) return readReceipt(K, batch);
  K.ui.closeSheet();
  if (batch.files.length > 1)
    K.ui.toast(
      `${batch.saved} ${batch.saved === 1 ? "receipt" : "receipts"} saved` +
        (batch.skipped ? `, ${batch.skipped} skipped` : ""),
    );
}

/** Leaves this receipt out; only offered when there are several. */
const skipButton = (K, batch) =>
  batch.files.length > 1
    ? K.ui.h(
        "button",
        {
          type: "button",
          onclick: () => {
            batch.skipped++;
            nextReceipt(K, batch);
          },
        },
        batch.at + 1 < batch.files.length ? "Skip this one" : "Skip and finish",
      )
    : null;

/** The day a photo was taken: from the camera's details, or else the file's own date. */
async function dayOfPhoto(K, cap, file) {
  const today = K.today();
  const head = await file.slice(0, 1024 * 1024).arrayBuffer();
  const changed = file.lastModified ? new Date(file.lastModified) : null;
  const pad = (n) => String(n).padStart(2, "0");
  const day =
    cap.photoTaken(head) ||
    (changed &&
      `${changed.getFullYear()}-${pad(changed.getMonth() + 1)}-${pad(changed.getDate())}`);
  return day && day <= today && day > "2000" ? day : null;
}

async function readReceipt(K, batch) {
  const { h } = K.ui;
  const file = batch.files[batch.at];
  const status = h("p.muted", "Reading the receipt on this phone… nothing is sent anywhere.");
  const skip = skipButton(K, batch);
  K.ui.openSheet(h("h1", batchTitle(batch, "Scan a receipt")), status, skip);
  let got;
  try {
    got = await readOne(K, file, (t) => (status.textContent = t));
  } catch (e) {
    status.textContent = e.message;
    return;
  }
  if (!status.isConnected) return; // left, or skipped, while it was being read
  checkReceipt(K, { ...got, batch, file });
}

/** "Check what was read": boxes round the lines used; tap a line to make it the total. */
function checkReceipt(K, st) {
  const { h } = K.ui;
  const cap = st.cap;
  const d = K.data();
  const { canvas, lines } = st;
  let read = st.read;
  let hint = null; // this shop's total wording, when it's put right
  const pic = document.createElement("canvas");
  pic.width = canvas.width;
  pic.height = canvas.height;
  pic.className = "money-receipt-pic";
  const drawPic = () => {
    const g = pic.getContext("2d");
    g.drawImage(canvas, 0, 0);
    g.lineWidth = Math.max(2, canvas.width / 300);
    const box = (i, colour) => {
      const l = lines[i];
      if (!l) return;
      g.strokeStyle = colour;
      g.strokeRect(l.x0 - 3, l.y0 - 3, l.x1 - l.x0 + 6, l.y1 - l.y0 + 6);
    };
    for (const it of read.items) box(it.line, "#3aa55d");
    box(read.shop_line, "#3a78d8");
    box(read.total_line, "#e8833a");
  };
  drawPic();
  const shop = h("input", {
    list: "money-qa-payees",
    value: st.payee?.name || read.shop || "",
    "aria-label": "Shop",
  });
  const total = h("input", {
    inputmode: "decimal",
    value: read.total_minor != null ? (read.total_minor / 100).toFixed(2) : "",
    "aria-label": "Total",
  });
  const date = h("input", {
    type: "date",
    value: read.date || st.taken || K.today(),
    "aria-label": "Date",
  });
  const dateNote = read.date
    ? null
    : h(
        "p.muted",
        st.taken && st.taken !== K.today()
          ? "No date could be read, so this is the day the photo was taken. Check it."
          : "No date could be read, so this is today. Check it.",
      );
  const refund = h("input", { type: "checkbox", checked: read.refund });
  // How far to trust the total, in one line.
  const verdict = h("p", { role: "status" });
  const judge = () => {
    const minor = K.toMinor(total.value);
    const items = itemRows.filter((it) => it.keep).reduce((a, it) => a + it.price_minor, 0);
    const some = itemRows.some((it) => it.keep);
    const [ok, text] = !minor
      ? [false, "No total found. Type it in, or tap its line below."]
      : some && items === minor
        ? [true, "✓ The items add up to the total."]
        : minor === read.total_minor && !read.total_sure
          ? [false, "No line says it's the total, so check it."]
          : some
            ? [
                null,
                `The items come to ${K.fmt(items, K.base())}, not the total. One may be missing or misread; only the total is needed.`,
              ]
            : [null, ""];
    verdict.className = ok === true ? "money-ok" : ok === false ? "money-warn" : "muted";
    verdict.textContent = text;
  };
  const account = h(
    "select",
    { "aria-label": "Account" },
    K.accountOptions(sessionStorage.getItem(LAST_ACCOUNT)),
  );
  const defCat = st.payee?.default_category_id || null;
  const itemRows = read.items.map((it) => ({ ...it, category_id: defCat, keep: true }));
  const itemsBox = h("div.money-items");
  const drawItems = () =>
    fill(
      itemsBox,
      ...itemRows.map((it) =>
        h(
          "div.money-item-row",
          h("input", {
            type: "checkbox",
            checked: it.keep,
            "aria-label": `Keep ${it.name}`,
            onchange: (e) => {
              it.keep = e.target.checked;
              judge();
            },
          }),
          h("span.name", it.name),
          h(
            "select",
            {
              "aria-label": `Category for ${it.name}`,
              onchange: (e) => (it.category_id = e.target.value || null),
            },
            K.catOptions("expense", it.category_id),
          ),
          h("span.money-amt", K.fmt(it.price_minor, K.base())),
        ),
      ),
    );
  drawItems();
  const lineList = h(
    "details",
    h("summary", "Wrong total? Tap the right line"),
    h(
      "ul.list",
      lines.map((l, i) =>
        h(
          "li.item",
          K.ui.tappable(() => {
            const m = /(\d{1,6})[.,](\d{2})\s*[A-Z*]{0,2}\s*$/.exec(l.text);
            if (!m) return K.ui.toast("That line has no amount");
            read = { ...read, total_line: i, total_minor: Number(m[1]) * 100 + Number(m[2]) };
            hint = l.text.replace(/[£$€]?\s?\d{1,6}[.,]\d{2}\s*[A-Z*]{0,2}\s*$/, "").trim() || null;
            total.value = (read.total_minor / 100).toFixed(2);
            read.total_sure = true;
            judge();
            drawPic();
            K.ui.toast("Total changed. This shop's total line will be remembered.");
          }, l.text),
          h("div.main", h("div.title", l.text)),
        ),
      ),
    ),
  );
  const keepPhoto = h("input", { type: "checkbox", "aria-label": "Keep the photo too" });
  const record = () =>
    cap.receiptRecord({ ...read, items: itemRows.filter((it) => it.keep) }, lines);
  const recordBytes = () => new Blob([JSON.stringify(record())]).size;
  const sizeNote = h(
    "p.muted",
    `Kept as a receipt record (${kb(recordBytes())}).` +
      (st.photo ? ` Photo: ${kb(st.file.size)} taken, ${kb(st.photo.size)} cleaned.` : ""),
  );
  const returnNote = read.return_days
    ? h("p.muted", `Returns within ${read.return_days} days: a return-by date is added.`)
    : null;
  // The same photo picked twice, or a receipt already typed in: say so, and let them decide.
  const twinBox = h("div", { role: "status" });
  let twinOk = null; // the shop, total and date they said to add anyway
  const thisOne = () => ({
    type: refund.checked ? "income" : "expense",
    date: date.value,
    amount_minor: K.toMinor(total.value) || 0,
    payee_id: payeeByText(K, shop.value)?.id ?? null,
  });
  async function lookForTwin() {
    const mine = thisOne();
    const key = JSON.stringify(mine);
    if (!mine.date || !mine.amount_minor || twinOk === key) return (fill(twinBox), null);
    const { txns } = await K.mapi(
      "GET",
      `txns?from=${mine.date}&to=${mine.date}&type=${mine.type}&limit=200&q=${(mine.amount_minor / 100).toFixed(2)}`,
    );
    const twin = cap.sameReceipt(txns, mine);
    if (JSON.stringify(thisOne()) !== key) return twin; // changed meanwhile: Save looks again
    if (!twin) return (fill(twinBox), null);
    const who = K.byId(K.data().payees, twin.payee_id)?.name || "An entry with no shop";
    fill(
      twinBox,
      h(
        "p.money-warn",
        `Already there? ${who}, ${K.fmt(Math.abs(twin.amount_minor), K.byId(d.accounts, twin.account_id)?.currency || K.base())}, on the same day.`,
      ),
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            twinOk = key;
            store();
          },
        },
        "It's a different one: save it",
      ),
    );
    return twin;
  }
  for (const box of [shop, total, date, refund])
    box.addEventListener("change", () => lookForTwin().catch(() => {}));
  async function store() {
    let ok = false;
    await K.act(async () => {
      if (await lookForTwin()) {
        twinBox.scrollIntoView({ block: "center" });
        throw new Error("Not saved yet: it looks like it's already there");
      }
      const t = await save();
      ok = true;
      return t;
    }, "Receipt saved");
    if (!ok) return;
    sessionStorage.setItem(LAST_ACCOUNT, account.value);
    st.batch.saved++;
    if (st.batch.files.length > 1) nextReceipt(K, st.batch);
  }
  async function save() {
    const m = K.toMinor(total.value);
    if (!m || m <= 0) throw new Error("Check the total");
    const name = shop.value.trim();
    let p = payeeByText(K, name);
    if (!p && name) p = await K.mapi("POST", "payees", { name, kind: "payee" });
    // Put right by hand: remember this shop's wording for its total and its date.
    const day = date.value !== read.date ? cap.dateWording(lines, date.value, K.today()) : null;
    if (p && (hint || day)) {
      const was = cap.hintParts(p.receipt_hint);
      await K.mapi("PUT", `payees/${p.id}/receipt-hint`, {
        hint: `${(hint || was.total).slice(0, 60)}\n${day || was.date}`,
      });
    }
    const kept = itemRows.filter((it) => it.keep);
    if (refund.checked) {
      // Money back is income under Refunds, as when a returned item is marked.
      const cat = d.categories.find((c) => c.kind === "income" && c.name === "Refunds");
      const back = await K.mapi("POST", "txns", {
        type: "income",
        account_id: account.value,
        amount_minor: m,
        date: date.value,
        payee_id: p?.id ?? null,
        category_id: cat?.id ?? null,
        note: "Refund",
        source: "receipt",
      });
      await keepRecord(back);
      return back;
    }
    // One entry, split by category: items grouped; anything left over goes to the shop's usual category.
    const byCat = new Map();
    for (const it of kept)
      if (it.category_id)
        byCat.set(it.category_id, (byCat.get(it.category_id) || 0) + it.price_minor);
    const splitSum = [...byCat.values()].reduce((a, b) => a + b, 0);
    let splits = [];
    if (byCat.size > 1 || (byCat.size === 1 && splitSum !== m)) {
      splits = [...byCat].map(([category_id, amount_minor]) => ({ category_id, amount_minor }));
      const rest = m - splitSum;
      if (rest > 0)
        splits.push({ category_id: p?.default_category_id ?? null, amount_minor: rest });
      if (rest < 0 || splits.some((s) => s.amount_minor <= 0)) splits = [];
    }
    const t = await K.mapi("POST", "txns", {
      type: "expense",
      account_id: account.value,
      amount_minor: m,
      date: date.value,
      payee_id: p?.id ?? null,
      ...(splits.length
        ? { splits }
        : {
            category_id: byCat.size === 1 ? [...byCat.keys()][0] : (p?.default_category_id ?? null),
          }),
      items: kept.map((it) => ({
        name: it.name.slice(0, 120),
        price_minor: it.price_minor,
        category_id: it.category_id,
      })),
      return_by: read.return_days ? addDays(date.value, read.return_days) : null,
      source: "receipt",
    });
    await keepRecord(t);
    return t;
  }
  /** What was read is kept as a small record; the cleaned photo only if asked for. */
  async function keepRecord(t) {
    const rec = new Blob([JSON.stringify(record())], { type: "application/json" });
    await K.upload(`txns/${t.id}/receipts`, rec).catch((e) =>
      K.ui.toast(`Saved, but the receipt record wasn't kept: ${e.message}`),
    );
    if (keepPhoto.checked && st.photo)
      await K.upload(`txns/${t.id}/receipts`, st.photo).catch((e) =>
        K.ui.toast(`Saved, but the photo wasn't kept: ${e.message}`),
      );
  }
  total.addEventListener("input", judge);
  judge();
  K.ui.openSheet(
    h("h1", batchTitle(st.batch, "Check what was read")),
    h("p.muted", "Check what was read. Orange: the total. Blue: the shop. Green: items."),
    pic,
    h("label", "Shop"),
    shop,
    h("label", "Total"),
    total,
    verdict,
    lineList,
    h("label.money-keep-photo", refund, " This is a refund (money back)"),
    h("label", "Date"),
    date,
    dateNote,
    h("label", "Account"),
    account,
    returnNote,
    itemRows.length
      ? [
          h("h2", "Items"),
          h("p.muted", "Give items categories to split the entry. Untick to leave one out."),
          itemsBox,
        ]
      : null,
    sizeNote,
    h("label.money-keep-photo", keepPhoto, " Keep the photo too (cleaned, black and white)"),
    twinBox,
    h(
      "button.primary",
      { type: "button", onclick: store },
      st.batch.at + 1 < st.batch.files.length ? "Save, then the next one" : "Save",
    ),
    skipButton(K, st.batch),
  );
  lookForTwin().catch(() => {}); // Save looks again
}

// ---------- the full entry form ----------

/** An entry as its form sends it, to compare an edit with. */
const asForm = (t) => ({
  ...t,
  items: typeof t.items === "string" ? JSON.parse(t.items) : t.items,
});

export function fullForm(K, t, copyOf = null) {
  const { h } = K.ui;
  const d = K.data();
  const src = t || copyOf || {};
  const v = {
    type: src.type || "expense",
    tags: [...(src.tags || [])],
    splits: (src.splits || []).map((s) => ({ ...s })),
    items: src.items ? (typeof src.items === "string" ? JSON.parse(src.items) : src.items) : [],
  };
  const isNew = !t;
  const typeTabs = h(
    "div.money-types",
    ["expense", "income", "transfer", "adjustment"].map((k) =>
      h(
        "button",
        {
          type: "button",
          "aria-pressed": String(v.type === k),
          onclick: () => {
            v.type = k;
            shape();
          },
        },
        k[0].toUpperCase() + k.slice(1),
      ),
    ),
  );
  const amount = h("input", {
    inputmode: "decimal",
    value: src.amount_minor ? (Math.abs(src.amount_minor) / 100).toFixed(2) : "",
    placeholder: "0.00 or a sum like 12+3.50",
    "aria-label": "Amount",
    class: "money-amount-input",
  });
  const sign = h(
    "select",
    { "aria-label": "Up or down" },
    h("option", { value: "1" }, "Up (+)"),
    h("option", { value: "-1", selected: src.amount_minor < 0 }, "Down (−)"),
  );
  const account = h(
    "select",
    { "aria-label": "Account" },
    K.accountOptions(src.account_id || d.accounts.find((a) => !a.archived)?.id),
  );
  const toAcc = h(
    "select",
    { "aria-label": "To account" },
    K.accountOptions(src.transfer_account_id),
  );
  const received = h("input", {
    inputmode: "decimal",
    value: src.received_minor ? (src.received_minor / 100).toFixed(2) : "",
    placeholder: "Same",
    "aria-label": "Amount received",
  });
  const original = h("input", {
    inputmode: "decimal",
    value: src.original_minor ? (src.original_minor / 100).toFixed(2) : "",
    placeholder: "e.g. 58.00",
    "aria-label": "Original amount",
  });
  const originalCur = h("input", {
    value: src.original_currency || "",
    maxlength: 3,
    placeholder: "EUR",
    "aria-label": "Original currency",
  });
  const date = h("input", {
    type: "date",
    value: isNew && copyOf ? K.today() : src.date || K.today(),
    "aria-label": "Date",
  });
  const payee = h("input", {
    list: "money-payees-ff",
    value: K.byId(d.payees, src.payee_id)?.name || "",
    placeholder: "Who",
    "aria-label": "Payee",
  });
  const usual = h("div");
  if (isNew)
    payee.addEventListener("change", async () => {
      const found = payeeByText(K, payee.value);
      (await family()).usualBox(K, usual, found?.id, (items) => {
        v.items.push(...items);
        drawItems();
        // An empty amount becomes the items' total.
        if (!amount.value.trim())
          amount.value = (v.items.reduce((a, it) => a + (it.price_minor || 0), 0) / 100).toFixed(2);
        K.ui.toast(`${items.length} item${items.length === 1 ? "" : "s"} added`);
      });
    });
  const payeeList = h(
    "datalist",
    { id: "money-payees-ff" },
    d.payees.filter((p) => !p.hidden).map((p) => h("option", { value: p.name })),
  );
  const kindNow = () => (v.type === "income" ? "income" : "expense");
  let picked = src.category_id || null;
  const cat = categoryLookup(K, {
    kind: kindNow,
    get: () => picked,
    set: (id) => (picked = id),
  });
  const person = h(
    "select",
    { "aria-label": "Who spent it" },
    h("option", { value: "" }, "— no one —"),
    (d.people || [])
      .filter((p) => p.role === "adult")
      .map((p) => h("option", { value: p.id, selected: p.id === src.person_id }, p.display_name)),
  );
  const status = h(
    "select",
    { "aria-label": "Status" },
    ["cleared", "pending", "reconciled"].map((s) =>
      h(
        "option",
        { value: s, selected: s === (src.status || "cleared") },
        s[0].toUpperCase() + s.slice(1),
      ),
    ),
  );
  const note = h("textarea", { rows: 2, "aria-label": "Note" });
  note.value = src.note || "";
  const description = h("input", {
    value: src.description || "",
    placeholder: "As on the statement or receipt",
    "aria-label": "Bank wording",
  });
  const finish = h("input", { type: "checkbox", checked: !!src.to_finish });
  const shared = h("input", {
    type: "number",
    min: 1,
    max: 20,
    value: src.shared_with || "",
    placeholder: "No one",
    "aria-label": "Split equally with",
  });
  const tagLook = tagLookup(K, v);
  const drawTags = tagLook.draw;
  const splitBox = h("div.money-splits");
  const drawSplits = () =>
    fill(
      splitBox,
      ...v.splits.map((s, i) =>
        h(
          "div.row",
          h(
            "select",
            {
              "aria-label": "Part category",
              onchange: (e) => (s.category_id = e.target.value || null),
            },
            K.catOptions(v.type === "income" ? "income" : "expense", s.category_id),
          ),
          h("input", {
            inputmode: "decimal",
            value: s.amount_minor ? (s.amount_minor / 100).toFixed(2) : "",
            "aria-label": "Part amount",
            oninput: (e) => (s.amount_minor = K.toMinor(e.target.value)),
          }),
          h(
            "button.link",
            {
              type: "button",
              "aria-label": "Remove part",
              onclick: () => {
                v.splits.splice(i, 1);
                drawSplits();
              },
            },
            "✕",
          ),
        ),
      ),
      h(
        "button.link",
        {
          type: "button",
          onclick: () => {
            v.splits.push({ category_id: null, amount_minor: null });
            drawSplits();
          },
        },
        v.splits.length ? "+ Another part" : "Split across categories",
      ),
    );
  // Return and warranty dates.
  const returnBy = h("input", {
    type: "date",
    value: src.return_by || "",
    "aria-label": "Return by",
  });
  const warranty = h("input", {
    type: "date",
    value: src.warranty_until || "",
    "aria-label": "Warranty until",
  });
  const quickDates = (input, options) =>
    h(
      "div.money-chips",
      options.map(([label, fn]) =>
        h(
          "button.chip",
          { type: "button", onclick: () => (input.value = fn(date.value || K.today())) },
          label,
        ),
      ),
      h("button.chip", { type: "button", onclick: () => (input.value = "") }, "None"),
    );
  const itemsBox = h("div.money-items");
  const drawItems = () =>
    fill(
      itemsBox,
      ...v.items.map((it, i) =>
        h(
          "div.row",
          h("input", {
            value: it.name,
            "aria-label": "Item",
            oninput: (e) => (it.name = e.target.value),
          }),
          h("input", {
            inputmode: "decimal",
            value: it.price_minor != null ? (it.price_minor / 100).toFixed(2) : "",
            "aria-label": "Price",
            oninput: (e) => (it.price_minor = K.toMinor(e.target.value)),
          }),
          h(
            "button.link",
            {
              type: "button",
              "aria-label": "Remove item",
              onclick: () => {
                v.items.splice(i, 1);
                drawItems();
              },
            },
            "✕",
          ),
        ),
      ),
      h(
        "button.link",
        {
          type: "button",
          onclick: () => {
            v.items.push({ name: "", price_minor: null });
            drawItems();
          },
        },
        "+ Item price",
      ),
    );
  // Receipts.
  const receipts = h("div.money-receipts");
  const drawReceipts = async () => {
    if (!t) return fill(receipts, h("p.muted", "Add receipt photos after saving."));
    const r = await K.mapi("GET", `txns/${t.id}/receipts`).catch(() => ({ receipts: [] }));
    const thumbs = await Promise.all(
      r.receipts.map(async (x) => {
        let shown;
        if (x.mime === "application/json") {
          const rec = await K.mapi("GET", `receipts/${x.id}`).catch(() => null);
          shown = rec ? receiptRecordView(K, rec) : h("span", "Receipt record");
        } else {
          const url = await K.blobUrl(`receipts/${x.id}`).catch(() => null);
          shown = url ? h("img", { src: url, alt: "Receipt photo" }) : h("span", "Photo");
        }
        return h(
          "div.money-receipt",
          shown,
          h(
            "button.link.danger",
            {
              type: "button",
              onclick: async () => {
                await K.mapi("DELETE", `receipts/${x.id}`);
                drawReceipts();
              },
            },
            "Remove",
          ),
        );
      }),
    );
    const pick = h("input", {
      type: "file",
      accept: "image/*",
      hidden: true,
      onchange: async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        const blob = await smallBlob((await prepareReceipt(K, f)).clean);
        await K.upload(`txns/${t.id}/receipts`, blob).catch((err) => K.ui.toast(err.message));
        drawReceipts();
      },
    });
    fill(
      receipts,
      ...thumbs,
      pick,
      h("button.link", { type: "button", onclick: () => pick.click() }, "+ Receipt photo"),
    );
  };

  const rows = {
    sign: h("div", h("label", "Direction"), sign),
    to: h("div", h("label", "To account"), toAcc),
    received: h("div", h("label", "Amount received (another currency)"), received),
    cat: h("div", h("label", "Category"), cat.el, splitBox),
    payee: h("div", h("label", "Payee"), payee, payeeList, usual),
    foreign: h(
      "div",
      h("label", "Spent abroad: the amount there"),
      h("div.row", original, originalCur),
    ),
  };
  // The amount received only matters when the two accounts are in different currencies.
  const currencyOf = (sel) => K.byId(d.accounts, sel.value)?.currency;
  const sameMoney = () => currencyOf(account) === currencyOf(toAcc);
  for (const sel of [account, toAcc])
    sel.addEventListener("change", () => {
      rows.received.hidden = v.type !== "transfer" || sameMoney();
    });
  const shape = () => {
    for (const b of typeTabs.children)
      b.setAttribute("aria-pressed", String(b.textContent.toLowerCase() === v.type));
    rows.sign.hidden = v.type !== "adjustment";
    rows.to.hidden = v.type !== "transfer";
    rows.received.hidden = v.type !== "transfer" || sameMoney();
    rows.cat.hidden = v.type === "transfer" || v.type === "adjustment";
    rows.payee.hidden = v.type === "transfer";
    if (picked && K.byId(K.data().categories, picked)?.kind !== kindNow()) picked = null;
    cat.draw();
    drawSplits();
  };

  async function save() {
    let m = K.calc(amount.value);
    if (m === null && amount.value.trim()) throw new Error("Check the amount");
    m = m || 0;
    if (!m && !finish.checked) throw new Error("Enter the amount, or tick To finish later");
    if (v.type === "adjustment") m *= Number(sign.value);
    let payeeId = null;
    const pName = payee.value.trim();
    if (pName && v.type !== "transfer") {
      const found = payeeByText(K, pName);
      payeeId = found
        ? found.id
        : (
            await K.mapi("POST", "payees", {
              name: pName,
              kind: v.type === "income" ? "payer" : "payee",
            })
          ).id;
    }
    const used = v.splits.filter((s) => s.amount_minor);
    const items = v.items.filter((it) => it.name.trim() && it.price_minor != null);
    const body = {
      type: v.type,
      account_id: account.value,
      amount_minor: m,
      date: date.value,
      note: note.value.trim() || null,
      description: description.value.trim() || null,
      status: status.value,
      person_id: person.value || null,
      tags: v.tags,
      to_finish: finish.checked,
      shared_with: shared.value ? Number(shared.value) : null,
      return_by: returnBy.value || null,
      warranty_until: warranty.value || null,
      items: items.length
        ? items.map((it) => ({
            name: it.name.trim(),
            price_minor: it.price_minor,
            category_id: it.category_id ?? null,
          }))
        : null,
      original_minor: original.value.trim() ? K.toMinor(original.value) : null,
      original_currency: originalCur.value.trim() ? originalCur.value.trim().toUpperCase() : null,
      ...(v.type === "transfer"
        ? {
            transfer_account_id: toAcc.value,
            received_minor:
              received.value.trim() && !sameMoney() ? K.toMinor(received.value) : null,
            category_id: null,
            splits: [],
          }
        : { payee_id: payeeId, transfer_account_id: null, received_minor: null }),
      ...(v.type === "expense" || v.type === "income"
        ? used.length
          ? {
              splits: used.map((s) => ({
                category_id: s.category_id,
                amount_minor: s.amount_minor,
                ...(s.note ? { note: s.note } : {}),
              })),
              category_id: null,
            }
          : { category_id: picked, splits: [] }
        : {}),
    };
    return t ? K.edit(`txns/${t.id}`, asForm(t), body) : K.mapi("POST", "txns", body);
  }

  const reconciled = t?.status === "reconciled";
  // What's rarely needed is folded away, unless this entry has some of it.
  const extra = [
    "original_minor",
    "shared_with",
    "return_by",
    "warranty_until",
    "items",
    "to_finish",
  ].some((k) => src[k]);
  const act = (label, onclick) => h("button", { type: "button", onclick }, label);
  K.ui.openSheet(
    h(
      "h1",
      t
        ? t.to_finish
          ? "Finish this entry"
          : "Edit entry"
        : copyOf
          ? "Copy of an entry"
          : "New entry",
    ),
    reconciled
      ? h("p.muted", "Reconciled with a statement. Change the status to Cleared to edit it.")
      : null,
    typeTabs,
    h(
      "div.money-form",
      h("div", h("label", "Amount"), amount),
      h("div", h("label", "Account"), account),
      rows.sign,
      rows.to,
      rows.received,
      h("div", h("label", "Date"), date),
      rows.payee,
    ),
    rows.cat,
    h("label", "Tags"),
    tagLook.el,
    h("label", "Note"),
    note,
    receipts,
    h(
      "details.money-more",
      { open: reconciled || extra },
      h("summary", "More details"),
      h(
        "div.money-form",
        h("div", h("label", "Who spent it"), person),
        h("div", h("label", "Status"), status),
        rows.foreign,
        h("div", h("label", "Split equally with this many others"), shared),
        h(
          "div",
          h("label", "Return by"),
          returnBy,
          quickDates(returnBy, [
            ["14 days", (x) => addDays(x, 14)],
            ["28 days", (x) => addDays(x, 28)],
            ["30 days", (x) => addDays(x, 30)],
          ]),
        ),
        h(
          "div",
          h("label", "Warranty until"),
          warranty,
          quickDates(warranty, [
            ["1 year", (x) => addYears(x, 1)],
            ["2 years", (x) => addYears(x, 2)],
          ]),
        ),
      ),
      h("label", "Bank or receipt wording"),
      description,
      h("label", "Item prices"),
      itemsBox,
      h("label.check", finish, "To finish later"),
    ),
    t
      ? h(
          "div.money-form-acts",
          act("Copy as new", () =>
            fullForm(K, null, {
              ...t,
              tags: v.tags,
              splits: v.splits,
              items: v.items,
              to_finish: 0,
              status: "cleared",
            }),
          ),
          t.type === "expense"
            ? [
                act("Split this bill", async () => (await family()).splitSheet(K, t)),
                act("Claim it from work", async () => (await family()).claimFromTxn(K, t)),
              ]
            : null,
          h(
            "select",
            {
              "aria-label": "Make it repeat",
              onchange: (e) =>
                e.target.value &&
                K.act(
                  () => K.mapi("POST", `txns/${t.id}/repeat`, { every: e.target.value }),
                  "Repeat made",
                ),
            },
            h("option", { value: "" }, "Make it repeat…"),
            h("option", { value: "week" }, "Every week"),
            h("option", { value: "month" }, "Every month"),
            h("option", { value: "year" }, "Every year"),
          ),
        )
      : null,
    h(
      "div.row.money-save",
      h(
        "button.primary",
        { type: "button", onclick: () => K.act(save, t ? "Entry saved" : "Entry added") },
        "Save",
      ),
      t
        ? h(
            "button.danger",
            {
              type: "button",
              onclick: () => K.act(() => K.mapi("DELETE", `txns/${t.id}`), "Entry deleted"),
            },
            "Delete",
          )
        : null,
    ),
  );
  drawTags();
  drawItems();
  drawReceipts();
  shape();
}

// ---------- to finish later ----------

export async function finishView(K, body) {
  const { h } = K.ui;
  const r = await K.mapi("GET", "txns?to_finish=1&limit=200");
  K.put(
    body,
    h(
      "section.card",
      h("h2", "To finish"),
      h(
        "p.muted",
        "Quick ones saved with only a photo, or an amount and who was paid. Tap one to finish it.",
      ),
      h(
        "ul.list",
        r.txns.length ? r.txns.map((t) => K.txnRow(t)) : h("li.empty", "Nothing to finish."),
      ),
    ),
    h(
      "div.row",
      h("button.primary", { type: "button", onclick: () => quickAdd(K, {}) }, "+ Quick entry"),
      h("button", { type: "button", onclick: () => quickPhoto(K) }, "📷 Photo only"),
    ),
  );
}

/** Save with only a photo, to finish later. */
function quickPhoto(K) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.capture = "environment";
  input.onchange = async () => {
    const f = input.files[0];
    if (!f) return;
    try {
      const acc =
        sessionStorage.getItem(LAST_ACCOUNT) || K.data().accounts.find((a) => !a.archived)?.id;
      const t = await K.mapi("POST", "txns", {
        type: "expense",
        account_id: acc,
        to_finish: true,
        date: K.today(),
        source: "receipt",
      });
      const c = await canvasOf(f);
      const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.7));
      await K.upload(`txns/${t.id}/receipts`, blob);
      await K.reload();
      K.ui.toast("Kept to finish later");
    } catch (e) {
      K.ui.toast(e.message);
    }
  };
  input.click();
}

// ---------- entries: search, filters and bulk edit ----------

export async function entriesView(K, body) {
  const { h } = K.ui;
  const d = K.data();
  // Kept while on this screen, so saving an entry doesn't lose the search.
  const f = (K.keep().entries ??= {
    q: "",
    account_id: "",
    category_id: "",
    tag_id: "",
    person_id: "",
    status: "",
    source: "",
    from: "",
    to: "",
  });
  const selected = new Set();
  const list = h("ul.list");
  // Laptop: column headings that sort what's loaded, and arrow keys to move between rows.
  let sortBy = null;
  const sortRows = (i) => {
    const dir = sortBy && sortBy[0] === i ? -sortBy[1] : i === 0 || i === 4 ? -1 : 1;
    sortBy = [i, dir];
    const rows = [...list.querySelectorAll(":scope > li.item")];
    rows.sort((a, b) => {
      const x = JSON.parse(a.dataset.sort || "[]")[i];
      const y = JSON.parse(b.dataset.sort || "[]")[i];
      return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
    list.append(...rows);
    for (const b of thead.querySelectorAll("button"))
      b.setAttribute(
        "aria-label",
        b.textContent +
          (Number(b.dataset.i) === i ? `, sorted ${dir > 0 ? "low to high" : "high to low"}` : ""),
      );
  };
  const thead = h(
    "div.money-thead",
    h("span"),
    [
      ["Date", 0],
      ["Payee", 1],
      ["Category", 2],
      ["Account", 3],
      ["Note and tags", -1],
      ["Amount", 4],
    ].map(([label, i]) =>
      i < 0
        ? h("span", label)
        : h(
            "button",
            {
              type: "button",
              "data-i": i,
              class: i === 4 ? "num" : "",
              onclick: () => sortRows(i),
            },
            label,
          ),
    ),
  );
  list.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const row = e.target.closest?.("li.item");
    const to = row && (e.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling);
    if (to) {
      e.preventDefault();
      to.querySelector('.title[role="button"]')?.focus();
    }
  });
  const count = h("span.muted");
  let next = null;
  const more = h(
    "button.link",
    { type: "button", hidden: true, onclick: () => load(false) },
    "Older entries",
  );
  const bar = h("div.money-bulkbar", { hidden: true });
  const query = () =>
    Object.entries(f)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("&");
  async function load(fresh = true) {
    if (fresh) {
      next = null;
      list.replaceChildren();
    }
    const r = await K.mapi(
      "GET",
      `txns?limit=100&${query()}${next ? `&before=${encodeURIComponent(next)}` : ""}`,
    );
    K.put(
      list,
      r.txns.map((t) => {
        const row = K.txnRow(t);
        const box = h("input", {
          type: "checkbox",
          class: "money-select",
          checked: selected.has(t.id),
          "aria-label": `Choose ${[".title", ".money-amt"].map((x) => row.querySelector(x)?.textContent).join(", ")}`,
          onclick: (e) => e.stopPropagation(),
          onchange: (e) => {
            if (e.target.checked) selected.add(t.id);
            else selected.delete(t.id);
            drawBar();
          },
        });
        row.prepend(box);
        // The row holds a tick box, so its title is the button, not the whole row (which still
        // opens the entry when it's tapped).
        for (const a of ["role", "tabindex"]) row.removeAttribute(a);
        const title = row.querySelector(".title");
        title.setAttribute("role", "button");
        title.tabIndex = 0;
        return row;
      }),
    );
    if (!list.children.length) list.append(h("li.empty", "Nothing found."));
    next = r.next;
    more.hidden = !next;
  }
  const drawBar = () => {
    bar.hidden = !selected.size;
    count.textContent = selected.size ? `${selected.size} chosen` : "";
  };
  const bulk = (payload, done) =>
    K.act(async () => {
      const r = await K.mapi("POST", "txns/bulk", { ids: [...selected], ...payload });
      selected.clear();
      return r;
    }, done);
  const pickThen = (label, options, fn) => {
    const sel = h(
      "select",
      { "aria-label": label },
      h("option", { value: "" }, `${label}…`),
      options,
    );
    sel.addEventListener("change", () => {
      if (sel.value) fn(sel.value === "__none" ? null : sel.value);
      sel.value = "";
    });
    return sel;
  };
  bar.append(
    count,
    searchPick(K, {
      label: "Set category",
      items: () => everyCategory(K),
      none: "No category",
      set: (v) => bulk({ set: { category_id: v } }, "Category set"),
    }),
    searchPick(K, {
      label: "Add tag",
      items: () => named(d.tags),
      set: (v) => bulk({ add_tags: [v] }, "Tag added"),
    }),
    searchPick(K, {
      label: "Remove tag",
      items: () => named(d.tags),
      set: (v) => bulk({ remove_tags: [v] }, "Tag removed"),
    }),
    searchPick(K, {
      label: "Set payee",
      items: () => named(d.payees),
      set: (v) => bulk({ set: { payee_id: v } }, "Payee set"),
    }),
    pickThen(
      "Account",
      d.accounts.filter((a) => !a.archived).map((a) => h("option", { value: a.id }, a.name)),
      (v) => bulk({ set: { account_id: v } }, "Account set"),
    ),
    pickThen(
      "Person",
      (d.people || [])
        .filter((p) => p.role === "adult")
        .map((p) => h("option", { value: p.id }, p.display_name)),
      (v) => bulk({ set: { person_id: v } }, "Person set"),
    ),
    pickThen(
      "Status",
      ["cleared", "pending"].map((s) => h("option", { value: s }, s)),
      (v) => bulk({ set: { status: v } }, "Status set"),
    ),
    h(
      "button.danger",
      {
        type: "button",
        onclick: () =>
          confirm(`Delete ${selected.size} entries? You can undo it straight after.`) &&
          bulk({ delete: true }, "Deleted"),
      },
      "Delete",
    ),
  );
  const search = h("input", {
    type: "search",
    value: f.q,
    placeholder: "Search payee, note, amount, category or tag",
    "aria-label": "Search entries",
  });
  let timer = 0;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      f.q = search.value.trim();
      load();
    }, 250);
  });
  const filterSel = (key, label, options) => {
    const s = h(
      "select",
      {
        "aria-label": label,
        onchange: (e) => {
          f[key] = e.target.value;
          load();
        },
      },
      h("option", { value: "" }, label),
      options,
    );
    s.value = f[key];
    return s;
  };
  const dateF = (key, label) =>
    h("input", {
      type: "date",
      value: f[key],
      "aria-label": label,
      onchange: (e) => {
        f[key] = e.target.value;
        load();
      },
    });
  K.put(
    body,
    h(
      "section.card.money-entries",
      search,
      h(
        "details",
        { open: Object.entries(f).some(([k, v]) => k !== "q" && v) },
        h("summary", "Filters"),
        h(
          "div.money-filters",
          filterSel(
            "account_id",
            "Any account",
            d.accounts.map((a) => h("option", { value: a.id }, a.name)),
          ),
          searchPick(K, {
            label: "Any category",
            items: () => everyCategory(K),
            get: () => f.category_id,
            set: (v) => ((f.category_id = v), load()),
          }),
          searchPick(K, {
            label: "Any tag",
            items: () => named(d.tags),
            get: () => f.tag_id,
            set: (v) => ((f.tag_id = v), load()),
          }),
          filterSel(
            "person_id",
            "Anyone",
            (d.people || []).map((p) => h("option", { value: p.id }, p.display_name)),
          ),
          filterSel(
            "status",
            "Any status",
            ["cleared", "pending", "reconciled"].map((s) => h("option", { value: s }, s)),
          ),
          filterSel(
            "source",
            "Any source",
            ["manual", "voice", "receipt", "import", "recurring"].map((s) =>
              h("option", { value: s }, s),
            ),
          ),
          h("label", "From"),
          dateF("from", "From"),
          h("label", "To"),
          dateF("to", "To"),
        ),
        h(
          "button.link",
          {
            type: "button",
            onclick: async () => {
              // Every entry that matches the filters, as one CSV.
              const all = [];
              for (let before = null; ;) {
                const r = await K.mapi(
                  "GET",
                  `txns?limit=200&${query()}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
                );
                all.push(...r.txns);
                if (!r.next) break;
                before = r.next;
              }
              const m = await import(/* @vite-ignore */ IMPORT_JS);
              m.exportCsv(K, all, `openbaya-entries-${K.today()}.csv`);
            },
          },
          "Download these as CSV",
        ),
      ),
      bar,
      thead,
      list,
      more,
    ),
    h("button.primary.money-add", { type: "button", onclick: () => quickAdd(K, {}) }, "+ Entry"),
  );
  await load();
}

// ---------- the money calendar ----------

/** £69.85 as £70; currencies without pence stay as they are. */
function wholeOf(K, minor, currency) {
  const s = K.fmt(minor, currency);
  return /\.\d\d$/.test(s) ? K.fmt(Math.round(minor / 100) * 100, currency).slice(0, -3) : s;
}

export async function calendarView(K, body) {
  const { h } = K.ui;
  const d = K.data();
  let month = sessionStorage.getItem("openbaya.money.calMonth") || K.today().slice(0, 7);
  const box = h("section.card.money-cal");
  const dayBox = h("section.card", { hidden: true });
  async function drawMonth() {
    sessionStorage.setItem("openbaya.money.calMonth", month);
    const r = await K.mapi("GET", `calendar?month=${month}`);
    const byDay = new Map(r.days.map((x) => [x.date, x]));
    const bills = new Map();
    for (const b of r.bills) bills.set(b.date, [...(bills.get(b.date) || []), b]);
    const max = Math.max(1, ...r.days.map((x) => x.spent));
    const first = new Date(`${month}-01T12:00:00Z`);
    const lead = (first.getUTCDay() + 6) % 7; // weeks start on Monday
    const days = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const today = K.today();
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h("div.money-cal-cell.blank"));
    for (let day = 1; day <= days; day++) {
      const date = `${month}-${String(day).padStart(2, "0")}`;
      const x = byDay.get(date);
      const past = date < today;
      const mark = x?.income ? "•" : !x && past ? "?" : x && !x.spent && past ? "✓" : "";
      const due = bills.get(date);
      cells.push(
        h(
          "button.money-cal-cell",
          {
            type: "button",
            style: `--shade: ${x ? (x.spent / max).toFixed(2) : 0}`,
            class: `money-cal-cell${date === today ? " today" : ""}`,
            "aria-label": `${dayLabel(date)}: ${x ? `spent ${K.fmt(x.spent, r.currency)}` : past ? "nothing entered" : ""}${due ? `, ${due.length} bill(s) to come` : ""}`,
            onclick: () => showDay(date, due),
          },
          h("span.n", String(day)),
          mark ? h("span.mark", mark) : null,
          due && date >= today ? h("span.bill", "◦") : null,
          x?.spent
            ? h(
                "span.amt",
                h("span.full", K.fmt(x.spent, r.currency).replace(/\.00$/, "")),
                // seven columns on a phone have room for whole pounds only
                h("span.short", wholeOf(K, x.spent, r.currency)),
              )
            : null,
        ),
      );
    }
    const label = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const step = (n) => {
      const m = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n, 1));
      month = m.toISOString().slice(0, 7);
      dayBox.hidden = true;
      drawMonth();
    };
    const total = r.days.reduce((a, x) => a + x.spent, 0);
    fill(
      box,
      h(
        "div.money-cal-head",
        h(
          "button",
          { type: "button", "aria-label": "Previous month", onclick: () => step(-1) },
          "‹",
        ),
        h("h2", label),
        h("button", { type: "button", "aria-label": "Next month", onclick: () => step(1) }, "›"),
      ),
      h(
        "p.muted",
        `Spent ${K.fmt(total, r.currency)}. Stronger colour: more spent. • income · ◦ bill to come · ? nothing entered · ✓ no spending`,
      ),
      h(
        "div.money-cal-grid",
        ["M", "T", "W", "T", "F", "S", "S"].map((x) => h("div.money-cal-dow", x)),
        cells,
      ),
    );
  }
  async function showDay(date, due) {
    const r = await K.mapi("GET", `txns?from=${date}&to=${date}&limit=200`);
    dayBox.hidden = false;
    fill(
      dayBox,
      h("h2", dayLabel(date)),
      h(
        "ul.list",
        r.txns.length ? r.txns.map((t) => K.txnRow(t)) : h("li.empty", "Nothing entered."),
      ),
      due?.length
        ? [
            h("h3", "Bills to come"),
            h(
              "ul.list",
              due.map((b) =>
                h(
                  "li.item",
                  h(
                    "div.main",
                    h("div.title", K.byId(d.payees, b.payee_id)?.name || b.type),
                    h("div.meta", K.fmt(b.amount_minor, K.base())),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () =>
                        K.act(() => K.mapi("POST", `recurring/${b.recurring_id}/add`, {}), "Added"),
                    },
                    "Add now",
                  ),
                ),
              ),
            ),
          ]
        : null,
      h(
        "button.link",
        { type: "button", onclick: () => quickAdd(K, { date }) },
        "+ Entry on this day",
      ),
    );
    dayBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  K.put(body, box, dayBox);
  await drawMonth();
}

// ---------- account detail and reconciling ----------

function sparkline(K, months, currency) {
  const w = 300;
  const hgt = 60;
  if (!months.length) return null;
  const vals = months.map((m) => m.balance_minor);
  const lo = Math.min(...vals, 0);
  const hi = Math.max(...vals, 0);
  const span = hi - lo || 1;
  const pts = vals.map(
    (v, i) =>
      `${((i / Math.max(1, vals.length - 1)) * w).toFixed(1)},${(hgt - ((v - lo) / span) * hgt).toFixed(1)}`,
  );
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hgt}`);
  svg.setAttribute("class", "money-spark");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    `Balance over the last ${months.length} months, from ${K.fmt(vals[0], currency)} to ${K.fmt(vals.at(-1), currency)}`,
  );
  const zero = document.createElementNS(ns, "line");
  const zy = (hgt - ((0 - lo) / span) * hgt).toFixed(1);
  for (const [k, val] of Object.entries({ x1: 0, x2: w, y1: zy, y2: zy, class: "zero" }))
    zero.setAttribute(k, val);
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("points", pts.join(" "));
  svg.append(zero, line);
  return svg;
}

export async function accountView(K, a) {
  const { h } = K.ui;
  const d = K.data();
  const list = h("ul.list", h("li.empty", "Loading…"));
  const extra = h("div");
  if (["credit_card", "loan", "mortgage"].includes(a.type))
    import(/* @vite-ignore */ PLAN_JS).then((m) => m.accountPanel(K, a, extra)).catch(() => null);
  const idx = d.accounts.findIndex((x) => x.id === a.id);
  const move = (dir) =>
    K.act(async () => {
      const order = d.accounts.filter((x) => !x.archived);
      const i = order.findIndex((x) => x.id === a.id);
      const j = i + dir;
      if (j < 0 || j >= order.length) return null;
      [order[i], order[j]] = [order[j], order[i]];
      for (const [n, acc] of order.entries())
        if (acc.sort !== n) await K.mapi("PATCH", `accounts/${acc.id}`, { sort: n });
      return null;
    }, "Moved");
  K.ui.openSheet(
    h("h1", a.name),
    K.hideAmounts(h("p.money-big", K.fmt(a.balance_minor, a.currency))),
    K.hideAmounts(extra),
    h(
      "div.row",
      h(
        "button.primary",
        { type: "button", onclick: () => quickAdd(K, { account_id: a.id }) },
        "+ Entry",
      ),
      h("button", { type: "button", onclick: () => reconcileSheet(K, a) }, "Reconcile"),
    ),
    h(
      "div.row",
      h("button", { type: "button", onclick: () => K.openAccountForm(a) }, "Edit"),
      h(
        "button",
        { type: "button", "aria-label": "Move up", disabled: idx <= 0, onclick: () => move(-1) },
        "↑",
      ),
      h("button", { type: "button", "aria-label": "Move down", onclick: () => move(1) }, "↓"),
    ),
    h("h2", "Latest entries"),
    list,
  );
  try {
    const [r, tr] = await Promise.all([
      K.mapi("GET", `txns?account_id=${encodeURIComponent(a.id)}&limit=50`),
      K.mapi("GET", `accounts/${a.id}/trend`),
    ]);
    fill(
      list,
      ...(r.txns.length
        ? r.txns.map((t) => K.txnRow(t, a.id))
        : [h("li.empty", "No entries yet.")]),
    );
    K.put(
      extra,
      sparkline(K, tr.months, a.currency),
      tr.card
        ? h(
            "p.muted",
            `Card used: ${K.fmt(tr.card.used_minor, a.currency)} of ${K.fmt(tr.card.limit_minor, a.currency)}`,
          )
        : null,
      tr.loan
        ? h(
            "div.money-progress",
            h("div", {
              style: {
                width: `${Math.round((1 - tr.loan.left_minor / tr.loan.borrowed_minor) * 100)}%`,
              },
            }),
            h(
              "span",
              `${K.fmt(tr.loan.borrowed_minor - tr.loan.left_minor, a.currency)} paid of ${K.fmt(tr.loan.borrowed_minor, a.currency)}`,
            ),
          )
        : null,
      tr.upcoming.length
        ? [
            h("h2", "Coming up"),
            h(
              "ul.list",
              tr.upcoming.map((u) =>
                h(
                  "li.item",
                  h(
                    "div.main",
                    h(
                      "div.title",
                      K.byId(d.payees, u.template.payee_id)?.name ||
                        u.template.note ||
                        u.template.type,
                    ),
                    h("div.meta", `${dayLabel(u.next_date)} · every ${u.every}`),
                  ),
                  h("div.money-amt", K.fmt(u.template.amount_minor, a.currency)),
                ),
              ),
            ),
          ]
        : null,
    );
  } catch (e) {
    fill(list, h("li.error", e.message));
  }
}

async function reconcileSheet(K, a) {
  const { h } = K.ui;
  const stDate = h("input", { type: "date", value: K.today(), "aria-label": "Statement date" });
  const closing = h("input", {
    inputmode: "decimal",
    placeholder: "Closing balance on the statement",
    "aria-label": "Closing balance",
  });
  const diff = h("p.money-diff", { "aria-live": "polite" });
  const list = h("ul.list");
  let start = 0;
  let txns = [];
  const ticked = new Set();
  const effect = (t) =>
    t.account_id === a.id
      ? t.type === "income" || t.type === "adjustment"
        ? t.amount_minor
        : -t.amount_minor
      : (t.received_minor ?? t.amount_minor);
  const drawDiff = () => {
    const target = K.toMinor(closing.value);
    const sum = start + txns.filter((t) => ticked.has(t.id)).reduce((s, t) => s + effect(t), 0);
    if (target === null) {
      diff.textContent = `Ticked balance ${K.fmt(sum, a.currency)}`;
      finishBtn.disabled = true;
      return;
    }
    const left = target - sum;
    diff.textContent =
      left === 0 ? "Difference 0.00: ready to finish" : `Difference ${K.fmt(left, a.currency)}`;
    diff.classList.toggle("ok", left === 0);
    finishBtn.disabled = left !== 0;
  };
  const loadOpen = async () => {
    const r = await K.mapi("GET", `reconcile/${a.id}?to=${stDate.value}`);
    start = r.start_minor;
    txns = r.txns;
    for (const id of [...ticked]) if (!txns.some((t) => t.id === id)) ticked.delete(id);
    fill(
      list,
      ...(txns.length
        ? txns.map((t) =>
            h(
              "li.item",
              h(
                "label.check",
                h("input", {
                  type: "checkbox",
                  checked: ticked.has(t.id),
                  onchange: (e) => {
                    if (e.target.checked) ticked.add(t.id);
                    else ticked.delete(t.id);
                    drawDiff();
                  },
                }),
                `${dayLabel(t.date)} · ${t.private ? "Private transfer" : K.byId(K.data().payees, t.payee_id)?.name || t.note || t.type}`,
              ),
              h(
                "div",
                { class: effect(t) < 0 ? "money-amt neg" : "money-amt" },
                K.fmt(effect(t), a.currency),
              ),
            ),
          )
        : [h("li.empty", "Nothing open up to that date.")]),
    );
    drawDiff();
  };
  const finishBtn = h(
    "button.primary",
    {
      type: "button",
      disabled: true,
      onclick: () =>
        K.act(
          () =>
            K.mapi("POST", `reconcile/${a.id}`, {
              statement_date: stDate.value,
              closing_minor: K.toMinor(closing.value),
              ids: [...ticked],
            }),
          "Reconciled",
        ),
    },
    "Finish",
  );
  stDate.addEventListener("change", loadOpen);
  closing.addEventListener("input", drawDiff);
  K.ui.openSheet(
    h("h1", `Reconcile ${a.name}`),
    h(
      "p.muted",
      "Tick each entry that's on the statement until the difference is zero. Reconciled entries are then protected from accidental edits.",
    ),
    h("label", "Statement date"),
    stDate,
    h("label", "Closing balance"),
    closing,
    diff,
    list,
    finishBtn,
  );
  await loadOpen();
}

// ---------- merges, rules ----------

export function mergeCategorySheet(K, c) {
  const { h } = K.ui;
  const sel = h(
    "select",
    { "aria-label": "Merge into" },
    K.catOptions(c.kind, null)
      .flat(Infinity)
      .filter((o) => o.value !== c.id),
  );
  K.ui.openSheet(
    h("h1", `Merge ${c.name}`),
    h(
      "p.muted",
      "Its entries, parts, sub-categories, payee rules, repeats and budget move to the category you choose, and it goes. One Undo puts it all back.",
    ),
    h("label", "Into"),
    sel,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () =>
          sel.value &&
          K.act(() => K.mapi("POST", `categories/${c.id}/merge`, { into: sel.value }), "Merged"),
      },
      "Merge",
    ),
  );
}

export function mergePayeeSheet(K, p) {
  const { h } = K.ui;
  const sel = h(
    "select",
    { "aria-label": "Merge into" },
    h("option", { value: "" }, "Choose…"),
    K.data()
      .payees.filter((x) => x.id !== p.id)
      .map((x) => h("option", { value: x.id }, x.name)),
  );
  K.ui.openSheet(
    h("h1", `Merge ${p.name}`),
    h(
      "p.muted",
      "Its entries and rules move to the payee you choose, and its name is kept as another name for it (so statements still match).",
    ),
    h("label", "Into"),
    sel,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () =>
          sel.value &&
          K.act(() => K.mapi("POST", `payees/${p.id}/merge`, { into: sel.value }), "Merged"),
      },
      "Merge",
    ),
  );
}

export async function rulesCard(K) {
  const { h } = K.ui;
  const d = K.data();
  const r = await K.mapi("GET", "rules").catch(() => ({ rules: [] }));
  const open = (rule) => {
    const contains = h("input", {
      value: rule?.contains || "",
      placeholder: "e.g. HILLTOP",
      "aria-label": "Wording contains",
    });
    const payee = h(
      "select",
      { "aria-label": "Payee" },
      h("option", { value: "" }, "— any —"),
      d.payees.map((p) => h("option", { value: p.id, selected: p.id === rule?.payee_id }, p.name)),
    );
    const cat = h(
      "select",
      { "aria-label": "Category" },
      K.catOptions("expense", rule?.category_id),
      K.catOptions("income", rule?.category_id).slice(1),
    );
    if (!rule?.category_id) cat.value = "";
    K.ui.openSheet(
      h("h1", rule ? "Edit rule" : "New rule"),
      h(
        "p.muted",
        "When the bank's or receipt's wording contains these words, it's this payee, in this category.",
      ),
      h("label", "Wording contains"),
      contains,
      h("label", "Payee"),
      payee,
      h("label", "Category"),
      cat,
      h(
        "button.primary",
        {
          type: "button",
          onclick: () => {
            const b = {
              contains: contains.value.trim(),
              payee_id: payee.value || null,
              category_id: cat.value || null,
            };
            K.act(
              () => (rule ? K.mapi("PATCH", `rules/${rule.id}`, b) : K.mapi("POST", "rules", b)),
              "Rule saved",
            );
          },
        },
        "Save",
      ),
      rule
        ? h(
            "button.danger",
            {
              type: "button",
              onclick: () => K.act(() => K.mapi("DELETE", `rules/${rule.id}`), "Rule removed"),
            },
            "Remove rule",
          )
        : null,
    );
  };
  return h(
    "section.card",
    h("h2", "Payee rules"),
    h(
      "p.muted",
      "“Wording containing X is payee Y in category Z”, used for statements and receipts.",
    ),
    h(
      "ul.list",
      r.rules.length
        ? r.rules.map((x) =>
            h(
              "li.item",
              K.ui.tappable(() => open(x), x.contains),
              h(
                "div.main",
                h("div.title", `“${x.contains}”`),
                h(
                  "div.meta",
                  [K.byId(d.payees, x.payee_id)?.name, K.byId(d.categories, x.category_id)?.name]
                    .filter(Boolean)
                    .join(" · "),
                ),
              ),
            ),
          )
        : h("li.empty", "No rules yet."),
    ),
    h("button.link", { type: "button", onclick: () => open(null) }, "+ Rule"),
  );
}

// ---------- currencies and exchange rates ----------

export async function currenciesView(K, body) {
  const { h } = K.ui;
  const d = K.data();
  const s = d.settings;
  const r = await K.mapi("GET", "rates");
  const cur = h("input", { maxlength: 3, placeholder: "EUR", "aria-label": "Currency" });
  const quote = h("input", { maxlength: 3, value: s.base_currency, "aria-label": "In" });
  const rate = h("input", { inputmode: "decimal", placeholder: "0.85", "aria-label": "Rate" });
  const date = h("input", { type: "date", value: K.today(), "aria-label": "Date" });
  const csv = h("textarea", {
    rows: 4,
    placeholder: "currency,in,date,rate\nEUR,GBP,2026-12-01,0.85",
    "aria-label": "Rates as CSV",
  });
  const main = h("input", { maxlength: 3, value: s.base_currency, "aria-label": "Main currency" });
  const online = h("input", {
    type: "checkbox",
    checked: !!s.rates_online,
    onchange: (e) =>
      K.act(() => K.mapi("PATCH", "settings", { rates_online: e.target.checked }), "Saved"),
  });
  const unconverted = d.net_worth.unconverted.map((id) => K.byId(d.accounts, id)).filter(Boolean);
  K.put(
    body,
    h(
      "section.card",
      h("h2", "Main currency"),
      h(
        "p.muted",
        "Totals and reports are in this currency. Switch it any time; everything is worked out again.",
      ),
      h(
        "div.row",
        main,
        h(
          "button",
          {
            type: "button",
            onclick: () =>
              K.act(
                () =>
                  K.mapi("PATCH", "settings", { base_currency: main.value.trim().toUpperCase() }),
                "Main currency changed",
              ),
          },
          "Switch",
        ),
      ),
      unconverted.length
        ? h(
            "p.money-warn",
            `No rate yet for: ${unconverted.map((a) => `${a.name} (${a.currency})`).join(", ")}. These are left out of totals, never guessed.`,
          )
        : null,
    ),
    h(
      "section.card",
      h("h2", "Add a rate"),
      h("p.muted", "1 of the currency is worth the rate in the other, on that date."),
      h("div.row", cur, quote),
      h("div.row", rate, date),
      h(
        "button.primary",
        {
          type: "button",
          onclick: () =>
            K.act(
              () =>
                K.mapi("PUT", "rates", {
                  rates: [
                    {
                      currency: cur.value.trim().toUpperCase(),
                      quote: quote.value.trim().toUpperCase(),
                      date: date.value,
                      rate: Number(rate.value),
                    },
                  ],
                }),
              "Rate saved",
            ),
        },
        "Save rate",
      ),
      h("h3", "Or paste rates as CSV"),
      csv,
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            const rows = csv.value
              .split(/\r?\n/)
              .map((l) => l.split(/[,;\t]/).map((x) => x.trim()))
              .filter((c) => c.length >= 4 && /^[A-Za-z]{3}$/.test(c[0]))
              .map(([c, q, dt, rt]) => ({
                currency: c.toUpperCase(),
                quote: q.toUpperCase(),
                date: dt,
                rate: Number(rt),
              }));
            if (!rows.length)
              return K.ui.toast("No rates found. One per line: currency,in,date,rate");
            K.act(async () => {
              for (let i = 0; i < rows.length; i += 100)
                await K.mapi("PUT", "rates", { rates: rows.slice(i, i + 100), source: "csv" });
              return null;
            }, `${rows.length} rates saved`);
          },
        },
        "Import CSV",
      ),
    ),
    h(
      "section.card",
      h("h2", "Online rates"),
      h("label.check", online, "Fetch today's rates online (off by default)"),
      h(
        "p.muted",
        "When on, only the currency codes are sent to frankfurter.app, which publishes the European Central Bank's reference rates. Nothing about your money is sent.",
      ),
      s.rates_online
        ? h(
            "button",
            {
              type: "button",
              onclick: () => K.act(() => K.mapi("POST", "rates/refresh"), "Rates updated"),
            },
            "Get today's rates",
          )
        : null,
    ),
    h(
      "section.card",
      h("h2", "Rates kept"),
      h(
        "ul.list",
        r.rates.length
          ? r.rates.map((x) =>
              h(
                "li.item",
                h(
                  "div.main",
                  h("div.title", `1 ${x.currency} = ${x.rate} ${x.quote}`),
                  h("div.meta", `${x.date} · ${x.source}`),
                ),
                h(
                  "button.link.danger",
                  {
                    type: "button",
                    onclick: () =>
                      K.act(
                        () =>
                          K.mapi(
                            "DELETE",
                            `rates?currency=${x.currency}&quote=${x.quote}&date=${x.date}`,
                          ),
                        "Rate removed",
                      ),
                  },
                  "Remove",
                ),
              ),
            )
          : h("li.empty", "No rates yet."),
      ),
    ),
  );
}

// ---------- repeats due ----------

export function dueCard(K) {
  const { h } = K.ui;
  const d = K.data();
  if (!d.due?.length && !d.to_finish && !d.waiting?.n) return null;
  return h(
    "section.card.money-due",
    d.waiting?.n
      ? h(
          "button.link",
          { type: "button", onclick: () => K.setView("data") },
          `🧾 ${d.waiting.n} ${d.waiting.n === 1 ? "receipt" : "receipts"} waiting for the statement, ${K.fmt(d.waiting.minor, K.base())}`,
        )
      : null,
    d.to_finish
      ? h(
          "button.link",
          { type: "button", onclick: () => K.setView("finish") },
          `📝 ${d.to_finish} to finish`,
        )
      : null,
    d.due?.length
      ? [
          h("h2", "Due"),
          h(
            "ul.list",
            d.due.map((r) => {
              const a = K.byId(d.accounts, r.template.account_id);
              return h(
                "li.item",
                h(
                  "div.main",
                  h(
                    "div.title",
                    K.byId(d.payees, r.template.payee_id)?.name ||
                      r.template.note ||
                      r.template.type,
                  ),
                  h("div.meta", `${dayLabel(r.next_date)} · ${a?.name || ""}`),
                ),
                h("div.money-amt", K.fmt(r.template.amount_minor, a?.currency || K.base())),
                h(
                  "button",
                  {
                    type: "button",
                    onclick: () =>
                      K.act(() => K.mapi("POST", `recurring/${r.id}/add`, {}), "Added"),
                  },
                  "Add",
                ),
                h(
                  "button.link",
                  {
                    type: "button",
                    onclick: () =>
                      K.act(
                        () => K.mapi("PATCH", `recurring/${r.id}`, { next_date: nextAfter(r) }),
                        "Skipped",
                      ),
                  },
                  "Skip",
                ),
              );
            }),
          ),
        ]
      : null,
  );
}

function nextAfter(r) {
  const d = new Date(`${r.next_date}T12:00:00Z`);
  if (r.every === "week") d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + (r.every === "year" ? 12 : 1));
  return d.toISOString().slice(0, 10);
}

/** replaceChildren that skips null, undefined and false (otherwise they show as "null"). */
function fill(el, ...nodes) {
  el.replaceChildren(
    ...nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false),
  );
}

/** Tags for an entry: search them, picked ones as chips. `v.tags` holds the ids. */
export function tagLookup(K, v) {
  const look = lookup(K, {
    placeholder: "Search tags",
    label: "Tags",
    items: () =>
      K.data()
        .tags.filter((t) => !t.hidden || v.tags.includes(t.id))
        .map((t) => ({ id: t.id, label: t.name, icon: "#" })),
    picked: () => v.tags,
    pick: (id) => {
      if (!v.tags.includes(id)) v.tags = [...v.tags, id];
      look.draw();
    },
    unpick: (id) => {
      v.tags = v.tags.filter((x) => x !== id);
      look.draw();
    },
    create: async (name) => {
      try {
        const t = await K.mapi("POST", "tags", { name });
        await K.refreshData();
        v.tags = [...v.tags, t.id];
      } catch (e) {
        K.ui.toast(e.message);
      }
      look.draw();
    },
    quick: 0,
  });
  return look;
}

/** An account: buttons on a phone; on a laptop one small box, with the list a click away. */
function accountPicker(K, label, accounts, selected, onPick) {
  if (!matchMedia("(min-width: 900px)").matches)
    return chipRow(
      K,
      accounts.map((a) => [a.id, a.name]),
      selected,
      onPick,
    );
  const look = lookup(K, {
    placeholder: "Search accounts",
    label,
    single: true,
    needed: true,
    items: () => accounts.map((a) => ({ id: a.id, label: a.name, icon: "" })),
    picked: () => (selected ? [selected] : []),
    pick: (id) => {
      selected = id;
      look.draw();
      onPick(id);
    },
    quick: 0,
  });
  look.draw();
  look.el.set = (id) => {
    selected = id;
    look.draw();
  };
  return look.el;
}

/** Searching a list to filter by, or to set on the chosen entries. `none` offers having none. */
function searchPick(K, { label, placeholder = label, items, get = () => "", set, none }) {
  const all = () => [
    ...(none ? [{ id: "__none", label: none, icon: "∅" }] : []),
    ...items().map((x) => ({ icon: "", ...x })),
  ];
  const look = lookup(K, {
    placeholder,
    label,
    single: true,
    items: all,
    picked: () => (get() ? [get()] : []),
    pick: (id) => (set(id === "__none" ? null : id), look.draw()),
    unpick: () => (set(""), look.draw()),
    quick: 0,
  });
  look.draw();
  look.el.classList.add("money-pick");
  return look.el;
}
const named = (list) => list.map((x) => ({ id: x.id, label: x.name }));
const everyCategory = (K) => [...rankedCategories(K, "expense"), ...rankedCategories(K, "income")];

/** One category, searched for; the most used are one tap away. */
export function categoryLookup(K, { kind, get, set, quick = 5 }) {
  const kinds = () => [kind()].flat();
  const look = lookup(K, {
    placeholder: "Search categories",
    label: "Category",
    single: true,
    items: () => {
      const list = kinds().flatMap((k) => rankedCategories(K, k));
      // A hidden category an old entry still has is shown, just not offered.
      const c = get() && !list.some((x) => x.id === get()) && K.byId(K.data().categories, get());
      return c ? [...list, { ...c, label: c.name, icon: c.icon || "" }] : list;
    },
    picked: () => (get() ? [get()] : []),
    pick: (id) => (set(id), look.draw()),
    unpick: () => (set(null), look.draw()),
    create: async (name) => {
      const id = await newCategoryOnTheSpot(K, kinds()[0], name).catch(
        (e) => (K.ui.toast(e.message), null),
      );
      if (id) set(id);
      look.draw();
    },
    quick,
  });
  return look;
}

/**
 * A search box for picking from a list: what's picked shows as chips with ✕, typing lists matches,
 * and the first few (most used) stay one tap away.
 */
function lookup(K, o) {
  const { h } = K.ui;
  const chosen = h("div.money-chips");
  const quick = h("div.money-chips.money-quick");
  const list = h("ul.money-lookup-list", { role: "listbox", hidden: true });
  const input = h("input", {
    type: "search",
    placeholder: o.placeholder,
    "aria-label": o.label,
    autocomplete: "off",
    oninput: () => drawList(),
    onfocus: () => drawList(),
    onkeydown: (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        list.querySelector("button")?.click();
      } else if (e.key === "Escape") list.hidden = true;
    },
  });
  input.addEventListener("blur", () =>
    setTimeout(() => {
      list.hidden = true;
      if (o.needed) draw(); // nothing new picked: the one there stays
    }, 150),
  );
  const take = (id) => {
    input.value = "";
    list.hidden = true;
    o.pick(id);
  };
  function drawList() {
    const q = input.value.trim().toLowerCase();
    const items = o.items();
    const have = new Set(o.picked());
    const hits = items
      .filter((c) => !have.has(c.id) && (!q || c.label.toLowerCase().includes(q)))
      .slice(0, 8);
    fill(
      list,
      ...hits.map((c) =>
        h(
          "li",
          h(
            "button",
            {
              type: "button",
              role: "option",
              onmousedown: (e) => e.preventDefault(),
              onclick: () => take(c.id),
            },
            c.icon === "" ? null : h("span", { "aria-hidden": "true" }, c.icon || "•"),
            c.label,
          ),
        ),
      ),
      o.create && q && !items.some((c) => c.label.toLowerCase() === q)
        ? h(
            "li",
            h(
              "button.new",
              {
                type: "button",
                onmousedown: (e) => e.preventDefault(),
                onclick: () => {
                  const name = input.value.trim();
                  input.value = "";
                  list.hidden = true;
                  o.create(name);
                },
              },
              `+ New "${input.value.trim()}"`,
            ),
          )
        : null,
      !hits.length && !(o.create && q) ? h("li.muted", "Nothing matches") : null,
    );
    list.hidden = document.activeElement !== input && !q;
  }
  function draw() {
    const items = o.items();
    const ids = o.picked();
    fill(
      chosen,
      ...ids.map((id) => {
        const c = items.find((x) => x.id === id);
        if (o.needed)
          return h(
            "button.chip.on",
            {
              type: "button",
              "aria-label": `${o.label}: ${c?.label || "none"}. Change`,
              onclick: () => {
                chosen.hidden = true;
                box.hidden = false;
                input.focus();
              },
            },
            c?.label || "—",
            h("span.x", { "aria-hidden": "true" }, " ▾"),
          );
        return h(
          "button.chip.on",
          { type: "button", "aria-label": `Remove ${c?.label || ""}`, onclick: () => o.unpick(id) },
          c?.icon && c.icon !== "#" ? `${c.icon} ` : "",
          c?.label || "—",
          h("span.x", { "aria-hidden": "true" }, " ✕"),
        );
      }),
    );
    fill(
      quick,
      ...(ids.length && o.quick
        ? []
        : items.filter((c) => !ids.includes(c.id)).slice(0, o.quick)
      ).map((c) =>
        h(
          "button.chip",
          { type: "button", onclick: () => take(c.id) },
          `${c.icon || ""} ${c.label}`,
        ),
      ),
    );
    // Only one can be chosen: once it is, there's nothing to search for until it's taken off.
    chosen.hidden = false;
    box.hidden = !!(o.single && ids.length);
    if (!list.hidden) drawList();
  }
  const box = h("div.money-lookup-in", input, list);
  return { el: h("div.money-lookup", chosen, box, quick), draw };
}
