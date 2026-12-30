// M15 Money: reports. Ready-made reports and a builder: what to count, filters, up to two
// groupings, a measure and a chart. On a laptop the settings sit on the left and the chart and
// table side by side; on a phone they stack. Tap any bar, slice, block, day or row to see the
// entries behind it. Save, pin to Money's home, download as CSV, or print (and save as PDF).
// K is money.js's toolbox.

const GROUP_LABELS = {
  none: "Nothing (one total)",
  category: "Category",
  subcategory: "Sub-category",
  tag: "Tag",
  payee: "Payee",
  account: "Account",
  group: "Account group",
  person: "Person",
  type: "Income or spending",
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
  dow: "Day of the week",
  currency: "Currency",
};
/** The settings start folded on a phone, so the chart comes first; then they stay as left. */
let settingsOpen = matchMedia("(min-width: 900px)").matches;
const TIME = new Set(["day", "week", "month", "quarter", "year", "dow"]);
const DATA = [
  ["spending", "Spending"],
  ["income", "Income"],
  ["both", "Income and spending"],
  ["balances", "Balances over time"],
];
const MEASURES = [
  ["sum", "Total"],
  ["count", "Number of entries"],
  ["avg", "Average"],
  ["min", "Smallest"],
  ["max", "Largest"],
];
const CHARTS = [
  ["bar", "Bars"],
  ["stacked", "Stacked bars"],
  ["line", "Line"],
  ["area", "Area"],
  ["donut", "Donut"],
  ["blocks", "Blocks"],
  ["heat", "Calendar heat map"],
  ["table", "Table only"],
];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Eight steady colours that read on the dark and light themes; more series repeat them.
const COLOURS = [
  "#4e9be6",
  "#f0a04b",
  "#5cc28a",
  "#e0677a",
  "#a77ee0",
  "#e6cf5a",
  "#4cc4c4",
  "#c98f6b",
];

const iso = (d) => d.toISOString().slice(0, 10);
const addMonths = (s, n) => {
  const d = new Date(`${s}T12:00:00Z`);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  return iso(d);
};
const monthEnd = (s) => {
  const d = new Date(`${s.slice(0, 7)}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return iso(d);
};

/**
 * The family's own budget period (the dates they chose, pay day to pay day, a quarter or a year);
 * null for plain months.
 */
export function budgetPeriod(today, s) {
  const [y, m, d] = today.split("-").map(Number);
  const at = (yy, mm, day) => iso(new Date(Date.UTC(yy, mm, day, 12)));
  if (s?.budget_kind === "year") return [`${y}-01-01`, `${y}-12-31`];
  if (s?.budget_kind === "quarter") {
    const q = Math.floor((m - 1) / 3) * 3;
    return [at(y, q, 1), at(y, q + 3, 0)];
  }
  const pay = Number(s?.pay_day) || 1;
  const own = s?.plan_dates ?? [];
  if (pay < 2 && !own.length) return null;
  // A pay day past a short month's end is that month's last day.
  const start = (n) => at(y, n, Math.min(pay, new Date(Date.UTC(y, n + 1, 0)).getUTCDate()));
  const n = d >= Number(start(m - 1).slice(8)) ? m - 1 : m - 2;
  const next = new Date(`${start(n + 1)}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() - 1);
  let [from, to] = [start(n), iso(next)];
  const beside = (d, by) => {
    const x = new Date(`${d}T12:00:00Z`);
    x.setUTCDate(x.getUTCDate() + by);
    return iso(x);
  };
  for (const o of own) {
    if (today >= o.start && today <= o.end) return [o.start, o.end];
    if (o.end < today && o.end >= from) from = beside(o.end, 1);
    if (o.start > today && o.start <= to) to = beside(o.start, -1);
  }
  return [from, to];
}

/** Date ranges people ask for. */
function ranges(today, settings) {
  const period = budgetPeriod(today, settings);
  const m = today.slice(0, 7) + "-01";
  const y = today.slice(0, 4);
  return [
    ["this_month", "This month", m, monthEnd(m)],
    ["last_month", "Last month", addMonths(m, -1), monthEnd(addMonths(m, -1))],
    ["last_3", "Last 3 months", addMonths(m, -2), monthEnd(m)],
    ["last_12", "Last 12 months", addMonths(m, -11), monthEnd(m)],
    ["this_year", "This year", `${y}-01-01`, `${y}-12-31`],
    ["last_year", "Last year", `${+y - 1}-01-01`, `${+y - 1}-12-31`],
    ...(period ? [["this_period", "This budget period", ...period]] : []),
    ["custom", "Pick dates", null, null],
  ];
}

/** The ready-made reports. */
function builtIns(K) {
  const t = K.today();
  const [, , m0, m1] = ranges(t)[0];
  const [, , l0, l1] = ranges(t)[3];
  const [, , y0, y1] = ranges(t)[4];
  const d = K.data();
  const own = budgetPeriod(t, d.settings);
  const cards = d.accounts.filter((a) => a.type === "credit_card").map((a) => a.id);
  return [
    [
      "Monthly summary",
      { data: "both", range: "last_12", from: l0, to: l1, by: ["month", "type"], chart: "stacked" },
    ],
    [
      "Spending by category",
      {
        data: "spending",
        range: "this_month",
        from: m0,
        to: m1,
        by: ["category"],
        compare: "previous",
        chart: "donut",
      },
    ],
    [
      "Spending by payee",
      { data: "spending", range: "this_month", from: m0, to: m1, by: ["payee"], chart: "bar" },
    ],
    [
      "Income against spending",
      { data: "both", range: "last_12", from: l0, to: l1, by: ["month", "type"], chart: "bar" },
    ],
    [
      "Month by month",
      {
        data: "spending",
        range: "last_12",
        from: l0,
        to: l1,
        by: ["month", "category"],
        chart: "stacked",
      },
    ],
    [
      "Budget against actual",
      {
        data: "spending",
        range: own ? "this_period" : "this_month",
        from: own ? own[0] : m0,
        to: own ? own[1] : m1,
        by: ["category"],
        chart: "bar",
      },
    ],
    [
      "Cash flow",
      {
        data: "both",
        range: "last_12",
        from: l0,
        to: l1,
        by: ["month"],
        measure: "sum",
        chart: "bar",
        running: true,
      },
    ],
    [
      "Net worth over time",
      { data: "balances", range: "last_12", from: l0, to: l1, by: ["none"], chart: "area" },
    ],
    [
      "Account group balances",
      { data: "balances", range: "last_12", from: l0, to: l1, by: ["group"], chart: "line" },
    ],
    [
      "Top payees",
      { data: "spending", range: "last_12", from: l0, to: l1, by: ["payee"], chart: "blocks" },
    ],
    [
      "Tag report (a holiday's whole cost)",
      {
        data: "spending",
        range: "this_year",
        from: y0,
        to: y1,
        by: ["tag", "category"],
        chart: "stacked",
      },
    ],
    cards.length && [
      "Credit card statements",
      {
        data: "spending",
        range: "last_12",
        from: l0,
        to: l1,
        by: ["month", "account"],
        chart: "stacked",
        filters: { accounts: cards },
      },
    ],
    [
      "Recurring costs",
      {
        data: "spending",
        range: "last_12",
        from: l0,
        to: l1,
        by: ["payee"],
        chart: "bar",
        filters: { source: ["recurring"] },
      },
    ],
    [
      "Spending by day",
      { data: "spending", range: "last_12", from: l0, to: l1, by: ["day"], chart: "heat" },
    ],
    [
      "Year in review",
      {
        data: "spending",
        range: "this_year",
        from: y0,
        to: y1,
        by: ["category"],
        compare: "last_year",
        chart: "bar",
      },
    ],
  ].filter(Boolean);
}

/** A key's words: a category's name, "March 2025", "Mon"… */
function labeller(K, by) {
  const d = K.data();
  const name = (list, id, field = "name") => list?.find((x) => x.id === id)?.[field];
  return (g, key) => {
    if (key === "" || key === null || key === undefined)
      return g === "none"
        ? "Total"
        : g === "tag"
          ? "No tag"
          : g === "person"
            ? "No one"
            : g === "group"
              ? "In no group"
              : g === "category" || g === "subcategory"
                ? "No category"
                : g === "payee"
                  ? "No payee"
                  : "None";
    switch (g) {
      case "category":
      case "subcategory": {
        const c = name(d.categories, key, "parent_id");
        const n = name(d.categories, key) ?? "Removed category";
        return g === "subcategory" && c ? `${name(d.categories, c)} › ${n}` : n;
      }
      case "tag":
        return `#${name(d.tags, key) ?? "removed"}`;
      case "payee":
        return name(d.payees, key) ?? "Removed payee";
      case "account":
        return name(d.accounts, key) ?? "Account";
      case "group":
        return name(d.groups, key) ?? "Group";
      case "person":
        return name(d.people, key, "display_name") ?? "Person";
      case "type":
        return key === "income" ? "Income" : "Spending";
      case "month":
        return `${MONTHS[+key.slice(5, 7) - 1]} ${key.slice(0, 4)}`;
      case "quarter":
        return key.replace("-Q", " Q");
      case "week":
        return `Week of ${K.day(key)}`;
      case "day":
        return K.day(key);
      case "dow":
        return DOW[+key];
      default:
        return String(key);
    }
  };
}

/** The Reports screen. */
export async function reportsView(K, body) {
  const { h } = K.ui;
  const today = K.today();
  const saved = (await K.mapi("GET", "reports")).reports;
  // What's being looked at: a ready-made one to start.
  // What was open is kept when the screen is drawn again (after opening and saving an entry).
  const keep = K.keep();
  let current = keep.report ?? {
    name: "Spending by category",
    id: null,
    spec: builtIns(K)[1][1],
  };
  const pre = sessionStorage.getItem("openbaya.money.report");
  const special = sessionStorage.getItem("openbaya.money.special");
  sessionStorage.removeItem("openbaya.money.special");
  if (pre) {
    sessionStorage.removeItem("openbaya.money.report");
    const s = saved.find((r) => r.id === pre);
    if (s) current = { name: s.name, id: s.id, spec: s.spec };
  }
  if (special === "summary" || special === "items")
    current = {
      name: special === "items" ? "Item prices" : "Monthly family summary",
      id: null,
      special,
      spec: {},
    };

  const side = h("aside.money-rp-side");
  const out = h("div.money-rp-out");
  fill(body, h("div.money-reports", side, out));

  const pickList = () =>
    h(
      "section.card",
      h("h2", "Reports"),
      h(
        "select",
        {
          "aria-label": "Open a report",
          onchange: (e) => {
            const v = e.target.value;
            // The top line is the report already open.
            if (!v) return;
            if (v.startsWith("x:")) {
              current = {
                name: v === "x:items" ? "Item prices" : "Monthly family summary",
                id: null,
                special: v.slice(2),
                spec: {},
              };
              keep.report = current;
              fill(side, pickList());
              return v === "x:items" ? itemsView(K, out) : summaryView(K, out);
            }
            if (v.startsWith("b:")) {
              const [name, spec] = builtIns(K)[+v.slice(2)];
              current = { name, id: null, spec: structuredClone(spec) };
            } else {
              const s = saved.find((r) => r.id === v.slice(2));
              current = { name: s.name, id: s.id, spec: structuredClone(s.spec) };
            }
            draw();
          },
        },
        h("option", { value: "" }, current.name),
        h(
          "optgroup",
          { label: "Ready-made" },
          builtIns(K).map(([n], i) => h("option", { value: `b:${i}` }, n)),
        ),
        h(
          "optgroup",
          { label: "More" },
          h("option", { value: "x:summary" }, "Monthly family summary"),
          h("option", { value: "x:items" }, "Item prices"),
        ),
        saved.length
          ? h(
              "optgroup",
              { label: "Saved" },
              saved.map((r) =>
                h("option", { value: `s:${r.id}` }, `${r.pinned ? "📌 " : ""}${r.name}`),
              ),
            )
          : null,
      ),
    );

  function draw() {
    keep.report = current;
    if (current.special) {
      fill(side, pickList());
      return current.special === "items" ? itemsView(K, out) : summaryView(K, out);
    }
    // A rolling range moves with today: "This month" is always this month.
    const roll = ranges(today, K.data().settings).find((x) => x[0] === current.spec.range);
    if (roll) [current.spec.from, current.spec.to] = [roll[2], roll[3]];
    fill(side, pickList(), builder());
    run();
  }

  // ---------- the builder ----------
  function builder() {
    const s = current.spec;
    s.filters ??= {};
    const d = K.data();
    const sel = (label, options, value, onchange) =>
      h(
        "label",
        label,
        h(
          "select",
          { onchange: (e) => (onchange(e.target.value), run()) },
          options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)),
        ),
      );
    const multi = (label, items, key) => {
      const chosen = new Set(s.filters[key] || []);
      const count = h("span");
      const counted = () => (count.textContent = chosen.size ? ` (${chosen.size})` : "");
      counted();
      // A long list is searched; only what's chosen shows until something is typed.
      const long = items.length > 12;
      const rows = [];
      const find = h("input", {
        type: "search",
        placeholder: `Search ${label.toLowerCase()}`,
        "aria-label": `Search ${label.toLowerCase()}`,
        oninput: () => match(),
      });
      const match = () => {
        const q = find.value.trim().toLowerCase();
        for (const r of rows)
          r.el.hidden = long && !chosen.has(r.id) && !(q && r.name.toLowerCase().includes(q));
      };
      const el = h(
        "details",
        h("summary", label, count),
        long ? find : null,
        h(
          "div.money-rp-checks",
          items.map(([id, name]) => {
            const el = h(
              "label.check",
              h("input", {
                type: "checkbox",
                checked: chosen.has(id),
                onchange: (e) => {
                  if (e.target.checked) chosen.add(id);
                  else chosen.delete(id);
                  s.filters[key] = [...chosen];
                  counted();
                  run();
                },
              }),
              ` ${name}`,
            );
            rows.push({ id, name, el });
            return el;
          }),
        ),
      );
      match();
      return el;
    };
    const rng = ranges(today, K.data().settings);
    const which =
      (s.range && rng.some((x) => x[0] === s.range) ? s.range : null) ??
      rng.find(([, , f, t]) => f === s.from && t === s.to)?.[0] ??
      "custom";
    const from = h("input", {
      type: "date",
      value: s.from || "",
      "aria-label": "From",
      onchange: (e) => ((s.from = e.target.value), run()),
    });
    const to = h("input", {
      type: "date",
      value: s.to || "",
      "aria-label": "To",
      onchange: (e) => ((s.to = e.target.value), run()),
    });
    const dates = h("div.row", { hidden: which !== "custom" }, from, to);
    const cats = d.categories.filter((c) => !c.hidden);
    const amount = (key, label) =>
      h("input", {
        inputmode: "decimal",
        placeholder: label,
        "aria-label": label,
        value: s.filters[key] ? (s.filters[key] / 100).toFixed(2) : "",
        onchange: (e) => {
          const v = K.toMinor(e.target.value);
          if (v === null && e.target.value.trim()) K.ui.toast("That isn't an amount");
          s.filters[key] = v !== null && v >= 0 ? v : null;
          run();
        },
      });
    return h(
      "details.card.money-rp-build",
      { open: settingsOpen, ontoggle: (e) => (settingsOpen = e.currentTarget.open) },
      h("summary", "Settings and filters"),
      sel("Show", DATA, s.data || "spending", (v) => (s.data = v)),
      sel(
        "Dates",
        rng.map(([v, l]) => [v, l]),
        which,
        (v) => {
          const r = rng.find((x) => x[0] === v);
          s.range = r[2] ? v : null;
          if (r[2]) {
            s.from = r[2];
            s.to = r[3];
            from.value = s.from;
            to.value = s.to;
          }
          dates.hidden = v !== "custom";
        },
      ),
      dates,
      sel(
        "Compare with",
        [
          ["", "Nothing"],
          ["previous", "The period before"],
          ["last_year", "The same time last year"],
        ],
        s.compare || "",
        (v) => (s.compare = v || null),
      ),
      sel(
        "Group by",
        Object.entries(GROUP_LABELS),
        s.by?.[0] || "category",
        (v) => (s.by = [v, ...(s.by?.slice(1) || [])]),
      ),
      sel(
        "Then by",
        [["", "—"], ...Object.entries(GROUP_LABELS).filter(([k]) => k !== "none")],
        s.by?.[1] || "",
        (v) => (s.by = [s.by?.[0] || "category", ...(v ? [v] : [])]),
      ),
      sel("Measure", MEASURES, s.measure || "sum", (v) => (s.measure = v)),
      sel("Chart", CHARTS, s.chart || "bar", (v) => (s.chart = v)),
      h(
        "label.check",
        h("input", {
          type: "checkbox",
          checked: !!s.each_currency,
          onchange: (e) => ((s.each_currency = e.target.checked), run()),
        }),
        " Each currency apart (not converted)",
      ),
      h("h3", "Filters"),
      h("input", {
        type: "search",
        placeholder: "Words in the note or payee",
        "aria-label": "Text",
        value: s.filters.q || "",
        onchange: (e) => ((s.filters.q = e.target.value), run()),
      }),
      multi(
        "Accounts",
        d.accounts.map((a) => [a.id, a.name]),
        "accounts",
      ),
      d.groups?.length
        ? multi(
            "Account groups",
            d.groups.map((g) => [g.id, g.name]),
            "groups",
          )
        : null,
      multi(
        "Categories",
        cats.map((c) => [
          c.id,
          c.parent_id
            ? `${cats.find((p) => p.id === c.parent_id)?.name ?? ""} › ${c.name}`
            : `${c.icon ? c.icon + " " : ""}${c.name}`,
        ]),
        "categories",
      ),
      d.tags.length
        ? [
            multi(
              "Tags",
              d.tags.map((t) => [t.id, `#${t.name}`]),
              "tags",
            ),
            sel(
              "Tags must be",
              [
                ["any", "Any of them"],
                ["all", "All of them"],
                ["none", "None of them"],
              ],
              s.filters.tag_mode || "any",
              (v) => (s.filters.tag_mode = v),
            ),
          ]
        : null,
      d.payees.length
        ? multi(
            "Payees",
            d.payees.map((p) => [p.id, p.name]),
            "payees",
          )
        : null,
      d.people?.length
        ? multi(
            "People",
            d.people.map((p) => [p.id, p.display_name]),
            "people",
          )
        : null,
      multi(
        "Status",
        [
          ["pending", "Pending"],
          ["cleared", "Cleared"],
          ["reconciled", "Reconciled"],
        ],
        "status",
      ),
      multi(
        "Added by",
        [
          ["manual", "Typed"],
          ["voice", "Spoken"],
          ["receipt", "Receipt"],
          ["import", "Imported"],
          ["recurring", "Repeat"],
          ["roundup", "Round-up"],
        ],
        "source",
      ),
      h("div.row", amount("min", "At least"), amount("max", "At most")),
    );
  }

  // ---------- running and drawing ----------
  let seq = 0;
  async function run() {
    const mine = ++seq;
    const s = current.spec;
    fill(out, h("section.card", h("p.muted", "Working it out…")));
    let r;
    try {
      r = await K.mapi("POST", "report", { spec: s });
    } catch (e) {
      if (mine === seq) fill(out, h("section.card", h("p.error", e.message)));
      return;
    }
    if (mine !== seq) return;
    show(r);
  }

  function show(r) {
    const s = current.spec;
    const by = r.by || r.spec.by;
    const label = labeller(K, by);
    const money = (v, cur) =>
      s.measure === "count" && s.data !== "balances" ? String(v) : K.fmt(v, cur || r.base);
    const rows = r.rows;
    const total = Object.entries(r.totals || {});
    const open = (row) => (s.data === "balances" ? null : () => entries(row, label, by));
    const head = h(
      "div.row",
      h("h2", current.name),
      h(
        "div.row.money-rp-actions",
        h("button", { type: "button", onclick: saveAs }, current.id ? "Save" : "Save as…"),
        current.id
          ? h(
              "button",
              { type: "button", onclick: pin },
              saved.find((x) => x.id === current.id)?.pinned ? "Unpin" : "Pin to home",
            )
          : null,
        h("button", { type: "button", onclick: () => csv(r, label, by) }, "CSV"),
        h("button", { type: "button", onclick: () => excel(r, label, by) }, "Excel"),
        canShareFiles()
          ? h("button", { type: "button", onclick: () => share(r, label, by) }, "Share")
          : null,
        h("button", { type: "button", onclick: () => window.print() }, "Print or PDF"),
        current.id ? h("button.link", { type: "button", onclick: remove }, "Remove") : null,
      ),
    );
    const sum = h(
      "p.money-rp-total",
      total.length ? total.map(([cur, v]) => money(v, cur)).join(" · ") : "Nothing in these dates.",
      s.data === "balances" ? " at the end" : "",
      r.compare
        ? h(
            "span.muted.money-rp-before",
            `Before: ${
              Object.entries(r.compare.totals)
                .map(([c, v]) => money(v, c))
                .join(" · ") || money(0)
            } (${rangeLabel(r.compare.from, r.compare.to)})`,
          )
        : null,
      r.unconverted?.length
        ? h(
            "span.warn",
            s.data === "balances"
              ? ` · ${r.unconverted.join(", ")} left out of the months before its first exchange rate`
              : ` · not counted, no exchange rate: ${r.unconverted.join(", ")}`,
          )
        : null,
    );
    const printHead = h(
      "div.money-rp-print",
      h("strong", current.name),
      ` · ${rangeLabel(r.spec.from, r.spec.to)} · ${GROUP_LABELS[by[0]]}${by[1] && by[1] !== "none" ? ` then ${GROUP_LABELS[by[1]]}` : ""}`,
    );
    fill(
      out,
      h(
        "section.card.money-rp-main",
        head,
        printHead,
        sum,
        rows.length
          ? h(
              "div.money-rp-panes",
              h("div.money-rp-chart", chart(K, s.chart || "bar", rows, by, label, money, open, r)),
              table(rows, by, label, money, open, r),
            )
          : null,
      ),
    );
  }

  function table(rows, by, label, money, open, r) {
    const s = current.spec;
    const two = by[1] && by[1] !== "none";
    const hasCompare = !!r.compare;
    const hasBudget = rows.some((x) => x.budget !== undefined && x.budget !== null);
    return h(
      "div.money-rp-table",
      h(
        "table.money-table",
        h(
          "thead",
          h(
            "tr",
            h("th", GROUP_LABELS[by[0]]),
            two ? h("th", GROUP_LABELS[by[1]]) : null,
            h("th.num", MEASURES.find((m) => m[0] === (s.measure || "sum"))[1]),
            s.data !== "balances" ? h("th.num", "% of total") : null,
            s.running || TIME.has(by[0]) ? h("th.num", "Running total") : null,
            hasCompare ? h("th.num", "Before") : null,
            hasCompare ? h("th.num", "Change") : null,
            hasBudget ? h("th.num", "Budget") : null,
            hasBudget ? h("th.num", "Left") : null,
          ),
        ),
        h(
          "tbody",
          rows.map((x) => {
            const go = open(x);
            return h(
              "tr",
              go
                ? {
                    tabindex: 0,
                    class: "tap",
                    onclick: go,
                    onkeydown: (e) => e.key === "Enter" && go(),
                  }
                : {},
              h("td", label(by[0], x.keys[0])),
              two ? h("td", label(by[1], x.keys[1])) : null,
              h("td.num", money(x.value, x.currency)),
              s.data !== "balances" ? h("td.num", `${x.pct}%`) : null,
              s.running || TIME.has(by[0]) ? h("td.num", money(x.running, x.currency)) : null,
              hasCompare ? h("td.num", money(x.compare ?? 0, x.currency)) : null,
              hasCompare
                ? h(
                    "td.num",
                    { class: change(x) > 0 && s.data === "spending" ? "num warn" : "num" },
                    changeText(x),
                  )
                : null,
              hasBudget ? h("td.num", x.budget === null ? "—" : money(x.budget, x.currency)) : null,
              hasBudget
                ? h(
                    "td.num",
                    { class: x.budget !== null && x.budget - x.value < 0 ? "num error" : "num" },
                    x.budget === null ? "—" : money(x.budget - x.value, x.currency),
                  )
                : null,
            );
          }),
        ),
      ),
    );
  }
  const change = (x) => x.value - (x.compare ?? 0);
  const changeText = (x) => {
    const c = x.compare ?? 0;
    if (!c) return x.value ? "new" : "—";
    const pct = Math.round(((x.value - c) / Math.abs(c)) * 100);
    return `${pct > 0 ? "+" : ""}${pct}%`;
  };

  // ---------- tap through ----------
  async function entries(row, label, by) {
    const s = current.spec;
    const what = [
      label(by[0], row.keys[0]),
      by[1] && by[1] !== "none" ? label(by[1], row.keys[1]) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const list = h("ul.list", h("li.empty", "Loading…"));
    K.ui.openSheet(h("h1", what), h("p.muted", rangeLabel(s.from, s.to)), list);
    const r = await K.mapi("POST", "report/entries", { spec: s, keys: row.keys });
    fill(
      list,
      ...(r.txns.length ? r.txns.map((t) => K.txnRow(t)) : [h("li.empty", "No entries.")]),
    );
    if (r.more) list.append(h("li.empty", "Showing the latest 200."));
  }

  // ---------- save, pin, remove, CSV ----------
  async function saveAs() {
    if (current.id)
      return K.act(async () => {
        const r = await K.mapi("PATCH", `reports/${current.id}`, { spec: current.spec });
        Object.assign(
          saved.find((x) => x.id === current.id),
          { spec: structuredClone(current.spec) },
        );
        return r;
      }, "Saved");
    const name = await K.ask("Save this report", { label: "Name", value: current.name });
    K.act(async () => {
      const r = await K.mapi("POST", "reports", { name, spec: current.spec });
      keep.report = current = { ...current, id: r.id, name };
      return r;
    }, "Report saved");
  }
  function pin() {
    const s = saved.find((x) => x.id === current.id);
    K.act(
      async () => {
        const r = await K.mapi("PATCH", `reports/${current.id}`, { pinned: !s.pinned });
        return r;
      },
      s.pinned ? "Unpinned" : "Pinned to Money's home",
    );
  }
  function remove() {
    if (!confirm(`Remove the saved report ${current.name}? (Undo in History brings it back.)`))
      return;
    K.act(async () => {
      const r = await K.mapi("DELETE", `reports/${current.id}`);
      keep.report = current = { ...current, id: null };
      return r;
    }, "Removed");
  }
  /** The table as rows: a heading row, then numbers as numbers (pounds, not pence). */
  function tableRows(r, label, by) {
    const s = current.spec;
    const two = by[1] && by[1] !== "none";
    const money = (v) => (s.measure === "count" && s.data !== "balances" ? v : v / 100);
    const budget = r.rows.some((x) => x.budget !== undefined && x.budget !== null);
    const left = (x) =>
      x.budget == null ? ["", ""] : [x.budget / 100, (x.budget - x.value) / 100];
    return [
      [
        GROUP_LABELS[by[0]],
        ...(two ? [GROUP_LABELS[by[1]]] : []),
        "Currency",
        MEASURES.find((m) => m[0] === (s.measure || "sum"))[1],
        "% of total",
        "Running total",
        ...(r.compare ? ["Before"] : []),
        ...(budget ? ["Budget", "Left"] : []),
      ],
      ...r.rows.map((x) => [
        label(by[0], x.keys[0]),
        ...(two ? [label(by[1], x.keys[1])] : []),
        x.currency,
        money(x.value),
        x.pct,
        money(x.running),
        ...(r.compare ? [money(x.compare ?? 0)] : []),
        ...(budget ? left(x) : []),
      ]),
    ];
  }
  const fileName = (ext) =>
    `${current.name.replace(/[^\w -]+/g, "").trim() || "report"} ${current.spec.from} to ${current.spec.to}.${ext}`;
  function csv(r, label, by) {
    download(csvBlob(tableRows(r, label, by)), fileName("csv"));
  }
  async function excel(r, label, by) {
    download(await xlsxBlob(K, current.name, tableRows(r, label, by), r), fileName("xlsx"));
  }
  /** Share from the phone (WhatsApp, email, Files…) as an Excel file; else download it. */
  async function share(r, label, by) {
    const file = new File(
      [await xlsxBlob(K, current.name, tableRows(r, label, by), r)],
      fileName("xlsx"),
      {
        type: XLSX_TYPE,
      },
    );
    if (navigator.canShare?.({ files: [file] }))
      return navigator.share({ files: [file], title: current.name }).catch(() => null);
    download(file, file.name);
  }

  draw();
}

// ---------- charts ----------

const NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs))
    if (v !== null && v !== undefined) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k) el.append(k);
  return el;
}
const title = (text) => {
  const t = svg("title");
  t.textContent = text;
  return t;
};
/** Makes a mark open the entries behind it, by mouse or keyboard. */
const tappable = (el, go, text) => {
  if (!go) return el;
  el.setAttribute("tabindex", "0");
  el.setAttribute("role", "button");
  el.setAttribute("aria-label", text);
  el.setAttribute("class", `${el.getAttribute("class") || ""} tap`.trim());
  el.addEventListener("click", go);
  el.addEventListener(
    "keydown",
    (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go()),
  );
  return el;
};

/** Splits rows into x positions (first key) and series (second key). */
function shape(rows, by) {
  const xs = [...new Set(rows.map((r) => r.keys[0]))];
  const series = [...new Set(rows.map((r) => (by[1] && by[1] !== "none" ? r.keys[1] : "")))];
  const at = new Map(
    rows.map((r) => [`${r.keys[0]}\u0000${by[1] && by[1] !== "none" ? r.keys[1] : ""}`, r]),
  );
  return { xs, series, at };
}

function legend(h, series, by, label) {
  if (series.length < 2) return null;
  return h(
    "ul.money-rp-legend",
    series
      .slice(0, 16)
      .map((s, i) =>
        h("li", h("span", { style: `background:${COLOURS[i % COLOURS.length]}` }), label(by[1], s)),
      ),
  );
}

function chart(K, kind, rows, by, label, money, open, r) {
  const { h } = K.ui;
  if (kind === "table") return null;
  if (kind === "donut") return donut(h, rows, by, label, money, open);
  if (kind === "blocks") return blocks(h, rows, by, label, money, open);
  if (kind === "heat") return heat(h, rows, by, label, money, open, r);
  if (kind === "line" || kind === "area")
    return lines(h, rows, by, label, money, open, kind === "area");
  return bars(h, rows, by, label, money, open, kind === "stacked");
}

function bars(h, rows, by, label, money, open, stacked) {
  const { xs, series, at } = shape(rows.slice(0, 400), by);
  const many = xs.length > 12;
  const W = Math.max(480, xs.length * (stacked ? 28 : 16 + series.length * 10));
  const H = 260;
  const pad = { l: 8, r: 8, t: 10, b: many ? 60 : 36 };
  let lo = 0;
  let hi = 0;
  for (const x of xs) {
    let pos = 0;
    let neg = 0;
    for (const s of series) {
      const v = at.get(`${x}\u0000${s}`)?.value ?? 0;
      if (stacked) v >= 0 ? (pos += v) : (neg += v);
      else {
        hi = Math.max(hi, v);
        lo = Math.min(lo, v);
      }
    }
    if (stacked) {
      hi = Math.max(hi, pos);
      lo = Math.min(lo, neg);
    }
  }
  const span = hi - lo || 1;
  const y = (v) => pad.t + ((hi - v) / span) * (H - pad.t - pad.b);
  const slot = (W - pad.l - pad.r) / xs.length;
  const g = svg("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "money-rp-svg",
    role: "group", // its bars and slices open the entries behind them
    "aria-label": "Bar chart",
  });
  g.append(svg("line", { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: "axis" }));
  xs.forEach((x, i) => {
    let pos = 0;
    let neg = 0;
    const bw = stacked ? slot * 0.7 : (slot * 0.8) / series.length;
    series.forEach((s, j) => {
      const row = at.get(`${x}\u0000${s}`);
      if (!row) return;
      const v = row.value;
      let top;
      let bottom;
      if (stacked) {
        if (v >= 0) {
          bottom = pos;
          top = pos += v;
        } else {
          top = neg;
          bottom = neg += v;
        }
      } else {
        top = Math.max(v, 0);
        bottom = Math.min(v, 0);
      }
      const bx = pad.l + i * slot + (stacked ? slot * 0.15 : slot * 0.1 + j * bw);
      const text = `${label(by[0], x)}${s ? ` · ${label(by[1], s)}` : ""}: ${money(v, row.currency)}`;
      g.append(
        tappable(
          svg(
            "rect",
            {
              x: bx,
              y: y(top),
              width: Math.max(1, bw - 1),
              height: Math.max(1, y(bottom) - y(top)),
              rx: 2,
              fill: COLOURS[j % COLOURS.length],
            },
            title(text),
          ),
          open(row),
          text,
        ),
      );
    });
    if (!many || i % Math.ceil(xs.length / 12) === 0) {
      const tx = pad.l + i * slot + slot / 2;
      const t = svg("text", {
        x: tx,
        y: H - pad.b + 14,
        class: "lbl",
        "text-anchor": many ? "end" : "middle",
        transform: many ? `rotate(-40 ${tx} ${H - pad.b + 14})` : null,
      });
      t.textContent = axis(by[0], x, label, many ? 14 : Math.max(6, Math.floor(slot / 6)));
      g.append(t);
    }
  });
  return h("div", h("div.money-rp-scroll", g), legend(h, series, by, label));
}

function lines(h, rows, by, label, money, open, area) {
  const { xs, series, at } = shape(rows, by);
  const W = Math.max(480, xs.length * 40);
  const H = 240;
  const pad = { l: 8, r: 8, t: 10, b: 36 };
  const vals = rows.map((r) => r.value);
  const hi = Math.max(0, ...vals);
  const lo = Math.min(0, ...vals);
  const y = (v) => pad.t + ((hi - v) / (hi - lo || 1)) * (H - pad.t - pad.b);
  const x = (i) =>
    pad.l + (xs.length < 2 ? (W - pad.l - pad.r) / 2 : (i / (xs.length - 1)) * (W - pad.l - pad.r));
  const g = svg("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "money-rp-svg",
    role: "group", // its bars and slices open the entries behind them
    "aria-label": area ? "Area chart" : "Line chart",
  });
  g.append(svg("line", { x1: pad.l, x2: W - pad.r, y1: y(0), y2: y(0), class: "axis" }));
  series.slice(0, 16).forEach((s, j) => {
    const pts = xs.map((k, i) => [i, at.get(`${k}\u0000${s}`)]).filter(([, r]) => r);
    if (!pts.length) return;
    const d = pts
      .map(([i, r], n) => `${n ? "L" : "M"}${x(i).toFixed(1)},${y(r.value).toFixed(1)}`)
      .join(" ");
    const c = COLOURS[j % COLOURS.length];
    if (area)
      g.append(
        svg("path", {
          d: `${d} L${x(pts.at(-1)[0])},${y(0)} L${x(pts[0][0])},${y(0)} Z`,
          fill: c,
          opacity: 0.25,
        }),
      );
    g.append(svg("path", { d, fill: "none", stroke: c, "stroke-width": 2.5 }));
    for (const [i, r] of pts) {
      const text = `${label(by[0], xs[i])}${s ? ` · ${label(by[1], s)}` : ""}: ${money(r.value, r.currency)}`;
      g.append(
        tappable(
          svg("circle", { cx: x(i), cy: y(r.value), r: 4, fill: c }, title(text)),
          open(r),
          text,
        ),
      );
    }
  });
  const step = Math.ceil(xs.length / 12);
  xs.forEach((k, i) => {
    if (i % step) return;
    const t = svg("text", { x: x(i), y: H - 12, class: "lbl", "text-anchor": "middle" });
    t.textContent = axis(by[0], k, label, 10);
    g.append(t);
  });
  return h("div", h("div.money-rp-scroll", g), legend(h, series, by, label));
}

function donut(h, rows, by, label, money, open) {
  const pos = rows.filter((r) => r.value > 0);
  const total = pos.reduce((a, r) => a + r.value, 0) || 1;
  const top = pos.slice(0, 9);
  const rest = pos.slice(9).reduce((a, r) => a + r.value, 0);
  const R = 90;
  const r0 = 56;
  const g = svg("svg", {
    viewBox: "-100 -100 200 200",
    class: "money-rp-svg donut",
    role: "group", // its bars and slices open the entries behind them
    "aria-label": "Donut chart",
  });
  let a = -Math.PI / 2;
  const arc = (v, colour, text, go) => {
    // Never quite all the way round: a ring that ends where it starts draws nothing.
    const b = a + Math.min((v / total) * Math.PI * 2 - 0.0001, Math.PI * 2 - 0.01);
    const big = b - a > Math.PI ? 1 : 0;
    const p = (ang, rad) =>
      `${(Math.cos(ang) * rad).toFixed(2)},${(Math.sin(ang) * rad).toFixed(2)}`;
    const d = `M${p(a, R)} A${R},${R} 0 ${big} 1 ${p(b, R)} L${p(b, r0)} A${r0},${r0} 0 ${big} 0 ${p(a, r0)} Z`;
    g.append(tappable(svg("path", { d, fill: colour }, title(text)), go, text));
    a = b + 0.0001;
  };
  top.forEach((r, i) =>
    arc(
      r.value,
      COLOURS[i % COLOURS.length],
      `${label(by[0], r.keys[0])}: ${money(r.value, r.currency)} (${r.pct}%)`,
      open(r),
    ),
  );
  if (rest) arc(rest, "#888", `Everything else: ${money(rest)}`, null);
  const t = svg("text", { x: 0, y: 6, "text-anchor": "middle", class: "mid" });
  t.textContent = money(total, top[0]?.currency);
  g.append(t);
  return h(
    "div.money-rp-donut",
    g,
    h(
      "ul.money-rp-legend",
      top.map((r, i) =>
        h(
          "li",
          h("span", { style: `background:${COLOURS[i % COLOURS.length]}` }),
          `${label(by[0], r.keys[0])} · ${r.pct}%`,
        ),
      ),
      rest ? h("li", h("span", { style: "background:#888" }), "Everything else") : null,
    ),
  );
}

/** Category blocks: each block's size is its share (rows of blocks, biggest first). */
function blocks(h, rows, by, label, money, open) {
  const pos = rows.filter((r) => r.value > 0).slice(0, 30);
  const total = pos.reduce((a, r) => a + r.value, 0) || 1;
  return h(
    "div.money-rp-blocks",
    pos.map((r, i) => {
      const go = open(r);
      return h(
        "div",
        {
          style: `flex-grow:${r.value / total};flex-basis:${Math.max(8, (r.value / total) * 100)}%;background:${COLOURS[i % COLOURS.length]}`,
          title: `${label(by[0], r.keys[0])}: ${money(r.value, r.currency)}`,
          ...(go
            ? {
                tabindex: 0,
                role: "button",
                class: "tap",
                onclick: go,
                onkeydown: (e) => e.key === "Enter" && go(),
              }
            : {}),
        },
        h("strong", label(by[0], r.keys[0])),
        h("span", `${money(r.value, r.currency)} · ${r.pct}%`),
      );
    }),
  );
}

/** A calendar of days, darker where more was spent (needs "Group by: Day"). */
function heat(h, rows, by, label, money, open, r) {
  if (by[0] !== "day") return h("p.muted", "The calendar heat map needs Group by: Day.");
  const by1 = new Map(rows.map((x) => [x.keys[0], x]));
  const max = Math.max(1, ...rows.map((x) => Math.abs(x.value)));
  const start = new Date(`${r.spec.from}T12:00:00Z`);
  const end = new Date(`${r.spec.to}T12:00:00Z`);
  const months = [];
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = iso(d);
    const ym = key.slice(0, 7);
    if (!months.length || months.at(-1).ym !== ym)
      months.push({ ym, days: [], lead: (d.getUTCDay() + 6) % 7 });
    months.at(-1).days.push(key);
  }
  return h(
    "div.money-rp-heat",
    months.slice(-24).map((m) =>
      h(
        "div.month",
        h("div.muted", `${MONTHS[+m.ym.slice(5, 7) - 1]} ${m.ym.slice(0, 4)}`),
        h(
          "div.grid",
          Array.from({ length: m.lead }, () => h("span.blank")),
          m.days.map((d) => {
            const x = by1.get(d);
            const go = x ? open(x) : null;
            const level = x ? Math.min(1, Math.abs(x.value) / max) : 0;
            return h(
              "span",
              {
                style: x ? `background: rgba(78,155,230,${0.15 + level * 0.85})` : "",
                title: `${d}${x ? `: ${money(x.value, x.currency)}` : ""}`,
                ...(go
                  ? {
                      tabindex: 0,
                      role: "button",
                      class: "tap",
                      onclick: go,
                      onkeydown: (e) => e.key === "Enter" && go(),
                    }
                  : {}),
              },
              String(+d.slice(8, 10)),
            );
          }),
        ),
      ),
    ),
  );
}

/** A label under a chart: months as "Jan 26", so the year is never cut off. */
const axis = (g, key, label, n) =>
  g === "month" && key
    ? `${MONTHS[+key.slice(5, 7) - 1]} ${key.slice(2, 4)}`
    : shorten(label(g, key), n);
const shorten = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Pinned reports on Money's home: each one's name and its total, opening it in Reports. */
export async function pinnedCard(K, box) {
  const { h } = K.ui;
  const { reports } = await K.mapi("GET", "reports");
  const pinned = reports.filter((r) => r.pinned);
  if (!pinned.length) return;
  const items = await Promise.all(
    pinned.slice(0, 6).map(async (p) => {
      const roll = ranges(K.today(), K.data().settings).find((x) => x[0] === p.spec.range);
      if (roll) [p.spec.from, p.spec.to] = [roll[2], roll[3]];
      const r = await K.mapi("POST", "report", { spec: p.spec }).catch(() => null);
      const total = r
        ? Object.entries(r.totals)
            .map(([c, v]) => K.fmt(v, c))
            .join(" · ") || "—"
        : "—";
      return h(
        "button.money-plan-item",
        {
          type: "button",
          onclick: () => {
            sessionStorage.setItem("openbaya.money.report", p.id);
            K.setView("reports");
          },
        },
        h("strong", p.name),
        h("span.muted", `${total} · ${rangeLabel(p.spec.from, p.spec.to)}`),
      );
    }),
  );
  K.put(box, h("section.card.money-plan-home", h("h2", "Pinned reports"), items));
}

// ---------- files: CSV, Excel, sharing ----------

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const canShareFiles = () => {
  try {
    return !!navigator.canShare?.({ files: [new File(["x"], "x.xlsx", { type: XLSX_TYPE })] });
  } catch {
    return false;
  }
};
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function csvBlob(rows) {
  // A name starting with = + - or @ would run as a formula in a spreadsheet: a ' keeps it text.
  const safe = (v) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  const q = (v) => `"${String(safe(v) ?? "").replace(/"/g, '""')}"`;
  return new Blob([`\ufeff${rows.map((r) => r.map(q).join(",")).join("\r\n")}\r\n`], {
    type: "text/csv",
  });
}
/** An Excel file: the table, and a sheet saying what the report is (dates, filters). */
async function xlsxBlob(K, name, rows, r) {
  const { moneyImport } = await K.loadParser();
  const about = [
    ["Report", name],
    ["From", r?.spec?.from ?? ""],
    ["To", r?.spec?.to ?? ""],
    ["Currency", r?.base ?? ""],
    ["Made", K.today()],
  ];
  if (r?.unconverted?.length)
    about.push(["Not counted (no exchange rate)", r.unconverted.join(", ")]);
  const bytes = moneyImport.writeXlsx([
    { name: name.slice(0, 31), rows },
    { name: "About", rows: about },
  ]);
  return new Blob([bytes], { type: XLSX_TYPE });
}

// ---------- item prices ----------

const UNIT = { l: "litre", kg: "kg", each: "item" };
async function itemsView(K, out) {
  const { h } = K.ui;
  const q = h("input", {
    type: "search",
    placeholder: "Milk, eggs, nappies…",
    "aria-label": "Find an item",
  });
  const days = h(
    "select",
    { "aria-label": "Over" },
    [
      ["90", "Last 90 days"],
      ["365", "Last year"],
      ["1095", "Last 3 years"],
    ].map(([v, l]) => h("option", { value: v, selected: v === "365" }, l)),
  );
  const list = h("div");
  let rows = [];
  const load = async () => {
    fill(list, h("p.muted", "Looking…"));
    const r = await K.mapi(
      "GET",
      `items?q=${encodeURIComponent(q.value.trim())}&days=${days.value}`,
    );
    rows = r.items;
    if (!rows.length)
      return fill(
        list,
        h(
          "p.muted",
          "No item prices yet. They come from receipts you scan, or items added to an entry.",
        ),
      );
    fill(
      list,
      h(
        "div.money-rp-table",
        h(
          "table.money-table",
          h(
            "thead",
            h(
              "tr",
              h("th", "Item"),
              h("th.num", "Bought"),
              h("th.num", "Lowest"),
              h("th.num", "Highest"),
              h("th.num", "Average"),
              h("th.num", "Latest"),
              h("th", "Cheapest lately (90 days)"),
            ),
          ),
          h(
            "tbody",
            rows.map((x) =>
              h(
                "tr",
                h(
                  "td",
                  x.name,
                  x.unit
                    ? h("div.muted", `${K.fmt(x.unit.minor, x.currency)} per ${UNIT[x.unit.per]}`)
                    : null,
                ),
                h("td.num", String(x.count)),
                h("td.num", K.fmt(x.lowest, x.currency)),
                h("td.num", K.fmt(x.highest, x.currency)),
                h("td.num", K.fmt(x.average, x.currency)),
                h(
                  "td.num",
                  K.fmt(x.latest.price, x.currency),
                  h("div.muted", K.day(x.latest.date)),
                ),
                h(
                  "td",
                  x.cheapest_shop
                    ? [
                        x.cheapest_shop.shop,
                        h(
                          "div.muted",
                          `${K.fmt(x.cheapest_shop.price, x.currency)}${x.cheapest_shop.unit ? ` (${K.fmt(x.cheapest_shop.unit.minor, x.currency)}/${UNIT[x.cheapest_shop.unit.per]})` : ""} on ${K.day(x.cheapest_shop.date)}`,
                        ),
                      ]
                    : "—",
                ),
              ),
            ),
          ),
        ),
      ),
    );
  };
  const table = () => [
    [
      "Item",
      "Bought",
      "Lowest",
      "Highest",
      "Average",
      "Latest",
      "Latest date",
      "Price per",
      "Unit",
      "Cheapest shop (90 days)",
      "Its price",
    ],
    ...rows.map((x) => [
      x.name,
      x.count,
      x.lowest / 100,
      x.highest / 100,
      x.average / 100,
      x.latest.price / 100,
      x.latest.date,
      x.unit ? x.unit.minor / 100 : "",
      x.unit ? UNIT[x.unit.per] : "",
      x.cheapest_shop?.shop ?? "",
      x.cheapest_shop ? x.cheapest_shop.price / 100 : "",
    ]),
  ];
  q.addEventListener("change", load);
  days.addEventListener("change", load);
  fill(
    out,
    h(
      "section.card.money-rp-main",
      h(
        "div.row",
        h("h2", "Item prices"),
        h(
          "div.row.money-rp-actions",
          h(
            "button",
            {
              type: "button",
              onclick: () => download(csvBlob(table()), `Item prices ${K.today()}.csv`),
            },
            "CSV",
          ),
          h(
            "button",
            {
              type: "button",
              onclick: async () =>
                download(
                  await xlsxBlob(K, "Item prices", table(), null),
                  `Item prices ${K.today()}.xlsx`,
                ),
            },
            "Excel",
          ),
          h("button", { type: "button", onclick: () => window.print() }, "Print or PDF"),
        ),
      ),
      h(
        "p.muted",
        "From receipts and items on entries. Sizes in the name (2L, 6x330ML, 500g) give a price per litre or kilo.",
      ),
      h("div.row", q, days),
      list,
    ),
  );
  load();
}

// ---------- the monthly family summary ----------

/** One printable page in plain words: spent, saved, budgets, bills ahead and goals. */
export async function summaryView(K, out, month = null) {
  const { h } = K.ui;
  const t = K.today();
  const first = month ?? addMonths(t.slice(0, 7) + "-01", -1);
  const last = monthEnd(first);
  const name = `${MONTHS[+first.slice(5, 7) - 1]} ${first.slice(0, 4)}`;
  fill(out, h("section.card", h("p.muted", "Putting it together…")));
  const spec = (over) => ({ data: "spending", from: first, to: last, by: ["category"], ...over });
  const [cats, both, budget, plan, insights] = await Promise.all([
    K.mapi("POST", "report", { spec: spec({ compare: "previous" }) }),
    K.mapi("POST", "report", { spec: spec({ data: "both", by: ["type"] }) }),
    K.mapi("GET", `budget?date=${first}&today=${last}`).catch(() => null),
    K.mapi("GET", "plan/summary").catch(() => null),
    K.mapi("GET", `insights?today=${last}`).catch(() => ({ insights: [] })),
  ]);
  const base = cats.base;
  const f = (v) => K.fmt(v, base);
  const label = labeller(K, ["category"]);
  const spent = cats.totals[base] ?? 0;
  const before = cats.compare?.totals?.[base] ?? 0;
  const income = both.rows.find((x) => x.keys[0] === "income")?.sum ?? 0;
  const saved = income - spent;
  const top = cats.rows.slice(0, 5);
  const lines = (budget?.lines || []).filter((l) => l.target_type === "category");
  const over = lines.filter((l) => l.left < 0);
  const coming = (plan?.forecast?.coming || []).slice(0, 8);
  const goals = plan?.goals || [];
  const words = [];
  words.push(
    `In ${name} the family spent ${f(spent)}${before ? `, ${spent > before ? `${f(spent - before)} more` : `${f(before - spent)} less`} than the month before` : ""}.`,
  );
  if (income)
    words.push(
      saved >= 0
        ? `${f(income)} came in, so ${f(saved)} was left over.`
        : `${f(income)} came in: ${f(-saved)} more went out than came in.`,
    );
  if (top.length)
    words.push(
      `The most went on ${top
        .slice(0, 3)
        .map((x) => `${label("category", x.keys[0]).toLowerCase()} (${f(x.value)})`)
        .join(", ")}.`,
    );
  if (lines.length)
    words.push(
      over.length
        ? `${over.length} of ${lines.length} budget lines went over: ${over.map((l) => label("category", l.target_id)).join(", ")}.`
        : `Every budget line stayed within its plan.`,
    );
  fill(
    out,
    h(
      "section.card.money-rp-main.money-summary",
      h(
        "div.row",
        h("h2", `Family summary · ${name}`),
        h(
          "div.row.money-rp-actions",
          h(
            "button",
            { type: "button", onclick: () => summaryView(K, out, addMonths(first, -1)) },
            "‹ Earlier",
          ),
          first < t.slice(0, 7) + "-01" && addMonths(first, 1) <= t
            ? h(
                "button",
                { type: "button", onclick: () => summaryView(K, out, addMonths(first, 1)) },
                "Later ›",
              )
            : null,
          h("button", { type: "button", onclick: () => window.print() }, "Print or PDF"),
        ),
      ),
      h("div.money-rp-print", h("strong", `Family summary · ${name}`)),
      h("p.money-summary-words", words.join(" ")),
      h(
        "div.money-summary-grid",
        h("div", h("div.muted", "Spent"), h("strong", f(spent))),
        h("div", h("div.muted", "Came in"), h("strong", f(income))),
        h(
          "div",
          h("div.muted", saved >= 0 ? "Left over" : "Short"),
          h("strong", f(Math.abs(saved))),
        ),
      ),
      top.length
        ? [
            h("h3", "Where it went"),
            h(
              "ul.money-list",
              top.map((x) =>
                h(
                  "li.row",
                  h("span", label("category", x.keys[0])),
                  h("span", `${f(x.value)} · ${x.pct}%`),
                ),
              ),
            ),
          ]
        : null,
      lines.length
        ? [
            h("h3", "Budgets"),
            h(
              "ul.money-list",
              lines.map((l) =>
                h(
                  "li.row",
                  h("span", label("category", l.target_id)),
                  h(
                    "span",
                    { class: l.left < 0 ? "error" : "" },
                    l.left < 0 ? `${f(-l.left)} over` : `${f(l.left)} to spare`,
                  ),
                ),
              ),
            ),
          ]
        : null,
      insights.insights.length
        ? [
            h("h3", "Worth knowing"),
            h(
              "ul",
              insights.insights.slice(0, 4).map((x) => h("li", x.text)),
            ),
          ]
        : null,
      coming.length
        ? [
            h("h3", "Bills ahead"),
            h(
              "ul.money-list",
              coming.map((c) =>
                h(
                  "li.row",
                  h("span", `${K.day(c.date)} · ${c.label}`),
                  h("span", K.fmt(c.amount_minor, c.currency)),
                ),
              ),
            ),
          ]
        : null,
      goals.length
        ? [
            h("h3", "Goals"),
            h(
              "ul.money-list",
              goals.map((g) =>
                h(
                  "li.row",
                  h("span", g.name),
                  h("span", `${f(g.saved_minor)} of ${f(g.target_minor)} (${g.pct}%)`),
                ),
              ),
            ),
          ]
        : null,
    ),
  );
}

// ---------- insights on Money's home ----------

/** "Eating out is 40% higher than usual": the top few, each hideable for the month. */
export async function insightsCard(K, box) {
  const { h } = K.ui;
  const r = await K.mapi("GET", "insights");
  const month = K.today().slice(0, 7);
  const hidden = new Set(
    JSON.parse(localStorage.getItem(`openbaya.money.hidden.${month}`) || "[]"),
  );
  const list = r.insights.filter((x) => !hidden.has(x.key)).slice(0, 3);
  const items = list.map((x) =>
    h(
      "li.row",
      h("span", x.text),
      h(
        "button.link",
        {
          type: "button",
          "aria-label": "Hide this for the month",
          onclick: (e) => {
            hidden.add(x.key);
            localStorage.setItem(`openbaya.money.hidden.${month}`, JSON.stringify([...hidden]));
            e.target.closest("li").remove();
          },
        },
        "✕",
      ),
    ),
  );
  // Early in the month: last month's family summary is ready.
  const ready =
    +K.today().slice(8, 10) <= 7
      ? h(
          "button.money-plan-item",
          {
            type: "button",
            onclick: () => {
              sessionStorage.setItem("openbaya.money.special", "summary");
              K.setView("reports");
            },
          },
          h("strong", "Last month's family summary is ready"),
          h("span.muted", "Spent, saved, budgets, bills ahead and goals, in plain words"),
        )
      : null;
  if (!items.length && !ready) return;
  K.put(
    box,
    h(
      "section.card.money-plan-home",
      h("h2", "Worth knowing"),
      ready,
      items.length ? h("ul.money-list.money-insights", items) : null,
    ),
  );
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
