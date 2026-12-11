-- M5: shops, what was bought, and what's in the fridge and cupboards (issues #68, #71-#74).

-- Where the family shops, and the usual day for each.
CREATE TABLE shop (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  usual_day     TEXT CHECK (usual_day IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'))
);

-- Shopping items get a category (to group them in a shop) and, optionally, a shop.
ALTER TABLE chore ADD COLUMN category TEXT
  CHECK (category IN ('fruit', 'veg', 'dairy', 'meat', 'groceries', 'frozen', 'snacks', 'household'));
ALTER TABLE chore ADD COLUMN shop_id TEXT REFERENCES shop(id) ON DELETE SET NULL;

-- Ticking a shopping item records a purchase: "Last time: 3 Dec at M&S".
CREATE TABLE purchase (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  name_key      TEXT NOT NULL, -- lower-case name, to match items bought again
  shop_id       TEXT REFERENCES shop(id) ON DELETE SET NULL,
  chore_id      TEXT, -- the shopping item ticked, so un-ticking takes it back
  bought_on     TEXT NOT NULL -- YYYY-MM-DD, household time
);
CREATE INDEX purchase_household_key ON purchase (household_id, name_key, bought_on);

-- The fridge and cupboards: bought items come in; struck off when used; running low
-- puts them on the shopping list.
CREATE TABLE stock (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  name_key      TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'groceries'
    CHECK (category IN ('fruit', 'veg', 'dairy', 'meat', 'groceries', 'frozen', 'snacks', 'household')),
  status        TEXT NOT NULL DEFAULT 'in' CHECK (status IN ('in', 'low', 'out')),
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX stock_household_key ON stock (household_id, name_key);
