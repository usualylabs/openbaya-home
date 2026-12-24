// M16 Money: owed and owing, split a bill, work claims. Loaded when first opened.

const KINDS = [
  ["lent", "Owed to you", "Lent"],
  ["borrowed", "You owe", "Borrowed"],
  ["claim", "Work claims", "Work claim"],
];

const isHolding = (a) => {
  try {
    return !!JSON.parse(a.meta || "{}").holding;
  } catch {
    return false;
  }
};
/** The family's own accounts (not the holding ones), as <option>s. */
function ownAccounts(K, currency = null) {
  const { h } = K.ui;
  return K.data()
    .accounts.filter((a) => !a.archived && !isHolding(a) && (!currency || a.currency === currency))
    .map((a) => h("option", { value: a.id }, `${a.name} (${a.currency})`));
}

/** The same sums as the hub: shares that always add up exactly. */
export function splitAmounts(total, parts, mode) {
  if (mode === "amount") return parts.map((p) => p.amount_minor ?? 0);
  const w = parts.map((p) => (mode === "equal" ? 1 : Math.max(0, Number(p.shares) || 0)));
  const sum = w.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || !(total > 0)) return parts.map(() => 0);
  const exact = w.map((v) => (total * v) / sum);
  const out = exact.map(Math.floor);
  let spare = total - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, r: v - Math.floor(v) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; spare > 0; k = (k + 1) % order.length, spare--) out[order[k].i] += 1;
  return out;
}

/** What to send the other person. */
export function shareText(K, r) {
  const f = (m) => K.fmt(m, r.currency);
  const what = r.note ? ` for ${r.note}` : "";
  const head =
    r.kind === "borrowed"
      ? `I owe ${r.who} ${f(r.left_minor)}${what} (from ${r.date}).`
      : r.kind === "claim"
        ? `Expenses to claim from ${r.who}: ${f(r.left_minor)}${what} (from ${r.date}).`
        : `${r.who}, you owe me ${f(r.left_minor)}${what} (from ${r.date}).`;
  return r.settled_minor
    ? `${head} Paid so far: ${f(r.settled_minor)} of ${f(r.amount_minor)}.`
    : head;
}

async function share(K, r) {
  const text = shareText(K, r);
  if (navigator.share) return navigator.share({ text }).catch(() => null);
  await navigator.clipboard?.writeText(text);
  K.ui.toast("Copied, ready to paste");
}

// ---------- the Owed screen ----------

export async function owedView(K, body) {
  const { h } = K.ui;
  const r = await K.mapi("GET", "ious");
  const open = r.ious.filter((x) => x.status === "open" || x.status === "claimed");
  const done = r.ious.filter((x) => !(x.status === "open" || x.status === "claimed"));
  const totals = (kind) => {
    const by = {};
    for (const x of open.filter((x) => x.kind === kind))
      by[x.currency] = (by[x.currency] || 0) + x.left_minor;
    return (
      Object.entries(by)
        .map(([c, v]) => K.fmt(v, c))
        .join(" + ") || K.fmt(0, K.base())
    );
  };
  const row = (x) =>
    h(
      "li.money-owed",
      h("div.row", h("strong", x.who), h("span", K.fmt(x.left_minor, x.currency))),
      h(
        "div.muted",
        [
          x.note,
          K.day(x.date),
          x.status === "claimed" ? `claimed ${K.day(x.claimed_on)}` : null,
          x.settled_minor ? `${K.fmt(x.settled_minor, x.currency)} paid so far` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
      x.nudge
        ? h(
            "div.money-nudge",
            x.kind === "claim"
              ? "⏰ Over 30 days: worth chasing"
              : "⏰ Two weeks or more: a gentle reminder?",
          )
        : null,
      h(
        "div.row.money-owed-actions",
        h(
          "button",
          { type: "button", onclick: () => settleSheet(K, x) },
          x.kind === "borrowed" ? "Paid back" : "Got paid",
        ),
        x.kind === "claim" && x.status === "open"
          ? h(
              "button",
              {
                type: "button",
                onclick: () =>
                  K.act(
                    () => K.mapi("POST", `ious/${x.id}/claimed`, { date: K.today() }),
                    "Marked as claimed",
                  ),
              },
              "Claimed",
            )
          : null,
        h("button", { type: "button", onclick: () => share(K, x) }, "Share"),
        h(
          "button.link",
          {
            type: "button",
            onclick: () => {
              if (
                confirm(
                  x.kind === "borrowed"
                    ? `Did ${x.who} say not to pay it back?`
                    : `Write off what ${x.who} still owes? It will count as spending.`,
                )
              )
                K.act(() => K.mapi("POST", `ious/${x.id}/write-off`, {}), "Written off");
            },
          },
          "Write off",
        ),
      ),
    );
  K.put(
    body,
    h(
      "section.card",
      h("h2", "Owed and owing"),
      h(
        "div.money-summary-grid",
        KINDS.map(([k, label]) => h("div", h("div.muted", label), h("strong", totals(k)))),
      ),
      h(
        "div.row.money-owed-actions",
        KINDS.map(([k, , add]) =>
          h("button", { type: "button", onclick: () => newSheet(K, k) }, `+ ${add}`),
        ),
      ),
      h(
        "p.muted",
        "Split a bill or claim an expense from work from the entry itself: open it and tap Split this bill or Claim it from work.",
      ),
    ),
    KINDS.map(([k, label]) => {
      const list = open.filter((x) => x.kind === k);
      return list.length
        ? h("section.card", h("h2", label), h("ul.money-list", list.map(row)))
        : null;
    }),
    done.length
      ? h(
          "details.card",
          h("summary", `Settled (${done.length})`),
          h(
            "ul.money-list",
            done
              .slice(0, 50)
              .map((x) =>
                h(
                  "li.row",
                  h("span", `${x.who} · ${x.note || KINDS.find((k) => k[0] === x.kind)[2]}`),
                  h(
                    "span.muted",
                    `${K.fmt(x.amount_minor, x.currency)} · ${x.status === "written_off" ? "written off" : K.day(x.settled_on)}`,
                  ),
                ),
              ),
          ),
        )
      : null,
  );
}

function newSheet(K, kind) {
  const { h } = K.ui;
  const who = h("input", {
    placeholder: kind === "claim" ? "Employer" : "Who",
    "aria-label": "Who",
  });
  const amount = h("input", { inputmode: "decimal", placeholder: "0.00", "aria-label": "Amount" });
  const acct = h("select", { "aria-label": "Account" }, ownAccounts(K));
  const date = h("input", { type: "date", value: K.today(), "aria-label": "Date" });
  const note = h("input", { placeholder: "What for (optional)", "aria-label": "What for" });
  const title = { lent: "Lend money", borrowed: "Borrow money", claim: "A work expense to claim" }[
    kind
  ];
  K.ui.openSheet(
    h("h1", title),
    h("label", kind === "claim" ? "Claim from" : kind === "lent" ? "Lent to" : "Borrowed from"),
    who,
    h("label", "Amount"),
    amount,
    h("label", kind === "borrowed" ? "Into" : "From"),
    acct,
    h("label", "Date"),
    date,
    h("label", "What for"),
    note,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const m = K.toMinor(amount.value);
          if (!who.value.trim() || !m || m <= 0) return K.ui.toast("Add who and an amount");
          K.act(
            () =>
              K.mapi("POST", "ious", {
                kind,
                who: who.value.trim(),
                amount_minor: m,
                account_id: acct.value,
                date: date.value,
                note: note.value.trim() || undefined,
              }),
            "Saved",
          );
        },
      },
      "Save",
    ),
  );
}

function settleSheet(K, x) {
  const { h } = K.ui;
  const amount = h("input", {
    inputmode: "decimal",
    value: (x.left_minor / 100).toFixed(2),
    "aria-label": "Amount",
  });
  const acct = h("select", { "aria-label": "Account" }, ownAccounts(K, x.currency));
  const date = h("input", { type: "date", value: K.today(), "aria-label": "Date" });
  K.ui.openSheet(
    h("h1", x.kind === "borrowed" ? `Paid ${x.who} back` : `${x.who} paid back`),
    h("p.muted", `${K.fmt(x.left_minor, x.currency)} left. Change the amount for part of it.`),
    h("label", "Amount"),
    amount,
    h("label", x.kind === "borrowed" ? "From" : "Into"),
    acct,
    h("label", "Date"),
    date,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const m = K.toMinor(amount.value);
          if (!m || m <= 0 || m > x.left_minor)
            return K.ui.toast(`Between 0.01 and ${(x.left_minor / 100).toFixed(2)}`);
          K.act(
            () =>
              K.mapi("POST", `ious/${x.id}/settle`, {
                amount_minor: m,
                account_id: acct.value,
                date: date.value,
              }),
            m === x.left_minor ? "Settled" : "Part payment saved",
          );
        },
      },
      "Save",
    ),
  );
}

// ---------- from an entry ----------

/** Split this bill: equally, by shares or by amounts; your share stays your spending. */
export function splitSheet(K, t) {
  const { h } = K.ui;
  const cur = K.byId(K.data().accounts, t.account_id)?.currency || K.base();
  const mode = h(
    "select",
    { "aria-label": "How to split" },
    [
      ["equal", "Equally"],
      ["shares", "By shares"],
      ["amount", "By amounts"],
    ].map(([v, l]) => h("option", { value: v }, l)),
  );
  const people = [];
  const list = h("div");
  const total = h("p.muted");
  const person = (name, fixed = false) => {
    const who = h("input", {
      value: name,
      placeholder: "Name",
      "aria-label": "Name",
      disabled: fixed,
    });
    const val = h("input", {
      inputmode: "decimal",
      "aria-label": "Share or amount",
      style: "max-width:7em",
    });
    const out = h("span.muted", { style: "min-width:5em;text-align:right" });
    const p = { who, val, out, fixed };
    for (const el of [who, val]) el.addEventListener("input", draw);
    people.push(p);
    return p;
  };
  person("Me", true);
  person("");
  person("");
  function read() {
    const m = mode.value;
    return people.map((p) =>
      m === "amount"
        ? { amount_minor: K.toMinor(p.val.value) ?? 0 }
        : m === "shares"
          ? { shares: Number(p.val.value) || 0 }
          : {},
    );
  }
  function draw() {
    const m = mode.value;
    const active = people.filter((p) => p.fixed || p.who.value.trim());
    const parts = splitAmounts(
      t.amount_minor,
      read().filter((_, i) => active.includes(people[i])),
      m,
    );
    let i = 0;
    for (const p of people) {
      p.val.hidden = m === "equal";
      p.val.placeholder = m === "shares" ? "1" : "0.00";
      p.out.textContent = active.includes(p) ? K.fmt(parts[i++], cur) : "";
    }
    const sum = parts.reduce((a, b) => a + b, 0);
    total.textContent =
      m === "amount" && sum !== t.amount_minor
        ? `Adds up to ${K.fmt(sum, cur)}: needs to be ${K.fmt(t.amount_minor, cur)}`
        : `Your share stays your spending; the rest goes to "Owed to me".`;
    list.replaceChildren(...people.map((p) => h("div.row", p.who, p.val, p.out)));
  }
  mode.addEventListener("change", draw);
  draw();
  K.ui.openSheet(
    h("h1", "Split this bill"),
    h("p.muted", `${t.note || "Entry"} · ${K.fmt(t.amount_minor, cur)} · ${K.day(t.date)}`),
    mode,
    list,
    h("button.link", { type: "button", onclick: () => (person(""), draw()) }, "+ Another person"),
    total,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const all = read();
          const chosen = people
            .map((p, i) => ({ p, v: all[i] }))
            .filter(({ p }) => !p.fixed && p.who.value.trim());
          if (!chosen.length) return K.ui.toast("Add who you're splitting with");
          K.act(
            () =>
              K.mapi("POST", "split", {
                txn_id: t.id,
                mode: mode.value,
                me: all[0],
                people: chosen.map(({ p, v }) => ({ who: p.who.value.trim(), ...v })),
              }),
            "Split saved",
          );
        },
      },
      "Split it",
    ),
  );
}

/** Claim it from work: the entry leaves spending and waits in "Work claims". */
export async function claimFromTxn(K, t) {
  const who = await K.ask("Claim it from work", {
    label: "Employer",
    value: localStorage.getItem("openbaya.money.employer") || "",
    hint: "It leaves your spending and waits under Owed, in Work claims.",
    button: "Claim it",
  });
  localStorage.setItem("openbaya.money.employer", who);
  K.act(
    () => K.mapi("POST", "ious", { kind: "claim", who, txn_id: t.id }),
    "Waiting in Work claims",
  );
}

// ---------- returns and warranties ----------

/** A receipt photo, fetched with this phone's keys, shown in a sheet. */
async function showReceipt(K, id) {
  const res = await fetch(`/api/v0/money/receipts/${id}`, {
    headers: {
      authorization: `Bearer ${K.ui.token()}`,
      "x-money-session": sessionStorage.getItem("openbaya.money.session") || "",
    },
  });
  if (!res.ok) return K.ui.toast("Couldn't open the receipt");
  const url = URL.createObjectURL(await res.blob());
  K.ui.openSheet(
    K.ui.h("h1", "Receipt"),
    K.ui.h("img", { src: url, alt: "Receipt", style: "max-width:100%" }),
  );
}

function returnedSheet(K, x) {
  const { h } = K.ui;
  const amount = h("input", {
    inputmode: "decimal",
    value: (x.amount_minor / 100).toFixed(2),
    "aria-label": "Refund",
  });
  const acct = h("select", { "aria-label": "Refund into" }, ownAccounts(K, x.currency));
  acct.value = x.account_id;
  K.ui.openSheet(
    h("h1", `Returned: ${x.note || x.payee || "purchase"}`),
    h("label", "Refund (leave empty if it hasn't come yet)"),
    amount,
    h("label", "Into"),
    acct,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const m = amount.value.trim() ? K.toMinor(amount.value) : null;
          if (amount.value.trim() && !(m > 0)) return K.ui.toast("Check the refund amount");
          K.act(
            () =>
              K.mapi("POST", `txns/${x.id}/return`, {
                state: "returned",
                ...(m ? { refund_minor: m, account_id: acct.value, date: K.today() } : {}),
              }),
            m ? "Returned, refund added" : "Marked as returned",
          );
        },
      },
      "Save",
    ),
  );
}

const leftWords = (n) => (n === 0 ? "today" : n === 1 ? "1 day left" : `${n} days left`);

function returnRow(K, x) {
  const { h } = K.ui;
  return h(
    "li.money-owed",
    h(
      "div.row",
      h("strong", x.note || x.payee || "A purchase"),
      h("span", K.fmt(x.amount_minor, x.currency)),
    ),
    h(
      "div.muted",
      [
        x.payee && x.note ? x.payee : null,
        `bought ${K.day(x.date)}`,
        x.return_days !== null
          ? `return by ${K.day(x.return_by)} (${leftWords(x.return_days)})`
          : null,
        x.warranty_until ? `warranty until ${K.day(x.warranty_until)}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    x.soon ? h("div.money-nudge", `⏰ ${leftWords(x.return_days)} to return it`) : null,
    h(
      "div.row.money-owed-actions",
      x.return_days !== null
        ? [
            h("button", { type: "button", onclick: () => returnedSheet(K, x) }, "Returned"),
            h(
              "button",
              {
                type: "button",
                onclick: () =>
                  K.act(() => K.mapi("POST", `txns/${x.id}/return`, { state: "kept" }), "Kept"),
              },
              "Keep",
            ),
          ]
        : null,
      x.receipt_id
        ? h("button", { type: "button", onclick: () => showReceipt(K, x.receipt_id) }, "🧾 Receipt")
        : null,
    ),
  );
}

export async function returnsView(K, body) {
  const { h } = K.ui;
  const r = await K.mapi("GET", "returns");
  const returns = r.items.filter((x) => x.return_days !== null);
  const warranties = r.items.filter((x) => x.return_days === null);
  K.put(
    body,
    h(
      "section.card",
      h("h2", "Returns"),
      returns.length
        ? h(
            "ul.money-list",
            returns.map((x) => returnRow(K, x)),
          )
        : h(
            "p.muted",
            "Nothing waiting to go back. Add a return date to a purchase and it shows here, with a reminder three days before.",
          ),
    ),
    warranties.length
      ? h(
          "section.card",
          h("h2", "Warranties"),
          h(
            "ul.money-list",
            warranties.map((x) => returnRow(K, x)),
          ),
        )
      : null,
  );
}

/** On Money's home: returns due within three days, and anyone owing for two weeks or more. */
export async function reminderCard(K, box) {
  const { h } = K.ui;
  const [ret, owed] = await Promise.all([
    K.mapi("GET", "returns").catch(() => ({ items: [] })),
    K.mapi("GET", "ious").catch(() => ({ ious: [] })),
  ]);
  const soon = ret.items.filter((x) => x.soon);
  const nudge = owed.ious.filter((x) => x.nudge);
  if (!soon.length && !nudge.length) return;
  const go = (view) => () => K.setView(view);
  K.put(
    box,
    h(
      "section.card.money-plan-home",
      h("h2", "Don't forget"),
      h(
        "ul.money-list",
        soon.map((x) =>
          h(
            "li",
            h(
              "button.link",
              { type: "button", onclick: go("returns") },
              `↩️ Return ${x.note || x.payee || "a purchase"}: ${leftWords(x.return_days)}`,
            ),
          ),
        ),
        nudge
          .slice(0, 3)
          .map((x) =>
            h(
              "li",
              h(
                "button.link",
                { type: "button", onclick: go("owed") },
                x.kind === "borrowed"
                  ? `🤝 You owe ${x.who} ${K.fmt(x.left_minor, x.currency)}`
                  : x.kind === "claim"
                    ? `🤝 Claim ${K.fmt(x.left_minor, x.currency)} from ${x.who}`
                    : `🤝 ${x.who} owes ${K.fmt(x.left_minor, x.currency)}`,
              ),
            ),
          ),
      ),
    ),
  );
}

// ---------- the usual items at a shop ----------

/**
 * Under the payee on a new entry: the shop's usual items at their latest prices. Tick, change a
 * price, then Add; ☆ always offers an item, ✕ never offers it again.
 */
export async function usualBox(K, box, payeeId, addItems) {
  const { h } = K.ui;
  box.replaceChildren();
  if (!payeeId) return;
  const r = await K.mapi("GET", `payees/${payeeId}/usual`).catch(() => null);
  if (!r?.items?.length) return;
  const rows = r.items.map((it) => {
    const tick = h("input", { type: "checkbox", checked: true, "aria-label": `Add ${it.name}` });
    const price = h("input", {
      inputmode: "decimal",
      value: (it.price_minor / 100).toFixed(2),
      "aria-label": `Price of ${it.name}`,
      style: "max-width:6em",
    });
    const pref = (choice, label, title) =>
      h(
        "button.link",
        {
          type: "button",
          title,
          "aria-label": `${title}: ${it.name}`,
          onclick: async () => {
            await K.mapi("PUT", `payees/${payeeId}/usual`, {
              name: it.name,
              choice: it.choice === choice ? null : choice,
            });
            usualBox(K, box, payeeId, addItems);
          },
        },
        label,
      );
    return {
      it,
      tick,
      price,
      el: h(
        "div.row.money-usual",
        h("label.check", tick, it.name),
        price,
        pref("always", it.choice === "always" ? "★" : "☆", "Always offer"),
        pref("never", "✕", "Never offer"),
      ),
    };
  });
  box.replaceChildren(
    h(
      "details.money-usual-box",
      { open: true },
      h("summary", `Usual here (${rows.length})`),
      rows.map((x) => x.el),
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            const chosen = rows
              .filter((x) => x.tick.checked && K.toMinor(x.price.value) > 0)
              .map((x) => ({
                name: x.it.name,
                price_minor: K.toMinor(x.price.value),
                category_id: x.it.category_id,
              }));
            if (!chosen.length) return;
            addItems(chosen);
            box.replaceChildren();
          },
        },
        "Add the ticked items",
      ),
    ),
  );
}

// ---------- reminders (each adult's own) ----------

const REMINDER_KINDS = [
  ["bills", "Bills due today or tomorrow"],
  ["budget", "Budget lines near or over"],
  ["cards", "Credit card payments due"],
  ["pot", "The bills pot running short"],
  ["goals", "Goals: what to put away, on the 1st"],
  ["returns", "Returns three days before the date"],
  ["owed", "Money owed to you, or that you owe (weekly)"],
  ["claims", "Work claims not paid back yet (weekly)"],
  ["daily", "8pm, on days nothing was added"],
  ["weekly", "Sunday 6pm summary"],
];

/** In Money's settings: which reminders come to this adult's own phones. */
export async function remindersCard(K, box) {
  const { h } = K.ui;
  const r = await K.mapi("GET", "reminders");
  const save = (msg = "Saved") =>
    K.mapi("PUT", "reminders", { on: r.on, hour: r.hour, details: r.details })
      .then(() => K.ui.toast(msg))
      .catch((e) => K.ui.toast(e.message));
  const hour = h(
    "select",
    { "aria-label": "Reminder time", onchange: (e) => ((r.hour = Number(e.target.value)), save()) },
    Array.from({ length: 18 }, (_, i) => i + 5).map((n) =>
      h("option", { value: n, selected: n === r.hour }, `${String(n).padStart(2, "0")}:00`),
    ),
  );
  K.put(
    box,
    h(
      "section.card",
      h("h2", "Reminders"),
      r.phones
        ? h("p.muted", "Sent only to your own Money phones, never to the TV or the Echos.")
        : h(
            "p.warn",
            "Turn on notifications for this phone first (Family tab → Turn on notifications), then they can come here.",
          ),
      REMINDER_KINDS.map(([k, label]) =>
        h(
          "label.check",
          h("input", {
            type: "checkbox",
            checked: !!r.on[k],
            onchange: (e) => ((r.on[k] = e.target.checked), save()),
          }),
          label,
        ),
      ),
      h("label", "Send the day's reminders at", hour),
      h(
        "label.check",
        h("input", {
          type: "checkbox",
          checked: r.details,
          onchange: (e) => ((r.details = e.target.checked), save()),
        }),
        "Show names and amounts on the lock screen",
      ),
      h(
        "p.muted",
        'Off: the notification only says how many things there are, e.g. "2 things to look at: a bill and a return".',
      ),
    ),
  );
}
