-- Who added or changed each event and to-do, from which device, and when.
-- Rows go with their item: deleting an event or to-do deletes its history.
CREATE TABLE item_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  event_id      TEXT REFERENCES event(id) ON DELETE CASCADE,
  chore_id      TEXT REFERENCES chore(id) ON DELETE CASCADE,
  action        TEXT NOT NULL,   -- added, changed, source, done, reopened
  detail        TEXT,            -- what changed, or how it was captured
  device_id     TEXT,            -- kept as text: the device may be removed later
  device_name   TEXT,
  device_kind   TEXT,
  platform      TEXT,
  person_name   TEXT,
  at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX item_history_event ON item_history (event_id);
CREATE INDEX item_history_chore ON item_history (chore_id);
