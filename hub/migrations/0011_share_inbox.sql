-- iPhone can't share into a home screen app, so an Apple Shortcut in the Share menu
-- sends what was shared to the hub, and the app picks it up when it next opens.
-- The link's token only allows sending; items are deleted when picked up or after an hour.
CREATE TABLE share_link (
  person_id     TEXT PRIMARY KEY REFERENCES person(id) ON DELETE CASCADE,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL
);

CREATE TABLE share_item (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  person_id     TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  text          TEXT,
  name          TEXT,
  mime          TEXT,
  size          INTEGER NOT NULL DEFAULT 0
);

-- Files are split into chunks: one D1 value holds at most about 2 MB.
CREATE TABLE share_chunk (
  item_id  TEXT NOT NULL REFERENCES share_item(id) ON DELETE CASCADE,
  seq      INTEGER NOT NULL,
  data     BLOB NOT NULL,
  PRIMARY KEY (item_id, seq)
);