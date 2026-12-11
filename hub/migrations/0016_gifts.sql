-- Gifts the family has received, so the giver gets something back in time.
CREATE TABLE gift (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  to_person_id  TEXT REFERENCES person(id) ON DELETE SET NULL,  -- NULL = the whole family
  from_name     TEXT NOT NULL,
  what          TEXT NOT NULL,
  occasion      TEXT,
  received_on   TEXT NOT NULL,          -- YYYY-MM-DD
  given_back    TEXT,                   -- what we gave in return, once we have
  given_back_on TEXT,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX gift_household ON gift (household_id, received_on);