-- Critical items: repeat a notification until someone taps "Got it".
ALTER TABLE chore ADD COLUMN critical INTEGER NOT NULL DEFAULT 0;
ALTER TABLE household ADD COLUMN alert_repeats INTEGER NOT NULL DEFAULT 10;
ALTER TABLE household ADD COLUMN alert_gap INTEGER NOT NULL DEFAULT 30; -- seconds

CREATE TABLE critical_alert (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  item_key      TEXT NOT NULL,  -- event:<id>:<starts_at> or chore:<id>:<due_on>
  person_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT,
  url           TEXT,
  ack_key       TEXT NOT NULL,
  sends         INTEGER NOT NULL DEFAULT 0,
  next_at       INTEGER NOT NULL, -- ms
  acked_at      TEXT,
  acked_by      TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX critical_alert_item ON critical_alert (item_key, person_id);
CREATE INDEX critical_alert_due ON critical_alert (acked_at, next_at);

-- What an event was read from: the pasted text and/or a small copy of the photo or PDF page.
CREATE TABLE event_source (
  event_id      TEXT PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  text          TEXT,
  image         TEXT,           -- data:image/jpeg;base64,…
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Kinds added after the kind column's fixed list (club, vacation). The API reads
-- COALESCE(kind_ext, kind); kind holds 'other' for these so the old list still holds.
ALTER TABLE event ADD COLUMN kind_ext TEXT;
