-- M13 Money: statement and app import, saved formats, export.

-- Each imported row's fingerprint, so an overlapping statement adds only what's new.
ALTER TABLE money_txn ADD COLUMN import_key TEXT;
CREATE INDEX money_txn_import_key ON money_txn (account_id, import_key);
CREATE INDEX money_txn_import ON money_txn (import_id);

-- Every import, undoable as a whole.
CREATE TABLE money_import (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  file_name     TEXT NOT NULL,
  source        TEXT NOT NULL,                 -- CSV, OFX, QIF, YNAB, Expense Planner, …
  state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','done','undone')),
  counts        TEXT,                          -- JSON: added, skipped and why, new names
  created       TEXT,                          -- JSON: ids of what the import made (accounts, categories, …)
  bills         TEXT,                          -- JSON: [{id, next_date}] repeats it marked as paid
  batch_id      TEXT,                          -- its history entry
  person_id     TEXT,
  created_at    TEXT NOT NULL,
  finished_at   TEXT
);
CREATE INDEX money_import_household ON money_import (household_id, created_at);

-- A bank's column mapping, offered again for a file with the same header.
CREATE TABLE money_import_format (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  account_id    TEXT REFERENCES money_account(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  header_sig    TEXT NOT NULL,
  mapping       TEXT NOT NULL,                 -- JSON
  updated_at    TEXT NOT NULL
);
CREATE INDEX money_import_format_household ON money_import_format (household_id, header_sig);
