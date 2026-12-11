-- Voice (M10): every notification, kept for "Alexa, what did I miss?", and when that was last asked.
CREATE TABLE voice_notice (
  id           TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  dedupe_key   TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX voice_notice_household ON voice_notice (household_id, created_at);
ALTER TABLE household ADD COLUMN voice_seen_at TEXT;
