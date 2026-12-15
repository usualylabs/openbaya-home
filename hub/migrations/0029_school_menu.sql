-- School lunch menus: the weeks of dishes, which Monday runs which week, special days, which
-- days are packed lunches and for whom. Calendar entries are made from it (meta.menu_id).
CREATE TABLE school_menu (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  weeks         TEXT NOT NULL,
  schedule      TEXT NOT NULL,
  specials      TEXT NOT NULL DEFAULT '[]',
  for_ids       TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
