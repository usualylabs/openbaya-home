-- Events marked as a payment: reminded several times a day until marked paid.
-- Our own events carry the mark in meta ({"payment": true, "pay_times": 4}), so a series copies it.
ALTER TABLE household ADD COLUMN pay_times INTEGER NOT NULL DEFAULT 3;    -- reminders a day
ALTER TABLE household ADD COLUMN pay_from TEXT NOT NULL DEFAULT '09:00';
ALTER TABLE household ADD COLUMN pay_to TEXT NOT NULL DEFAULT '20:00';
ALTER TABLE household ADD COLUMN pay_before INTEGER NOT NULL DEFAULT 0;   -- days before it's due
ALTER TABLE household ADD COLUMN pay_snooze INTEGER NOT NULL DEFAULT 60;  -- minutes

-- The cron looks every minute, so it reads the payments only, never the whole calendar.
CREATE INDEX event_payment ON event (household_id, starts_at)
  WHERE json_extract(meta, '$.payment') = 1;

-- Linked calendars are read again every 15 minutes with new ids, so their events are marked by name.
CREATE TABLE payment_mark (
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  title_key     TEXT NOT NULL,             -- the name as in event.dedupe_key
  starts_at     TEXT NOT NULL DEFAULT '',  -- one date, as in dedupe_key; '' = from from_date on
  from_date     TEXT NOT NULL,
  times         INTEGER,                   -- reminders a day, or NULL for the family's
  PRIMARY KEY (household_id, title_key, starts_at)
);

-- What's been paid, and linked events being reminded about (their calendar only goes back a week).
-- item: id:<event id>, or key:<dedupe_key> for a linked calendar's event.
CREATE TABLE payment_state (
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  item          TEXT NOT NULL,
  title         TEXT NOT NULL,
  starts_at     TEXT NOT NULL,
  all_day       INTEGER NOT NULL DEFAULT 0,
  for_ids       TEXT NOT NULL DEFAULT '[]',
  times         INTEGER,
  paid_at       TEXT,
  paid_by       TEXT,
  PRIMARY KEY (household_id, item)
);

-- Each person's own reminders for a payment: when the last went, and a snooze or a stop.
CREATE TABLE payment_alert (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  item          TEXT NOT NULL,
  starts_at     TEXT NOT NULL,   -- a new date starts afresh
  person_id     TEXT NOT NULL,
  act_key       TEXT NOT NULL,
  last_at       INTEGER NOT NULL DEFAULT 0,  -- ms
  snooze_until  INTEGER,                     -- ms
  stopped_at    TEXT,
  UNIQUE (household_id, item, starts_at, person_id)
);
