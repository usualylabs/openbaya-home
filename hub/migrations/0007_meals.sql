-- M5: meal plans (issue #68). A plan is one import (a week from a diet sheet, say);
-- deleting it removes its meals and their ingredients. Shops, purchases and stock
-- arrive with the shopping slices.
CREATE TABLE meal_plan (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  title         TEXT,
  -- Whose plan it is (a diet for one person); NULL for the whole family.
  person_id     TEXT REFERENCES person(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE meal (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  plan_id       TEXT NOT NULL REFERENCES meal_plan(id) ON DELETE CASCADE,
  date          TEXT NOT NULL, -- YYYY-MM-DD, household time
  slot          TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner', 'snack')),
  dish          TEXT NOT NULL
);
CREATE INDEX meal_household_date ON meal (household_id, date);
CREATE INDEX meal_plan_id ON meal (plan_id);

-- What a dish needs, worked out from its name when it's saved or edited.
CREATE TABLE meal_ingredient (
  id            TEXT PRIMARY KEY,
  meal_id       TEXT NOT NULL REFERENCES meal(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL
    CHECK (category IN ('fruit', 'veg', 'dairy', 'meat', 'groceries', 'frozen', 'snacks'))
);
CREATE INDEX meal_ingredient_meal ON meal_ingredient (meal_id);
