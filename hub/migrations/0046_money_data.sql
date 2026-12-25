-- What an import needs to be undone and put back: an undone import's rows as they were (kinds
-- "redo:…", until something new is imported), and what a setup workbook changed ("change").
CREATE TABLE money_import_part (
  import_id     TEXT NOT NULL REFERENCES money_import(id) ON DELETE CASCADE,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  n             INTEGER NOT NULL,              -- the rows are kept in pieces
  data          TEXT NOT NULL,                 -- JSON array
  PRIMARY KEY (import_id, kind, n)
);
CREATE INDEX money_import_part_household ON money_import_part (household_id);
