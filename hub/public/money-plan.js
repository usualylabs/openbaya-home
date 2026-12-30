// M14 Money: planning screens. Budget (with plan ahead and period close), the annual grid,
// repeats and spotted regular payments, subscriptions, the forecast, goals, round-ups, the bills
// pot and no-spend days; a summary card for Money's home and card/loan panels on accounts.
// K is money.js's toolbox: ui (h, toast, openSheet…), mapi, data(), act, reload, fmt…

const TABS = [
  ["budget", "Budget"],
  ["grid", "Year"],
  ["repeats", "Repeats"],
  ["subs", "Subscriptions"],
  ["forecast", "Forecast"],
  ["goals", "Goals"],
  ["saving", "Round-ups & pot"],
  ["debt", "Debt plan"],
];
const EVERY = [
  ["week", "Every week"],
  ["fortnight", "Every 2 weeks"],
  ["month", "Every month"],
  ["quarter", "Every 3 months"],
  ["year", "Every year"],
  ["last_working_day", "Last working day"],
];
const MODES = [
  ["remind", "Remind me"],
  ["post", "Add it by itself"],
  ["suggest", "Suggest it"],
];
const KINDS = [
  ["bill", "Bill"],
  ["subscription", "Subscription"],
  ["income", "Income"],
  ["transfer", "Transfer"],
  ["pot", "Bills pot"],
];
let tab = sessionStorage.getItem("openbaya.money.plan") || "budget";

const money = (K, m) => K.fmt(m, K.base());
const pounds = (s) => {
  const v = Math.round(parseFloat(String(s).replace(/[^0-9.\-]/g, "")) * 100);
  return Number.isFinite(v) ? v : null;
};
const sel = (h, options, value, attrs = {}) =>
  h(
    "select",
    attrs,
    options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)),
  );
/** A bar: red only when it's over, amber when it's near or all used. */
const bar = (h, pct, alert) =>
  h(
    "div.money-bar",
    {
      role: "progressbar",
      "aria-label": "Used so far",
      "aria-valuenow": Math.max(0, Math.min(100, pct)),
      "aria-valuemin": 0,
      "aria-valuemax": 100,
      "aria-valuetext": `${pct}%`,
    },
    h("span", {
      class: alert && pct > 100 ? "over" : alert ? "warn" : "",
      style: `width:${Math.min(100, pct)}%`,
    }),
  );
function catName(K, id) {
  const d = K.data();
  const c = d.categories.find((x) => x.id === id);
  if (!c) return "—";
  const p = c.parent_id ? d.categories.find((x) => x.id === c.parent_id) : null;
  return p ? `${p.name} › ${c.name}` : c.name;
}
function targetName(K, l) {
  const d = K.data();
  if (l.target_type === "category") return catName(K, l.target_id);
  if (l.target_type === "tag") return `#${d.tags.find((t) => t.id === l.target_id)?.name ?? "tag"}`;
  if (l.target_type === "group")
    return d.groups?.find((g) => g.id === l.target_id)?.name ?? "Group";
  if (l.target_type === "person")
    return d.people?.find((p) => p.id === l.target_id)?.display_name ?? "Person";
  if (l.target_type === "income") return "Income";
  return "Everything";
}

/** The Plan screen. */
export async function planView(K, body) {
  const { h } = K.ui;
  const content = h("div");
  const nav = h(
    "div.money-tabs",
    { role: "tablist" },
    TABS.map(([v, label]) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": v === tab ? "true" : "false",
          onclick: () => {
            tab = v;
            sessionStorage.setItem("openbaya.money.plan", v);
            planView(K, body);
          },
        },
        label,
      ),
    ),
  );
  fill(body, h("div.money-plan", nav, content));
  const view = { budget, grid, repeats, subs, forecast, goals, saving, debt }[tab] || budget;
  try {
    await view(K, content);
  } catch (e) {
    fill(content, h("p.error", e.message));
  }
}

// ---------- budget ----------

async function budget(K, box, date = K.keep().budget ?? null) {
  const { h } = K.ui;
  K.keep().budget = date; // the period being looked at stays after a save
  const b = await K.mapi("GET", `budget${date ? `?date=${date}` : ""}`);
  const prev = new Date(`${b.period.start}T12:00:00Z`);
  prev.setUTCDate(prev.getUTCDate() - 1);
  const next = new Date(`${b.period.end}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const go = (d) => budget(K, box, d.toISOString().slice(0, 10));
  const spending = b.lines.filter((l) => l.target_type !== "income");
  const o = b.overall;
  fill(
    box,
    h(
      "section.card",
      h(
        "div.row.money-period",
        h(
          "button",
          { type: "button", "aria-label": "Earlier period", onclick: () => go(prev) },
          "‹",
        ),
        h("h2", rangeLabel(b.period.start, b.period.end)),
        h("button", { type: "button", "aria-label": "Later period", onclick: () => go(next) }, "›"),
      ),
      h(
        "p.money-plan-dates",
        b.own_dates ? h("span.muted", "Dates you chose ") : null,
        h("button.link", { type: "button", onclick: () => datesSheet(K, b) }, "Change dates"),
      ),
      b.lines.length
        ? [
            h(
              "div.money-big",
              o.left < 0 ? `${money(K, -o.left)} over` : `${money(K, o.left)} left`,
              h("span.muted", ` of ${money(K, o.available)}`),
            ),
            bar(h, o.used_pct, o.alert),
            h(
              "p.muted",
              `Spent ${money(K, b.spent_minor)}`,
              o.safe_per_day ? ` · safe to spend ${money(K, o.safe_per_day)} a day` : "",
              b.unplanned_minor ? ` · ${money(K, b.unplanned_minor)} not in the plan` : "",
            ),
            b.left_to_assign_minor !== null
              ? h(
                  b.zero_based && b.left_to_assign_minor !== 0 ? "p.warn" : "p",
                  b.left_to_assign_minor >= 0
                    ? `${money(K, b.left_to_assign_minor)} of income still to give a job`
                    : `Planned ${money(K, -b.left_to_assign_minor)} more than income`,
                )
              : null,
          ]
        : h("p.muted", "No plan for this period yet."),
      h(
        "div.row",
        h(
          "button.primary",
          {
            type: "button",
            onclick: () => planAhead(K, b, () => (K.keep().budget = b.period.start)),
          },
          b.lines.length ? "Change the plan" : "Plan this period",
        ),
        b.lines.length
          ? h(
              "button",
              {
                type: "button",
                onclick: () =>
                  closeSheet(K, b, () => (K.keep().budget = next.toISOString().slice(0, 10))),
              },
              "Review and plan next",
            )
          : null,
      ),
    ),
    spending.length
      ? h(
          "section.card",
          h(
            "ul.money-lines",
            spending.map((l) =>
              h(
                "li",
                h(
                  "div.row",
                  h("strong", targetName(K, l)),
                  h(
                    "span",
                    { class: l.left < 0 ? "error" : "" },
                    l.left >= 0 ? `${money(K, l.left)} left` : `${money(K, -l.left)} over`,
                  ),
                ),
                bar(h, l.used_pct, l.alert),
                h(
                  "div.muted",
                  `${money(K, l.spent)} of ${money(K, l.available)}`,
                  l.carried
                    ? ` (${l.carried > 0 ? "+" : "−"}${money(K, Math.abs(l.carried))} carried)`
                    : "",
                  l.safe_per_day !== null && l.left > 0
                    ? ` · ${money(K, l.safe_per_day)} a day`
                    : "",
                ),
              ),
            ),
          ),
        )
      : null,
  );
}

const dayAfter = (s, n) => {
  const d = new Date(`${s}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The first and last day of the period being looked at, instead of pay day to pay day. */
function datesSheet(K, b) {
  const { h } = K.ui;
  const from = h("input", { type: "date", value: b.period.start, "aria-label": "First day" });
  const to = h("input", { type: "date", value: b.period.end, "aria-label": "Last day" });
  const send = (body, said) =>
    K.act(async () => {
      const r = await K.mapi("PUT", "budget/dates", { date: b.period.start, ...body });
      K.keep().budget = r.period.start;
      return r;
    }, said);
  K.ui.openSheet(
    h("h1", "Dates for this plan"),
    h("label", "First day", from),
    h("label", "Last day", to),
    h(
      "p.muted",
      "Everything spent between these dates counts, days already gone too. Its plan comes along, and the period after it starts the next day and runs to your pay day.",
    ),
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          if (!from.value || !to.value) return K.ui.toast("Choose both days");
          if (to.value < from.value) return K.ui.toast("The last day is before the first");
          send({ start: from.value, end: to.value }, "Dates changed");
        },
      },
      "Use these dates",
    ),
    b.own_dates
      ? h(
          "button",
          { type: "button", onclick: () => send({ reset: true }, "Back to pay-day dates") },
          "Back to pay-day dates",
        )
      : null,
    h("p.muted", "To move every period, change your pay day in Money → Settings."),
  );
}

/** Plan ahead: income, then each category, pre-filled; the difference shown as you go. */
function planAhead(K, b, done) {
  const { h } = K.ui;
  const d = K.data();
  const tops = d.categories.filter((c) => c.kind === "expense" && !c.parent_id && !c.hidden);
  const have = new Map(b.lines.map((l) => [`${l.target_type}|${l.target_id}`, l]));
  const income = h("input", {
    inputmode: "decimal",
    value: have.get("income|") ? (have.get("income|").planned_minor / 100).toFixed(2) : "",
    placeholder: "0.00",
    "aria-label": "Income this period",
  });
  const rows = tops.map((c) => {
    const l = have.get(`category|${c.id}`);
    const input = h("input", {
      inputmode: "decimal",
      value: l ? (l.planned_minor / 100).toFixed(2) : "",
      placeholder: "0.00",
      "aria-label": c.name,
      oninput: sum,
    });
    const carry = sel(
      h,
      [
        ["none", "No carry"],
        ["left", "Carry what's left"],
        ["both", "Carry both ways"],
      ],
      l?.carry ?? "none",
      { "aria-label": `Carry for ${c.name}` },
    );
    return { c, input, carry, alerts: l?.alerts };
  });
  // A line for one adult's own spending (person budgets). Children have no Money.
  const adults = (d.people || []).filter((p) => p.role === "adult");
  const personRows = adults.map((p) => {
    const l = have.get(`person|${p.id}`);
    return {
      p,
      carry: l?.carry,
      alerts: l?.alerts,
      input: h("input", {
        inputmode: "decimal",
        value: l ? (l.planned_minor / 100).toFixed(2) : "",
        placeholder: "No limit",
        "aria-label": `${p.display_name}'s own spending`,
      }),
    };
  });
  const left = h("p.money-big");
  function sum() {
    const inc = pounds(income.value) ?? 0;
    const planned = rows.reduce((a, r) => a + (pounds(r.input.value) ?? 0), 0);
    left.textContent = income.value
      ? `${money(K, inc - planned)} left to assign`
      : `${money(K, planned)} planned`;
    left.className = income.value && inc - planned < 0 ? "money-big error" : "money-big";
  }
  income.oninput = sum;
  const method = sel(
    h,
    [
      ["avg3", "3-month average"],
      ["avg6", "6-month average"],
      ["last_period", "Last period"],
      ["last_year", "Same period last year"],
      ["last_plan", "Last plan"],
      ["recurring", "Repeats due"],
      ["dates", "Dates I choose"],
    ],
    "avg3",
    {
      "aria-label": "Fill from",
      onchange: () => (range.hidden = method.value !== "dates"),
    },
  );
  // As many days as this period has, just before it.
  const days = Math.round((Date.parse(b.period.end) - Date.parse(b.period.start)) / 864e5) + 1;
  const from = h("input", {
    type: "date",
    value: dayAfter(b.period.start, -days),
    "aria-label": "Fill from this day",
  });
  const to = h("input", {
    type: "date",
    value: dayAfter(b.period.start, -1),
    "aria-label": "Fill to this day",
  });
  const filled = h("p.muted", { hidden: true });
  const range = h(
    "div",
    { hidden: true },
    h("div.row", h("label", "From", from), h("label", "To", to)),
    h("p.muted", "Uses what was spent between these days."),
  );
  const fill = async () => {
    const own = method.value === "dates";
    if (own && (!from.value || !to.value || to.value < from.value))
      return K.ui.toast("Choose a first and a last day");
    const p = await K.mapi(
      "GET",
      `budget/prefill?date=${b.period.start}&method=${method.value}${own ? `&from=${from.value}&to=${to.value}` : ""}`,
    );
    filled.hidden = !(p.over > 1);
    filled.textContent = `Those days hold about ${p.over} periods of this length, so each amount is the average of one.`;
    const by = new Map(p.lines.map((l) => [l.target_id, l.planned_minor]));
    for (const r of rows) r.input.value = by.get(r.c.id) ? (by.get(r.c.id) / 100).toFixed(2) : "";
    if (p.income_minor) income.value = (p.income_minor / 100).toFixed(2);
    sum();
  };
  sum();
  K.ui.openSheet(
    h("h1", "Plan this period"),
    h("p.muted", rangeLabel(b.period.start, b.period.end)),
    h(
      "div.row",
      h("label", "Fill from ", method),
      h("button", { type: "button", onclick: fill }, "Fill"),
    ),
    range,
    filled,
    h("label", "Income", income),
    h(
      "table.money-table",
      h(
        "tbody",
        rows.map((r) =>
          h(
            "tr",
            h("td", r.c.icon ? `${r.c.icon} ${r.c.name}` : r.c.name),
            h("td", r.input),
            h("td", r.carry),
          ),
        ),
      ),
    ),
    left,
    adults.length
      ? h(
          "details",
          { open: personRows.some((r) => r.input.value) },
          h("summary", "Each adult's own spending (optional)"),
          h(
            "p.muted",
            "Counts what each adult spends (the Who spent it on an entry), whatever the category. Leave empty for no limit.",
          ),
          personRows.map((r) => h("label", r.p.display_name, r.input)),
        )
      : null,
    h(
      "button.primary",
      {
        type: "button",
        onclick: () =>
          K.act(async () => {
            const keep = b.lines.filter(
              (l) =>
                !["category", "income", "person"].includes(l.target_type) ||
                (l.target_type === "category" && !tops.some((c) => c.id === l.target_id)),
            );
            const lines = [
              ...keep.map((l) => ({
                target_type: l.target_type,
                target_id: l.target_id,
                planned_minor: l.planned_minor,
                carry: l.carry,
                alerts: l.alerts,
              })),
              ...rows
                .filter((r) => pounds(r.input.value))
                .map((r) => ({
                  target_type: "category",
                  target_id: r.c.id,
                  planned_minor: pounds(r.input.value),
                  carry: r.carry.value,
                  alerts: r.alerts,
                })),
              ...personRows
                .filter((r) => pounds(r.input.value))
                .map((r) => ({
                  target_type: "person",
                  target_id: r.p.id,
                  planned_minor: pounds(r.input.value),
                  carry: r.carry,
                  alerts: r.alerts,
                })),
              ...(pounds(income.value)
                ? [{ target_type: "income", planned_minor: pounds(income.value) }]
                : []),
            ];
            const r = await K.mapi("PUT", "budget", { date: b.period.start, lines });
            done();
            return r;
          }, "Plan saved"),
      },
      "Save the plan",
    ),
  );
}

/** Period close: each line's difference, then keep, use the actual, or change by a percentage. */
function closeSheet(K, b, done) {
  const { h } = K.ui;
  const rows = b.lines.map((l) => {
    const choice = sel(
      h,
      [
        ["keep", "Keep"],
        ["actual", "Use what was spent"],
        ["percent", "Change by %"],
      ],
      "keep",
      { "aria-label": `Next period for ${targetName(K, l)}` },
    );
    const pct = h("input", { inputmode: "numeric", value: "0", size: 4, "aria-label": "Percent" });
    return { l, choice, pct };
  });
  K.ui.openSheet(
    h("h1", "Review this period"),
    K.hideAmounts(
      h(
        "table.money-table",
        h(
          "thead",
          h(
            "tr",
            h("th", ""),
            h("th", "Planned"),
            h("th", "Spent"),
            h("th", "Difference"),
            h("th", "Next period"),
          ),
        ),
        h(
          "tbody",
          rows.map(({ l, choice, pct }) =>
            h(
              "tr",
              h("td", targetName(K, l)),
              h("td.num", money(K, l.planned_minor)),
              h("td.num", money(K, l.spent)),
              h(
                "td.num",
                { class: l.planned_minor - l.spent < 0 ? "error" : "" },
                money(K, l.planned_minor - l.spent),
              ),
              h("td", choice, " ", pct),
            ),
          ),
        ),
      ),
    ),
    h(
      "button.primary",
      {
        type: "button",
        onclick: () =>
          K.act(async () => {
            const r = await K.mapi("POST", "budget/close", {
              date: b.period.start,
              choices: rows.map(({ l, choice, pct }) => ({
                target_type: l.target_type,
                target_id: l.target_id,
                choice: choice.value,
                pct: Number(pct.value) || 0,
              })),
            });
            done();
            return r;
          }, "Next period planned"),
      },
      "Plan the next period",
    ),
  );
}

// ---------- the annual grid ----------

async function grid(K, box, year = null, mode = null) {
  const { h } = K.ui;
  const keep = K.keep();
  const y = (keep.gridYear = year ?? keep.gridYear ?? Number(K.today().slice(0, 4)));
  mode = keep.gridMode = mode ?? keep.gridMode ?? "planned";
  const g = await K.mapi(
    "GET",
    `budget/grid?year=${y}&mode=${mode === "planned" ? "planned" : "both"}`,
  );
  const d = K.data();
  const cats = d.categories.filter((c) => c.kind === "expense" && !c.parent_id && !c.hidden);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const src = mode === "planned" ? g.planned : g.actual;
  const dirty = new Map();
  const cell = (r, m) => {
    const v = src[cats[r].id]?.[m] ?? 0;
    // With dates of their own, a long period can leave a month where none starts.
    if (mode !== "planned" || !g.months[m]) return h("td.num", v ? (v / 100).toFixed(2) : "");
    return h(
      "td.num",
      {
        contenteditable: "true",
        "data-r": r,
        "data-m": m,
        inputmode: "decimal",
        onblur: (e) => {
          const val = pounds(e.target.textContent || "0") ?? 0;
          change(r, m, val);
          e.target.textContent = val ? (val / 100).toFixed(2) : "";
        },
        onkeydown: (e) => move(e, r, m),
        onpaste: (e) => paste(e, r, m),
      },
      v ? (v / 100).toFixed(2) : "",
    );
  };
  const table = h(
    "table.money-table.money-grid",
    h(
      "thead",
      h(
        "tr",
        h("th", "Category"),
        // With a pay day, a month's plan runs from that day: say which.
        months.map((m, i) => {
          const from = Number((g.months[i] ?? "").slice(8));
          return h("th", from > 1 ? `${from} ${m}` : m);
        }),
        h("th", "Year"),
      ),
    ),
    h(
      "tbody",
      cats.map((c, r) =>
        h(
          "tr",
          h("th", c.name),
          months.map((_, m) => cell(r, m)),
          h("td.num", { "data-row": r }),
        ),
      ),
    ),
    h(
      "tfoot",
      h(
        "tr",
        h("th", "All"),
        months.map((_, m) => h("td.num", { "data-col": m })),
        h("td.num", { "data-col": "all" }),
      ),
    ),
  );
  const value = (r, m) => dirty.get(`${r}|${m}`) ?? src[cats[r].id]?.[m] ?? 0;
  function change(r, m, val) {
    // A cell only looked at isn't a change.
    if (val === (src[cats[r].id]?.[m] ?? 0)) dirty.delete(`${r}|${m}`);
    else dirty.set(`${r}|${m}`, val);
    totals();
  }
  function totals() {
    const cols = Array(12).fill(0);
    cats.forEach((_, r) => {
      let sum = 0;
      for (let m = 0; m < 12; m++) {
        sum += value(r, m);
        cols[m] += value(r, m);
      }
      table.querySelector(`[data-row="${r}"]`).textContent = money(K, sum);
    });
    cols.forEach((v, m) => {
      table.querySelector(`[data-col="${m}"]`).textContent = v ? (v / 100).toFixed(2) : "";
    });
    table.querySelector('[data-col="all"]').textContent = money(
      K,
      cols.reduce((a, b) => a + b, 0),
    );
  }
  totals();
  /** Another year or view: ask before dropping what's been typed. */
  const leave = (to) =>
    (!dirty.size || confirm("Leave without saving the cells you changed?")) && to();
  function at(r, m) {
    return table.querySelector(`td[data-r="${r}"][data-m="${m}"]`);
  }
  function move(e, r, m) {
    const to = {
      ArrowUp: [r - 1, m],
      ArrowDown: [r + 1, m],
      Enter: [r + 1, m],
      Tab: [r, m + (e.shiftKey ? -1 : 1)],
    }[e.key];
    if (!to) return;
    const t = at(to[0], to[1]);
    if (t) {
      e.preventDefault();
      t.focus();
    }
  }
  // Spreadsheet paste: rows by new lines, columns by tabs (or commas), from the cell pasted into.
  function paste(e, r, m) {
    const text = e.clipboardData?.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    const block = text
      .replace(/\r/g, "")
      .replace(/\n$/, "")
      .split("\n")
      .map((line) =>
        line.includes("\t")
          ? line.split("\t")
          : /^\D?\d{1,3}(,\d{3})+(\.\d+)?$/.test(line.trim())
            ? [line] // 1,200.00 is one amount, not two cells
            : line.split(","),
      );
    block.forEach((cols, i) =>
      cols.forEach((v, j) => {
        const t = at(r + i, m + j);
        if (!t) return;
        const val = pounds(v) ?? 0;
        t.textContent = val ? (val / 100).toFixed(2) : "";
        change(r + i, m + j, val);
      }),
    );
  }
  fill(
    box,
    h(
      "section.card",
      h(
        "div.row.money-period",
        h(
          "button",
          {
            type: "button",
            "aria-label": "Year before",
            onclick: () => leave(() => grid(K, box, y - 1, mode)),
          },
          "‹",
        ),
        h("h2", String(y)),
        h(
          "button",
          {
            type: "button",
            "aria-label": "Year after",
            onclick: () => leave(() => grid(K, box, y + 1, mode)),
          },
          "›",
        ),
        sel(
          h,
          [
            ["planned", "Planned"],
            ["actual", "Actual"],
          ],
          mode,
          {
            "aria-label": "Show",
            onchange: (e) =>
              leave(() => grid(K, box, y, e.target.value)) || (e.target.value = mode),
          },
        ),
      ),
      h(
        "p.muted",
        mode === "planned"
          ? "Type in a cell, use the arrow keys, or paste a block from a spreadsheet."
          : "What was spent each month.",
        g.months.some((d) => d && Number(d.slice(8)) > 1)
          ? " Each column is a budget period, starting on that day."
          : null,
      ),
      h("div.money-preview", table),
      mode === "planned"
        ? h(
            "button.primary",
            {
              type: "button",
              onclick: () => {
                document.activeElement?.blur?.();
                const cells = [...dirty.entries()].map(([k, v]) => {
                  const [r, m] = k.split("|").map(Number);
                  return { category_id: cats[r].id, month: m + 1, planned_minor: v };
                });
                if (!cells.length) return K.ui.toast("Nothing changed");
                K.act(async () => {
                  await K.mapi("PUT", "budget/grid", { year: y, cells });
                }, "Saved");
              },
            },
            "Save",
          )
        : null,
    ),
  );
}

// ---------- repeats ----------

async function repeats(K, box) {
  const { h } = K.ui;
  const [r, det] = await Promise.all([
    K.mapi("GET", "recurring"),
    K.mapi("GET", "recurring/detect"),
  ]);
  const d = K.data();
  const name = (x) =>
    x.name ||
    d.payees.find((p) => p.id === x.template.payee_id)?.name ||
    x.template.note ||
    (x.template.transfer_account_id
      ? `To ${K.byId(d.accounts, x.template.transfer_account_id)?.name ?? "another account"}`
      : "Repeat");
  fill(
    box,
    h(
      "section.card",
      h("h2", "Repeats"),
      r.recurring.length
        ? h(
            "ul.money-list",
            r.recurring.map((x) =>
              h(
                "li",
                h(
                  "div.row",
                  h("strong", name(x)),
                  h(
                    "span",
                    K.fmt(
                      x.template.amount_minor,
                      d.accounts.find((a) => a.id === x.template.account_id)?.currency || K.base(),
                    ),
                  ),
                ),
                h(
                  "span.muted.money-repeat-next",
                  `${EVERY.find((e) => e[0] === x.every)?.[1] ?? x.every} · ${x.active ? `next ${K.day(x.next_date)}` : "paused"}`,
                ),
                // Open on a phone, where they've always been; one line per repeat on a laptop.
                h(
                  "details.money-repeat-set",
                  { open: !matchMedia("(min-width: 900px)").matches },
                  h("summary", "Change"),
                  h(
                    "div.row",
                    sel(h, EVERY, x.every, {
                      "aria-label": "How often",
                      onchange: (e) =>
                        K.act(
                          () => K.mapi("PATCH", `recurring/${x.id}`, { every: e.target.value }),
                          "Saved",
                        ),
                    }),
                    sel(h, MODES, x.mode, {
                      "aria-label": "When due",
                      onchange: (e) =>
                        K.act(
                          () => K.mapi("PATCH", `recurring/${x.id}/plan`, { mode: e.target.value }),
                          "Saved",
                        ),
                    }),
                    sel(h, KINDS, x.kind === "goal" ? "transfer" : x.kind, {
                      "aria-label": "Kind",
                      disabled: x.kind === "goal",
                      onchange: (e) =>
                        K.act(
                          () => K.mapi("PATCH", `recurring/${x.id}/plan`, { kind: e.target.value }),
                          "Saved",
                        ),
                    }),
                  ),
                  h(
                    "div.row.money-owed-actions",
                    h("span.muted", x.active ? `Next ${K.day(x.next_date)}` : "Paused"),
                    h(
                      "button",
                      {
                        type: "button",
                        onclick: async () => {
                          const v = await K.ask(`Amount for ${name(x)}`, {
                            label: "Amount from now on",
                            value: (x.template.amount_minor / 100).toFixed(2),
                            money: true,
                          });
                          K.act(
                            () =>
                              K.mapi("PATCH", `recurring/${x.id}/plan`, {
                                amount_minor: K.toMinor(v),
                              }),
                            "Amount changed",
                          );
                        },
                      },
                      "Amount",
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        onclick: () =>
                          K.act(
                            () => K.mapi("PATCH", `recurring/${x.id}`, { active: !x.active }),
                            x.active ? "Paused" : "Started again",
                          ),
                      },
                      x.active ? "Pause" : "Start again",
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        onclick: () =>
                          confirm(`Stop ${name(x)} for good? The entries it made stay.`) &&
                          K.act(() => K.mapi("DELETE", `recurring/${x.id}`), "Repeat stopped"),
                      },
                      "Stop",
                    ),
                  ),
                ),
              ),
            ),
          )
        : h(
            "p.muted",
            "No repeats yet. Make one from any entry (Repeat), or schedule one spotted below.",
          ),
    ),
    h(
      "section.card",
      h("h2", "Spotted regular payments"),
      h(
        "p.muted",
        "From the last year of entries: payments that come round regularly for about the same amount.",
      ),
      det.detected.length
        ? h(
            "ul.money-list",
            det.detected.map((x) => {
              const decide = (decision, extra = {}) =>
                K.act(
                  async () => {
                    const res = await K.mapi("POST", "recurring/detect", {
                      key: x.key,
                      account_id: x.account_id,
                      decision,
                      ...extra,
                    });
                    setTimeout(() => repeats(K, box), 0);
                    return res;
                  },
                  decision === "schedule" ? "Scheduled" : "Done",
                );
              return h(
                "li",
                h(
                  "div.row",
                  h("strong", x.label),
                  h(
                    "span",
                    `${money(K, x.amount_minor)} · ${EVERY.find((e) => e[0] === x.every)?.[1] ?? x.every}`,
                  ),
                ),
                h(
                  "div.muted",
                  `Seen ${x.count} times · next about ${K.day(x.next_date)}`,
                  x.price_change
                    ? ` · price went from ${money(K, x.price_change.from)} to ${money(K, x.price_change.to)}`
                    : "",
                ),
                h(
                  "div.row",
                  h(
                    "button.primary",
                    {
                      type: "button",
                      onclick: () =>
                        decide("schedule", {
                          every: x.every,
                          amount_minor: x.amount_minor,
                          next_date: x.next_date,
                          name: x.label,
                        }),
                    },
                    "Schedule",
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () =>
                        decide("schedule", {
                          every: x.every,
                          amount_minor: x.amount_minor,
                          next_date: x.next_date,
                          name: x.label,
                          kind: "subscription",
                        }),
                    },
                    "It's a subscription",
                  ),
                  h("button", { type: "button", onclick: () => decide("ignore") }, "Ignore"),
                  h(
                    "button",
                    { type: "button", onclick: () => decide("not_recurring") },
                    "Not recurring",
                  ),
                ),
              );
            }),
          )
        : h("p.muted", "Nothing new spotted."),
    ),
  );
}

// ---------- subscriptions ----------

async function subs(K, box) {
  const { h } = K.ui;
  const s = await K.mapi("GET", "subscriptions");
  fill(
    box,
    h(
      "section.card",
      h("h2", "Subscriptions"),
      h(
        "div.money-big",
        `${money(K, s.monthly_minor)} a month`,
        h("span.muted", ` · ${money(K, s.yearly_minor)} a year`),
      ),
      s.subscriptions.length
        ? h(
            "ul.money-list",
            s.subscriptions.map((x) =>
              h(
                "li",
                h(
                  "div.row",
                  h("strong", x.name),
                  h(
                    "span",
                    `${K.fmt(x.amount_minor, x.currency)} · ${EVERY.find((e) => e[0] === x.every)?.[1] ?? x.every}`,
                  ),
                ),
                h(
                  "div.muted",
                  x.active
                    ? `Renews ${K.day(x.renews)}${x.days_to_renewal >= 0 && x.days_to_renewal <= 7 ? " (this week)" : ""}`
                    : "Paused",
                  ` · ${money(K, x.monthly_minor)} a month`,
                ),
                x.price_change
                  ? h(
                      "div.warn",
                      `Price changed on ${K.day(x.price_change.date)}: ${K.fmt(x.price_change.from, x.currency)} → ${K.fmt(x.price_change.to, x.currency)}`,
                    )
                  : null,
                x.trial_end
                  ? h(
                      x.trial_ends_soon ? "div.warn" : "div.muted",
                      `Free trial ends ${K.day(x.trial_end)}`,
                    )
                  : null,
                h(
                  "div.row",
                  h(
                    "label",
                    "Trial ends ",
                    h("input", {
                      type: "date",
                      value: x.trial_end || "",
                      onchange: (e) =>
                        K.act(
                          () =>
                            K.mapi("PATCH", `recurring/${x.id}/plan`, {
                              trial_end: e.target.value || null,
                            }),
                          "Saved",
                        ),
                    }),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: async () => {
                        const v = await K.ask(`New price for ${x.name}`, {
                          label: "Price",
                          value: (x.amount_minor / 100).toFixed(2),
                          money: true,
                        });
                        K.act(
                          () =>
                            K.mapi("PATCH", `recurring/${x.id}/plan`, {
                              amount_minor: K.toMinor(v),
                            }),
                          "Price changed",
                        );
                      },
                    },
                    "Price changed",
                  ),
                ),
              ),
            ),
          )
        : h(
            "p.muted",
            "Mark a repeat as a subscription under Repeats, or schedule one that's been spotted.",
          ),
    ),
  );
}

// ---------- forecast ----------

function sparkline(h, points) {
  const vals = points.map((p) => p.balance);
  const min = Math.min(0, ...vals);
  const max = Math.max(...vals, 1);
  const w = 300;
  const hh = 60;
  const y = (v) => hh - ((v - min) / (max - min || 1)) * hh;
  const d = vals
    .map(
      (v, i) =>
        `${i ? "L" : "M"}${((i / (vals.length - 1 || 1)) * w).toFixed(1)},${y(v).toFixed(1)}`,
    )
    .join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hh}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "money-spark");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Balance over the coming days");
  svg.innerHTML = `<line x1="0" x2="${w}" y1="${y(0)}" y2="${y(0)}" class="zero"/><path d="${d}"/>`;
  return svg;
}

async function forecast(K, box, days = K.keep().days ?? 30) {
  const { h } = K.ui;
  K.keep().days = days;
  const f = await K.mapi("GET", `forecast?days=${days}`);
  fill(
    box,
    h(
      "section.card",
      h(
        "div.row",
        h("h2", "Coming balances"),
        sel(
          h,
          [
            ["30", "30 days"],
            ["60", "60 days"],
            ["90", "90 days"],
          ],
          String(days),
          { "aria-label": "How far", onchange: (e) => forecast(K, box, Number(e.target.value)) },
        ),
      ),
      f.warnings.map((w) =>
        h(
          "p.warn",
          `${w.name} ${w.type === "credit_card" ? "goes over its limit" : "goes below its low mark"} ${w.date === K.today() ? "today" : `on ${K.day(w.date)}`} (lowest ${K.fmt(w.lowest.balance, f.accounts.find((a) => a.id === w.account_id).currency)} on ${K.day(w.lowest.date)}).`,
        ),
      ),
      h(
        "ul.money-list",
        f.accounts.map((a) =>
          h(
            "li",
            h(
              "div.row",
              h("strong", a.name),
              h(
                "span",
                `${K.fmt(a.points[0].balance, a.currency)} → ${K.fmt(a.points[a.points.length - 1].balance, a.currency)}`,
              ),
            ),
            sparkline(h, a.points),
          ),
        ),
      ),
    ),
    h(
      "section.card",
      h("h2", "Coming up"),
      f.coming.length
        ? h(
            "ul.money-list",
            f.coming.map((c) =>
              h(
                "li.row",
                h("span", `${K.day(c.date)} · ${c.label}`),
                h("span", (c.type === "income" ? "+" : "−") + K.fmt(c.amount_minor, c.currency)),
              ),
            ),
          )
        : h("p.muted", "No repeats in this time."),
    ),
  );
}

// ---------- goals ----------

async function goals(K, box) {
  const { h } = K.ui;
  const g = await K.mapi("GET", "goals");
  const d = K.data();
  fill(
    box,
    h(
      "section.card",
      h(
        "div.row",
        h("h2", "Savings goals"),
        h(
          "button.primary",
          { type: "button", onclick: () => goalSheet(K, () => goals(K, box)) },
          "+ Goal",
        ),
      ),
      g.goals.length
        ? h(
            "ul.money-list",
            g.goals.map((x) =>
              h(
                "li",
                h(
                  "div.row",
                  h("strong", `${x.icon ? `${x.icon} ` : ""}${x.name}`),
                  h("span", `${money(K, x.saved_minor)} of ${money(K, x.target_minor)}`),
                ),
                bar(h, x.pct, 0),
                h(
                  "div.muted",
                  x.done || x.state === "done"
                    ? "Reached 🎉"
                    : x.state === "paused"
                      ? "Paused"
                      : x.monthly_minor
                        ? `${money(K, x.monthly_minor)} a month to reach it by ${K.day(x.by_date)}`
                        : "No date set",
                  x.roundups_minor ? ` · includes ${money(K, x.roundups_minor)} of round-ups` : "",
                  x.account_id
                    ? ` · in ${d.accounts.find((a) => a.id === x.account_id)?.name ?? "an account"}`
                    : "",
                ),
                h(
                  "div.row",
                  x.state === "active"
                    ? h(
                        "button",
                        {
                          type: "button",
                          onclick: () =>
                            K.act(
                              () =>
                                K.mapi("PATCH", `goals/${x.id}`, { state: "paused" }).then(
                                  (r) => (setTimeout(() => goals(K, box), 0), r),
                                ),
                              "Paused",
                            ),
                        },
                        "Pause",
                      )
                    : h(
                        "button",
                        {
                          type: "button",
                          onclick: () =>
                            K.act(
                              () =>
                                K.mapi("PATCH", `goals/${x.id}`, { state: "active" }).then(
                                  (r) => (setTimeout(() => goals(K, box), 0), r),
                                ),
                              "Started again",
                            ),
                        },
                        "Start again",
                      ),
                  x.state !== "done"
                    ? h(
                        "button",
                        {
                          type: "button",
                          onclick: () =>
                            K.act(
                              () =>
                                K.mapi("PATCH", `goals/${x.id}`, { state: "done" }).then(
                                  (r) => (setTimeout(() => goals(K, box), 0), r),
                                ),
                              "Finished",
                            ),
                        },
                        "Finish",
                      )
                    : null,
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () =>
                        confirm(`Remove the goal ${x.name}? Its entries stay.`) &&
                        K.act(
                          () =>
                            K.mapi("DELETE", `goals/${x.id}`).then(
                              (r) => (setTimeout(() => goals(K, box), 0), r),
                            ),
                          "Removed",
                        ),
                    },
                    "Remove",
                  ),
                ),
              ),
            ),
          )
        : h(
            "p.muted",
            "A holiday, a car, an emergency fund: set a target and a date, and see what to put by each month.",
          ),
    ),
  );
}

function goalSheet(K, done) {
  const { h } = K.ui;
  const d = K.data();
  const savings = d.accounts.filter(
    (a) => !a.archived && ["savings", "cash", "wallet", "current"].includes(a.type),
  );
  const name = h("input", { placeholder: "Holiday", "aria-label": "Name" });
  const target = h("input", {
    inputmode: "decimal",
    placeholder: "1200.00",
    "aria-label": "Target",
  });
  const by = h("input", { type: "date", "aria-label": "By" });
  const start = h("input", {
    inputmode: "decimal",
    placeholder: "0.00",
    "aria-label": "Already put by",
  });
  const into = h(
    "select",
    { "aria-label": "Kept in" },
    h("option", { value: "" }, "—"),
    savings.map((a) => h("option", { value: a.id }, a.name)),
  );
  const from = h(
    "select",
    { "aria-label": "Monthly from" },
    h("option", { value: "" }, "No monthly transfer"),
    K.accountOptions(null),
  );
  K.ui.openSheet(
    h("h1", "New goal"),
    h("label", "Name", name),
    h("label", "Target", target),
    h("label", "By", by),
    h("label", "Already put by", start),
    h("label", "Kept in", into),
    h("label", "Move money in each month from", from),
    h(
      "button.primary",
      {
        type: "button",
        onclick: () => {
          const t = pounds(target.value);
          if (!name.value.trim() || !t) return K.ui.toast("Give it a name and a target");
          K.act(async () => {
            const r = await K.mapi("POST", "goals", {
              name: name.value.trim(),
              target_minor: t,
              by_date: by.value || null,
              start_minor: pounds(start.value) ?? 0,
              account_id: into.value || undefined,
              monthly: from.value && into.value ? { from_account_id: from.value } : undefined,
            });
            setTimeout(done, 0);
            return r;
          }, "Goal made");
        },
      },
      "Make the goal",
    ),
  );
}

// ---------- round-ups, bills pot, no-spend days ----------

async function saving(K, box) {
  const { h } = K.ui;
  const [r, p, n, g] = await Promise.all([
    K.mapi("GET", "roundups"),
    K.mapi("GET", "pot"),
    K.mapi("GET", "nospend"),
    K.mapi("GET", "goals"),
  ]);
  const d = K.data();
  const to = h(
    "select",
    { "aria-label": "Move to" },
    d.accounts
      .filter((a) => !a.archived && a.type === "savings")
      .map((a) => h("option", { value: a.id }, a.name)),
  );
  const goal = h(
    "select",
    { "aria-label": "Towards goal" },
    h("option", { value: "" }, "No goal"),
    g.goals.filter((x) => x.state === "active").map((x) => h("option", { value: x.id }, x.name)),
  );
  const pending = r.accounts.reduce((a, x) => a + x.pending_minor, 0);
  const pot = sel(
    h,
    [
      ["", "—"],
      ...d.accounts.filter((a) => !a.archived && a.type === "savings").map((a) => [a.id, a.name]),
    ],
    p.account?.id ?? "",
    {
      "aria-label": "Pot kept in",
      onchange: (e) =>
        K.act(
          () => K.mapi("PATCH", "settings", { pot_account_id: e.target.value || null }),
          "Saved",
        ),
    },
  );
  fill(
    box,
    h(
      "section.card",
      h("h2", "Round-ups"),
      r.accounts.length
        ? [
            h(
              "p",
              `${money(K, r.month_minor)} set aside this month · ${money(K, pending)} waiting to move`,
            ),
            r.sweep_due ? h("p.warn", "It's been a week: time to move your round-ups.") : null,
            h(
              "div.row",
              to,
              goal,
              h(
                "button.primary",
                {
                  type: "button",
                  disabled: !pending || !to.options.length,
                  onclick: () =>
                    K.act(async () => {
                      const res = await K.mapi("POST", "roundups/sweep", {
                        to_account_id: to.value,
                        goal_id: goal.value || undefined,
                      });
                      setTimeout(() => saving(K, box), 0);
                      return res;
                    }, "Round-ups moved"),
                },
                "Move to savings",
              ),
            ),
          ]
        : h(
            "p.muted",
            "Turn on round-ups for a current, cash or wallet account (open the account, then Edit). A £1.97 purchase is rounded to £2.00 and the 3p set aside.",
          ),
    ),
    h(
      "section.card",
      h("h2", "Bills pot"),
      h(
        "p.muted",
        "Bills that don't come monthly (insurance, a TV licence, water), saved for month by month.",
      ),
      h("label", "Kept in ", pot),
      h("div.money-big", `${money(K, p.monthly_minor)} a month`),
      p.account
        ? h("p", `In the pot: ${K.fmt(p.account.balance_minor, p.account.currency)}`)
        : null,
      p.transfer_late
        ? h("p.warn", "This month's transfer into the pot hasn't been made yet.")
        : null,
      p.short.map((s) =>
        h("p.warn", `${s.label} on ${K.day(s.date)}: the pot is ${money(K, s.need)} short.`),
      ),
      h(
        "ul.money-list",
        p.bills.map((b) =>
          h(
            "li.row",
            h("span", `${b.label} · next ${K.day(b.next_date)}`),
            h("span", `${money(K, b.amount_minor)} → ${money(K, b.monthly_minor)}/month`),
          ),
        ),
      ),
    ),
    h(
      "section.card",
      h("h2", "No-spend days"),
      h("div.money-big", `${n.count} this month`, n.goal ? h("span.muted", ` of ${n.goal}`) : null),
      h(
        "p.muted",
        `Days with no everyday spending. Bills, repeats and categories marked as fixed costs don't count.${n.streak > 1 ? ` ${n.streak} days in a row now.` : ""}`,
      ),
      h(
        "label",
        "Gentle challenge: days a month ",
        h("input", {
          inputmode: "numeric",
          size: 3,
          value: n.goal ?? "",
          "aria-label": "No-spend days goal",
          onchange: (e) =>
            K.act(
              () => K.mapi("PATCH", "settings", { no_spend_goal: Number(e.target.value) || null }),
              "Saved",
            ),
        }),
      ),
    ),
  );
}

// ---------- debt plan ----------

async function debt(K, box) {
  const { h } = K.ui;
  const d = K.data();
  const debts = d.accounts.filter(
    (a) =>
      !a.archived && ["credit_card", "loan", "mortgage"].includes(a.type) && a.balance_minor < 0,
  );
  if (!debts.length)
    return fill(
      box,
      h("section.card", h("h2", "Debt plan"), h("p.muted", "No cards or loans owing.")),
    );
  const picks = debts.map((a) => ({
    a,
    box: h("input", { type: "checkbox", checked: true, "aria-label": a.name }),
  }));
  const monthly = h("input", {
    inputmode: "decimal",
    placeholder: "500.00",
    "aria-label": "Each month",
  });
  const order = sel(
    h,
    [
      ["avalanche", "Least interest first (highest rate)"],
      ["snowball", "Smallest first"],
      ["custom", "My own order (as listed)"],
    ],
    "avalanche",
    { "aria-label": "Order" },
  );
  const out = h("div");
  const run = async (make) => {
    const m = pounds(monthly.value);
    if (!m) return K.ui.toast("How much each month?");
    const ids = picks.filter((p) => p.box.checked).map((p) => p.a.id);
    const r = await K.mapi("POST", "debt-plan", {
      account_ids: ids,
      monthly_minor: m,
      order: order.value,
      custom: ids,
      make_plan: make,
    });
    if (!r.ok)
      return fill(
        out,
        h(
          "p.error",
          `That's less than the minimum payments (${money(K, r.min_total_minor)} a month).`,
        ),
      );
    fill(
      out,
      h(
        "div.money-big",
        r.debt_free
          ? `Debt-free by ${K.day(r.debt_free)}`
          : "Not cleared in 50 years at this amount",
      ),
      h(
        "p",
        `Interest on the way: ${money(K, r.interest_minor)}`,
        r.interest_saved_minor
          ? ` · ${money(K, r.interest_saved_minor)} less than paying only the minimums`
          : "",
      ),
      h(
        "ul.money-list",
        r.debts.map((x) =>
          h(
            "li.row",
            h("span", `${x.name} (${x.rate_pct}%)`),
            h("span", `cleared ${r.cleared[x.id] ? K.day(r.cleared[x.id]) : "—"}`),
          ),
        ),
      ),
      make
        ? h("p", "Added to this period's budget as Debt repayments.")
        : h("button", { type: "button", onclick: () => run(true) }, "Make it my plan"),
    );
  };
  fill(
    box,
    h(
      "section.card",
      h("h2", "Debt plan"),
      h(
        "p.muted",
        "Set each card's and loan's interest rate (open it, then Edit) for a true picture.",
      ),
      picks.map((p) =>
        h("label.check", p.box, ` ${p.a.name} · ${K.fmt(-p.a.balance_minor, p.a.currency)}`),
      ),
      h("label", "Each month", monthly),
      h("label", "Order", order),
      h("button.primary", { type: "button", onclick: () => run(false) }, "Work it out"),
      out,
    ),
  );
}

// ---------- Money's home ----------

/** The plan's summary on Money's home: budget, goals, subscriptions, round-ups and warnings. */
export async function homeCard(K, box) {
  const { h } = K.ui;
  // Repeats set to add themselves are added when Money is opened, a few at a time.
  const stuck = [];
  let added = 0;
  try {
    for (let more = true, turn = 0; more && turn < 60; turn++) {
      const ran = await K.mapi("POST", "recurring/run", { skip: stuck.map((f) => f.id) });
      added += ran.posted;
      stuck.push(...ran.failed);
      more = ran.more && (ran.posted > 0 || ran.failed.length > 0);
    }
  } catch (e) {
    stuck.push({ name: "Some repeats", why: e.message });
  }
  if (added) await K.refreshData();
  const s = await K.mapi("GET", "plan/summary");
  const open = (t) => () => {
    tab = t;
    sessionStorage.setItem("openbaya.money.plan", t);
    K.setView("plan");
  };
  const items = stuck.map((f) =>
    h(
      "button.money-plan-item.warn",
      { type: "button", onclick: open("repeats") },
      `${f.name || "A repeat"} couldn't be added: ${f.why}`,
    ),
  );
  if (s.budget.has_plan) {
    const o = s.budget.overall;
    items.push(
      h(
        "button.money-plan-item",
        { type: "button", onclick: open("budget") },
        h(
          "strong",
          o.left < 0
            ? `${money(K, -o.left)} over this period`
            : `${money(K, o.left)} left this period`,
        ),
        bar(h, o.used_pct, o.alert),
        o.safe_per_day ? h("span.muted", `${money(K, o.safe_per_day)} a day`) : null,
        s.budget.alerts
          ? h("span.warn", `${o.safe_per_day ? " · " : ""}${s.budget.alerts} near or over`)
          : null,
      ),
    );
  }
  for (const w of s.forecast.warnings)
    items.push(
      h(
        "button.money-plan-item.warn",
        { type: "button", onclick: open("forecast") },
        `${w.name} ${
          w.type === "credit_card"
            ? w.date === K.today()
              ? "is over its limit"
              : `goes over its limit on ${K.day(w.date)}`
            : w.date === K.today()
              ? "is below its low mark now"
              : `runs low on ${K.day(w.date)}`
        }`,
      ),
    );
  for (const c of s.cards)
    items.push(
      h(
        "button.money-plan-item.warn",
        { type: "button", onclick: () => K.setView("accounts") },
        `${c.name}: ${money(K, c.minimum_minor)} minimum due ${K.day(c.due_date)}`,
      ),
    );
  for (const x of s.pot.short)
    items.push(
      h(
        "button.money-plan-item.warn",
        { type: "button", onclick: open("saving") },
        `Bills pot ${money(K, x.need)} short for ${x.label}`,
      ),
    );
  if (s.pot.transfer_late)
    items.push(
      h(
        "button.money-plan-item.warn",
        { type: "button", onclick: open("saving") },
        "This month's bills pot transfer is due",
      ),
    );
  for (const x of s.subscriptions.soon)
    items.push(
      h(
        "button.money-plan-item",
        { type: "button", onclick: open("subs") },
        x.trial_ends_soon
          ? `${x.name}: free trial ends ${K.day(x.trial_end)}`
          : `${x.name} renews ${K.day(x.renews)}`,
      ),
    );
  for (const g of s.goals)
    items.push(
      h(
        "button.money-plan-item",
        { type: "button", onclick: open("goals") },
        h("strong", g.name),
        bar(h, g.pct, 0),
        h("span.muted", `${money(K, g.saved_minor)} of ${money(K, g.target_minor)}`),
      ),
    );
  const small = [];
  if (s.subscriptions.count)
    small.push(`Subscriptions ${money(K, s.subscriptions.monthly_minor)}/month`);
  if (s.roundups.month_minor)
    small.push(`Round-ups ${money(K, s.roundups.month_minor)} this month`);
  if (s.nospend.count) small.push(`${s.nospend.count} no-spend days`);
  if (!items.length && !small.length) return;
  K.put(
    box,
    h(
      "section.card.money-plan-home",
      h(
        "div.mx-ch",
        h("h2", "Plan"),
        h("button.link", { type: "button", onclick: open("budget") }, "Open"),
      ),
      items,
      small.length ? h("p.muted", small.join(" · ")) : null,
    ),
  );
}

// ---------- cards and loans on their account ----------

/** Terms and the cycle (cards) or schedule (loans), inside an account's sheet. */
export async function accountPanel(K, a, box) {
  const { h } = K.ui;
  const p = await K.mapi("GET", `accounts/${a.id}/plan`);
  const terms = { ...(a.meta ? JSON.parse(a.meta) : {}) };
  const num = (k, label, money_ = false) =>
    h(
      "label",
      label,
      h("input", {
        inputmode: "decimal",
        value: terms[k] === undefined ? "" : money_ ? (terms[k] / 100).toFixed(2) : terms[k],
        "data-k": k,
        "data-money": money_ ? "1" : "",
      }),
    );
  const form = h("div.money-map");
  const save = h(
    "button",
    {
      type: "button",
      onclick: () => {
        const m = {};
        for (const i of form.querySelectorAll("input[data-k]")) {
          if (i.value === "") continue;
          m[i.dataset.k] =
            i.type === "date" ? i.value : i.dataset.money ? pounds(i.value) : Number(i.value);
        }
        K.act(() => K.mapi("PATCH", `accounts/${a.id}`, { meta: m }), "Saved");
      },
    },
    "Save terms",
  );
  if (p.type === "card") {
    form.append(
      num("limit_minor", "Limit", true),
      num("statement_day", "Statement day"),
      num("due_day", "Due day"),
      num("min_pct", "Minimum %"),
      num("min_floor_minor", "Minimum at least", true),
      num("rate_pct", "Interest % a year"),
    );
    K.put(
      box,
      h(
        "section.card",
        h("h2", "Card"),
        p.set_up
          ? [
              h(
                "p",
                `Statement ${K.day(p.statement_date)}: ${money(K, p.statement_minor)} · since then ${money(K, p.unbilled_minor)}`,
              ),
              h(
                p.days_to_due <= 5 && !p.cleared ? "p.warn" : "p",
                p.paid_in_full
                  ? "Paid in full ✓"
                  : p.cleared
                    ? `Minimum paid ✓ · due ${K.day(p.due_date)}`
                    : `${money(K, p.minimum_minor)} minimum due ${K.day(p.due_date)} (${p.days_to_due === 0 ? "today" : p.days_to_due === 1 ? "tomorrow" : `${p.days_to_due} days`})`,
              ),
              p.used_pct !== null
                ? [
                    h("div.muted", `${p.used_pct}% of the limit used`),
                    bar(h, p.used_pct, p.used_pct >= 90 ? 100 : p.used_pct >= 75 ? 80 : 0),
                  ]
                : null,
            ]
          : h("p.muted", "Add the statement and due days for reminders before the due date."),
        h("details", h("summary", "Terms"), form, save),
      ),
    );
  } else if (p.type === "loan") {
    form.append(
      num("principal_minor", "Borrowed", true),
      num("rate_pct", "Interest % a year"),
      num("months", "Months"),
      h(
        "label",
        "First payment",
        h("input", { type: "date", value: terms.start_date || "", "data-k": "start_date" }),
      ),
      num("min_minor", "Monthly payment", true),
    );
    const what = h("div");
    const over = h("input", {
      inputmode: "decimal",
      placeholder: "50.00",
      "aria-label": "Extra each month",
    });
    K.put(
      box,
      h(
        "section.card",
        h("h2", "Loan"),
        p.set_up
          ? [
              h(
                "p",
                `Owed ${money(K, p.owed_minor)} · interest so far ${money(K, p.interest_paid_minor)}`,
              ),
              p.next
                ? h(
                    "p",
                    `Next ${money(K, p.next.payment)} on ${K.day(p.next.date)} (${money(K, p.next.interest)} interest)`,
                  )
                : null,
              h(
                "p.muted",
                `Ends ${K.day(p.end_date)} · ${p.payments_left} payments left · ${money(K, p.interest_total_minor)} interest in all`,
              ),
              h(
                "div.row",
                h("label", "What if I pay extra each month ", over),
                h(
                  "button",
                  {
                    type: "button",
                    onclick: async () => {
                      const r = await K.mapi(
                        "GET",
                        `accounts/${a.id}/plan?overpay=${pounds(over.value) ?? 0}`,
                      );
                      fill(
                        what,
                        r.overpay
                          ? h(
                              "p",
                              `Ends ${K.day(r.overpay.end_date)}, saving ${money(K, r.overpay.interest_saved_minor)} interest.`,
                            )
                          : h("p.muted", "Give an amount."),
                      );
                    },
                  },
                  "Work it out",
                ),
              ),
              what,
              h(
                "details",
                h("summary", "Schedule"),
                h(
                  "table.money-table",
                  h(
                    "thead",
                    h(
                      "tr",
                      h("th", "#"),
                      h("th", "Date"),
                      h("th", "Payment"),
                      h("th", "Interest"),
                      h("th", "Owed"),
                    ),
                  ),
                  h(
                    "tbody",
                    p.schedule.map((i) =>
                      h(
                        "tr",
                        h("td", String(i.n)),
                        h("td", K.day(i.date)),
                        h("td.num", money(K, i.payment)),
                        h("td.num", money(K, i.interest)),
                        h("td.num", money(K, i.owed)),
                      ),
                    ),
                  ),
                ),
              ),
            ]
          : h(
              "p.muted",
              `Owed ${money(K, p.owed_minor)}. Add the amount borrowed, rate and length for the schedule.`,
            ),
        h("details", h("summary", "Terms"), form, save),
      ),
    );
  }
}

/** replaceChildren that skips null, undefined and false (otherwise they show as "null"). */
function fill(el, ...nodes) {
  el.replaceChildren(
    ...nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false),
  );
}

/** "1–31 Dec 2026", "3 Nov – 2 Dec 2026" or "3 Dec 2025 – 2 Jan 2026": short enough for a phone. */
function rangeLabel(from, to) {
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!from || !to) return `${from || ""} – ${to || ""}`;
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  if (fy === ty && fm === tm) return `${fd}–${td} ${M[tm - 1]} ${ty}`;
  if (fy === ty) return `${fd} ${M[fm - 1]} – ${td} ${M[tm - 1]} ${ty}`;
  return `${fd} ${M[fm - 1]} ${fy} – ${td} ${M[tm - 1]} ${ty}`;
}
