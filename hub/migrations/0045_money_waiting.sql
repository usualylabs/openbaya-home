-- Receipts waiting for the bank statement. A photo is read and kept here, outside the entries, so
-- it is in no total until the statement (or "Paid in cash") says which account it came from.
CREATE TABLE money_waiting (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  person_id     TEXT,                          -- who added it
  owner_id      TEXT,                          -- set: only this adult sees it
  refund        INTEGER NOT NULL DEFAULT 0,
  date          TEXT NOT NULL,                 -- YYYY-MM-DD
  amount_minor  INTEGER,                       -- null: the total couldn't be read
  shop          TEXT,
  payee_id      TEXT REFERENCES money_payee(id) ON DELETE SET NULL,
  category_id   TEXT REFERENCES money_category(id) ON DELETE SET NULL,
  items         TEXT,                          -- JSON, as an entry's
  note          TEXT,
  return_by     TEXT,
  state         TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','joined','removed')),
  txn_id        TEXT,                          -- the entry it joined
  import_id     TEXT,                          -- the statement that joined it
  batch_id      TEXT,                          -- or the action that did, for its Undo
  files         TEXT,                          -- JSON: its photos' ids once they're the entry's
  past          TEXT,                          -- JSON: every entry it has ever joined, for Redo
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX money_waiting_household ON money_waiting (household_id, state, date);
CREATE INDEX money_waiting_batch ON money_waiting (batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX money_waiting_import ON money_waiting (import_id) WHERE import_id IS NOT NULL;

CREATE TABLE money_waiting_file (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  waiting_id    TEXT NOT NULL REFERENCES money_waiting(id) ON DELETE CASCADE,
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  data          BLOB NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX money_waiting_file_waiting ON money_waiting_file (waiting_id);
CREATE INDEX money_waiting_file_household ON money_waiting_file (household_id);

-- What a weekly statement filled in on entries that were there already, so Undo can empty it again.
ALTER TABLE money_import ADD COLUMN merged TEXT;
