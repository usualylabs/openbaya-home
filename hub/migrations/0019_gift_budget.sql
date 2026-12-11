-- Gift budget (M10): a rough price on each idea, and how much we'd like to spend per person.
ALTER TABLE gift_idea ADD COLUMN price REAL;
CREATE TABLE gift_budget (
  household_id TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name_key     TEXT NOT NULL,   -- lower-case name, matches gift_idea.for_name
  name         TEXT NOT NULL,
  amount       REAL NOT NULL,
  PRIMARY KEY (household_id, name_key)
);
