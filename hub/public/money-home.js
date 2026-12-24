// Money's home cards in the new look: the period against the plan (a ring and each line),
// recent entries by day, and spending by month. Loaded when Money's home opens.

// The newer themes bring their own (themes.css); the rest use Money's greens.
const COLOURS = ["#14583a", "#3fb37a", "#8fd3ae", "#d8901f", "#7aa7ff", "#c77dba", "#b9c4bd"].map(
  (c, i) => `var(--mx-c${i + 1}, ${c})`,
);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const NS = "http://www.w3.org/2000/svg";

function svg(w, h, inner) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", `0 0 ${w} ${h}`);
  s.innerHTML = inner;
  return s;
}
const esc = (t) =>
  String(t).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

/** Rounded to whole pounds first, so what's shown as spent, planned and left adds up. */
const pounds = (m) => Math.round(m / 100) * 100;

/** Whole pounds, for the ring and the bars. */
const whole = (K, m) => K.fmt(pounds(m), K.base()).replace(/\.00$/, "");

/** The period against the plan: a ring of where it went, then every line's bar. */
export async function planVsCard(K, box) {
  const { h } = K.ui;
  const b = await K.mapi("GET", `budget?date=${K.today()}&today=${K.today()}`);
  const d = K.data();
  const lines = (b.lines || []).filter((l) => l.target_type === "category" && l.planned_minor > 0);
  if (!lines.length) {
    K.put(
      box,
      h(
        "section.card.mx-card",
        h("div.mx-ch", h("h2", "This period against the plan")),
        h("p.muted", "No plan yet. Make one and every line shows here, with what's left."),
        h(
          "button.primary",
          { type: "button", onclick: () => K.setView("plan") },
          "Plan this period",
        ),
      ),
    );
    return;
  }
  const name = (l) => d.categories.find((c) => c.id === l.target_id);
  const rows = lines
    .map((l, i) => ({
      l,
      c: name(l),
      spent: l.spent ?? 0,
      planned: l.planned_minor,
      colour: COLOURS[i % COLOURS.length],
    }))
    .sort((a, b) => b.spent - a.spent);
  // The same total as the header: what has no line in the plan counts too.
  const lined = rows.reduce((a, r) => a + r.spent, 0);
  const spent = Math.max(lined, b.spent_minor ?? 0);
  const loose = spent - lined;
  const planned = rows.reduce((a, r) => a + r.planned, 0);
  const pct = planned ? Math.round((spent / planned) * 100) : 0;
  // The ring.
  const size = 128;
  const thick = 16;
  const r = (size - thick) / 2;
  const circ = 2 * Math.PI * r;
  let off = 0;
  const arcs = [...rows, { spent: loose, colour: "var(--mx-other)" }]
    .filter((x) => x.spent > 0)
    .map((x) => {
      const len = (x.spent / Math.max(spent, 1)) * circ;
      const a = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${x.colour}" stroke-width="${thick}" stroke-dasharray="${Math.max(0, len - 2.5)} ${circ}" stroke-dashoffset="${-off}"/>`;
      off += len;
      return a;
    })
    .join("");
  const ring = svg(
    size,
    size,
    `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--mx-track)" stroke-width="${thick}"/><g transform="rotate(-90 ${size / 2} ${size / 2})">${arcs}</g><text x="50%" y="48%" text-anchor="middle" class="mx-ring-n ${pct > 100 ? "over" : ""}">${pct}%</text><text x="50%" y="63%" text-anchor="middle" class="mx-ring-l">of the plan</text>`,
  );
  ring.setAttribute("class", "mx-ring");
  ring.setAttribute("role", "img");
  ring.setAttribute("aria-label", `${pct}% of the plan used`);
  const over = rows.filter((x) => x.spent > x.planned).length;
  const near = rows.filter((x) => x.spent <= x.planned && x.spent / x.planned > 0.9).length;
  const line = (x) => {
    const p = x.spent / x.planned;
    const cls = p > 1 ? "over" : p > 0.9 ? "near" : "ok";
    const word =
      p > 1
        ? `${whole(K, pounds(x.spent) - pounds(x.planned))} over`
        : `${whole(K, pounds(x.planned) - pounds(x.spent))} left`;
    return h(
      "li.mx-pl",
      h(
        "div.mx-pl-r",
        h("span.mx-pl-ic", x.c?.icon || "•"),
        h("span.mx-pl-n", x.c?.name || "A category"),
        h(
          "span.mx-pl-v",
          h("b", whole(K, x.spent)),
          ` / ${whole(K, x.planned)}`,
          h(`span.mx-tag.${cls}`, word),
        ),
      ),
      h(
        "div.mx-track",
        h("i", {
          style: `width:${Math.min(100, p * 100)}%;background:${p > 1 ? "var(--mx-neg)" : x.colour}`,
        }),
      ),
    );
  };
  K.put(
    box,
    h(
      "section.card.mx-card",
      h(
        "div.mx-ch",
        h("h2", "This period against the plan"),
        h("button.link", { type: "button", onclick: () => K.setView("plan") }, "Plan"),
      ),
      h(
        "div.mx-donut",
        ring,
        h(
          "ul.mx-legend",
          rows
            .slice(0, 5)
            .map((x) =>
              h(
                "li",
                h("span.mx-dot", { style: `background:${x.colour}` }),
                x.c?.name || "—",
                h("b", whole(K, x.spent)),
              ),
            ),
          loose > 0
            ? h(
                "li",
                h("span.mx-dot", { style: "background:var(--mx-other)" }),
                "Not in the plan",
                h("b", whole(K, loose)),
              )
            : null,
        ),
      ),
      h(
        "div.mx-pace",
        h("div", "Planned", h("b", K.fmt(planned, K.base()))),
        h("div", "Spent", h("b", { class: spent > planned ? "neg" : "" }, K.fmt(spent, K.base()))),
      ),
    ),
    h(
      "section.card.mx-card",
      h("div.mx-ch", h("h2", "Each line"), h("span.muted", `${over} over · ${near} near`)),
      h("ul.mx-pls", rows.map(line)),
    ),
  );
}

/** Recent entries, grouped by day. */
export async function recentCard(K, box) {
  const { h } = K.ui;
  const r = await K.mapi("GET", "txns?limit=8");
  const list = (r.txns || r.items || []).slice(0, 8);
  if (!list.length) return;
  const days = new Map();
  for (const t of list) days.set(t.date, [...(days.get(t.date) || []), t]);
  const label = (d) =>
    d === K.today()
      ? "Today"
      : new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, {
          weekday: "short",
          day: "numeric",
          month: "short",
        });
  K.put(
    box,
    h(
      "section.card.mx-card",
      h(
        "div.mx-ch",
        h("h2", "Recent"),
        h("button.link", { type: "button", onclick: () => K.setView("entries") }, "All entries"),
      ),
      [...days.entries()].map(([d, ts]) => [
        h("div.mx-day", h("span", label(d))),
        ts.map((t) => K.txnRow(t, undefined, false)),
      ]),
    ),
  );
}

/** Spending by month, the last six. */
export async function monthsCard(K, box) {
  const { h } = K.ui;
  const to = K.today();
  const from = `${to.slice(0, 7)}-01`;
  const start = new Date(`${from}T12:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - 5);
  const r = await K.mapi("POST", "report", {
    spec: { data: "spending", from: start.toISOString().slice(0, 10), to, by: ["month"] },
  });
  const rows = (r.rows || []).slice(-6);
  if (rows.length < 2) return;
  const val = (x) => Math.max(0, x.value);
  const max = Math.max(...rows.map(val)) * 1.25 || 1;
  const avg = rows.slice(0, -1).reduce((a, x) => a + val(x), 0) / Math.max(1, rows.length - 1);
  const W = 320;
  const H = 120;
  const bw = W / rows.length;
  const bars = rows
    .map((x, i) => {
      const bh = (val(x) / max) * H;
      const xx = i * bw + bw * 0.2;
      const last = i === rows.length - 1;
      const name = MONTHS[+String(x.keys[0]).slice(5, 7) - 1] ?? "";
      return `<rect x="${xx}" y="${H - bh}" width="${bw * 0.6}" height="${bh}" rx="7" class="${last ? "mx-bar-now" : "mx-bar"}"/>${last ? `<text x="${xx + bw * 0.3}" y="${H - bh - 6}" text-anchor="middle" class="mx-bar-v">${esc(whole(K, val(x)))}</text>` : ""}<text x="${xx + bw * 0.3}" y="${H + 16}" text-anchor="middle" class="mx-bar-l">${name}</text>`;
    })
    .join("");
  const ay = H - (avg / max) * H;
  const chart = svg(
    W,
    H + 22,
    `${bars}<line x1="0" x2="${W}" y1="${ay}" y2="${ay}" class="mx-avg"/><text x="2" y="${ay - 5}" class="mx-bar-l">avg ${esc(whole(K, avg))}</text>`,
  );
  chart.setAttribute("class", "mx-bars");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", "Spending by month");
  K.put(
    box,
    h(
      "section.card.mx-card",
      h(
        "div.mx-ch",
        h("h2", "Spending by month"),
        h("button.link", { type: "button", onclick: () => K.setView("reports") }, "Reports"),
      ),
      chart,
    ),
  );
}
