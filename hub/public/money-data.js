// Money's Data screen: everything that comes in or goes out as a file, in one place. The week's
// statement at the top, then every import with Undo and Redo, the setup (one by one, or all of it
// as an Excel workbook), moving from another app, and Reset. K is money.js's toolbox.
const WEEKLY_JS = "/money-weekly.js";
const week = () => import(/* @vite-ignore */ WEEKLY_JS);

const IMPORT_JS = "/money-import.js";
const SHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const WEEKLY = "Weekly statement";
const SETUP = "Setup workbook";
const FEW = 5; // imports shown before "Show all"
const PART = 1000; // changes sent to the hub in one go
const MANY = 100; // changes shown for each tab before "Show all"
const many = (n, one, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
const list = (parts) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

function download(name, bytes) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes], { type: SHEET }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function dataView(K, body) {
  const { h } = K.ui;
  const box = h("div.money-data");
  const weekly = h("div.money-data-pair");
  const history = h("section.card", { "aria-label": "Import history" });
  K.put(box, weekly, history, setupCard(K), moveCard(K), resetCard(K));
  body.append(box);
  // One that can't be read says so in its own place; the rest still works.
  const part = (el, fn) =>
    fn().catch((e) => {
      if (K.isLocked(e)) throw e;
      el.replaceChildren(
        h(
          el === weekly ? "section.card" : "div",
          h("p.error", e.message),
          h("button", { type: "button", onclick: () => K.setView("data") }, "Try again"),
        ),
      );
    });
  await Promise.all([
    part(weekly, async () => (await week()).weeklySection(K, weekly)),
    part(history, () => historyCard(K, history)),
  ]);
}

// ---------- every import, with Undo and Redo ----------

let all = false; // the whole list is open

/** What an import was, in a word or two. */
export const kindOf = (i) =>
  i.source === WEEKLY ? "Statement" : i.source === SETUP ? "Setup" : "From another app";

/** "1,200 added, 3 changed", from an import's counts. */
const tally = (c) =>
  ["added", "changed", "removed"].filter((k) => c[k]).map((k) => `${c[k].toLocaleString()} ${k}`);

/** What it brought, in words. */
export function broughtBy(i) {
  if (i.state === "open") return "Stopped part-way";
  const c = i.counts || {};
  const parts =
    i.source === SETUP
      ? tally(c)
      : i.source === WEEKLY
        ? [
            c.added && many(c.added, "entry", "entries"),
            c.joined && many(c.joined, "receipt"),
            c.filled && `${c.filled} matched`,
          ]
        : [many(c.added ?? i.entries ?? 0, "entry", "entries")];
  return parts.filter(Boolean).join(", ") || "Nothing new";
}

/** What Undo takes out: this one and all that came after it, newest first. */
export const undoesWith = (imports, id) =>
  imports.slice(0, imports.findIndex((i) => i.id === id) + 1).filter((i) => i.state === "done");
/** What Redo puts back: every undone one from before it and then itself, oldest first. */
export const redoesWith = (imports, id) =>
  imports
    .slice(imports.findIndex((i) => i.id === id))
    .filter((i) => i.can_redo)
    .reverse();

async function historyCard(K, card) {
  const { h } = K.ui;
  const { imports } = await K.mapi("GET", "imports");
  const draw = () => {
    const shown = all ? imports : imports.slice(0, FEW);
    card.replaceChildren();
    K.put(
      card,
      h("h2", "Import history"),
      imports.length
        ? h(
            "p.muted",
            "Undoing one takes out everything imported after it as well. Redo puts it back, until something new is imported.",
          )
        : h("p.muted", "Nothing imported yet. Statements, setup files and moves all show here."),
      h(
        "ul.list.money-imports",
        shown.map((i) => importRow(K, imports, i)),
      ),
      imports.length > FEW
        ? h(
            "button.link",
            {
              type: "button",
              "aria-expanded": String(all),
              onclick: () => {
                all = !all;
                draw();
                card.querySelector("button.link:last-of-type")?.focus({ preventScroll: true });
              },
            },
            all ? "Show fewer" : `Show all ${imports.length}`,
          )
        : null,
    );
  };
  draw();
}

function importRow(K, imports, i) {
  const { h } = K.ui;
  const at = new Date(i.finished_at || i.created_at);
  const undone = i.state === "undone";
  const button =
    i.state === "done"
      ? ["Undo", () => undoSheet(K, undoesWith(imports, i.id))]
      : i.state === "open"
        ? ["Remove", () => cleanUp(K, i)]
        : i.can_redo
          ? ["Redo", () => redoSheet(K, redoesWith(imports, i.id))]
          : null;
  return h(
    undone ? "li.item.money-undone" : "li.item",
    h(
      "div.main",
      h("div.title", i.file_name),
      h(
        "div.meta",
        [
          kindOf(i),
          undone ? (i.can_redo ? "Undone" : "Undone for good") : broughtBy(i),
          at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
          i.person_name,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    ),
    button
      ? h(
          "button",
          { type: "button", "aria-label": `${button[0]} ${i.file_name}`, onclick: button[1] },
          button[0],
        )
      : null,
  );
}

const names = (K, imports) =>
  K.ui.h(
    "ul.money-names",
    imports.slice(0, 12).map((i) => K.ui.h("li", `${i.file_name}: ${broughtBy(i)}`)),
    imports.length > 12 ? K.ui.h("li", `and ${imports.length - 12} more`) : null,
  );

/** One request for each import, in order. What went through stays, and the answer says so. */
async function each(K, imports, say, one) {
  let n = 0;
  for (const i of imports) {
    say(imports.length > 1 ? `${n + 1} of ${imports.length}: ${i.file_name}` : "Working…");
    try {
      await K.unlocked(() => one(i));
    } catch (e) {
      throw Object.assign(e, { done: n, at: i });
    }
    n++;
  }
}

/** The sheet for a step that can take a while: what it does, a button, and how it's going. */
function stepSheet(K, title, text, imports, label, run) {
  const { h } = K.ui;
  const status = h("p", { role: "status" });
  const go = h("button.primary", { type: "button" }, label);
  const say = (t) => (status.textContent = t);
  let busy = false;
  const start = async (extra) => {
    if (busy) return;
    busy = true;
    go.disabled = true;
    try {
      await run(say, extra);
    } catch (e) {
      if (K.isLocked(e)) {
        K.ui.closeSheet();
        return K.reload();
      }
      const some = e.done ? `${e.done} of ${imports.length} done. ` : "";
      say(`${some}${e.message}`);
      if (e.anyway) {
        go.textContent = "Undo it anyway";
        go.onclick = () => start(e.at.id);
        go.disabled = false;
      }
      // The page behind shows what did go through, should they go back now.
      if (e.done) K.refreshData().then(() => K.setView("data"));
    } finally {
      busy = false;
    }
  };
  go.onclick = () => start();
  K.ui.openSheet(h("h1", title), text, imports.length > 1 ? names(K, imports) : null, status, go);
}

function undoSheet(K, imports) {
  const { h } = K.ui;
  const first = imports.at(-1);
  let left = imports;
  stepSheet(
    K,
    `Undo ${first.file_name}?`,
    h(
      "p",
      imports.length > 1
        ? `${many(imports.length - 1, "import")} came after it and will be undone as well, newest first:`
        : first.source === SETUP
          ? "Everything goes back to how it was before this file."
          : "Its entries go, and anything it made that nothing else uses. Receipts it joined wait again.",
    ),
    imports,
    imports.length > 1 ? `Undo ${imports.length} imports` : "Undo",
    async (say, anyway) => {
      try {
        await each(K, left, say, (i) =>
          K.mapi("DELETE", `imports/${i.id}${i.id === anyway ? "?anyway=1" : ""}`),
        );
      } catch (e) {
        left = left.slice(e.done);
        if (e.code === "changed_since" && e.data && ("changed" in e.data || "matched" in e.data)) {
          e.message = sinceWords(e.at, e.data);
          e.anyway = true;
        }
        throw e;
      }
      if (imports.some((i) => i.source === WEEKLY)) (await week()).lastUndone();
      await finish(K, imports.length > 1 ? `${imports.length} imports undone` : "Import undone");
    },
  );
}

/** What "undo it anyway" does with the changes made since. */
export function sinceWords(i, { changed = 0, matched = 0 }) {
  const what = i.source === SETUP ? "it added" : "of its entries";
  return [
    `${i.file_name}:`,
    changed
      ? i.source === SETUP
        ? `${changed} ${what} ${changed === 1 ? "was" : "were"} changed since. Undo takes ${changed === 1 ? "it" : "them"} out unless in use.`
        : `${changed} ${what} ${changed === 1 ? "was" : "were"} changed since. Undo takes ${changed === 1 ? "it" : "them"} out with those changes; Redo brings them back.`
      : "",
    matched
      ? `${matched} that ${matched === 1 ? "was" : "were"} there before ${matched === 1 ? "has" : "have"} been changed since, and will stay as ${matched === 1 ? "it is" : "they are"} now.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function redoSheet(K, imports) {
  const { h } = K.ui;
  const last = imports.at(-1);
  let kept = 0;
  let left = imports;
  stepSheet(
    K,
    `Put ${last.file_name} back?`,
    h(
      "p",
      imports.length > 1
        ? `${many(imports.length - 1, "import")} from before it will be put back first:`
        : "Everything it brought comes back as it was.",
    ),
    imports,
    imports.length > 1 ? `Put back ${imports.length} imports` : "Put it back",
    async (say) => {
      try {
        await each(K, left, say, async (i) => {
          kept += (await K.mapi("POST", `imports/${i.id}/redo`)).left || 0;
        });
      } catch (e) {
        left = left.slice(e.done);
        throw e;
      }
      await finish(
        K,
        `${imports.length > 1 ? `${imports.length} imports` : last.file_name} put back${
          kept
            ? `. ${kept} changed meanwhile ${kept === 1 ? "stays as it is" : "stay as they are"}`
            : ""
        }`,
      );
    },
  );
}

async function finish(K, words) {
  K.ui.closeSheet();
  await K.refreshData();
  K.setView("data");
  K.ui.toast(words);
}

function cleanUp(K, i) {
  const { h } = K.ui;
  K.ui.openSheet(
    h("h1", `Remove what ${i.file_name} started?`),
    h(
      "p",
      "This import never finished, perhaps because the signal went. What it had added so far goes. If it's still running on another device, leave it.",
    ),
    h(
      "button.primary",
      {
        type: "button",
        onclick: () =>
          K.act(async () => {
            await K.mapi("DELETE", `imports/${i.id}?anyway=1`);
          }, "Taken out"),
      },
      "Remove it",
    ),
  );
}

// ---------- the setup ----------

function row(K, [ic, label, hint, onclick]) {
  const { h } = K.ui;
  return h(
    "button.mx-row",
    { type: "button", onclick },
    K.icon(ic),
    h("span", h("strong", label), h("small", hint)),
    h("span.mx-chev", { "aria-hidden": "true" }, "›"),
  );
}

function setupCard(K) {
  const { h } = K.ui;
  const d = K.data();
  const top = d.categories.filter((c) => !c.parent_id).length;
  const open = d.accounts.filter((a) => !a.archived).length;
  const go = (v) => () => K.setView(v);
  const input = h("input", {
    type: "file",
    accept: ".xlsx,.xlsm",
    "aria-label": "Your changed setup workbook",
    onchange: (e) => {
      const f = e.target.files[0];
      e.target.value = ""; // the same file again, once it's been put right
      if (f) openSetup(K, f);
    },
  });
  const drop = h(
    "label.money-drop",
    {
      ondragover: (e) => (e.preventDefault(), drop.classList.add("over")),
      ondragleave: () => drop.classList.remove("over"),
      ondrop: (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        if (e.dataTransfer.files[0]) openSetup(K, e.dataTransfer.files[0]);
      },
    },
    h("strong", "Bring the workbook back"),
    h("span.muted", "You see every change before anything is saved."),
    input,
  );
  return h(
    "section.card",
    h("h2", "Setup data"),
    h(
      "div.money-data-two",
      h(
        "div.mx-setup",
        h("h3", "One by one"),
        row(K, [
          "bank",
          "Accounts",
          open ? `${many(open, "account")}, add or change one` : "Add your first account",
          go("accountlist"),
        ]),
        row(K, [
          "tag",
          "Categories",
          `${top} with ${many(d.categories.length - top, "sub-category", "sub-categories")}, and ${many(d.tags.length, "tag")}`,
          go("categories"),
        ]),
        row(K, [
          "store",
          "Payees",
          `${many(d.payees.length, "shop or person", "shops and people")}`,
          go("payees"),
        ]),
        row(K, ["list", "Payee rules", "What the bank writes, and who it is", go("rules")]),
        row(K, [
          "coin",
          "Currencies and rates",
          `Main currency ${K.base()}, and exchange rates`,
          go("currencies"),
        ]),
      ),
      h(
        "div",
        h("h3", "All together, in Excel"),
        h(
          "p.muted",
          "One workbook with a tab each for bank accounts, categories, sub-categories, payees, tags, rules, currencies and forex rates. Change, add or remove as many as you like.",
        ),
        h(
          "button.primary",
          { type: "button", onclick: (e) => getSetup(K, e.currentTarget) },
          "Download the workbook",
        ),
        drop,
      ),
    ),
  );
}

async function getSetup(K, button) {
  if (button) button.disabled = true;
  try {
    const [P, d] = await Promise.all([K.loadParser(), K.mapi("GET", "setup-data")]);
    download(`OpenBaya setup ${K.today()}.xlsx`, P.moneyImport.writeSetup(d, K.today()));
    K.ui.toast("Workbook downloaded. Keep it private: it has your accounts in it.");
  } catch (e) {
    if (K.isLocked(e)) return K.reload();
    K.ui.toast(e.message);
  } finally {
    if (button) button.disabled = false;
  }
}

/** Every account, to add one or open one. */
export function accountList(K, body) {
  const { h } = K.ui;
  const accounts = K.data().accounts;
  const line = (a) =>
    h(
      "li.item",
      K.ui.tappable(() => K.openAccountForm(a), `${a.name}, change`),
      h(
        "div.main",
        h("div.title", a.name),
        h(
          "div.meta",
          [
            K.typeLabel(a.type),
            a.currency,
            a.owner_id ? "only you see it" : null,
            a.in_totals ? null : "not in net worth",
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
      h("div.money-amt", K.fmt(a.balance_minor, a.currency)),
    );
  const open = accounts.filter((a) => !a.archived);
  const closed = accounts.filter((a) => a.archived);
  K.put(
    body,
    h(
      "section.card",
      h("h2", "Accounts"),
      open.length
        ? h("ul.list", open.map(line))
        : h("p", "No accounts yet. Add the ones you use: current, savings, cards, cash or loans."),
      h(
        "div.row",
        h("button.primary", { type: "button", onclick: () => K.openAccountForm() }, "+ Account"),
        open.length > 1
          ? h("button", { type: "button", onclick: () => K.openGroups() }, "Groups of accounts")
          : null,
      ),
      closed.length
        ? h("details", h("summary", `Closed (${closed.length})`), h("ul.list", closed.map(line)))
        : null,
    ),
  );
}

// ---------- the workbook, brought back ----------

/** The workbook being looked through: {file, read, plan, ticked}. */
let book = null;
const ERRORS = {
  not_setup: "That isn't the setup workbook. Download it here, change it, and bring that one back.",
  not_a_zip: "That Excel file is damaged. Save it again and retry.",
};

async function openSetup(K, file) {
  try {
    if (/\.xls$/i.test(file.name))
      throw new Error("That's an old Excel file (.xls). Save it as .xlsx and try again.");
    if (file.size > 50 * 1024 * 1024) throw new Error("That file is too big to be the workbook.");
    const P = (await K.loadParser()).moneyImport;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf)
      throw new Error(
        "That file has a password on it, or is an old kind of Excel file. Save it as a plain .xlsx.",
      );
    if (P.isZip(bytes) && (await P.readWeekly(bytes).catch(() => null)))
      throw new Error(
        "That's the weekly sheet. It goes in at the top, under This week's statement.",
      );
    let read;
    try {
      read = await P.readSetup(bytes);
    } catch (e) {
      throw new Error(ERRORS[e.message] || "That file couldn't be read. Save it again as .xlsx.");
    }
    await compare(K, { P, file: file.name, read });
    K.setView("setupfile");
  } catch (e) {
    if (K.isLocked(e)) return K.reload();
    K.ui.toast(e.message);
  }
}

async function compare(K, b) {
  const plan = b.P.planSetup(b.read, await K.mapi("GET", "setup-data"));
  // What was ticked or unticked stays so when it's compared again.
  const was = new Map((b.plan?.changes ?? []).map((c) => [c.key, b.ticked.has(c.key)]));
  const ticked = new Set(plan.changes.filter((c) => was.get(c.key) ?? c.on).map((c) => c.key));
  for (const c of plan.changes)
    if (ticked.has(c.key) && c.needs.some((k) => !ticked.has(k))) ticked.delete(c.key);
  book = { ...b, plan, ticked, open: new Set() };
}

/** Ticks or unticks changes, with those they need or those that need them. */
export function tick(changes, ticked, keys, on) {
  const next = new Set(ticked);
  const by = new Map(changes.map((c) => [c.key, c]));
  const needed = new Map();
  for (const c of changes)
    for (const k of c.needs) needed.set(k, [...(needed.get(k) ?? []), c.key]);
  const go = [...keys];
  while (go.length) {
    const k = go.pop();
    if (next.has(k) === on) continue;
    if (on) next.add(k);
    else next.delete(k);
    go.push(...((on ? by.get(k)?.needs : needed.get(k)) ?? []));
  }
  return next;
}

const DID = { add: "New", change: "Changed", remove: "Removed", hide: "Hidden" };
const did = (c) => (c.did === "hide" && c.tab === "Bank accounts" ? "Closed" : DID[c.did]);

export function setupFileView(K, body) {
  const { h } = K.ui;
  const b = book;
  if (!b) return K.setView("data");
  const { plan } = b;
  const leave = () => {
    book = null;
    K.setView("data");
  };
  const buttons = [];
  const go = () => {
    const el = h("button.primary", { type: "button", onclick: () => saveSetup(K, buttons) });
    buttons.push(el);
    return el;
  };
  const boxes = new Map();
  const label = () => {
    const n = plan.changes.filter((c) => b.ticked.has(c.key)).length;
    for (const el of buttons) {
      el.textContent = n ? `Save ${many(n, "change")}` : "Nothing ticked";
      el.disabled = !n;
    }
    for (const [key, el] of boxes) el.checked = b.ticked.has(key);
    for (const el of tabs) {
      const on = el.of.filter((c) => b.ticked.has(c.key)).length;
      el.box.checked = on === el.of.length;
      el.box.indeterminate = on > 0 && on < el.of.length;
    }
  };
  const tabs = [];
  const line = (c) => {
    const box = h("input", {
      type: "checkbox",
      checked: b.ticked.has(c.key),
      "aria-label": `${did(c)}: ${c.title}`,
      onchange: (e) => {
        b.ticked = tick(plan.changes, b.ticked, [c.key], e.target.checked);
        label();
      },
    });
    boxes.set(c.key, box);
    return h(
      "li.money-change",
      h(
        "label",
        box,
        h(
          "span",
          h("strong", c.title),
          h(`span.money-did.${c.did}`, did(c)),
          c.did === "add" && c.lines.length
            ? h("span.muted", c.lines.map((l) => `${l.label}: ${l.to}`).join(" · "))
            : null,
          (c.did === "add" ? [] : c.lines).map((l) =>
            h(
              "span.muted",
              l.from
                ? [`${l.label}: `, h("s", l.from), l.to ? ` ${l.to}` : " (emptied)"]
                : `${l.label}: ${l.to || "(emptied)"}`,
            ),
          ),
          c.note ? h("span.money-warn", c.note) : null,
        ),
      ),
    );
  };
  const group = (name) => {
    const of = plan.changes.filter((c) => c.tab === name);
    const ul = h("ul.money-changes");
    const more = h("div");
    const fill = () => {
      const show = b.open.has(name) ? of : of.slice(0, MANY);
      ul.replaceChildren(...show.map(line));
      more.replaceChildren(
        ...(show.length < of.length
          ? [
              h(
                "button.link",
                {
                  type: "button",
                  onclick: () => {
                    b.open.add(name);
                    fill();
                  },
                },
                `Show all ${of.length.toLocaleString()}`,
              ),
            ]
          : []),
      );
    };
    fill();
    const box = h("input", {
      type: "checkbox",
      onchange: (e) => {
        b.ticked = tick(
          plan.changes,
          b.ticked,
          of.map((c) => c.key),
          e.target.checked,
        );
        label();
      },
    });
    tabs.push({ of, box });
    return h(
      "section.card",
      h("h2", h("label.check", box, `${name} (${of.length.toLocaleString()})`)),
      ul,
      more,
    );
  };
  const count = (did) => plan.changes.filter((c) => did.includes(c.did)).length;
  const said = [
    count(["add"]) && `${count(["add"]).toLocaleString()} new`,
    count(["change"]) && `${count(["change"]).toLocaleString()} changed`,
    count(["remove", "hide"]) && `${count(["remove", "hide"]).toLocaleString()} to take out`,
  ].filter(Boolean);
  const left = plan.problems.length;
  K.put(
    body,
    h(
      "div.money-data",
      h(
        "section.card",
        h("h2", b.file),
        h(
          "p",
          said.length
            ? `${list(said)}. Nothing is saved until you press Save.`
            : left
              ? "Nothing in it can be taken in as it is."
              : "Nothing in this file is different from Money.",
        ),
        plan.made
          ? h(
              "p.muted",
              `Made on ${K.day(plan.made)}. Only what was changed in the file since is shown.`,
            )
          : null,
        plan.notes.map((n) => h("p.money-warn", n)),
        h(
          "div.row",
          plan.changes.length ? go() : null,
          h(
            "button",
            { type: "button", onclick: leave },
            plan.changes.length ? "Cancel" : "Back to Data",
          ),
        ),
      ),
      left
        ? h(
            "section.card",
            h("h2", `${many(left, "row")} passed over`),
            h(
              "p.muted",
              "Put these right in the file, save it and choose it again. The rest can go in now.",
            ),
            h(
              "ul.money-names",
              plan.problems.slice(0, MANY).map((p) => h("li", p)),
              left > MANY ? h("li", `and ${left - MANY} more`) : null,
            ),
          )
        : null,
      [...new Set(plan.changes.map((c) => c.tab))].map(group),
      plan.changes.length > 12 ? h("div.row", go()) : null,
    ),
  );
  label();
}

let saving = false;
async function saveSetup(K, buttons) {
  if (saving) return;
  saving = true;
  const say = (t) => {
    for (const el of buttons) {
      el.disabled = true;
      el.textContent = t;
    }
  };
  const c = { added: 0, changed: 0, removed: 0 };
  const parts = Math.ceil(book.ticked.size / PART);
  try {
    // A very full file goes in as several imports, one after the other.
    for (let n = 1; ; n++) {
      const b = book;
      const part = b.P.setupPart(b.plan, b.ticked, PART);
      if (!part.size) break;
      const more = part.size < b.ticked.size;
      say(parts > 1 ? `Saving, part ${n} of ${Math.max(n, parts)}…` : "Saving…");
      const r = await K.mapi("POST", "setup-data", {
        file_name: `${b.file.slice(0, 180)}${n > 1 || more ? ` (part ${n})` : ""}`,
        ...b.P.setupOps(b.plan, part),
      });
      for (const k of Object.keys(c)) c[k] += r.counts[k];
      if (!more) break;
      await compare(K, b);
    }
    book = null;
    await K.refreshData();
    K.setView("data");
    K.ui.toast(`Saved: ${list(tally(c))}. Undo is in the import history`);
  } catch (e) {
    if (K.isLocked(e)) return K.reload(); // the file is still open once it's unlocked
    const n = c.added + c.changed + c.removed;
    K.ui.toast(n ? `${n.toLocaleString()} saved, then it stopped: ${e.message}` : e.message);
    // Changed by someone meanwhile, or saved with only the answer lost: shown as it is now.
    if (book) await compare(K, book).catch(() => {});
    if (book) K.setView("setupfile");
  } finally {
    saving = false;
  }
}

// ---------- from another app ----------

function moveCard(K) {
  const { h } = K.ui;
  return h(
    "section.card.mx-setup",
    h("h2", "Move from another app"),
    row(K, [
      "upload",
      "Migration import",
      "Years of history from another money app or a long bank file, matching its columns yourself. Also exports everything.",
      () => K.setView("import"),
    ]),
  );
}

// ---------- reset ----------

function resetCard(K) {
  const { h } = K.ui;
  return h(
    "section.card.money-reset",
    h("h2", "Reset"),
    h(
      "p.muted",
      "Start again. You're asked for your passkey or PIN first, and this can't be undone.",
    ),
    h(
      "div.row",
      h(
        "button",
        { type: "button", onclick: () => resetSheet(K, "entries") },
        "Clear entries, keep the setup",
      ),
      h(
        "button.danger",
        { type: "button", onclick: () => resetSheet(K, "everything") },
        "Clear everything",
      ),
    ),
  );
}

async function resetSheet(K, scope) {
  const { h } = K.ui;
  let n;
  let lock;
  try {
    [n, lock] = await Promise.all([K.mapi("GET", "reset"), K.mapi("GET", "lock")]);
  } catch (e) {
    if (K.isLocked(e)) return K.reload();
    return K.ui.toast(e.message);
  }
  const byKey = lock.passkeys && window.PublicKeyCredential;
  if (byKey) K.passkey.prepare();
  const entries = scope === "entries";
  const word = h("input", {
    autocomplete: "off",
    autocapitalize: "characters",
    spellcheck: "false",
    placeholder: "RESET",
    "aria-label": "Type RESET",
    oninput: () => ready(),
  });
  const pin = h("input", {
    type: "password",
    inputmode: "numeric",
    autocomplete: "off",
    maxlength: 12,
    placeholder: "PIN",
    "aria-label": "Money PIN",
    "data-look": "",
    oninput: () => ready(),
  });
  const said = () => word.value.trim().toUpperCase() === "RESET";
  let busy = false;
  const send = async (proof) => {
    if (busy) return;
    busy = true;
    ready();
    try {
      await K.mapi("POST", "reset", { scope, confirm: "RESET", ...proof });
      book = null;
      all = false;
      (await week()).forgetStatement();
      K.ui.closeSheet();
      K.ui.toast(
        entries ? "Every entry is cleared. Your setup is still here." : "Money is empty again.",
      );
      if (!entries) K.leave("accounts");
      K.startAgain();
    } catch (e) {
      if (K.isLocked(e)) {
        K.ui.closeSheet();
        return K.reload();
      }
      pin.value = "";
      if (byKey) K.passkey.prepare();
      K.ui.toast(e.message);
      return e.message;
    } finally {
      busy = false;
      ready();
    }
  };
  const [keyButton, keyNote] = byKey
    ? K.passkey.button("button.danger", "Confirm with passkey and reset", () =>
        said() ? K.passkey.prove().then(send, (e) => e.message) : "Type RESET first",
      )
    : [];
  const pinButton = h("button.danger", { type: "submit" }, "Reset");
  const ready = () => {
    pinButton.disabled = busy || !said() || pin.value.length < 6;
    if (keyButton) keyButton.disabled = busy || !said();
  };
  K.ui.openSheet(
    h("h1", entries ? "Clear entries, keep the setup" : "Clear everything"),
    h(
      "p",
      entries
        ? `Clears ${list([many(n.entries, "entry", "entries"), n.waiting ? many(n.waiting, "waiting receipt") : ""].filter(Boolean))}, with their photos, reconciled statements, what's owed and the import history.`
        : `Clears ${list([many(n.accounts, "account"), many(n.entries, "entry", "entries"), n.waiting ? many(n.waiting, "waiting receipt") : ""].filter(Boolean))}, every category, payee, rule, rate and plan, and the import history. Money opens on its first screen again.`,
    ),
    h(
      "p",
      entries
        ? "Accounts, categories, payees, tags, rules, currencies, rates, repeats, budgets and goals stay. Each account goes back to its opening balance."
        : "Your PIN and passkeys stay, and so does the rest of OpenBaya.",
    ),
    h(
      "p.muted",
      "It's for both adults. An account another adult keeps private stays theirs. There's no Undo.",
    ),
    h("h2", "Keep a copy first"),
    h(
      "div.row",
      h(
        "button",
        {
          type: "button",
          onclick: async () => (await import(/* @vite-ignore */ IMPORT_JS)).exportAll(K),
        },
        "Everything (.zip)",
      ),
      h(
        "button",
        { type: "button", onclick: (e) => getSetup(K, e.currentTarget) },
        "The setup (.xlsx)",
      ),
    ),
    h("h2", "Confirm it's you"),
    h("label", "Type RESET", word),
    byKey ? h("div", keyButton, keyNote) : null,
    lock.pin_set
      ? h(
          "form",
          {
            onsubmit: (e) => {
              e.preventDefault();
              if (!pinButton.disabled) send({ pin: pin.value });
            },
          },
          h("label", byKey ? "Or your Money PIN" : "Your Money PIN", pin),
          pinButton,
        )
      : null,
  );
  ready();
}
