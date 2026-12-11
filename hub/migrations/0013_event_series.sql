-- Repeating events (weekly classes and so on). Each repeat is stored as its own event row
-- linked to its series; skipping a week deletes that row. The series is topped up a year ahead.
CREATE TABLE event_series (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  rrule         TEXT NOT NULL,
  until         TEXT,              -- last date (YYYY-MM-DD), or NULL for no end
  generated_to  TEXT NOT NULL,     -- repeats exist up to this date
  template      TEXT NOT NULL      -- JSON: the latest event to copy forward
);
ALTER TABLE event ADD COLUMN series_id TEXT REFERENCES event_series(id) ON DELETE SET NULL;
CREATE INDEX event_series_start ON event (series_id, starts_at);