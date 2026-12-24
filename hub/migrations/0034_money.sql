-- M11: Money foundations. Adults only; amounts are whole minor units (pence, cents).
-- See "Money" in docs/USER-GUIDE.md.

-- Who may become an adult's device. A pairing code made on an adult's phone may pair a device
-- for an adult; one made on a child's phone may not. The first phone (setup) may.
ALTER TABLE pair_code ADD COLUMN by_adult INTEGER NOT NULL DEFAULT 0;
ALTER TABLE device ADD COLUMN adult_ok INTEGER NOT NULL DEFAULT 0;
UPDATE device SET adult_ok = 1
 WHERE kind = 'phone' AND person_id IN (SELECT id FROM person WHERE role = 'adult');

-- One row per household: Money's settings.
CREATE TABLE money_settings (
  household_id     TEXT PRIMARY KEY REFERENCES household(id) ON DELETE CASCADE,
  base_currency    TEXT NOT NULL DEFAULT 'GBP',
  currencies       TEXT NOT NULL DEFAULT '[]',  -- JSON: other ISO 4217 codes in use
  pay_day          INTEGER,                     -- budget periods start on this day; NULL = the 1st
  lock_minutes     INTEGER NOT NULL DEFAULT 5,  -- ask to unlock again after this many idle minutes
  tv_spent         INTEGER NOT NULL DEFAULT 0,  -- show "spent this month" on home TVs
  alexa_money      INTEGER NOT NULL DEFAULT 0,  -- answer money questions on Alexa
  alexa_balances   INTEGER NOT NULL DEFAULT 0,  -- ... including balances
  receipt_cap_mb   INTEGER NOT NULL DEFAULT 150,
  setup_done       INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- The Money lock: passkeys (device unlock) and an optional PIN per adult.
CREATE TABLE money_passkey (
  id             TEXT PRIMARY KEY,               -- the credential id, base64url
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  device_id      TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  person_id      TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  public_key     TEXT NOT NULL,                  -- JWK JSON
  alg            INTEGER NOT NULL,               -- -7 ES256, -257 RS256
  sign_count     INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX money_passkey_device ON money_passkey (device_id);

CREATE TABLE money_pin (
  person_id      TEXT PRIMARY KEY REFERENCES person(id) ON DELETE CASCADE,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  salt           TEXT NOT NULL,
  hash           TEXT NOT NULL,                  -- PBKDF2-SHA256
  failures       INTEGER NOT NULL DEFAULT 0,
  locked_until   TEXT
);

-- A one-time challenge for a passkey, kept a few minutes.
CREATE TABLE money_challenge (
  id             TEXT PRIMARY KEY,
  device_id      TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  challenge      TEXT NOT NULL,
  purpose        TEXT NOT NULL CHECK (purpose IN ('register','unlock')),
  expires_at     TEXT NOT NULL
);

-- An unlocked session: the hub answers money requests only with one, until it goes idle.
CREATE TABLE money_session (
  token_hash     TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  device_id      TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  person_id      TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  last_used_at   TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX money_session_device ON money_session (device_id);

-- Accounts. Balance = opening_minor + moved_minor; moved_minor is kept up to date by every
-- write in the same batch, so the free tier is not spent re-adding every transaction.
CREATE TABLE money_account (
  id             TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  type           TEXT NOT NULL CHECK (type IN ('current','savings','cash','wallet','credit_card','loan','mortgage')),
  currency       TEXT NOT NULL,
  opening_minor  INTEGER NOT NULL DEFAULT 0,     -- signed: negative = overdrawn or owed
  opening_date   TEXT NOT NULL,                  -- YYYY-MM-DD
  owner_id       TEXT REFERENCES person(id) ON DELETE SET NULL,  -- set = private to that adult
  round_ups      INTEGER NOT NULL DEFAULT 0,
  in_totals      INTEGER NOT NULL DEFAULT 1,
  archived       INTEGER NOT NULL DEFAULT 0,
  sort           INTEGER NOT NULL DEFAULT 0,
  meta           TEXT,                           -- JSON: card and loan terms (M14)
  moved_minor    INTEGER NOT NULL DEFAULT 0,     -- the sum of its transactions, kept by every write;
                                                 -- balance = opening_minor + moved_minor (rebuildable)
  updated_at     TEXT NOT NULL
);
CREATE INDEX money_account_household ON money_account (household_id, sort);

CREATE TABLE money_group (
  id             TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  sort           INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
);

CREATE TABLE money_group_member (
  group_id       TEXT NOT NULL REFERENCES money_group(id) ON DELETE CASCADE,
  account_id     TEXT NOT NULL REFERENCES money_account(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, account_id)
);

-- Separate income and expense trees, two levels deep.
CREATE TABLE money_category (
  id             TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('expense','income')),
  parent_id      TEXT REFERENCES money_category(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  icon           TEXT,
  colour         TEXT,
  hidden         INTEGER NOT NULL DEFAULT 0,
  sort           INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
);
CREATE INDEX money_category_household ON money_category (household_id, kind, parent_id, sort);

CREATE TABLE money_tag (
  id             TEXT PRIMARY KEY,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  colour         TEXT,
  starter        INTEGER NOT NULL DEFAULT 0,
  hidden         INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
);

CREATE TABLE money_payee (
  id                  TEXT PRIMARY KEY,
  household_id        TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  kind                TEXT NOT NULL DEFAULT 'both' CHECK (kind IN ('payee','payer','both')),
  aliases             TEXT NOT NULL DEFAULT '[]',   -- JSON array of other names
  default_category_id TEXT REFERENCES money_category(id) ON DELETE SET NULL,
  default_account_id  TEXT REFERENCES money_account(id) ON DELETE SET NULL,
  hidden              INTEGER NOT NULL DEFAULT 0,
  updated_at          TEXT NOT NULL
);

-- Transactions. amount_minor is positive, except a balance adjustment, which is signed.
-- A transfer leaves account_id and arrives in transfer_account_id (received_minor if the
-- currencies differ). With splits, category_id is NULL and the splits add up to amount_minor.
CREATE TABLE money_txn (
  id                  TEXT PRIMARY KEY,
  household_id        TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  type                TEXT NOT NULL CHECK (type IN ('expense','income','transfer','adjustment')),
  account_id          TEXT NOT NULL REFERENCES money_account(id) ON DELETE CASCADE,
  transfer_account_id TEXT REFERENCES money_account(id) ON DELETE CASCADE,
  amount_minor        INTEGER NOT NULL,
  received_minor      INTEGER,
  original_minor      INTEGER,                      -- a foreign spend: the amount in its own currency
  original_currency   TEXT,
  date                TEXT NOT NULL,                -- YYYY-MM-DD
  payee_id            TEXT REFERENCES money_payee(id) ON DELETE SET NULL,
  category_id         TEXT REFERENCES money_category(id) ON DELETE SET NULL,
  person_id           TEXT REFERENCES person(id) ON DELETE SET NULL,
  note                TEXT,
  status              TEXT NOT NULL DEFAULT 'cleared' CHECK (status IN ('pending','cleared','reconciled')),
  source              TEXT NOT NULL DEFAULT 'manual',  -- manual, voice, receipt, import, recurring
  import_id           TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX money_txn_account_date ON money_txn (account_id, date);
CREATE INDEX money_txn_transfer ON money_txn (transfer_account_id, date);
CREATE INDEX money_txn_household_date ON money_txn (household_id, date);
CREATE INDEX money_txn_category ON money_txn (household_id, category_id, date);
CREATE INDEX money_txn_payee ON money_txn (household_id, payee_id, date);

CREATE TABLE money_split (
  id             TEXT PRIMARY KEY,
  txn_id         TEXT NOT NULL REFERENCES money_txn(id) ON DELETE CASCADE,
  category_id    TEXT REFERENCES money_category(id) ON DELETE SET NULL,
  amount_minor   INTEGER NOT NULL,
  note           TEXT,
  sort           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX money_split_txn ON money_split (txn_id);
CREATE INDEX money_split_category ON money_split (category_id);

CREATE TABLE money_txn_tag (
  txn_id         TEXT NOT NULL REFERENCES money_txn(id) ON DELETE CASCADE,
  tag_id         TEXT NOT NULL REFERENCES money_tag(id) ON DELETE CASCADE,
  PRIMARY KEY (txn_id, tag_id)
);
CREATE INDEX money_txn_tag_tag ON money_txn_tag (tag_id);

-- Every money change: who, from which device, when, and the record before and after, so any
-- change (or a whole batch, such as an import or a bulk edit) can be undone.
CREATE TABLE money_history (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  batch_id       TEXT NOT NULL,                  -- one user action
  entity         TEXT NOT NULL,                  -- account, group, category, tag, payee, txn, settings
  entity_id      TEXT NOT NULL,
  action         TEXT NOT NULL,                  -- added, changed, deleted, undone
  summary        TEXT,
  before_json    TEXT,
  after_json     TEXT,
  device_id      TEXT,
  device_name    TEXT,
  person_id      TEXT,
  person_name    TEXT,
  undone_by      TEXT,                           -- the batch that undid this one
  at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX money_history_household ON money_history (household_id, id);
CREATE INDEX money_history_entity ON money_history (entity, entity_id);
CREATE INDEX money_history_batch ON money_history (batch_id);
