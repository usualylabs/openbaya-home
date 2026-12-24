-- M15 Money: saved reports. A report is its settings (what to show, filters, grouping, chart),
-- kept as JSON; the figures are always worked out fresh from the entries.
CREATE TABLE money_report (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  spec          TEXT NOT NULL,
  pinned        INTEGER NOT NULL DEFAULT 0,
  sort          INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT,
  updated_at    TEXT NOT NULL
);
CREATE INDEX money_report_household ON money_report (household_id, sort);
