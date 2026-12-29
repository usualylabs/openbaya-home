// The weekly statement: receipts wait here, then the bank's lines arrive (the family's Excel
// sheet, or the bank's own file), each finds its receipt, and what's left to say is said here
// before anything is saved. The Import screen (money-import.js) is a separate, older way in.
import { categoryLookup, receiptRecordView, tagLookup } from "/money-more.js";

const CHUNK = 300;
const SHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ERRORS = {
  old_excel: "That's an old Excel file (.xls). Save it as .xlsx or CSV and try again.",
  unknown_format: "That file can't be read. Use the weekly sheet, or your bank's CSV download.",
  not_a_zip: "That Excel file is damaged. Save it again and retry.",
  weekly_headings:
    "The sheet's own headings (Type, Category, Tags, Shop, Transfer to, Notes) are missing from row 3, so what's typed under them can't be told apart. Put them back, or download a fresh sheet.",
};
/** A save that's under way, so one cut off half-way can be taken out again. */
const HALF = "openbaya.money.half-statement";

/** The statement being gone through. It stays while other screens are looked at. */
let st = null;
/** How the last one went, until another is started. */
let last = null;

const fill = (el, ...nodes) =>
  el.replaceChildren(
    ...nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false),
  );
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const daysAgo = (K, date) => Math.round((Date.parse(K.today()) - Date.parse(date)) / 86400000);
const holding = (a) => {
  try {
    return !!JSON.parse(a.meta || "{}").holding;
  } catch {
    return false;
  }
};
const usable = (K) => K.data().accounts.filter((a) => !a.archived && !holding(a));
const options = (K, list, picked) =>
  list.map((a) => K.ui.h("option", { value: a.id, selected: a.id === picked }, a.name));
const shopList = (K) =>
  K.ui.h(
    "datalist",
    { id: "money-weekly-shops" },
    K.data()
      .payees.filter((p) => !p.hidden)
      .map((p) => K.ui.h("option", { value: p.name })),
  );
const catName = (K, id) => {
  const c = K.byId(K.data().categories, id);
  if (!c) return "";
  const p = c.parent_id && K.byId(K.data().categories, c.parent_id);
  return p ? `${p.name} › ${c.name}` : c.name;
};
function download(name, bytes) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes], { type: SHEET }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Takes out what a save cut off half-way had added. Says how that save ended. */
async function tidy(K) {
  const half = JSON.parse(localStorage.getItem(HALF) || "null");
  // A fresh one may be another tab, saving right now.
  if (saving || !half || Date.now() - half.at < 60000) return null;
  const { imports } = await K.mapi("GET", "imports");
  const imp = imports.find((x) => x.id === half.id);
  if (imp?.state === "open")
    try {
      await K.mapi("DELETE", `imports/${half.id}`);
    } catch (e) {
      // Only the hub's own "changed since" is an answer. Locked, or no signal: tried again later.
      if (!["changed_since", "already_undone", "not_found"].includes(e.code)) throw e;
      K.ui.toast(`A save stopped half-way and couldn't be taken out: ${e.message}`);
      localStorage.removeItem(HALF);
      return null;
    }
  localStorage.removeItem(HALF);
  return !imp ? null : imp.state === "open" ? "open" : imp.state === "undone" ? null : "saved";
}

/** Leaves the open statement be: Money was reset, and its accounts are gone. */
export function forgetStatement() {
  st = null;
  last = null;
  localStorage.removeItem(HALF);
}

/** The last one was undone from the history: only its workbook's next tab is still of use. */
export function lastUndone() {
  if (last) last = last.next ? { words: "Undone.", next: last.next } : null;
}

/** The statement being gone through, as a screen of its own under Data. */
export async function weeklyView(K, body) {
  if (!st) return K.setView("data");
  return review(K, body);
}

/** The top of the Data screen: this week's statement, and the receipts waiting for it. */
export async function weeklySection(K, body) {
  let ended;
  try {
    ended = await tidy(K);
  } catch (e) {
    if (e.name === "Locked" || /lock/i.test(e.message)) throw e;
    const { h } = K.ui;
    return K.put(
      body,
      h(
        "section.card",
        h("h2", "The save was cut off"),
        h("p", e.message),
        h(
          "p.muted",
          "What had gone in will be taken out again, and what you typed is kept while the app stays open.",
        ),
        h("button.primary", { type: "button", onclick: () => K.setView("data") }, "Try again"),
      ),
    );
  }
  if (ended === "saved") {
    // The answer was lost, not the statement.
    st = null;
    K.ui.toast("That statement was saved after all. It's in the History.");
  } else if (ended) K.ui.toast("A save stopped half-way. What it had added is taken out again.");
  const { h } = K.ui;
  const { waiting } = await K.mapi("GET", "waiting");
  const input = h("input", {
    type: "file",
    accept: ".xlsx,.xlsm,.csv,.tsv,.txt,.ofx,.qfx,.qif,.xml,.sta,.mt940,.940",
    "aria-label": "Your bank statement",
    onchange: (e) => e.target.files[0] && open(K, body, e.target.files[0]),
  });
  const drop = h(
    "label.money-drop",
    {
      ondragover: (e) => (e.preventDefault(), drop.classList.add("over")),
      ondragleave: () => drop.classList.remove("over"),
      ondrop: (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        if (e.dataTransfer.files[0]) open(K, body, e.dataTransfer.files[0]);
      },
    },
    h("strong", "Choose your statement"),
    h("span.muted", "The Excel sheet you filled in, or the file as your bank gives it."),
    input,
  );
  K.put(
    body,
    st ? openCard(K) : last ? lastCard(K) : null,
    h(
      "section.card",
      h("h2", "This week's statement"),
      h(
        "p.muted",
        "Each line finds its receipt by amount and date. You see everything before it's saved, and lines that are in Money already are passed over.",
      ),
      usable(K).length
        ? drop
        : [
            h("p", "First add the account it's for, with what was in it before the first line."),
            h(
              "div.row",
              h(
                "button.primary",
                { type: "button", onclick: () => K.setView("accountlist") },
                "Add your accounts",
              ),
            ),
          ],
      h(
        "div.row.money-weekly-sheet",
        h("button", { type: "button", onclick: () => getSheet(K) }, "Download the Excel sheet"),
        h(
          "span.muted",
          "Paste the bank's lines in it and add categories, tags or shops beside them.",
        ),
      ),
    ),
    pile(K, waiting),
  );
}

/** A statement left part-way through, to go on with. */
function openCard(K) {
  const { h } = K.ui;
  return h(
    "section.card",
    h("h2", "A statement is open"),
    h("p", `${st.tab ? `${st.tab.name}, ` : ""}${st.file}. Nothing of it is saved yet.`),
    h(
      "div.row",
      h(
        "button.primary",
        { type: "button", onclick: () => K.setView("weekly") },
        "Carry on with it",
      ),
    ),
  );
}

function lastCard(K) {
  const { h } = K.ui;
  const r = last;
  return h(
    "section.card",
    h("h2", r.batch ? "Statement saved" : "Statement left"),
    h("p", r.words),
    r.unsorted
      ? h("p.muted", `${many(r.unsorted, "entry has", "entries have")} no category yet.`)
      : null,
    h(
      "div.row",
      r.batch
        ? h(
            "button.primary",
            { type: "button", onclick: () => K.setView("entries") },
            "See entries",
          )
        : null,
      r.next
        ? h(
            "button",
            {
              type: "button",
              onclick: () => {
                last = null;
                st = r.next;
                K.setView("weekly");
              },
            },
            `Next tab: ${r.next.tab.name}`,
          )
        : null,
      r.batch
        ? h(
            "button",
            {
              type: "button",
              onclick: () =>
                K.act(
                  async () => {
                    await K.mapi("POST", `history/${r.batch}/undo`);
                    // The workbook's other tabs are still there to do.
                    last = r.next ? { words: "Undone.", next: r.next } : null;
                  },
                  r.joined ? "Undone. Its receipts are waiting again." : "Undone",
                ),
            },
            "Undo it all",
          )
        : null,
    ),
  );
}

async function getSheet(K) {
  try {
    const P = (await K.loadParser()).moneyImport;
    const d = K.data();
    const cats = (kind) =>
      d.categories
        .filter((c) => c.kind === kind && !c.hidden)
        .map((c) => catName(K, c.id))
        .sort((a, b) => a.localeCompare(b));
    const accounts = usable(K).map((a) => a.name);
    download(
      "OpenBaya weekly statement.xlsx",
      P.writeWeekly({
        accounts,
        categories: [...cats("expense"), ...cats("income")],
        tags: d.tags.filter((t) => !t.hidden).map((t) => t.name),
        shops: d.payees.filter((p) => !p.hidden).map((p) => p.name),
        account: accounts[0],
      }),
    );
  } catch (e) {
    K.ui.toast(e.message);
  }
}

// ---------- the pile ----------

function pile(K, waiting) {
  const { h } = K.ui;
  const total = waiting.reduce((n, w) => n + (w.refund ? -1 : 1) * (w.amount_minor || 0), 0);
  return h(
    "section.card",
    h(
      "h2.money-group",
      "Receipts waiting",
      waiting.length ? h("span", `${waiting.length} · ${K.fmt(total, K.base())}`) : null,
    ),
    h("p.muted", "Not in any total until their bank line arrives, or you say how they were paid."),
    waiting.length
      ? h(
          "ul.list.money-waiting",
          waiting.map((w) => waitingRow(K, w)),
        )
      : h("p", "None waiting. Add photos of your receipts through the week."),
    h(
      "div.row",
      h("button.primary", { type: "button", onclick: () => addReceipts(K) }, "Add receipts"),
    ),
  );
}
const addReceipts = (K) => import("/money-more.js").then((m) => m.scanReceipt(K));

function waitingRow(K, w) {
  const { h } = K.ui;
  const old = daysAgo(K, w.date);
  const fit = w.fits[0];
  const acc = fit && K.byId(K.data().accounts, fit.account_id);
  return h(
    "li.item",
    K.ui.tappable(() => editWaiting(K, w), `${w.shop || "Receipt"}, open`),
    h(
      "div.main",
      h("div.title", w.shop || "Shop not read"),
      h(
        "div.meta",
        [
          K.day(w.date),
          w.refund ? "refund" : "",
          w.items.length ? many(w.items.length, "item") : "",
          w.category_id ? catName(K, w.category_id) : "",
          w.owner_id ? "only you see it" : "",
          old > 10 ? `waiting ${old} days` : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
      w.amount_minor ? null : h("div.meta.money-warn", "The total couldn't be read: add it"),
      fit
        ? h(
            "div.meta",
            `In Money already? ${K.byId(K.data().payees, fit.payee_id)?.name || fit.description || "An entry"}, ${K.day(fit.date)}, ${acc?.name || ""}`,
          )
        : null,
    ),
    h("div.money-amt", w.amount_minor ? K.fmt(w.amount_minor, K.base()) : "—"),
    h(
      "div.money-waiting-acts",
      fit
        ? h(
            "button",
            {
              type: "button",
              onclick: () =>
                K.act(
                  () => K.mapi("POST", `waiting/${w.id}/join`, { txn_id: fit.id }),
                  "Receipt added to it",
                ),
            },
            "It's this one",
          )
        : null,
      w.amount_minor
        ? h(
            "button",
            { type: "button", onclick: () => paidInCash(K, w) },
            w.refund ? "Got it in cash" : "Paid in cash",
          )
        : null,
    ),
  );
}

/** Cash never shows on a statement: straight into the cash account, or asked which. */
function paidInCash(K, w) {
  const { h } = K.ui;
  const save = (account_id) =>
    K.act(() => K.mapi("POST", `waiting/${w.id}/entry`, { account_id }), "Saved as an entry");
  const may = usable(K).filter((a) => !w.owner_id || a.owner_id === w.owner_id);
  const cash = may.filter((a) => a.type === "cash");
  if (cash.length === 1) return save(cash[0].id);
  const pick = h("select", { "aria-label": "Account" }, options(K, cash.length ? cash : may));
  K.ui.openSheet(
    h("h1", "Paid from which account?"),
    cash.length
      ? null
      : h(
          "p.muted",
          "There's no cash account yet. You can add one under Money, Data; or choose the account the cash came from.",
        ),
    h("label", "Account", pick),
    h("button.primary", { type: "button", onclick: () => save(pick.value) }, "Save"),
  );
}

function editWaiting(K, w) {
  const { h } = K.ui;
  const v = { category_id: w.category_id };
  const shop = h("input", { value: w.shop || "", list: "money-weekly-shops", maxlength: 120 });
  const total = h("input", {
    inputmode: "decimal",
    value: w.amount_minor ? (w.amount_minor / 100).toFixed(2) : "",
  });
  const date = h("input", { type: "date", value: w.date, max: K.today() });
  const note = h("input", { value: w.note || "", maxlength: 500 });
  const refund = h("input", { type: "checkbox", checked: !!w.refund });
  const mine = h("input", { type: "checkbox", checked: !!w.owner_id });
  const cat = categoryLookup(K, {
    kind: () => (refund.checked ? "income" : "expense"),
    get: () => v.category_id,
    set: (id) => (v.category_id = id),
    quick: 3,
  });
  cat.draw();
  refund.addEventListener("change", () => ((v.category_id = null), cat.draw()));
  const save = async () => {
    const m = total.value.trim() ? K.toMinor(total.value) : null;
    if (m !== null && !(m > 0)) throw new Error("Check the total");
    if (!date.value) throw new Error("Give its date");
    const name = shop.value.trim();
    const p = K.data().payees.find((x) =>
      [x.name, ...(x.aliases || [])].some((n) => n.toLowerCase() === name.toLowerCase()),
    );
    await K.mapi("PATCH", `waiting/${w.id}`, {
      shop: name || null,
      payee_id: p?.id ?? null,
      amount_minor: m,
      date: date.value,
      note: note.value.trim() || null,
      refund: refund.checked,
      private: mine.checked,
      category_id: v.category_id,
    });
  };
  const files = h("div.money-waiting-files");
  showFiles(K, w, files);
  const to = h("select", { "aria-label": "Account" }, options(K, usable(K)));
  K.ui.openSheet(
    h("h1", w.shop || "Waiting receipt"),
    shopList(K),
    h("label", "Shop", shop),
    h("div.money-two", h("label", "Total", total), h("label", "Date", date)),
    h("label", "Category (the statement can say too)"),
    cat.el,
    h("label", "Note", note),
    h("label.check", refund, " Money back (a refund)"),
    w.mine || w.owner_id
      ? h("label.check", mine, " Only I see it (it then joins only my private accounts)")
      : null,
    h("button.primary", { type: "button", onclick: () => K.act(save, "Saved") }, "Save"),
    files,
    h(
      "details",
      h("summary", "It won't be on a statement"),
      h("label", "Save it now, into", to),
      h(
        "button",
        {
          type: "button",
          onclick: () =>
            K.act(async () => {
              await save();
              return K.mapi("POST", `waiting/${w.id}/entry`, { account_id: to.value });
            }, "Saved as an entry"),
        },
        "Save as an entry",
      ),
    ),
    h(
      "button.link.danger",
      {
        type: "button",
        onclick: async () => {
          let ok = false;
          await K.act(async () => {
            await K.mapi("DELETE", `waiting/${w.id}`);
            ok = true;
          });
          if (ok)
            K.ui.toast("Receipt removed", () =>
              K.act(async () => {
                await K.mapi("POST", `waiting/${w.id}/restore`);
              }, "Put back"),
            );
        },
      },
      "Remove this receipt",
    ),
  );
}

/** The photo, and what was read off it. */
async function showFiles(K, w, box) {
  const { h } = K.ui;
  for (const f of w.files)
    try {
      const url = await K.blobUrl(`waiting-files/${f.id}`);
      if (f.mime === "application/json") {
        const rec = await (await fetch(url)).json();
        URL.revokeObjectURL(url);
        box.append(receiptRecordView(K, rec));
      } else {
        const img = h("img.money-receipt-pic", { src: url, alt: "The receipt" });
        img.onload = () => URL.revokeObjectURL(url);
        box.prepend(img);
      }
    } catch {
      box.append(h("p.muted", "One of its pictures couldn't be opened."));
    }
}

// ---------- opening a statement ----------

async function open(K, body, file) {
  const { toast } = K.ui;
  try {
    const P = (await K.loadParser()).moneyImport;
    if (file.size > 10 * 1024 * 1024)
      throw new Error(
        "That file is very big for a week. For a long history use Migration import, further down.",
      );
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (
      last?.next &&
      !confirm(
        `The tab “${last.next.tab.name}” hasn't been gone through yet. Open this file instead?`,
      )
    )
      return;
    if (await P.isSetupBook(bytes))
      throw new Error("That's the setup workbook. It goes in further down, under Setup data.");
    const base = { P, file: file.name, tab: null, rows: null, table: null };
    if (P.isZip(bytes)) {
      const tabs = await P.readWeekly(bytes);
      if (tabs && !tabs.length)
        throw new Error("There are no bank lines in the sheet yet. Paste them in and save it.");
      if (tabs) {
        // One tab at a time; the others wait their turn.
        const all = tabs.map((tab) => ({ ...base, tab, table: tab.table }));
        all.forEach((x, i) => (x.next = all[i + 1] ?? null));
        return begin(K, body, all[0]);
      }
    }
    const read = await P.readMoneyFile(file.name, bytes, K.today());
    if (
      read.kind === "full" ||
      read.kind === "tables" ||
      read.multi ||
      (read.kind === "rows" && read.table)
    )
      throw new Error(
        "That's another app's export. Bring it in with Migration import, further down.",
      );
    if (read.kind === "table") base.table = read.table;
    else base.rows = read.rows;
    await begin(K, body, base);
  } catch (e) {
    toast(ERRORS[e.message] || e.message);
  }
}

/** Finds the columns and the account, from last time where it can. */
async function begin(K, body, s) {
  const { P } = s;
  const accounts = usable(K);
  if (s.table) {
    const { formats } = await K.mapi("GET", "import-formats");
    s.raw = s.table; // as the bank wrote it: the dates are always read from here
    s.sig = `weekly|${P.headerSignature(s.table.header)}`.slice(0, 2000);
    s.formats = formats.filter((f) => f.header_sig === s.sig);
    const said = (s.tab?.account || "").trim();
    const named = accounts.find((a) => a.name.toLowerCase() === said.toLowerCase());
    // A name that isn't one of theirs is asked about, never swapped for another account.
    s.unknown = said && !named ? said : null;
    s.account = named
      ? named.id
      : said
        ? null
        : (s.formats[0]?.account_id ?? (accounts.length === 1 ? accounts[0].id : null));
    aim(K, s);
  } else {
    s.account = accounts.length === 1 ? accounts[0].id : null;
  }
  st = s;
  st.day = K.day;
  last = null;
  st.show = "look";
  if (!accounts.some((a) => a.id === st.account)) st.account = null;
  K.setView("weekly");
}

/**
 * How the columns are read for the account it's for. The columns can come from any account with the
 * same headings; which way money goes only from this one's own last time, since cards turn it.
 */
function aim(K, s) {
  const { P } = s;
  const saved = s.formats.find((f) => f.account_id === s.account);
  if (!s.chosen) {
    const guess = P.guessMapping(s.raw.header);
    if (guess.date === undefined) guess.date = P.dateColumn(s.raw);
    if (guess.date === undefined) delete guess.date;
    const { sign: _s, order: _o, decimal: _d, ...cols } = (saved ?? s.formats[0])?.mapping ?? guess;
    s.cols = cols;
  }
  s.usual = (saved ?? s.formats[0])?.mapping.order;
  s.sign = saved?.mapping.sign;
  s.turnKnown = !!saved?.mapping.sign;
  s.dates = null;
  read(K, s);
}
/** Reads the table by its columns. The decimal mark and the dates' order are this file's own. */
function read(K, s) {
  const { P } = s;
  let order = s.usual;
  if (s.cols.date !== undefined) {
    const r = P.readDates(s.raw, s.cols.date, K.today(), { usual: s.usual, force: s.dates });
    s.table = r.table;
    s.other = r.other;
    order = r.order;
    s.readAs = r;
  }
  s.map = {
    ...P.completeMapping(s.table, s.cols).mapping,
    order: order ?? "dmy",
    sign: s.sign ?? "negative_out",
  };
}
/** Goes through the lines again, keeping what was said about each. */
function anew(K) {
  st.old = st.lines ?? st.old;
  st.lines = null;
  K.setView("weekly");
}

const ready = () =>
  st.rows ||
  (st.map.date !== undefined &&
    [st.map.amount, st.map.out, st.map.in].some((x) => x !== undefined));

/** Reads the lines again and asks the hub what each one is. */
async function check(K) {
  const { P } = st;
  // Lines of a save that may yet be taken out again would look as if they were in already.
  if (localStorage.getItem(HALF))
    throw new Error("Another statement is still being saved. Try again in a minute.");
  const d = K.data();
  const acc = K.byId(d.accounts, st.account);
  let rows = st.rows;
  if (st.table) {
    rows = P.statementRows(st.table, st.map);
    if (!st.turnKnown) {
      const turn = P.looksTurned(
        rows.map((r) => r.amount_minor),
        { ...st.map, sign: "negative_out" },
        acc.type,
      );
      if (turn !== (st.map.sign === "positive_out") && turn) {
        st.sign = st.map.sign = "positive_out";
        rows = P.statementRows(st.table, st.map);
      }
      st.turnKnown = true;
    }
  }
  const { rules } = await K.mapi("GET", "rules");
  st.ctx = { accounts: usable(K), categories: d.categories, tags: d.tags, payees: d.payees, rules };
  st.bad = rows.filter((r) => r.problems.length);
  // Rows at the end without a date are usually the bank's own totals. They're shown, not hidden.
  if (st.table) {
    const read = new Set(rows.map((r) => r.line));
    st.table.rows.forEach((r, i) => {
      const line = st.table.first + i;
      const words = r.filter((f) => f !== "");
      if (!read.has(line) && words.length > 1)
        st.bad.push({ line, description: words.join(", "), problems: ["no date"] });
    });
  }
  // What was said about a line stays with it, however the lines are read this time.
  const seen = new Map((st.lines ?? st.old ?? []).map((l) => [l.row.line, l]));
  const same = st.checked === st.account;
  const twins = new Map();
  st.lines = rows
    .filter((r) => !r.problems.length)
    .map((row) => {
      const beside = st.tab?.beside[row.line] ?? P.NOTHING;
      const fingerprint = P.fingerprint(row);
      // Two alike in one file are told apart by which came first.
      const nth = (twins.get(fingerprint) ?? 0) + 1;
      twins.set(fingerprint, nth);
      const old = seen.get(row.line);
      const said = old?.touched ? old : null;
      const fresh = P.whatTheyMeant(beside, row.amount_minor, st.account, st.ctx);
      const way = said && Math.sign(said.row.amount_minor) === Math.sign(row.amount_minor);
      return {
        row,
        fingerprint,
        typed: !!(beside.type || beside.transfer),
        meant: !said ? fresh : keepSaid(said.meant, way, row.amount_minor),
        chosen: way ? said.chosen : undefined, // a receipt they picked, or null for none
        apart: (same && said?.apart) || false, // not the entry it looked like
        twin: same ? said?.twin : undefined, // "same" as one imported before, or "new"
        looked: (way && same && said.looked) || false,
        always: said?.always ?? null,
        touched: !!said,
      };
    });
  st.old = null;
  if (st.lines.length > 1000)
    throw new Error(
      "That's over 1,000 lines. For a long history use Migration import, on the Data screen.",
    );
  const { waiting } = await K.mapi("GET", "waiting");
  st.waiting = waiting;
  const { at, results } = await K.mapi("POST", "statement/check", {
    account_id: st.account,
    lines: st.lines.map((l) => {
      const f = P.fillIn(l.row, l.meant, null, st.ctx);
      return {
        date: l.row.date,
        amount_minor: l.row.amount_minor,
        text: `${f.payee_name || ""} ${l.row.payee} ${l.row.description}`.trim().slice(0, 1000),
        payee_id: f.payee_id,
        fingerprint: l.fingerprint,
      };
    }),
  });
  st.at = at;
  st.lines.forEach((l, i) => {
    l.is = results[i];
    // A bill that moves money between their own accounts is a transfer here too.
    const b = l.is.bill;
    if (b?.type === "transfer" && !l.touched && !l.typed && l.meant.type !== "transfer")
      l.meant = { ...l.meant, type: "transfer", transfer_account_id: b.transfer_account_id };
  });
  st.checked = st.account;
  work();
}

/** What was said about a line, on a line that may now go the other way or be another account's. */
function keepSaid(meant, sameWay, amount) {
  const m = { ...meant };
  if (m.transfer_account_id === st.account) m.transfer_account_id = null;
  if (sameWay) return m;
  if (m.type !== "transfer") m.type = amount < 0 ? "expense" : "income";
  // Categories are for money out or for money in.
  return { ...m, category_id: null, no_category: false };
}

/** What each line comes to, after a choice anywhere (a receipt can only be one line's). */
function work() {
  const { P, ctx } = st;
  const taken = new Set(
    st.lines
      .filter((l) => !l.meant.leave_out && l.twin !== "same")
      .map((l) => l.chosen)
      .filter(Boolean),
  );
  for (const l of st.lines) {
    const e = l.apart ? null : l.is.entry;
    // Under another name it's only offered, never joined unasked.
    const auto = l.is.receipt && l.is.named && !taken.has(l.is.receipt) ? l.is.receipt : null;
    const can = l.meant.type !== "transfer" && !l.meant.leave_out && e?.type !== "transfer";
    const id = !can ? null : l.chosen !== undefined ? l.chosen : auto;
    l.receipt = id ? (st.waiting.find((w) => w.id === id) ?? null) : null;
    l.entry = e;
    l.known = !l.apart && l.is.status === "imported";
    l.bill =
      l.is.status === "bill" &&
      !l.apart &&
      (l.is.bill.type === "transfer") === (l.meant.type === "transfer")
        ? l.is.bill
        : null;
    l.got = P.fillIn(l.row, l.meant, l.receipt, ctx, l.bill);
    const said = l.meant.category_id || l.receipt?.category_id;
    const adds =
      e &&
      ((!e.category_id &&
        !e.split &&
        e.type !== "transfer" &&
        (l.known ? said : l.got.category_id)) ||
        (!e.payee_id &&
          e.type !== "transfer" &&
          (l.known
            ? l.meant.payee_id || l.meant.payee_name
            : l.got.payee_id || l.got.payee_name)) ||
        (!e.tags.length && (l.meant.tag_ids.length || l.meant.new_tags.length)) ||
        (!e.note && l.meant.note) ||
        l.receipt);
    // They typed an expense, and the statement's line says it moved between their accounts.
    l.clash = !!e && !l.known && l.meant.type === "transfer" && e.type !== "transfer";
    // Maybe one imported before, worded otherwise: left out until they say it's another payment.
    l.like = l.is.like && !l.meant.leave_out ? l.is.like : null;
    const nothing =
      e?.type === "transfer" &&
      e.keyed &&
      !e.pending &&
      e.amount_minor === Math.abs(l.row.amount_minor);
    // A line in Money already is left alone unless there's something to add to it.
    l.goes =
      !l.meant.leave_out && (!l.like || l.twin === "new") && (l.known || nothing ? !!adds : true);
    l.maybe =
      can && l.chosen === undefined && !l.receipt && !e?.receipt
        ? [l.is.named ? null : l.is.receipt, ...l.is.maybe]
            .filter(Boolean)
            .filter((x) => !taken.has(x) && !st.lines.some((o) => o !== l && o.receipt?.id === x))
            .map((x) => st.waiting.find((w) => w.id === x))
            .filter(Boolean)
        : [];
    const cat = l.got.category_id || e?.category_id || e?.split;
    const transfer = (e?.type ?? l.meant.type) === "transfer";
    l.why = [];
    l.stop = false;
    if (l.like && !l.twin)
      l.why.push(
        `Looks like one imported before: “${l.like.text || "no wording"}”, ${st.day(l.like.date)}. It's left out unless it's another payment.`,
      );
    if (!l.goes) continue;
    l.stop = l.clash || (l.meant.type === "transfer" && !l.meant.transfer_account_id && !e);
    if (l.clash)
      l.why.push(
        `The sheet says transfer, but it matches ${st.day(e.date)}'s ${e.type} you typed yourself. Which is right?`,
      );
    if (l.looked && !l.stop) continue;
    if (!e || l.meant.asks.some((a) => /isn't one of your categories/.test(a)))
      l.why.push(...l.meant.asks);
    if (!cat && !transfer && !l.why.length) l.why.push("No category");
  }
}

// ---------- going through it ----------

const signed = (K, minor) => K.fmt(minor, K.byId(K.data().accounts, st.account)?.currency);

async function review(K, body) {
  const { h } = K.ui;
  const again = () => K.setView("weekly");
  const account = h(
    "select",
    {
      "aria-label": "Account",
      onchange: (e) => {
        st.account = e.target.value || null;
        st.unknown = null;
        if (st.raw) aim(K, st);
        anew(K);
      },
    },
    st.account ? null : h("option", { value: "" }, "Choose the account"),
    options(K, usable(K), st.account),
  );
  const top = h(
    "section.card.money-import",
    h(
      "div.row.money-weekly-top",
      h("h2", st.tab ? st.tab.name : "Statement"),
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            if (
              (st.lines ?? st.old)?.some((l) => l.touched) &&
              !confirm("Leave this statement? Nothing is saved.")
            )
              return;
            if (st.next) last = { words: `${st.tab.name}: nothing saved.`, next: st.next };
            st = null;
            K.setView("data");
          },
        },
        "Cancel",
      ),
    ),
    h("p.muted", st.file),
    h("label", "This is the statement for", account),
    st.unknown && !st.account
      ? h("p.money-warn", `The sheet says “${st.unknown}”, which isn't one of your accounts here.`)
      : null,
  );
  const rest = h("div.money-weekly-rest");
  K.put(body, top, rest);
  if (st.table && !ready()) return columns(K, rest);
  if (!st.account)
    return fill(rest, h("section.card", h("p", "Choose the account it's for to see its lines.")));
  if (!st.lines || st.checked !== st.account || st.stale) {
    fill(rest, h("p.loading", "Finding receipts and what's in Money already…"));
    st.stale = false;
    const mine = st;
    try {
      await check(K);
    } catch (e) {
      if (mine !== st) return;
      st.old = st.lines ?? st.old;
      st.lines = null;
      if (e.name === "Locked" || /lock/i.test(e.message)) throw e;
      return fill(
        rest,
        h(
          "section.card",
          h("p.error", e.message),
          h("p.muted", "Nothing has been saved."),
          h("button.primary", { type: "button", onclick: again }, "Try again"),
        ),
      );
    }
    if (mine !== st || !rest.isConnected) return;
  }
  lines(K, top, rest);
}

/** Only when the headings don't say: which column is the date, the wording and the amount. */
function columns(K, box, optional = false) {
  const { h } = K.ui;
  const t = st.raw;
  const cols = { ...st.cols };
  const pick = (field, label) =>
    h(
      "label",
      label,
      h(
        "select",
        {
          onchange: (e) => {
            if (e.target.value === "") delete cols[field];
            else cols[field] = Number(e.target.value);
          },
        },
        h("option", { value: "" }, "—"),
        t.header.map((n, i) =>
          h(
            "option",
            { value: i, selected: cols[field] === i },
            `${n || `Column ${i + 1}`}${t.rows[0]?.[i] ? ` (${t.rows[0][i].slice(0, 24)})` : ""}`,
          ),
        ),
      ),
    );
  fill(
    box,
    h(
      "section.card",
      h("h2", "Which column is which?"),
      optional
        ? null
        : h("p.muted", "The bank's headings don't say. It's remembered for next week."),
      h(
        "div.money-map",
        pick("date", "Date"),
        pick("description", "Description"),
        pick("amount", "Amount (one column)"),
        pick("out", "Money out"),
        pick("in", "Money in"),
      ),
      h(
        "button.primary",
        {
          type: "button",
          onclick: () => {
            if (cols.out !== undefined || cols.in !== undefined) delete cols.amount;
            if (
              cols.date === undefined ||
              [cols.amount, cols.out, cols.in].every((x) => x === undefined)
            )
              return K.ui.toast("Choose the date, and the amount");
            if (cols.date !== st.cols.date) st.dates = null;
            st.cols = cols;
            st.chosen = true;
            read(K, st);
            anew(K);
          },
        },
        "Next",
      ),
    ),
  );
}

function lines(K, top, box) {
  const { h } = K.ui;
  const redraw = () => (work(), lines(K, top, box));
  const go = st.lines.filter((l) => l.goes);
  const look = st.lines.filter((l) => l.why.length || (l.goes && (l.maybe.length || l.stop)));
  const alike = st.lines.filter((l) => l.like && !l.twin).length;
  const rest = st.lines.filter((l) => !l.goes);
  const joined = go.filter((l) => l.receipt).length;
  const sum = (sign) =>
    st.lines
      .filter((l) => Math.sign(l.row.amount_minor) === sign)
      .reduce((n, l) => n + l.row.amount_minor, 0);
  const views = [
    ["look", `To check ${look.length}`, look],
    ["all", `Going in ${go.length}`, go],
    ["rest", `Left out ${rest.length + st.bad.length}`, rest],
  ];
  if (st.show === "look" && !look.length) st.show = "all";
  const shown = views.find(([v]) => v === st.show)[2];
  const fresh = go.filter((l) => !l.entry).length;
  const turned = st.table && st.map.amount !== undefined;
  fill(
    box,
    h(
      "section.card.money-weekly",
      h(
        "div.money-weekly-sum",
        h("span", "Money out", h("b", signed(K, sum(-1)))),
        h("span", "Money in", h("b", signed(K, sum(1)))),
        h("span", "New entries", h("b", String(fresh))),
        h("span", "Receipts joined", h("b", String(joined))),
      ),
      h(
        "div.money-weekly-fix",
        turned
          ? h(
              "button.link",
              {
                type: "button",
                onclick: () => {
                  st.sign = st.map.sign =
                    st.map.sign === "positive_out" ? "negative_out" : "positive_out";
                  st.turnKnown = true;
                  anew(K);
                },
              },
              "Money in and out the wrong way round? Swap them",
            )
          : null,
        st.other
          ? h(
              "button.link",
              {
                type: "button",
                onclick: () => {
                  st.dates = st.other;
                  read(K, st);
                  anew(K);
                },
              },
              `Dates from ${span(K)}. Not right? Turn day and month round`,
            )
          : null,
        st.table
          ? h(
              "button.link",
              { type: "button", onclick: () => columns(K, box, true) },
              "Change the columns",
            )
          : null,
      ),
      h(
        "div.money-tabs",
        { role: "group", "aria-label": "Which lines" },
        views.map(([v, label]) =>
          h(
            "button",
            {
              type: "button",
              "aria-pressed": String(st.show === v),
              onclick: () => {
                st.show = v;
                lines(K, top, box);
              },
            },
            label,
          ),
        ),
      ),
      h(
        "ul.list.money-weekly-lines",
        shown.map((l) => lineRow(K, l, redraw)),
        st.show === "rest"
          ? st.bad.map((r) =>
              h(
                "li.item",
                h(
                  "div.main",
                  h("div.title", r.description || r.payee || "A line that can't be read"),
                  h(
                    "div.meta.money-warn",
                    `${st.tab ? `Row ${st.tab.at[r.line]}` : `Line ${r.line}`}: ${r.problems.join(", ")}`,
                  ),
                ),
              ),
            )
          : null,
        !shown.length && !(st.show === "rest" && st.bad.length)
          ? h("li.empty", st.show === "all" ? "Every line is in Money already." : "Nothing here.")
          : null,
      ),
      h(
        "div.row.money-weekly-go",
        h(
          "button.primary",
          { type: "button", disabled: !go.length, onclick: (e) => save(K, e.target) },
          go.length ? `Save ${many(go.length, "line")}` : "Nothing to save",
        ),
        look.length
          ? h(
              "span.muted",
              go.some((l) => l.stop)
                ? `${many(go.filter((l) => l.stop).length, "line needs", "lines need")} an answer before this can be saved.`
                : alike
                  ? `${many(alike, "line looks", "lines look")} like ${alike === 1 ? "one" : "some"} imported before and will be left out. Check ${alike === 1 ? "it" : "them"} first.`
                  : `${many(look.length, "line")} could use a look. You can also save now and finish later.`,
            )
          : null,
      ),
    ),
  );
}

/** The first and last day of the lines, which is where dates read wrongly show. */
function span(K) {
  const days = st.lines.map((l) => l.row.date).sort();
  return days.length ? `${K.day(days[0])} to ${K.day(days.at(-1))}` : "the statement";
}

/** A question about a line, with its answers as buttons. */
const answers = (K, l, redraw, list) =>
  K.ui.h(
    "div.money-waiting-acts",
    list.map(([label, does]) =>
      K.ui.h(
        "button",
        {
          type: "button",
          onclick: () => {
            does();
            l.touched = true;
            redraw();
          },
        },
        label,
      ),
    ),
  );

function lineRow(K, l, redraw) {
  const { h } = K.ui;
  const d = K.data();
  const e = l.entry;
  const shop = K.byId(d.payees, e?.payee_id || l.got.payee_id)?.name || l.got.payee_name || "";
  const other = K.byId(d.accounts, l.meant.transfer_account_id);
  const type = e?.type ?? l.meant.type;
  const tags = [...l.meant.tag_ids.map((t) => K.byId(d.tags, t)?.name), ...l.meant.new_tags];
  const status = l.meant.leave_out
    ? "Left out"
    : l.known
      ? l.goes
        ? "In Money already: adds what was empty"
        : "In Money already"
      : e
        ? "Matches an entry you made"
        : l.bill
          ? "Due bill, marked paid"
          : l.twin === "same"
            ? "Imported before"
            : "";
  const bank = l.row.description || l.row.payee;
  return h(
    "li.item",
    K.ui.tappable(() => editLine(K, l, redraw), `${shop || bank}, change`),
    h(
      "div.main",
      h(
        "div.title",
        type === "transfer"
          ? `Transfer${other ? (l.row.amount_minor < 0 ? ` to ${other.name}` : ` from ${other.name}`) : ""}`
          : shop || bank || "No wording",
      ),
      h(
        "div.meta",
        [
          K.day(l.row.date),
          catName(K, e?.category_id || l.got.category_id) || (e?.split ? "Split" : ""),
          tags
            .filter(Boolean)
            .map((t) => `#${t}`)
            .join(" "),
          shop && bank !== shop ? bank : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
      l.receipt || status
        ? h(
            "div.money-weekly-marks",
            l.receipt
              ? h(
                  "span.money-mark.ok",
                  K.icon("receipt", 14),
                  `${l.receipt.shop || "Receipt"}, ${K.day(l.receipt.date)}`,
                )
              : null,
            status ? h("span.money-mark", status) : null,
          )
        : null,
      l.why.map((w) => h("div.meta.money-warn", w)),
    ),
    h(
      "div",
      { class: l.row.amount_minor < 0 ? "money-amt neg" : "money-amt" },
      signed(K, l.row.amount_minor),
    ),
    l.like && !l.twin
      ? answers(K, l, redraw, [
          ["It's the same one", () => (l.twin = "same")],
          ["Another payment: add it", () => (l.twin = "new")],
        ])
      : null,
    l.goes && l.clash
      ? answers(K, l, redraw, [
          [
            `Keep it as ${e.type === "income" ? "income" : "an expense"}`,
            () => (l.meant = { ...l.meant, type: e.type, transfer_account_id: null, asks: [] }),
          ],
          ["Two different payments", () => (l.apart = true)],
        ])
      : null,
    l.goes && l.maybe.length
      ? h(
          "div.money-waiting-acts",
          l.maybe.slice(0, 3).map((w) =>
            h(
              "button",
              {
                type: "button",
                onclick: () => {
                  l.chosen = w.id;
                  l.touched = true;
                  redraw();
                },
              },
              K.icon("receipt", 14),
              `${w.shop || "Receipt"}, ${K.day(w.date)}, ${w.amount_minor ? K.fmt(w.amount_minor, K.base()) : "total not read"}`,
            ),
          ),
          h(
            "button.link",
            {
              type: "button",
              onclick: () => {
                l.chosen = null;
                l.touched = true;
                redraw();
              },
            },
            l.maybe.length === 1 ? "Not this one" : "None of these",
          ),
        )
      : null,
  );
}

/** Everything about one line, in a sheet. Nothing is saved until the statement is. */
function editLine(K, l, redraw) {
  const { h } = K.ui;
  const d = K.data();
  const { P } = st;
  const out = l.row.amount_minor < 0;
  const e = l.entry;
  const v = {
    category_id: l.meant.category_id ?? l.got.category_id,
    tags: [...l.meant.tag_ids],
    type: l.meant.type,
  };
  const was = { category_id: v.category_id };
  const type = h(
    "select",
    { onchange: () => ((v.type = type.value), shape()) },
    [
      [out ? "expense" : "income", out ? "Expense" : "Income"],
      ["transfer", out ? "Transfer to my own account" : "Transfer from my own account"],
    ].map(([x, t]) => h("option", { value: x, selected: x === v.type }, t)),
  );
  const shopName = K.byId(d.payees, l.got.payee_id)?.name || l.got.payee_name || "";
  const shop = h("input", { value: shopName, list: "money-weekly-shops", maxlength: 120 });
  const other = h(
    "select",
    h("option", { value: "" }, "Choose"),
    options(
      K,
      usable(K).filter((a) => a.id !== st.account),
      l.meant.transfer_account_id,
    ),
  );
  const cat = categoryLookup(K, {
    kind: () => (out ? "expense" : "income"),
    get: () => v.category_id,
    set: (id) => (v.category_id = id),
  });
  cat.draw();
  const tags = tagLookup(K, v);
  tags.draw();
  const newTags = h("input", { value: l.meant.new_tags.join(", "), maxlength: 200 });
  const note = h("input", { value: l.meant.note || "", maxlength: 500 });
  const free = st.waiting.filter(
    (w) => !st.lines.some((o) => o !== l && o.receipt?.id === w.id) && !w.refund === out,
  );
  const near = (w) =>
    Math.abs((w.amount_minor || 0) - Math.abs(l.row.amount_minor)) * 10 +
    Math.abs(Date.parse(w.date) - Date.parse(l.row.date)) / 86400000;
  const mayJoin = (w) => !w.owner_id || K.byId(d.accounts, st.account)?.owner_id === w.owner_id;
  const receipt = h(
    "select",
    h("option", { value: "" }, "No receipt"),
    free
      .filter(mayJoin)
      .sort((a, b) => near(a) - near(b))
      .map((w) =>
        h(
          "option",
          { value: w.id, selected: w.id === l.receipt?.id },
          `${w.shop || "Shop not read"}, ${K.day(w.date)}, ${w.amount_minor ? K.fmt(w.amount_minor, K.base()) : "total not read"}`,
        ),
      ),
  );
  const leave = h("input", { type: "checkbox", checked: l.meant.leave_out });
  const apart = h("input", { type: "checkbox", checked: l.apart });
  const words = P.bankWords(l.row.description);
  const always = h("input", {
    type: "checkbox",
    checked: !!l.always,
    onchange: () => (known.hidden = !always.checked),
  });
  const known = h("input", {
    value: l.always || words,
    maxlength: 80,
    "aria-label": "The bank's words",
  });
  known.hidden = !l.always;
  const spend = h(
    "div",
    h("label", "Shop or person", shop),
    h("label", "Category"),
    cat.el,
    e?.receipt || (!free.length && !l.receipt) ? null : h("label", "Receipt", receipt),
    words || l.always
      ? h(
          "div.money-always",
          h("label.check", always, " Use this shop and category whenever the bank says"),
          known,
        )
      : null,
  );
  const move = h("label", out ? "To" : "From", other);
  const shape = () => {
    spend.hidden = v.type === "transfer";
    move.hidden = v.type !== "transfer";
  };
  shape();
  const done = () => {
    if (v.type === "transfer" && !other.value && !leave.checked && !e)
      return K.ui.toast("Choose the other account");
    const name = shop.value.trim();
    const p = d.payees.find((x) =>
      [x.name, ...(x.aliases || [])].some((n) => n.toLowerCase() === name.toLowerCase()),
    );
    const m = l.meant;
    const split = newTags.value
      .split(/[,;]/)
      .map((t) => t.trim().replace(/^#/, ""))
      .filter(Boolean);
    l.meant = {
      ...m,
      leave_out: leave.checked,
      type: v.type,
      transfer_account_id: v.type === "transfer" ? other.value || null : null,
      // What was worked out stays worked out, so another receipt can still change it.
      ...(name !== shopName
        ? {
            no_payee: !name,
            payee_id: p?.id ?? null,
            payee_name: p ? null : name.slice(0, 120) || null,
          }
        : {}),
      category_id: v.category_id !== was.category_id ? v.category_id : m.category_id,
      no_category: v.category_id === was.category_id ? !!m.no_category : !v.category_id,
      tag_ids: v.tags,
      new_tags: split.map((t) => t.slice(0, 40)),
      note: note.value.trim() || null,
      asks: [],
    };
    if ((receipt.value || null) !== (l.receipt?.id ?? null)) l.chosen = receipt.value || null;
    l.apart = apart.checked;
    l.looked = true;
    l.touched = true;
    l.always = always.checked && known.value.trim().length >= 2 ? known.value.trim() : null;
    if (l.always) {
      // The others in this statement that say the same, unless they were gone through already.
      work();
      for (const o of st.lines)
        if (
          o !== l &&
          !o.looked &&
          o.meant.type === l.meant.type &&
          o.row.description.toLowerCase().includes(l.always.toLowerCase())
        ) {
          o.touched = true;
          o.meant = {
            ...o.meant,
            payee_id: o.meant.payee_id ?? (o.meant.payee_name ? null : l.got.payee_id),
            payee_name: o.meant.payee_name ?? (o.meant.payee_id ? null : l.got.payee_name),
            category_id: o.meant.category_id ?? l.got.category_id,
          };
        }
    }
    K.ui.closeSheet();
    redraw();
  };
  K.ui.openSheet(
    h("h1", signed(K, l.row.amount_minor)),
    h("p.muted", `${K.day(l.row.date)} · ${l.row.description || l.row.payee || "No wording"}`),
    e
      ? h(
          "p.muted",
          l.known
            ? "This line is in Money already. Only what's empty there is filled in."
            : "It matches an entry you made. Only what's empty there is filled in.",
        )
      : null,
    l.is.status === "bill" && !e
      ? h("label.check", apart, " It isn't the due bill: leave the bill unpaid")
      : null,
    e && !l.known
      ? h("label.check", apart, " It's a different payment: add it as a new entry")
      : l.apart
        ? h("label.check", apart, " Keep it apart from the entry it looks like")
        : null,
    shopList(K),
    h("label", "What is it?", type),
    spend,
    move,
    h("label", "Tags"),
    tags.el,
    l.meant.new_tags.length ? h("label", "New tags from the sheet", newTags) : null,
    h("label", "Note", note),
    h("label.check", leave, " Leave this line out"),
    h("button.primary", { type: "button", onclick: done }, "Done"),
  );
}

// ---------- saving ----------

let saving = false;
async function save(K, button) {
  if (saving) return;
  const stuck = st.lines.filter((l) => l.goes && l.stop);
  if (stuck.length) {
    st.show = "look";
    K.setView("weekly");
    return K.ui.toast(
      stuck.some((l) => l.clash)
        ? "Answer the line marked transfer first"
        : `${many(stuck.length, "transfer needs", "transfers need")} the other account`,
    );
  }
  saving = true;
  button.disabled = true;
  button.textContent = "Saving…";
  const s = st;
  try {
    await K.act(async () => {
      const go = s.lines.filter((l) => l.goes);
      const payees = [...new Set(go.map((l) => l.got.payee_name).filter(Boolean))];
      const tags = [...new Set(go.flatMap((l) => l.meant.new_tags))];
      const imp = await K.mapi("POST", "statement", {
        file_name: s.file.slice(0, 200),
        account_id: s.account,
        names: { payees: payees.map((name) => ({ name })), tags },
      });
      const note = (at) => localStorage.setItem(HALF, JSON.stringify({ id: imp.id, at }));
      note(Date.now());
      const who = (l) =>
        l.got.payee_id ||
        (l.got.payee_name ? imp.payees[l.got.payee_name.trim().toLowerCase()] : null) ||
        null;
      const rows = go.map((l) => {
        const transfer = l.meant.type === "transfer";
        return {
          type: l.meant.type,
          account_id: s.account,
          transfer_account_id: transfer ? l.meant.transfer_account_id : null,
          incoming: transfer && l.row.amount_minor > 0,
          amount_minor: Math.abs(l.row.amount_minor),
          date: l.row.date,
          payee_id: who(l),
          category_id: l.got.category_id,
          tag_ids: [
            ...l.meant.tag_ids,
            ...l.meant.new_tags.map((t) => imp.tags[t.toLowerCase()]),
          ].filter(Boolean),
          note: l.meant.note,
          description: (l.row.description || l.row.payee || "").slice(0, 500) || null,
          fingerprint: l.fingerprint,
          merge: l.entry?.id ?? null,
          receipt: l.receipt?.id ?? null,
        };
      });
      let fin;
      try {
        for (let i = 0; i < rows.length; i += CHUNK) {
          note(Date.now());
          await K.mapi("POST", `statement/${imp.id}/rows`, {
            already: i,
            at: s.at,
            rows: rows.slice(i, i + CHUNK),
          });
        }
        fin = await K.mapi("POST", `statement/${imp.id}/finish`, {
          bills: go.filter((l) => l.bill).map((l) => l.is.recurring_id),
        });
        localStorage.removeItem(HALF);
      } catch (e) {
        // Nothing half-done is left behind.
        // If that can't be done now (locked, no signal), it's done when this screen next opens.
        note(0);
        await K.mapi("DELETE", `imports/${imp.id}`)
          .then(() => localStorage.removeItem(HALF))
          .catch(() => {});
        s.stale = true;
        throw e;
      }
      await learn(K, s, go, who);
      if (s.table)
        await K.mapi("PUT", "import-formats", {
          name: `Weekly: ${K.byId(K.data().accounts, s.account)?.name || "account"}`,
          header_sig: s.sig,
          mapping: s.map,
          account_id: s.account,
        }).catch(() => null);
      const c = fin.counts;
      last = {
        batch: fin.batch_id,
        joined: c.joined,
        words: `${[
          many(c.added, "entry added", "entries added"),
          c.joined ? many(c.joined, "receipt joined", "receipts joined") : "",
          c.filled ? `${c.filled} matched with what was there` : "",
          s.lines.length - go.length ? `${s.lines.length - go.length} left out` : "",
          s.bad.length ? `${s.bad.length} not read` : "",
        ]
          .filter(Boolean)
          .join(", ")}.`,
        unsorted: go.filter((l) => !l.entry && l.meant.type !== "transfer" && !l.got.category_id)
          .length,
        next: s.next ?? null,
      };
      st = null;
      K.leave("data"); // where it says what was saved
    }, "Statement saved");
  } finally {
    saving = false;
  }
  // It didn't go through (the message says why): everything typed is still here.
  if (st === s && document.querySelector(".money-main")) K.setView("weekly");
}

/** "Whenever the bank says…": a rule, kept with the others under Payees. */
async function learn(K, s, go, who) {
  const have = new Set(s.ctx.rules.map((r) => r.contains.toLowerCase()));
  for (const l of go) {
    if (!l.always || have.has(l.always.toLowerCase())) continue;
    have.add(l.always.toLowerCase());
    if (!who(l) && !l.got.category_id) continue;
    await K.mapi("POST", "rules", {
      contains: l.always,
      payee_id: who(l),
      category_id: l.got.category_id,
    }).catch((e) => K.ui.toast(`Saved, but the bank's words weren't remembered: ${e.message}`));
  }
}
