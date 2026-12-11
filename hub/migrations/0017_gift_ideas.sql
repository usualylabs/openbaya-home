-- Gift ideas (M10): things someone would like, for their next birthday or occasion.
CREATE TABLE gift_idea (
  id           TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  for_name     TEXT NOT NULL,          -- anyone: a family member or a friend
  idea         TEXT NOT NULL,
  notes        TEXT,
  done_on      TEXT,                   -- YYYY-MM-DD once bought or given
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX gift_idea_household ON gift_idea (household_id, for_name);
