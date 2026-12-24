-- M14 Money: planning. Budgets, more kinds of repeats, goals, round-up sweeps, card and loan
-- terms (in money_account.meta), no-spend days and the bills pot.

-- Repeats: any schedule, their own day, how they post, what they are, price history.
-- (Rebuilt: SQLite can't widen the old CHECK on `every`.)
CREATE TABLE money_recurring_new (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  template      TEXT NOT NULL,
  every         TEXT NOT NULL DEFAULT 'month'
                CHECK (every IN ('week','fortnight','month','quarter','year','last_working_day')),
  day           INTEGER,                       -- the day of the month it keeps (31 stays 31)
  next_date     TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  mode          TEXT NOT NULL DEFAULT 'remind' CHECK (mode IN ('post','remind','suggest')),
  kind          TEXT NOT NULL DEFAULT 'bill' CHECK (kind IN ('bill','subscription','income','transfer','pot','goal')),
  name          TEXT,
  trial_end     TEXT,                          -- YYYY-MM-DD, subscriptions
  prices        TEXT,                          -- JSON [{date, amount_minor}] when the price changed
  goal_id       TEXT,
  updated_at    TEXT NOT NULL
);
INSERT INTO money_recurring_new (id, household_id, template, every, day, next_date, active, mode, kind, updated_at)
  SELECT id, household_id, template, every,
         CASE WHEN every IN ('month','year') THEN CAST(substr(next_date, 9, 2) AS INTEGER) END,
         next_date, active, 'remind',
         CASE json_extract(template, '$.type') WHEN 'income' THEN 'income' WHEN 'transfer' THEN 'transfer' ELSE 'bill' END,
         updated_at
    FROM money_recurring;
DROP TABLE money_recurring;
ALTER TABLE money_recurring_new RENAME TO money_recurring;
CREATE INDEX money_recurring_household ON money_recurring (household_id, active, next_date);

-- Budget lines: one per period and target (a category, tag, account group, person, or the total).
CREATE TABLE money_budget (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  period_kind   TEXT NOT NULL DEFAULT 'month' CHECK (period_kind IN ('month','quarter','year')),
  start         TEXT NOT NULL,                 -- the period's first day
  target_type   TEXT NOT NULL CHECK (target_type IN ('category','tag','group','person','income','total')),
  target_id     TEXT NOT NULL DEFAULT '',
  planned_minor INTEGER NOT NULL,
  carry         TEXT NOT NULL DEFAULT 'none' CHECK (carry IN ('none','left','both')),
  alerts        TEXT,                          -- JSON [80, 100]
  updated_at    TEXT NOT NULL,
  UNIQUE (household_id, period_kind, start, target_type, target_id)
);

-- Savings goals.
CREATE TABLE money_goal (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  target_minor  INTEGER NOT NULL CHECK (target_minor > 0),
  by_date       TEXT,
  account_id    TEXT REFERENCES money_account(id) ON DELETE SET NULL,
  start_minor   INTEGER NOT NULL DEFAULT 0,    -- already put by when the goal was made
  state         TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','done')),
  icon          TEXT,
  updated_at    TEXT NOT NULL
);
ALTER TABLE money_txn ADD COLUMN goal_id TEXT;

-- Regular payments found and dismissed ("Ignore" or "Not recurring").
CREATE TABLE money_detect_skip (
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  key           TEXT NOT NULL,
  account_id    TEXT NOT NULL,
  decision      TEXT NOT NULL CHECK (decision IN ('ignore','not_recurring')),
  PRIMARY KEY (household_id, key, account_id)
);

-- Fixed costs don't break a no-spend day.
ALTER TABLE money_category ADD COLUMN fixed INTEGER NOT NULL DEFAULT 0;

ALTER TABLE money_settings ADD COLUMN budget_kind TEXT NOT NULL DEFAULT 'month';
ALTER TABLE money_settings ADD COLUMN zero_based INTEGER NOT NULL DEFAULT 0;
ALTER TABLE money_settings ADD COLUMN pot_account_id TEXT;
ALTER TABLE money_settings ADD COLUMN low_balance_minor INTEGER NOT NULL DEFAULT 0;
-- Days a month without everyday spending: an optional, gentle challenge.
ALTER TABLE money_settings ADD COLUMN no_spend_goal INTEGER;
