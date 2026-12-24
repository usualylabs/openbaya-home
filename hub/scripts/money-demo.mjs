// Fills the LOCAL demo hub with an invented household's money: accounts, categories, payees
// and a year (or, with --large, about 20,000) of made-up entries. Every name is invented.
//
//   node scripts/money-demo.mjs            # about a year of entries
//   node scripts/money-demo.mjs --large    # about 20,000 entries, to test speed
//
// It writes the SQL to .wrangler/money-demo.sql and loads it into the local demo database
// (.wrangler/demo-state). It never touches the live database. Run it after Money is set up
// once in the demo app, or on its own: it sets Money up if it isn't.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";

const large = process.argv.includes("--large");
const count = large ? 20000 : 900;
const q = (v) =>
  v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
const HH = "(SELECT id FROM household LIMIT 1)";
const now = new Date().toISOString();
const sql = [];

// Start clean: only Money's own demo rows go.
for (const t of [
  "money_txn_tag",
  "money_split",
  "money_txn",
  "money_payee",
  "money_tag",
  "money_category",
  "money_group_member",
  "money_group",
  "money_account",
  "money_history",
  "money_settings",
])
  sql.push(
    t === "money_txn_tag" || t === "money_split"
      ? `DELETE FROM ${t};`
      : t === "money_group_member"
        ? `DELETE FROM ${t};`
        : `DELETE FROM ${t} WHERE household_id = ${HH};`,
  );
sql.push(
  `INSERT INTO money_settings (household_id, base_currency, currencies, pay_day, setup_done, updated_at) VALUES (${HH}, 'GBP', '["EUR"]', 25, 1, ${q(now)});`,
);

const acc = {};
const accounts = [
  ["joint", "Joint current", "current", 185000],
  ["save", "Rainy day saver", "savings", 640000],
  ["card", "Family credit card", "credit_card", -42000],
  ["cash", "Cash jar", "cash", 6000],
  ["euro", "Holiday euros", "wallet", 60000, "EUR"],
];
accounts.forEach(([k, name, type, open, cur = "GBP"], i) => {
  acc[k] = randomUUID();
  sql.push(
    `INSERT INTO money_account (id, household_id, name, type, currency, opening_minor, opening_date, sort, updated_at) VALUES (${q(acc[k])}, ${HH}, ${q(name)}, ${q(type)}, ${q(cur)}, ${open}, '2025-01-01', ${i}, ${q(now)});`,
  );
});
const groups = [
  ["Everyday", ["joint", "cash", "euro"]],
  ["Savings", ["save"]],
  ["Credit", ["card"]],
];
groups.forEach(([name, members], i) => {
  const id = randomUUID();
  sql.push(
    `INSERT INTO money_group (id, household_id, name, sort, updated_at) VALUES (${q(id)}, ${HH}, ${q(name)}, ${i}, ${q(now)});`,
  );
  for (const m of members)
    sql.push(
      `INSERT INTO money_group_member (group_id, account_id) VALUES (${q(id)}, ${q(acc[m])});`,
    );
});

const cat = {};
const cats = [
  ["Food", "🛒", ["Groceries", "Eating out", "Takeaway"]],
  ["Housing", "🏠", ["Rent or mortgage", "Council tax", "Repairs"]],
  ["Utilities", "💡", ["Energy", "Water", "Phone and internet"]],
  ["Transport", "🚗", ["Fuel", "Public transport", "Parking"]],
  ["Children", "🧒", ["School", "Clubs", "Pocket money"]],
  ["Leisure", "🎡", ["Holidays", "Subscriptions", "Hobbies"]],
  ["Shopping", "🛍️", ["Clothes", "Gifts"]],
];
cats.forEach(([name, icon, subs], i) => {
  const id = randomUUID();
  cat[name] = id;
  sql.push(
    `INSERT INTO money_category (id, household_id, kind, name, icon, sort, updated_at) VALUES (${q(id)}, ${HH}, 'expense', ${q(name)}, ${q(icon)}, ${i}, ${q(now)});`,
  );
  subs.forEach((s, j) => {
    cat[s] = randomUUID();
    sql.push(
      `INSERT INTO money_category (id, household_id, kind, parent_id, name, sort, updated_at) VALUES (${q(cat[s])}, ${HH}, 'expense', ${q(id)}, ${q(s)}, ${j}, ${q(now)});`,
    );
  });
});
for (const [i, name] of ["Salary", "Interest", "Refunds"].entries()) {
  cat[name] = randomUUID();
  sql.push(
    `INSERT INTO money_category (id, household_id, kind, name, sort, updated_at) VALUES (${q(cat[name])}, ${HH}, 'income', ${q(name)}, ${i}, ${q(now)});`,
  );
}
const tag = {};
for (const name of ["Holiday", "Gift", "Work claim", "One-off"]) {
  tag[name] = randomUUID();
  sql.push(
    `INSERT INTO money_tag (id, household_id, name, starter, updated_at) VALUES (${q(tag[name])}, ${HH}, ${q(name)}, 1, ${q(now)});`,
  );
}

// Invented payees: [name, category, account, low, high (pence), times per month]
const payees = [
  ["Greenleaf Market", "Groceries", "joint", 2500, 11000, 8],
  ["Corner Bakery", "Eating out", "card", 400, 1800, 4],
  ["Hilltop Pizza", "Takeaway", "card", 1800, 3600, 2],
  ["Brightwater Energy", "Energy", "joint", 9000, 16000, 1],
  ["Riverside Water", "Water", "joint", 3500, 4200, 1],
  ["Skyline Broadband", "Phone and internet", "joint", 4500, 4500, 1],
  ["Oakfield Council", "Council tax", "joint", 16500, 16500, 1],
  ["Maple Homes Lending", "Rent or mortgage", "joint", 98000, 98000, 1],
  ["Quickfuel", "Fuel", "card", 4000, 7500, 3],
  ["City Buses", "Public transport", "cash", 250, 500, 1],
  ["Little Steps Club", "Clubs", "joint", 3000, 3000, 2],
  ["StreamBox", "Subscriptions", "card", 1099, 1099, 1],
  ["Threadline Clothing", "Clothes", "card", 1500, 9000, 1],
];
const payeeId = {};
for (const [name, c, a] of payees) {
  payeeId[name] = randomUUID();
  sql.push(
    `INSERT INTO money_payee (id, household_id, name, kind, default_category_id, default_account_id, updated_at) VALUES (${q(payeeId[name])}, ${HH}, ${q(name)}, 'payee', ${q(cat[c])}, ${q(acc[a])}, ${q(now)});`,
  );
}
payeeId.Employer = randomUUID();
sql.push(
  `INSERT INTO money_payee (id, household_id, name, kind, default_category_id, updated_at) VALUES (${q(payeeId.Employer)}, ${HH}, 'Northwind Works', 'payer', ${q(cat.Salary)}, ${q(now)});`,
);

// Entries, newest month first, until the count is reached.
let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const txns = [];
const add = (t) => txns.push({ id: randomUUID(), status: "cleared", ...t });
const today = new Date();
for (let m = 0; txns.length < count; m++) {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - m, 1));
  const ym = d.toISOString().slice(0, 7);
  const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const maxDay = m === 0 ? today.getUTCDate() : days;
  const day = () => `${ym}-${String(1 + Math.floor(rnd() * maxDay)).padStart(2, "0")}`;
  if (m > 0 || today.getUTCDate() >= 25)
    add({
      type: "income",
      account: "joint",
      amount: 365000,
      date: `${ym}-25`,
      payee: "Employer",
      category: "Salary",
    });
  add({
    type: "transfer",
    account: "joint",
    to: "save",
    amount: 30000,
    date: `${ym}-${String(Math.min(26, maxDay)).padStart(2, "0")}`,
  });
  const scale = large ? 12 : 1;
  for (const [name, c, a, lo, hi, times] of payees)
    for (let i = 0; i < times * scale; i++)
      add({
        type: "expense",
        account: a,
        amount: lo + Math.floor(rnd() * (hi - lo + 1)),
        date: day(),
        payee: name,
        category: c,
        tags: rnd() < 0.05 ? ["One-off"] : [],
      });
  if (m % 6 === 2)
    add({
      type: "expense",
      account: "euro",
      amount: 8400,
      date: day(),
      category: "Holidays",
      tags: ["Holiday"],
      note: "Ferry and museum",
    });
}
txns.length = Math.min(txns.length, count);

for (const t of txns) {
  sql.push(
    `INSERT INTO money_txn (id, household_id, type, account_id, transfer_account_id, amount_minor, date, payee_id, category_id, note, status, source, created_at, updated_at) VALUES (${q(t.id)}, ${HH}, ${q(t.type)}, ${q(acc[t.account])}, ${q(t.to ? acc[t.to] : null)}, ${t.amount}, ${q(t.date)}, ${q(t.payee ? payeeId[t.payee] : null)}, ${q(t.category ? cat[t.category] : null)}, ${q(t.note ?? null)}, 'cleared', 'manual', ${q(now)}, ${q(now)});`,
  );
  for (const g of t.tags ?? [])
    sql.push(`INSERT INTO money_txn_tag (txn_id, tag_id) VALUES (${q(t.id)}, ${q(tag[g])});`);
}
// The running totals, worked out the same way as Money's "Check every balance again".
sql.push(`UPDATE money_account SET moved_minor = COALESCE((
    SELECT SUM(CASE WHEN t.type IN ('income','adjustment') THEN t.amount_minor ELSE -t.amount_minor END)
      FROM money_txn t WHERE t.account_id = money_account.id), 0)
  + COALESCE((SELECT SUM(COALESCE(t.received_minor, t.amount_minor))
      FROM money_txn t WHERE t.transfer_account_id = money_account.id AND t.type = 'transfer'), 0)
 WHERE household_id = ${HH};`);

fs.mkdirSync(".wrangler", { recursive: true });
fs.writeFileSync(".wrangler/money-demo.sql", sql.join("\n") + "\n");
console.log(`Wrote ${txns.length} invented entries to .wrangler/money-demo.sql`);
execFileSync(
  "npx",
  [
    "wrangler",
    "d1",
    "execute",
    "openbaya",
    "--local",
    "--persist-to",
    ".wrangler/demo-state",
    "--file",
    ".wrangler/money-demo.sql",
  ],
  { stdio: "inherit", shell: process.platform === "win32" },
);
