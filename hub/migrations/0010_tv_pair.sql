-- M7: a TV pairs by showing a code; an adult's phone confirms it (issue #23).
-- Only hashes are stored. The TV's token is made when it next asks, so it is never stored.
CREATE TABLE tv_pair (
  id            TEXT PRIMARY KEY,
  code_hash     TEXT NOT NULL,
  secret_hash   TEXT NOT NULL,  -- the TV proves it started this request
  expires_at    TEXT NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  -- Set by the phone that confirms the code:
  household_id  TEXT REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT,
  room          TEXT
);
