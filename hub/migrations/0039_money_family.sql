-- M16 Money: owed and owing. Money lent to or borrowed from people outside the household,
-- shares of split bills, and work claims. The money itself sits in holding accounts
-- (wallets marked in meta), so it never counts as spending; this table says who and how much.
CREATE TABLE money_iou (
  id             TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('lent','borrowed','claim')),
  who            TEXT NOT NULL,
  currency       TEXT NOT NULL,
  amount_minor   INTEGER NOT NULL CHECK (amount_minor > 0),
  settled_minor  INTEGER NOT NULL DEFAULT 0,
  date           TEXT NOT NULL,
  note           TEXT,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','settled','written_off')),
  claimed_on     TEXT,
  settled_on     TEXT,
  holding_id     TEXT REFERENCES money_account(id) ON DELETE CASCADE,
  txn_id         TEXT REFERENCES money_txn(id) ON DELETE SET NULL,
  payments       TEXT,
  owner_id       TEXT REFERENCES person(id) ON DELETE SET NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX money_iou_household ON money_iou (household_id, status);
