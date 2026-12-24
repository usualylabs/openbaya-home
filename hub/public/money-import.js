// M13 Money: import statements and other apps' histories, and export everything.
// Files are read on this device (the capture bundle's moneyImport); only the entries go to the hub.
// K is money.js's toolbox: ui (h, toast, openSheet…), mapi, data(), act, reload, fmt…

const ACCEPT = ".csv,.tsv,.txt,.xlsx,.ofx,.qfx,.qif,.xml,.sta,.mt940,.940,.zip";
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
];
const SKIP_WHY = { imported: "already imported", entered: "already entered" };
const ERRORS = {
  old_excel: "That's an old Excel file (.xls). Save it as .xlsx or CSV and try again.",
  unknown_format: "That file isn't one Money can read. Try the bank's CSV, OFX or QIF download.",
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

/** The Import screen: pick a file, earlier imports, saved formats and export. */
export async function importView(K, body) {
  const { h } = K.ui;
  const [imports, formats] = await Promise.all([
    K.mapi("GET", "imports"),
    K.mapi("GET", "import-formats"),
  ]);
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
      "Bank statements (CSV, Excel, OFX, QFX, QIF, CAMT.053, MT940), other money apps' exports, the Expense Planner's full export, or Money's own export. The file is read on this device.",
    ),
    input,
  );
  K.put(
    body,
    h("section.card", h("h2", "Import"), drop),
    listsCard(K),
    h(
      "section.card",
      h("h2", "Earlier imports"),
      imports.imports.length
        ? h(
            "ul.money-list",
            imports.imports.map((i) =>
              h(
                "li.row",
                h(
                  "span",
                  h("strong", i.file_name),
                  h(
                    "span.muted",
                    ` · ${i.source} · ${K.day(i.created_at.slice(0, 10))} · ${
                      i.state === "undone"
                        ? "undone"
                        : i.state === "open"
                          ? "not finished"
                          : `${i.entries} ${i.entries === 1 ? "entry" : "entries"}`
                    }`,
                  ),
                ),
                i.state !== "undone"
                  ? h(
                      "button",
                      {
                        type: "button",
                        onclick: () =>
                          confirm(
                            `Undo the import of ${i.file_name}? Its entries go, and anything it made that's unused.`,
                          ) &&
                          K.act(async () => {
                            await K.mapi("DELETE", `imports/${i.id}`);
                            K.setView("import");
                          }, "Import undone"),
                      },
                      "Undo",
                    )
                  : null,
              ),
            ),
          )
        : h("p.muted", "Nothing imported yet."),
    ),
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

async function exportAll(K) {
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
    read = await P.readMoneyFile(file.name, bytes, K.today());
  } catch (e) {
    K.ui.toast(ERRORS[e.message] || e.message);
    return;
  }
  const st = { K, P, h, body, file, bytes, read, formats, accountMap: {} };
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
    return accountsStep(st);
  }
  st.rows = read.bundle.rows;
  return accountsStep(st);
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

/** Step 1 for bank tables: which column is which. */
function mapStep(st) {
  const { h, P, K } = st;
  const t = st.read.table;
  const preview = h("div.money-preview");
  const show = () => {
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
    h("label", "Into account", account),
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
            st.single = true;
            checkStep(st);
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

/** Step 1 for ready rows: which account each file account is (or one account for the file). */
function accountsStep(st) {
  const { h, K, P } = st;
  const d = K.data();
  const names = [
    ...new Set(st.rows.flatMap((r) => [r.account, r.transfer_account]).filter(Boolean)),
  ];
  const bundle = st.read.kind === "full" ? st.read.bundle : null;
  for (const a of bundle?.accounts ?? []) if (!names.includes(a.name)) names.push(a.name);
  const order =
    st.orders?.length > 1 && st.read.source === "QIF"
      ? h(
          "label",
          "Dates are",
          h(
            "select",
            {
              onchange: (e) => {
                st.rows = P.rereadQif(st.bytes, e.target.value);
              },
            },
            h("option", { value: "mdy" }, "month first (12/31)"),
            h("option", { value: "dmy" }, "day first (31/12)"),
          ),
        )
      : null;
  const selects = names.map((n) => {
    const match = d.accounts.find((a) => a.name.toLowerCase() === n.toLowerCase());
    const s = h(
      "select",
      { "aria-label": `Account for ${n}` },
      h("option", { value: "", selected: !match }, `New account “${n}”`),
      K.accountOptions(match?.id),
    );
    return [n, s];
  });
  const single = names.length
    ? null
    : h("select", { "aria-label": "Into account" }, K.accountOptions(null));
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
    order,
    single ? h("label", "Account", single) : selects.map(([n, s]) => h("label", n, s)),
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
            } else for (const [n, s] of selects) st.accountMap[n] = s.value || null;
            checkStep(st);
          },
        },
        "Next",
      ),
    ),
  );
}

/** Turns file rows into entries for the hub (names still as names). */
function plan(st) {
  const { K, P } = st;
  const d = K.data();
  const ctx = { rules: st.rules, payees: d.payees };
  const acc = (name) => (st.single ? st.account : (st.accountMap[name] ?? `new:${name}`));
  const out = [];
  for (const r of st.rows) {
    if (r.problems.length || !r.date || !r.amount_minor) continue;
    let account = acc(r.account);
    const e = {
      date: r.date,
      description: r.description || null,
      note: r.note || null,
      status: r.status,
      tags: r.tags ?? [],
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
      Object.assign(e, {
        type: "transfer",
        transfer_account: other,
        amount_minor: amount,
        received_minor: received,
      });
    } else {
      const c = P.classify({ description: r.description, payee: r.payee }, ctx);
      const kind = r.amount_minor < 0 ? "expense" : "income";
      Object.assign(e, {
        type: kind,
        amount_minor: Math.abs(r.amount_minor),
        payee_id: c.payee_id,
        payee_name: c.payee_id ? null : r.payee || null,
        category_id: c.category_id,
        category_name: c.category_id ? null : r.category || null,
        kind,
      });
      const parts = (r.splits ?? []).map((s) => ({
        category_name: s.category,
        amount_minor: Math.abs(s.amount_minor),
      }));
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
        accounts.set(id.slice(4), { name: id.slice(4) });
  const categories = new Map((bundle?.categories ?? []).map((c) => [`${c.kind}|${c.path}`, c]));
  for (const e of todo) {
    if (e.category_name)
      categories.set(`${e.kind}|${e.category_name}`, { path: e.category_name, kind: e.kind });
    for (const s of e.splits ?? [])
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
        category_id: C(e.kind, s.category_name),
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
              K.setView("import");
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

// ---------- categories, sub-categories and accounts from a file ----------

/** A small CSV reader: quotes, commas or semicolons, a header row. */
export function readCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  const sep =
    (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length
      ? ";"
      : ",";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) {
      row.push(cell.trim());
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((x) => x)) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some((x) => x)) rows.push(row);
  const head = (rows.shift() || []).map((x) => x.toLowerCase().replace(/[^a-z]/g, ""));
  return rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i] ?? ""])));
}

const ACC_TYPES = {
  current: "current",
  checking: "current",
  bank: "current",
  savings: "savings",
  saving: "savings",
  cash: "cash",
  wallet: "wallet",
  creditcard: "credit_card",
  credit: "credit_card",
  card: "credit_card",
  loan: "loan",
  mortgage: "mortgage",
};
const key = (t) =>
  String(t || "")
    .trim()
    .toLowerCase();

/** Works out what a categories or accounts file would add, skipping what Money has already. */
export function planLists(rows, data) {
  const out = { categories: [], accounts: [], skipped: 0, problems: [] };
  const cats = data.categories || [];
  const have = new Set(
    cats.map((c) => {
      const parent = c.parent_id ? cats.find((p) => p.id === c.parent_id) : null;
      return `${c.kind}|${key(parent?.name)}|${key(c.name)}`;
    }),
  );
  const accNames = new Set((data.accounts || []).map((a) => key(a.name)));
  rows.forEach((r, i) => {
    const line = i + 2;
    const accName = r.account || r.accountname;
    if (accName) {
      if (accNames.has(key(accName))) return void out.skipped++;
      const type = ACC_TYPES[key(r.type || r.accounttype).replace(/[^a-z]/g, "")] || "current";
      const bal = String(r.openingbalance || r.balance || "").replace(/[£$€,\s]/g, "");
      if (bal && !/^-?\d+(\.\d{1,2})?$/.test(bal))
        return void out.problems.push(
          `Line ${line}: "${r.openingbalance || r.balance}" isn't an amount`,
        );
      const date = r.openingdate || r.date || "";
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
        return void out.problems.push(`Line ${line}: dates are written 2026-01-31`);
      accNames.add(key(accName));
      out.accounts.push({
        name: accName.slice(0, 60),
        type,
        currency: (r.currency || "").toUpperCase() || undefined,
        opening_minor: bal ? Math.round(Number(bal) * 100) : 0,
        opening_date: date || undefined,
      });
      return;
    }
    const cat = r.category || r.categoryname || r.name;
    if (!cat) return void out.problems.push(`Line ${line}: no category or account name`);
    const kind = key(r.kind || r.type).startsWith("inc") ? "income" : "expense";
    const sub = r.subcategory || r.sub || "";
    if (!have.has(`${kind}||${key(cat)}`)) {
      have.add(`${kind}||${key(cat)}`);
      out.categories.push({ kind, name: cat.slice(0, 40), icon: r.icon || undefined });
    } else if (!sub) out.skipped++;
    if (sub) {
      if (have.has(`${kind}|${key(cat)}|${key(sub)}`)) return void out.skipped++;
      have.add(`${kind}|${key(cat)}|${key(sub)}`);
      out.categories.push({ kind, name: sub.slice(0, 40), parent: cat });
    }
  });
  return out;
}

const TEMPLATE =
  "Category,Sub-category,Kind,Icon\nFood,Groceries,expense,🛒\nFood,Eating out,expense,🍽️\nSalary,,income,💼\n\nAccount,Type,Currency,Opening balance,Opening date\nJoint current,current,GBP,1250.00,2026-01-01\nRainy day saver,savings,GBP,3000.00,2026-01-01\n";

/** The Import screen's card for categories and accounts. */
export function listsCard(K) {
  const { h } = K.ui;
  const out = h("div");
  const input = h("input", {
    type: "file",
    accept: ".csv,text/csv,text/plain",
    "aria-label": "Categories or accounts file",
    onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const text = await f.text();
      // a file may hold both lists, one after the other, each with its own header row
      const parts = text.split(/\r?\n\s*\r?\n/).filter((x) => x.trim());
      const rows = parts.flatMap((p) => readCsv(p));
      show(planLists(rows, K.data()));
      input.value = "";
    },
  });
  function show(plan) {
    out.replaceChildren();
    const n = plan.categories.length + plan.accounts.length;
    K.put(
      out,
      h(
        "p",
        n
          ? `${plan.categories.length} categor${plan.categories.length === 1 ? "y" : "ies"} and ${plan.accounts.length} account${plan.accounts.length === 1 ? "" : "s"} to add`
          : "Nothing new to add",
        plan.skipped ? h("span.muted", ` · ${plan.skipped} already in Money, skipped`) : null,
      ),
      plan.problems.length
        ? h(
            "ul.error",
            plan.problems.slice(0, 8).map((p) => h("li", p)),
          )
        : null,
      n
        ? h(
            "ul.list",
            [
              ...plan.categories.map((c) =>
                h(
                  "li.item",
                  `${c.icon ? c.icon + " " : ""}${c.parent ? `${c.parent} › ` : ""}${c.name}`,
                  h("span.muted", c.kind === "income" ? " · income" : ""),
                ),
              ),
              ...plan.accounts.map((a) =>
                h(
                  "li.item",
                  `🏦 ${a.name}`,
                  h(
                    "span.muted",
                    ` · ${a.type.replace("_", " ")}${a.opening_minor ? ` · opening ${K.fmt(a.opening_minor, a.currency || K.base())}` : ""}`,
                  ),
                ),
              ),
            ].slice(0, 60),
          )
        : null,
      n
        ? h(
            "button.primary",
            {
              type: "button",
              onclick: async (e) => {
                e.target.disabled = true;
                const done = await addLists(K, plan);
                K.ui.toast(`Added ${done}`);
                await K.refreshData();
                K.setView("import");
              },
            },
            `Add ${n}`,
          )
        : null,
    );
  }
  return h(
    "section.card",
    h("h2", "Categories and accounts"),
    h(
      "p.muted",
      "A CSV with Category, Sub-category, Kind (expense or income) and Icon, or with Account, Type, Currency, Opening balance and Opening date. Anything Money has already is skipped.",
    ),
    h(
      "div.row",
      h("label.money-filebtn", h("span", "Choose a file"), input),
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([TEMPLATE], { type: "text/csv" }));
            a.download = "money-categories-and-accounts.csv";
            a.click();
          },
        },
        "Example file",
      ),
    ),
    out,
  );
}

async function addLists(K, plan) {
  let n = 0;
  const ids = new Map(
    K.data()
      .categories.filter((c) => !c.parent_id)
      .map((c) => [`${c.kind}|${key(c.name)}`, c.id]),
  );
  for (const c of plan.categories.filter((x) => !x.parent)) {
    const r = await K.mapi("POST", "categories", { kind: c.kind, name: c.name, icon: c.icon });
    ids.set(`${c.kind}|${key(c.name)}`, r.id);
    n++;
  }
  for (const c of plan.categories.filter((x) => x.parent)) {
    const parent_id = ids.get(`${c.kind}|${key(c.parent)}`);
    if (!parent_id) continue;
    await K.mapi("POST", "categories", { kind: c.kind, name: c.name, parent_id });
    n++;
  }
  for (const a of plan.accounts) {
    await K.mapi("POST", "accounts", a);
    n++;
  }
  return n;
}
