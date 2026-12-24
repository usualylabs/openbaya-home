-- M12 Money: everyday entry and accounts.

-- More about an entry: to finish later, return and warranty dates, item prices, shared bills.
ALTER TABLE money_txn ADD COLUMN to_finish INTEGER NOT NULL DEFAULT 0;
ALTER TABLE money_txn ADD COLUMN return_by TEXT;        -- YYYY-MM-DD
ALTER TABLE money_txn ADD COLUMN warranty_until TEXT;   -- YYYY-MM-DD
ALTER TABLE money_txn ADD COLUMN items TEXT;            -- JSON [{name, price_minor, category_id}]
ALTER TABLE money_txn ADD COLUMN shared_with INTEGER;   -- split equally with this many others
ALTER TABLE money_txn ADD COLUMN description TEXT;      -- the bank's or receipt's own wording
CREATE INDEX money_txn_to_finish ON money_txn (household_id, to_finish);

-- Optional online exchange rates (off by default).
ALTER TABLE money_settings ADD COLUMN rates_online INTEGER NOT NULL DEFAULT 0;

-- A corrected receipt total is remembered for the shop.
ALTER TABLE money_payee ADD COLUMN receipt_hint TEXT;   -- the words on the total line, e.g. "BALANCE DUE"

-- Repeats: "every month" makes one of these; the next one shows as due until it's added.
CREATE TABLE money_recurring (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  template      TEXT NOT NULL,                 -- JSON: the entry to add (type, account, amount, …)
  every         TEXT NOT NULL DEFAULT 'month' CHECK (every IN ('week','month','year')),
  next_date     TEXT NOT NULL,                 -- YYYY-MM-DD
  active        INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL
);
CREATE INDEX money_recurring_household ON money_recurring (household_id, active, next_date);

-- Payee rules: wording containing `contains` is that payee, in that category.
CREATE TABLE money_payee_rule (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  contains      TEXT NOT NULL,
  payee_id      TEXT REFERENCES money_payee(id) ON DELETE CASCADE,
  category_id   TEXT REFERENCES money_category(id) ON DELETE SET NULL,
  sort          INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
);
CREATE INDEX money_payee_rule_household ON money_payee_rule (household_id, sort);

-- Exchange rates, with history: 1 `currency` = `rate` `quote` on `date`.
CREATE TABLE money_rate (
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  currency      TEXT NOT NULL,
  quote         TEXT NOT NULL,
  date          TEXT NOT NULL,
  rate          REAL NOT NULL CHECK (rate > 0),
  source        TEXT NOT NULL DEFAULT 'hand' CHECK (source IN ('hand','csv','online')),
  PRIMARY KEY (household_id, currency, quote, date)
);

-- Statement reconciliation: each finished one, per account.
CREATE TABLE money_reconcile (
  id             TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  account_id     TEXT NOT NULL REFERENCES money_account(id) ON DELETE CASCADE,
  statement_date TEXT NOT NULL,
  closing_minor  INTEGER NOT NULL,
  batch_id       TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX money_reconcile_account ON money_reconcile (account_id, statement_date);

-- Receipt photos, kept with their entry inside the household's receipt cap.
CREATE TABLE money_receipt (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  txn_id        TEXT NOT NULL REFERENCES money_txn(id) ON DELETE CASCADE,
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  data          BLOB NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX money_receipt_txn ON money_receipt (txn_id);
CREATE INDEX money_receipt_household ON money_receipt (household_id);

-- Words taught to "speak an entry": `heard` means `means` (a payee, category or account name).
CREATE TABLE money_word (
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  heard         TEXT NOT NULL,
  means         TEXT NOT NULL,
  PRIMARY KEY (household_id, heard)
);
