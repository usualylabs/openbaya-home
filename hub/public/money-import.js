// M13 Money: import statements and other apps' histories, and export everything.
// Files are read on this device (the capture bundle's moneyImport); only the entries go to the hub.
// K is money.js's toolbox: ui (h, toast, openSheet…), mapi, data(), act, reload, fmt…

const ACCEPT =
  ".csv,.tsv,.txt,.xlsx,.ofx,.qfx,.qif,.xml,.sta,.mt940,.940,.zip,.db,.sqlite,.sqlite3,.db3";
const CHUNK = 300;
const FIELDS = [
  ["date", "Date"],
  ["description", "Description"],
  ["payee", "Payee"],
  ["amount", "Amount (+/−)"],
  ["out", "Money out"],
  ["in", "Money in"],
  ["type", "Debit/credit"],
  ["reference", "Reference"],
  ["balance", "Balance"],
  ["category", "Category"],
  ["subcategory", "Sub-category"],
  ["account", "Account"],
  ["transfer_account", "Transfer to account"],
  ["currency", "Currency"],
  ["tags", "Tags"],
  ["note", "Note"],
];
const SKIP_WHY = { imported: "already imported", entered: "already entered" };
const ERRORS = {
  old_excel: "That's an old Excel file (.xls). Save it as .xlsx or CSV and try again.",
  unknown_format: "That file isn't one Money can read. Try the bank's CSV, OFX or QIF download.",
  settings_file:
    "That XML file holds the app's settings, with no entries in it. Choose its database (.db) or its CSV export.",
  bad_database: "That database can't be read: it's damaged, or locked with a password.",
  bad_xml: "That XML file is cut short or damaged.",
  no_tables: "There are no entries to be found in that file.",
  too_big: "That database is too big to read here. Try the app's CSV export.",
};

function download(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The Import screen: pick a file, saved formats and export (earlier imports are on Data). */
export async function importView(K, body) {
  const { h } = K.ui;
  const formats = await K.mapi("GET", "import-formats");
  const input = h("input", {
    type: "file",
    accept: ACCEPT,
    "aria-label": "File to import",
    onchange: (e) => e.target.files[0] && start(K, body, e.target.files[0], formats.formats),
  });
  const drop = h(
    "label.money-drop",
    {
      ondragover: (e) => {
        e.preventDefault();
        drop.classList.add("over");
      },
      ondragleave: () => drop.classList.remove("over"),
      ondrop: (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        const f = e.dataTransfer.files[0];
        if (f) start(K, body, f, formats.formats);
      },
    },
    h("strong", "Choose a file, or drop it here"),
    h(
      "span.muted",
      "Bank statements (CSV, Excel, OFX, QFX, QIF, CAMT.053, MT940), other money apps' exports and backups (CSV, database or XML), the Expense Planner's full export, or Money's own export. The file is read on this device.",
    ),
    input,
  );
  K.put(
    body,
    h("section.card", h("h2", "Import"), drop),
    formats.formats.length
      ? h(
          "section.card",
          h("h2", "Saved bank formats"),
          h("p.muted", "Used again by themselves for a file with the same columns."),
          h(
            "ul.money-list",
            formats.formats.map((f) =>
              h(
                "li.row",
                h("span", f.name),
                h(
                  "button",
                  {
                    type: "button",
                    "aria-label": `Forget ${f.name}`,
                    onclick: () =>
                      K.act(async () => {
                        await K.mapi("DELETE", `import-formats/${f.id}`);
                        K.setView("import");
                      }, "Forgotten"),
                  },
                  "Forget",
                ),
              ),
            ),
          ),
        )
      : null,
    h(
      "section.card",
      h("h2", "Export"),
      h(
        "p.muted",
        "Everything in one zip of CSV files: accounts, categories, payees, tags, rules, repeats, rates and every entry. Another adult's private accounts aren't in it. Import it here again any time.",
      ),
      h(
        "div.row",
        h("button.primary", { type: "button", onclick: () => exportAll(K) }, "Export everything"),
        h("button", { type: "button", onclick: () => exportCsv(K) }, "Entries as one CSV"),
      ),
    ),
  );
}

async function allTxns(K) {
  const txns = [];
  for (let after = ""; ;) {
    const page = await K.mapi("GET", `export/txns?after=${encodeURIComponent(after)}&limit=2000`);
    txns.push(...page.txns);
    if (!page.next) return txns;
    after = page.next;
  }
}

export async function exportAll(K) {
  try {
    K.ui.toast("Getting everything ready…");
    const [P, data, txns] = await Promise.all([
      K.loadParser(),
      K.mapi("GET", "export"),
      allTxns(K),
    ]);
    const zip = P.moneyImport.buildExportZip({ ...data, txns }, new Date().toISOString());
    download(`openbaya-money-${K.today()}.zip`, new Blob([zip], { type: "application/zip" }));
  } catch (e) {
    K.ui.toast(e.message);
  }
}

/** Entries as one CSV (also for a filtered list: pass the entries). */
export async function exportCsv(K, list = null, name = null) {
  try {
    const [P, data] = await Promise.all([K.loadParser(), K.mapi("GET", "export")]);
    const txns = list ?? (await allTxns(K));
    const text = P.moneyImport.entriesCsv({ ...data, txns });
    download(
      name ?? `openbaya-entries-${K.today()}.csv`,
      new Blob(["\ufeff" + text], { type: "text/csv" }),
    );
  } catch (e) {
    K.ui.toast(e.message);
  }
}

// ---------- the wizard ----------

async function start(K, body, file, formats) {
  const { h } = K.ui;
  const P = (await K.loadParser()).moneyImport;
  const bytes = new Uint8Array(await file.arrayBuffer());
  let read;
  try {
    if (await P.isSetupBook(bytes))
      throw new Error(
        "That's the setup workbook. It goes in on the Data screen, under Setup data.",
      );
    read = await P.readMoneyFile(file.name, bytes, K.today());
  } catch (e) {
    K.ui.toast(ERRORS[e.message] || e.message);
    return;
  }
  begin({ K, P, h, body, file, bytes, read, formats });
}

/** The first step this file needs. */
function begin(st) {
  const { P, read, formats } = st;
  st.accountMap = {};
  st.names = { category: new Map(), tag: new Map(), payee: new Map(), currency: new Map() };
  st.single = false;
  st.history = false;
  if (read.kind === "tables") return tablesStep(st);
  if (read.kind === "table") {
    const sig = P.headerSignature(read.table.header);
    const saved = formats.find((f) => f.header_sig === sig);
    if (saved) {
      st.mapping = { ...saved.mapping };
      st.account = saved.account_id;
      st.savedFormat = saved;
    } else st.mapping = { ...read.mapping };
    st.orders = read.orders;
    return mapStep(st);
  }
  if (read.kind === "rows") {
    st.rows = read.rows;
    st.orders = read.orders;
    return datesStep(st, listStep);
  }
  st.rows = read.bundle.rows;
  return datesStep(st, accountsStep);
}

function frame(st, title, ...content) {
  const { h } = st;
  fill(
    st.body,
    h(
      "section.card.money-import",
      h(
        "div.row",
        h("h2", title),
        h("button", { type: "button", onclick: () => st.K.setView("import") }, "Cancel"),
      ),
      h("p.muted", `${st.file.name} · ${st.read.source}`),
      ...content,
    ),
  );
}

/** A database or XML file with several tables: which one has the entries. */
function tablesStep(st) {
  const { h, P } = st;
  frame(
    st,
    "Which part has the entries?",
    h("p.muted", "The likeliest is first. Pick the one whose lines look like your spending."),
    h(
      "ul.money-list",
      st.read.tables.slice(0, 30).map(({ name, table }) =>
        h(
          "li.row",
          h(
            "span",
            h("strong", name),
            h(
              "span.muted",
              ` · ${table.rows.length.toLocaleString()} ${table.rows.length === 1 ? "line" : "lines"} · ${table.header.slice(0, 8).join(", ")}`,
            ),
          ),
          h(
            "button",
            {
              type: "button",
              "aria-label": `Use ${name}`,
              onclick: () => {
                st.read = P.fromTable(table, st.read.source);
                begin(st);
              },
            },
            "Use this",
          ),
        ),
      ),
    ),
  );
}

/** Step 1 for bank tables: which column is which. */
function mapStep(st) {
  const { h, P, K } = st;
  const t = st.read.table;
  const preview = h("div.money-preview");
  const show = () => {
    const many = st.mapping.account !== undefined;
    const hasCat = st.mapping.category !== undefined || st.mapping.subcategory !== undefined;
    into.hidden = many;
    said.hidden = !many;
    const rows = P.statementRows(t, st.mapping);
    const bad = rows.filter((r) => r.problems.length);
    fill(
      preview,
      h(
        "p",
        `${rows.length - bad.length} rows read`,
        bad.length ? h("span.error", ` · ${bad.length} with problems (left out)`) : null,
      ),
      h(
        "table.money-table",
        h(
          "thead",
          h(
            "tr",
            h("th", "Line"),
            h("th", "Date"),
            h("th", "Description"),
            h("th", "Amount"),
            many ? h("th", "Account") : null,
            hasCat ? h("th", "Category") : null,
            h("th", ""),
          ),
        ),
        h(
          "tbody",
          [...bad.slice(0, 5), ...rows.filter((r) => !r.problems.length).slice(0, 8)].map((r) =>
            h(
              "tr",
              h("td", String(r.line)),
              h("td", r.date ?? "—"),
              h("td", r.payee || r.description),
              h(
                "td.num",
                r.amount_minor === null
                  ? "—"
                  : K.fmt(r.amount_minor, r.currency || accCurrency(st)),
              ),
              many ? h("td", r.account || "—") : null,
              hasCat ? h("td", r.category || "—") : null,
              h("td.error", r.problems.join(", ")),
            ),
          ),
        ),
      ),
    );
  };
  const pick = (field, label) =>
    h(
      "label",
      label,
      h(
        "select",
        {
          onchange: (e) => {
            if (e.target.value === "") delete st.mapping[field];
            else st.mapping[field] = Number(e.target.value);
            show();
          },
        },
        h("option", { value: "" }, "—"),
        t.header.map((name, i) =>
          h("option", { value: i, selected: st.mapping[field] === i }, name || `Column ${i + 1}`),
        ),
      ),
    );
  const choice = (key, label, options) =>
    h(
      "label",
      label,
      h(
        "select",
        {
          onchange: (e) => {
            st.mapping[key] = e.target.value;
            show();
          },
        },
        options.map(([v, l]) => h("option", { value: v, selected: st.mapping[key] === v }, l)),
      ),
    );
  const account = h("select", { "aria-label": "Into account" }, K.accountOptions(st.account));
  const into = h("label", "Into account", account);
  const said = h(
    "p.muted",
    { hidden: true },
    "The file names an account on each line. Next, say which of yours each one is.",
  );
  const remember = h("input", { type: "checkbox", checked: !st.savedFormat });
  const name = h("input", {
    value: st.savedFormat?.name ?? "My bank",
    "aria-label": "Format name",
  });
  frame(
    st,
    "Which column is which?",
    st.savedFormat ? h("p", `Using your saved format “${st.savedFormat.name}”.`) : null,
    h(
      "div.money-map",
      FIELDS.map(([f, l]) => pick(f, l)),
    ),
    h(
      "div.money-map",
      choice("decimal", "Decimal mark", [
        [".", "1,234.56"],
        [",", "1.234,56"],
      ]),
      st.orders.length > 1
        ? choice("order", "Dates are", [
            ["dmy", "day first (31/12)"],
            ["mdy", "month first (12/31)"],
          ])
        : null,
      choice("sign", "Money out is", [
        ["negative_out", "negative (−12.00)"],
        ["positive_out", "positive (12.00, some cards)"],
      ]),
    ),
    st.orders.length > 1
      ? h("p.warn", "Both day-first and month-first dates fit this file. Check the preview.")
      : null,
    preview,
    into,
    said,
    h("label.check", remember, " Remember these columns as ", name),
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: async () => {
            if (
              st.mapping.date === undefined ||
              (st.mapping.amount === undefined &&
                st.mapping.out === undefined &&
                st.mapping.in === undefined)
            )
              return K.ui.toast("Pick the date and amount columns");
            st.account = account.value;
            if (remember.checked)
              await K.mapi("PUT", "import-formats", {
                name: name.value.trim() || "My bank",
                header_sig: P.headerSignature(t.header),
                mapping: st.mapping,
                account_id: st.account,
              }).catch(() => null);
            st.rows = P.statementRows(t, st.mapping);
            const m = st.mapping;
            st.single = m.account === undefined;
            // An app's history has names to match; a bank statement goes straight on.
            if (!st.single || m.subcategory !== undefined || m.tags !== undefined) {
              st.history = true;
              st.rows = P.pairTransfers(st.rows);
              datesStep(st, listStep);
            } else datesStep(st, checkStep);
          },
        },
        "Next",
      ),
    ),
  );
  show();
}

function accCurrency(st) {
  const a = st.K.data().accounts.find((x) => x.id === st.account);
  return a?.currency || st.K.base();
}

/**
 * The rows from one day to another, both included; an empty date is no limit.
 * A row whose date can't be read stays, to be listed with the other problems.
 */
export function inDates(rows, from, to) {
  return rows.filter((r) => !r.date || ((!from || r.date >= from) && (!to || r.date <= to)));
}

/** Which dates to bring in: what's outside them is never matched, checked or added. */
function datesStep(st, next) {
  const { h, K, P } = st;
  let all = st.rows;
  const first = () => {
    const days = all.flatMap((r) => (r.date ? [r.date] : [])).sort();
    return [days[0], days.at(-1)];
  };
  if (!first()[0]) return next(st); // no entries: nothing to choose
  const long = (d) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  const dated = (rows) => rows.filter((r) => r.date && !r.problems.length).length;
  const span = h("p");
  const count = h("p", { role: "status" });
  const early = h(
    "p.muted",
    { hidden: true },
    "Anything before the start date stays out, opening balances too, so balances here won't match the old app's by themselves. Afterwards, set each account's opening balance to what it held at the start of that day.",
  );
  const date = (value, label) =>
    h("input", { type: "date", value: value || "", "aria-label": label, oninput: () => show() });
  const from = date(st.from, "Start date");
  const to = date(st.to, "End date");
  const show = () => {
    const [a, b] = first();
    span.textContent = `This file runs from ${long(a)} to ${long(b)}.`;
    const n = dated(inDates(all, from.value, to.value));
    const total = dated(all);
    count.textContent =
      n === total
        ? `All ${total.toLocaleString()} entries will come in.`
        : `${n.toLocaleString()} of ${total.toLocaleString()} entries will come in; ${(total - n).toLocaleString()} are outside these dates.`;
    early.hidden = !from.value || from.value <= a;
  };
  const order =
    st.orders?.length > 1 && st.read.source === "QIF"
      ? h(
          "label",
          "Dates in the file are",
          h(
            "select",
            {
              onchange: (e) => {
                all = P.rereadQif(st.bytes, e.target.value);
                show();
              },
            },
            h("option", { value: "mdy" }, "month first (12/31)"),
            h("option", { value: "dmy" }, "day first (31/12)"),
          ),
        )
      : null;
  frame(
    st,
    "Which dates?",
    span,
    h("div.money-map", order, h("label", "Start date", from), h("label", "End date", to)),
    h("p.muted", "Both days are included. Leave a date empty for no limit on that side."),
    count,
    early,
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: () => {
            // A half-typed date reads as empty, which would mean no limit.
            if (from.validity.badInput || to.validity.badInput)
              return K.ui.toast("Finish the date, or clear it");
            if (from.value && to.value && from.value > to.value)
              return K.ui.toast("The start date is after the end date");
            const rows = inDates(all, from.value, to.value);
            if (!dated(rows) && dated(all)) return K.ui.toast("No entries between those dates");
            st.from = from.value;
            st.to = to.value;
            st.outside = all.length - rows.length;
            st.rows = rows;
            next(st);
          },
        },
        "Next",
      ),
    ),
  );
  show();
}

/** A mapping file: the old names beside Money's. Null isn't returned; a wrong file throws. */
async function readList(st, file) {
  let list = null;
  try {
    list = await st.P.readMatchFile(new Uint8Array(await file.arrayBuffer()));
  } catch {
    /* said below */
  }
  if (!list?.length)
    throw new Error(
      "That isn't a mapping file. It needs the columns What, Old name and New name, or Old category and New category.",
    );
  return { name: file.name, list };
}

/** Before matching by hand: is there a file that says which old name is which new one? */
function listStep(st) {
  const { h, K } = st;
  st.list = null;
  const named = st.rows.some((r) => r.category || r.tags?.length);
  if (!named) return accountsStep(st);
  const status = h("p.muted", { role: "status" });
  const take = async (file) => {
    if (!file) return;
    try {
      st.list = await readList(st, file);
    } catch (e) {
      return fill(status, h("span.error", e.message));
    }
    accountsStep(st);
  };
  const input = h("input", {
    type: "file",
    accept: ".csv,.xlsx",
    "aria-label": "Mapping file",
    onchange: (e) => take(e.target.files[0]),
  });
  const drop = h(
    "label.money-drop",
    {
      ondragover: (e) => {
        e.preventDefault();
        drop.classList.add("over");
      },
      ondragleave: () => drop.classList.remove("over"),
      ondrop: (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        take(e.dataTransfer.files[0]);
      },
    },
    h("strong", "Choose the mapping file, or drop it here"),
    h(
      "span.muted",
      "CSV or Excel, with the columns What (category, account, tag or payee), Old name and New name. Or a column each for Old category, Old sub-category, New category and New sub-category.",
    ),
    input,
  );
  frame(
    st,
    "Have your names changed?",
    h(
      "p",
      "If your categories, accounts, tags or payees have new names now, add a file that says which old name is which new one. Every old entry then goes under the new names.",
    ),
    drop,
    status,
    h(
      "div.row",
      h("button", { type: "button", onclick: () => accountsStep(st) }, "Carry on without one"),
    ),
    h(
      "p.muted",
      "No file yet? Carry on: the next screen can save one with every old name in it, ready to fill in.",
    ),
  );
}

/** Step 1 for ready rows: which account each file account is (or one account for the file). */
function accountsStep(st) {
  const { h, K, P } = st;
  const d = K.data();
  const names = [
    ...new Set(st.rows.flatMap((r) => [r.account, r.transfer_account]).filter(Boolean)),
  ];
  const bundle = st.read.kind === "full" ? st.read.bundle : null;
  for (const a of bundle?.accounts ?? []) if (!names.includes(a.name)) names.push(a.name);
  const selects = names.map((n) => {
    const match = d.accounts.find((a) => a.name.toLowerCase() === n.toLowerCase());
    const s = h(
      "select",
      {
        "aria-label": `Account for ${n}`,
        onchange: () => (cur.hidden = s.value !== ""),
      },
      h("option", { value: "", selected: !match }, `New account “${n}”`),
      K.accountOptions(match?.id),
    );
    // A new account can't change its currency later, and the file may not say.
    const has = st.rows.find((r) => r.account === n && r.currency)?.currency;
    const cur = h("input", {
      value: has || K.base(),
      maxlength: 3,
      autocapitalize: "characters",
      "aria-label": `Currency of ${n}`,
      title: "Currency",
      hidden: !!match,
    });
    return [n, s, bundle ? null : cur];
  });
  const single = names.length
    ? null
    : h("select", { "aria-label": "Into account" }, K.accountOptions(st.account));
  const matching = bundle || st.read.kind === "tables" ? null : matchNames(st, selects);
  frame(
    st,
    names.length ? "Which accounts?" : "Into which account?",
    bundle
      ? h(
          "p",
          `${bundle.accounts.length} accounts, ${bundle.categories.length} categories, ${bundle.payees.length} payees, ${bundle.rules.length} rules, ${bundle.recurring.length} repeats and ${st.rows.length} entries.`,
        )
      : h("p", `${st.rows.filter((r) => !r.problems.length).length} entries read.`),
    bundle?.left_out?.length
      ? h("p.muted", "Not brought over yet: ", bundle.left_out.join(", "), ".")
      : null,
    single
      ? h("label", "Account", single)
      : h(
          "div.money-map",
          selects.map(([n, s, cur]) => h("label", n, s, cur)),
        ),
    matching,
    h(
      "div.row",
      h(
        "button.primary",
        {
          type: "button",
          onclick: () => {
            if (single) {
              st.account = single.value;
              st.single = true;
            } else {
              const odd = selects.find(
                ([, s, cur]) => cur && !s.value && !/^[a-z]{3}$/i.test(cur.value.trim()),
              );
              if (odd) return K.ui.toast(`Give ${odd[0]} a currency, like GBP or INR`);
              for (const [n, s, cur] of selects) {
                st.accountMap[n] = s.value || null;
                if (cur) st.names.currency.set(n, cur.value.trim().toUpperCase());
              }
            }
            checkStep(st);
          },
        },
        "Next",
      ),
      st.read.kind === "rows" && st.read.table
        ? h(
            "button",
            {
              type: "button",
              onclick: () => {
                const { table, source } = st.read;
                const guess = P.completeMapping(table, P.guessMapping(table.header));
                st.read = { kind: "table", source, table, ...guess };
                begin(st);
              },
            },
            "Choose the columns myself",
          )
        : null,
    ),
  );
}

const catKey = (kind, path) => `${kind}|${path}`;
/** A choice of "+Food › Lunch" is a category to be made under that name. */
const isNew = (v) => typeof v === "string" && v.startsWith("+");
const kindOf = (r) => (r.amount_minor < 0 ? "expense" : "income");

/** Money's own category at a path ("Food › Groceries"), or null. */
function catAt(K, kind, path) {
  const [top, ...rest] = path.toLowerCase().split(" › ");
  const child = rest.join(" › ");
  const cats = K.data().categories.filter((c) => c.kind === kind);
  const parent = cats.find((c) => !c.parent_id && c.name.toLowerCase() === top);
  if (!parent || !child) return parent ?? null;
  return cats.find((c) => c.parent_id === parent.id && c.name.toLowerCase() === child) ?? null;
}

/** What a mapping file's new name means: a whole path, or a sub-category by its own name alone. */
export function catNamed(K, kind, path) {
  const exact = catAt(K, kind, path);
  if (exact || path.includes(" › ")) return exact;
  const subs = K.data().categories.filter(
    (c) => c.kind === kind && c.parent_id && c.name.toLowerCase() === path.toLowerCase(),
  );
  return subs.length === 1 ? subs[0] : null;
}

/**
 * The file's categories and tags beside Money's: each can be one you have, a new one, or left out.
 * st.names holds the choices: a category's id, "" to leave out, or nothing for new;
 * a tag's list of names; a payee's name, or "" for none.
 */
function matchNames(st, accountSelects) {
  const { h, K, P } = st;
  const cats = new Map();
  const tags = new Map();
  for (const r of st.rows) {
    if (r.problems.length) continue;
    if (!r.transfer_account && !r.adjustment)
      for (const path of new Set([r.category, ...(r.splits ?? []).map((s) => s.category)]))
        if (path) {
          const k = catKey(kindOf(r), path);
          cats.set(k, (cats.get(k) ?? 0) + 1);
        }
    for (const t of r.tags ?? []) tags.set(t, (tags.get(t) ?? 0) + 1);
  }
  if (!cats.size && !tags.size) return null;
  const { category, tag, payee } = st.names;
  for (const k of cats.keys()) {
    const [kind, path] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
    const c = catAt(K, kind, path);
    if (c && !category.has(k)) category.set(k, c.id);
  }
  const myTags = K.data().tags;
  const isTag = (t) => myTags.some((x) => x.name.toLowerCase() === t.toLowerCase());
  const most = (m) => [...m].sort((a, b) => b[1] - a[1]);

  // Hundreds of long lists are only made when opened.
  const group = (title, names, line) => {
    const summary = h("summary");
    const list = h("div.money-map");
    const box = h(
      "details",
      { ontoggle: () => box.open && !list.childElementCount && list.append(...names.map(line)) },
      summary,
      list,
    );
    return {
      box,
      redraw: () => (
        (summary.textContent = title()),
        box.open ? list.replaceChildren(...names.map(line)) : list.replaceChildren()
      ),
      count: () => (summary.textContent = title()),
    };
  };
  const catBox = group(
    () => {
      const fresh = [...cats.keys()].filter(
        (k) => !category.has(k) || isNew(category.get(k)),
      ).length;
      return `Categories: ${cats.size} in the file${fresh ? `, ${fresh} will be made new` : ", all matched"}`;
    },
    most(cats),
    ([k, n]) => {
      const kind = k.slice(0, k.indexOf("|"));
      const path = k.slice(k.indexOf("|") + 1);
      const now = category.get(k);
      const s = h(
        "select",
        {
          "aria-label": `Category for ${path}`,
          onchange: () => {
            if (s.value === "+") category.delete(k);
            else category.set(k, s.value);
            catBox.count();
          },
        },
        h("option", { value: "+", selected: now === undefined }, `New “${path}”`),
        isNew(now) ? h("option", { value: now }, `New “${now.slice(1)}”`) : null,
        K.catOptions(kind, isNew(now) ? null : now || null),
      );
      if (now === "" || isNew(now)) s.value = now;
      return h("label", `${path} (${n}${kind === "income" ? ", money in" : ""})`, s);
    },
  );
  const tagBox = group(
    () => {
      const fresh = [...tags.keys()].filter((t) => !tag.has(t) && !isTag(t)).length;
      return `Tags: ${tags.size} in the file${fresh ? `, ${fresh} will be made new` : ", all matched"}`;
    },
    most(tags),
    ([t, n]) => {
      const now = tag.get(t);
      const same = isTag(t);
      const s = h(
        "select",
        {
          "aria-label": `Tag for ${t}`,
          onchange: () => {
            if (s.value === "+") tag.delete(t);
            else tag.set(t, s.value ? s.value.split("\n") : []);
            tagBox.count();
          },
        },
        h("option", { value: "+" }, same ? `Keep “${t}”` : `New “${t}”`),
        h("option", { value: "" }, "— leave out —"),
        now?.length && !(now.length === 1 && isTag(now[0]))
          ? h("option", { value: now.join("\n") }, now.join(" + "))
          : null,
        myTags
          .filter((x) => x.name.toLowerCase() !== t.toLowerCase())
          .map((x) => h("option", { value: x.name }, x.name)),
      );
      s.value = now ? now.join("\n") : "+";
      return h("label", `${t} (${n})`, s);
    },
  );
  catBox.count();
  tagBox.count();

  const useList = ({ name: fileName, list }) => {
    let used = 0;
    const made = new Set();
    const lost = [];
    for (const m of list) {
      if (m.what === "category") {
        for (const kind of ["expense", "income"]) {
          const k = [...cats.keys()].find(
            (x) => x.toLowerCase() === catKey(kind, m.old).toLowerCase(),
          );
          if (!k) continue;
          const c = m.now ? catNamed(K, kind, m.now) : null;
          // There, but for money going the other way: said, not made a second time.
          if (m.now && !c && catNamed(K, kind === "income" ? "expense" : "income", m.now)) {
            lost.push(`${m.now}${kind === "income" ? " (money in)" : " (money out)"}`);
            continue;
          }
          if (m.now && !c) made.add(m.now);
          category.set(k, c ? c.id : m.now ? `+${m.now}` : "");
          used++;
        }
      } else if (m.what === "tag") {
        const t = [...tags.keys()].find((x) => x.toLowerCase() === m.old.toLowerCase());
        if (!t) continue;
        tag.set(t, m.now.split(/\s*\+\s*/).filter(Boolean));
        used++;
      } else if (m.what === "payee") {
        payee.set(m.old.toLowerCase(), m.now);
        used++;
      } else {
        const s = accountSelects.find(([n]) => n.toLowerCase() === m.old.toLowerCase())?.[1];
        const a = K.data().accounts.find((x) => x.name.toLowerCase() === m.now.toLowerCase());
        if (!s || !a) {
          if (s && m.now) lost.push(m.now);
          continue;
        }
        s.value = a.id;
        s.dispatchEvent(new Event("change"));
        used++;
      }
    }
    catBox.redraw();
    tagBox.redraw();
    const names = [...new Set(lost)];
    fill(
      result,
      `${used.toLocaleString()} matched from ${fileName}.`,
      made.size
        ? ` New categories to be made: ${[...made].slice(0, 12).join(", ")}${made.size > 12 ? ` and ${made.size - 12} more` : ""}.`
        : null,
      names.length
        ? h(
            "span.error",
            ` Not in Money, so not matched: ${names.slice(0, 12).join(", ")}${names.length > 12 ? ` and ${names.length - 12} more` : ""}.`,
          )
        : null,
    );
  };
  const result = h("p.muted", { role: "status" });
  const input = h("input", {
    type: "file",
    accept: ".csv,.xlsx",
    hidden: true,
    onchange: () => {
      const f = input.files[0];
      input.value = "";
      if (f)
        readList(st, f)
          .then(useList)
          .catch((e) => K.ui.toast(e.message));
    },
  });
  const saveList = () => {
    const cell = (s) => `"${(/^[=+\-@\t]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
    const byId = (id) => K.data().categories.find((c) => c.id === id);
    const path = (id) => {
      if (isNew(id)) return id.slice(1);
      const c = byId(id);
      return c ? (c.parent_id ? `${byId(c.parent_id)?.name} › ${c.name}` : c.name) : "";
    };
    const lines = [
      ["What", "Old name", "New name"],
      ...accountSelects.map(([n, s]) => [
        "account",
        n,
        s.value ? K.data().accounts.find((a) => a.id === s.value)?.name : n,
      ]),
      ...most(cats).map(([k]) => {
        const p = k.slice(k.indexOf("|") + 1);
        return ["category", p, category.has(k) ? path(category.get(k)) : p];
      }),
      ...most(tags).map(([t]) => ["tag", t, tag.has(t) ? tag.get(t).join(" + ") : t]),
    ];
    const text = lines.map((l) => l.map((x) => cell(x ?? "")).join(",")).join("\r\n");
    download("money-name-list.csv", new Blob(["\ufeff", text], { type: "text/csv" }));
  };
  if (st.list) useList(st.list);
  return h(
    "div",
    result,
    h("h3", "Categories and tags"),
    h(
      "p.muted",
      "Names Money already has are matched. Change any below, or save the list, fill in the New name column in Excel and load it back. An empty new name leaves that one out.",
    ),
    cats.size ? catBox.box : null,
    tags.size ? tagBox.box : null,
    h(
      "div.row",
      h("button", { type: "button", onclick: saveList }, "Save the list"),
      h("button", { type: "button", onclick: () => input.click() }, "Load a filled-in list"),
      input,
    ),
  );
}

/** Turns file rows into entries for the hub (names still as names). */
export function plan(st) {
  const { K, P } = st;
  const d = K.data();
  const ctx = { rules: st.rules, payees: d.payees };
  const acc = (name) => (st.single ? st.account : (st.accountMap[name] ?? `new:${name}`));
  // An app's own history: each entry keeps the category it was given there.
  const history = st.history || st.read.kind !== "table";
  const curOf = (id) =>
    id.startsWith("new:")
      ? st.names.currency.get(id.slice(4))
      : d.accounts.find((a) => a.id === id)?.currency;
  const { category, tag, payee } = st.names;
  const tagsOf = (r) => [
    ...new Set((r.tags ?? []).flatMap((t) => tag.get(t) ?? [t.slice(0, 40).trim()])),
  ];
  const out = [];
  for (const r of st.rows) {
    if (r.problems.length || !r.date || !r.amount_minor) continue;
    let account = acc(r.account);
    const e = {
      date: r.date,
      description: r.description || null,
      note: r.note || null,
      status: r.status,
      tags: tagsOf(r),
      fingerprint: P.fingerprint(r),
      row: r,
    };
    if (r.adjustment) Object.assign(e, { type: "adjustment", amount_minor: r.amount_minor });
    else if (r.transfer_account) {
      let other = acc(r.transfer_account);
      let amount = Math.abs(r.amount_minor);
      let received = r.received_minor ? Math.abs(r.received_minor) : null;
      if (r.amount_minor > 0) {
        [account, other] = [other, account];
        if (received) [amount, received] = [received, amount];
      }
      if (account === other) continue;
      if (received === amount && curOf(account) === curOf(other)) received = null;
      Object.assign(e, {
        type: "transfer",
        transfer_account: other,
        amount_minor: amount,
        received_minor: received,
      });
    } else {
      const said = payee.get((r.payee ?? "").toLowerCase());
      const name = said ?? r.payee;
      const text = said === undefined ? r.description : said;
      const c = P.classify({ description: text, payee: name }, ctx);
      const kind = kindOf(r);
      const pick = r.category ? category.get(catKey(kind, r.category)) : undefined;
      const own = r.category && (history || pick !== undefined);
      const category_id = own ? (isNew(pick) ? null : (pick ?? null)) : c.category_id;
      Object.assign(e, {
        type: kind,
        amount_minor: Math.abs(r.amount_minor),
        payee_id: c.payee_id,
        payee_name: c.payee_id ? null : name || null,
        category_id: category_id || null,
        category_name: isNew(pick)
          ? pick.slice(1)
          : category_id || pick !== undefined
            ? null
            : r.category || null,
        kind,
      });
      const parts = (r.splits ?? []).map((s) => {
        const to = category.get(catKey(kind, s.category));
        return {
          ...(to === undefined || isNew(to)
            ? { category_name: isNew(to) ? to.slice(1) : s.category }
            : { category_id: to || null }),
          amount_minor: Math.abs(s.amount_minor),
        };
      });
      if (parts.length > 1 && parts.reduce((a, s) => a + s.amount_minor, 0) === e.amount_minor)
        e.splits = parts;
    }
    e.account = account;
    out.push(e);
  }
  return out;
}

/** Step 2: what's new, what's skipped and why, which bills it pays. */
async function checkStep(st) {
  try {
    await check(st);
  } catch (e) {
    frame(
      st,
      "That didn't work",
      st.h("p.error", e.message),
      st.h("p.muted", "Nothing has been added yet."),
      st.h("button.primary", { type: "button", onclick: () => checkStep(st) }, "Try again"),
    );
  }
}

async function check(st) {
  const { h, K } = st;
  frame(st, "Checking…", h("p.muted", "Looking for entries Money already has."));
  st.rules = (await K.mapi("GET", "rules")).rules;
  st.entries = plan(st);
  const known = st.entries.filter((e) => !e.account.startsWith("new:"));
  const results = new Map();
  for (let i = 0; i < known.length; i += 3000) {
    const part = known.slice(i, i + 3000);
    const r = await K.mapi("POST", "imports/check", {
      rows: part.map((e) => ({
        account_id: e.account,
        date: e.date,
        amount_minor:
          e.type === "expense" || e.type === "transfer" ? -e.amount_minor : e.amount_minor,
        fingerprint: e.fingerprint,
      })),
    });
    part.forEach((e, k) => results.set(e, r.results[k]));
  }
  for (const e of st.entries) {
    e.check = results.get(e) ?? { status: "new" };
    e.include = e.check.status !== "skip";
  }
  const skip = st.entries.filter((e) => e.check.status === "skip");
  const bills = st.entries.filter((e) => e.check.status === "bill");
  const left = st.rows.filter((r) => r.problems.length);
  const count = h("strong");
  const update = () => (count.textContent = String(st.entries.filter((e) => e.include).length));
  update();
  const cur = (e) => K.data().accounts.find((a) => a.id === e.account)?.currency || K.base();
  frame(
    st,
    "Ready to import",
    h(
      "p",
      count,
      " entries to add",
      skip.length ? ` · ${skip.length} already in Money` : "",
      bills.length ? ` · ${bills.length} pay a due bill` : "",
      left.length ? ` · ${left.length} rows left out` : "",
      st.outside ? ` · ${st.outside.toLocaleString()} outside your dates` : "",
    ),
    skip.length
      ? h(
          "details",
          h("summary", `Will skip ${skip.length} (tick any to add anyway)`),
          h(
            "ul.money-list",
            skip.slice(0, 500).map((e) =>
              h(
                "li",
                h(
                  "label.check",
                  h("input", {
                    type: "checkbox",
                    onchange: (ev) => {
                      e.include = ev.target.checked;
                      update();
                    },
                  }),
                  ` ${K.day(e.date)} · ${e.row.payee || e.row.description || "—"} · ${K.fmt(e.row.amount_minor, cur(e))} · ${SKIP_WHY[e.check.reason]}`,
                ),
              ),
            ),
          ),
        )
      : null,
    bills.length
      ? h(
          "details",
          h("summary", `${bills.length} due bills marked as paid`),
          h(
            "ul.money-list",
            bills.map((e) =>
              h(
                "li",
                `${K.day(e.date)} · ${e.row.payee || e.row.description} · ${K.fmt(e.row.amount_minor, cur(e))}`,
              ),
            ),
          ),
        )
      : null,
    left.length
      ? h(
          "details",
          h("summary", `${left.length} rows left out`),
          h(
            "ul.money-list",
            left.slice(0, 200).map((r) => h("li", `Line ${r.line}: ${r.problems.join(", ")}`)),
          ),
        )
      : null,
    h("div.row", h("button.primary", { type: "button", onclick: () => run(st) }, "Import")),
  );
}

/** Step 3: names, then rows in chunks, then finish; then the report. */
async function run(st) {
  const { h, K } = st;
  const todo = st.entries.filter((e) => e.include);
  const progress = h("progress", { max: todo.length || 1, value: 0 });
  frame(st, "Importing…", progress);
  const bundle = st.read.kind === "full" ? st.read.bundle : null;
  const accounts = new Map();
  for (const a of bundle?.accounts ?? [])
    if (st.accountMap[a.name] === null) accounts.set(a.name, a);
  for (const e of todo)
    for (const id of [e.account, e.transfer_account])
      if (id?.startsWith("new:") && !accounts.has(id.slice(4)))
        accounts.set(id.slice(4), {
          name: id.slice(4),
          currency: st.names.currency.get(id.slice(4)),
        });
  const categories = new Map((bundle?.categories ?? []).map((c) => [`${c.kind}|${c.path}`, c]));
  for (const e of todo) {
    if (e.category_name)
      categories.set(`${e.kind}|${e.category_name}`, { path: e.category_name, kind: e.kind });
    for (const s of (e.splits ?? []).filter((x) => x.category_name))
      categories.set(`${e.kind}|${s.category_name}`, { path: s.category_name, kind: e.kind });
  }
  const payees = new Map((bundle?.payees ?? []).map((p) => [p.name.toLowerCase(), p]));
  for (const e of todo)
    if (e.payee_name)
      payees.set(
        e.payee_name.toLowerCase(),
        payees.get(e.payee_name.toLowerCase()) ?? { name: e.payee_name },
      );
  const tags = new Set([...(bundle?.tags ?? []), ...todo.flatMap((e) => e.tags)]);
  try {
    const startRes = await K.mapi("POST", "imports", {
      file_name: st.file.name.slice(0, 200),
      source: st.read.source,
      names: {
        accounts: [...accounts.values()],
        categories: [...categories.values()],
        payees: [...payees.values()],
        tags: [...tags],
      },
      extras: bundle
        ? { rules: bundle.rules, recurring: bundle.recurring, rates: bundle.rates }
        : {},
    });
    const A = (id) => (id?.startsWith("new:") ? startRes.accounts[id.slice(4).toLowerCase()] : id);
    const C = (kind, path) =>
      startRes.categories[`${kind}|${path}`] ?? startRes.categories[path] ?? null;
    const rows = todo.map((e) => ({
      type: e.type,
      account_id: A(e.account),
      transfer_account_id: e.transfer_account ? A(e.transfer_account) : undefined,
      amount_minor: e.amount_minor,
      received_minor: e.received_minor ?? undefined,
      date: e.date,
      payee_id: e.payee_id ?? (e.payee_name ? startRes.payees[e.payee_name.toLowerCase()] : null),
      category_id: e.category_id ?? (e.category_name ? C(e.kind, e.category_name) : null),
      splits: e.splits?.map((s) => ({
        category_id: s.category_name ? C(e.kind, s.category_name) : s.category_id,
        amount_minor: s.amount_minor,
      })),
      tag_ids: e.tags.map((t) => startRes.tags[t.toLowerCase()]).filter(Boolean),
      note: e.note,
      description: e.description,
      status: e.status,
      fingerprint: e.fingerprint,
    }));
    for (let i = 0; i < rows.length; i += CHUNK) {
      await K.mapi("POST", `imports/${startRes.id}/rows`, { rows: rows.slice(i, i + CHUNK) });
      progress.value = Math.min(i + CHUNK, rows.length);
    }
    const skipped = st.entries.filter((e) => !e.include);
    const counts = {
      skipped_imported: skipped.filter((e) => e.check.reason === "imported").length,
      skipped_entered: skipped.filter((e) => e.check.reason === "entered").length,
      left_out: st.rows.filter((r) => r.problems.length).length,
      ...(st.outside ? { outside_dates: st.outside } : {}),
      made: startRes.made,
    };
    const fin = await K.mapi("POST", `imports/${startRes.id}/finish`, {
      counts,
      bills: todo.filter((e) => e.check.status === "bill").map((e) => e.check.recurring_id),
    });
    await K.refreshData();
    report(st, fin.counts, startRes.made, fin.batch_id);
  } catch (e) {
    frame(
      st,
      "That didn't work",
      h("p.error", e.message),
      h(
        "p.muted",
        "Anything already added is listed under Earlier imports, where it can be undone.",
      ),
    );
  }
}

function report(st, counts, made, batch) {
  const { h, K } = st;
  const line = (n, what) =>
    n
      ? h(
          "li",
          `${n} ${
            n === 1
              ? what
                  .replace(/^new (\w+?)ies\b/, "new $1y")
                  .replace(/^new (\w+)s\b/, "new $1")
                  .replace(/^rules$/, "rule")
                  .replace(/^repeats$/, "repeat")
                  .replace(/^exchange rates$/, "exchange rate")
              : what
          }`,
        )
      : null;
  frame(
    st,
    "Imported",
    h(
      "ul",
      line(counts.added, counts.added === 1 ? "entry added" : "entries added"),
      line(counts.skipped_imported, "skipped, already imported"),
      line(counts.skipped_entered, "skipped, already entered"),
      line(counts.left_out, "rows left out (problems)"),
      line(st.outside, "left out, outside your dates"),
      line(made.accounts, "new accounts"),
      line(made.categories, "new categories"),
      line(made.payees, "new payees"),
      line(made.tags, "new tags"),
      line(made.rules, "rules"),
      line(made.recurring, "repeats"),
      line(made.rates, "exchange rates"),
    ),
    h(
      "div.row",
      h("button.primary", { type: "button", onclick: () => K.setView("entries") }, "See entries"),
      h(
        "button",
        {
          type: "button",
          onclick: () =>
            K.act(async () => {
              await K.mapi("POST", `history/${batch}/undo`);
              K.leave("data");
            }, "Import undone"),
        },
        "Undo this import",
      ),
    ),
  );
}

/** replaceChildren that skips null, undefined and false (otherwise they show as "null"). */
function fill(el, ...nodes) {
  el.replaceChildren(
    ...nodes.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false),
  );
}
