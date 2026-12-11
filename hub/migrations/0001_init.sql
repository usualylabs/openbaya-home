-- OpenBaya household model v0
-- Times are ISO 8601 UTC strings; all ids are text (ULID/UUID).

CREATE TABLE household (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  timezone    TEXT NOT NULL DEFAULT 'Europe/London',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE person (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  display_name  TEXT NOT NULL,
  colour        TEXT NOT NULL DEFAULT '#ff6a2b',
  role          TEXT NOT NULL DEFAULT 'adult' CHECK (role IN ('adult','child'))
);

-- phone, tv, speaker. kind+platform decide which adapter delivers to it.
CREATE TABLE device (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  person_id     TEXT REFERENCES person(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('phone','tv','speaker')),
  platform      TEXT NOT NULL CHECK (platform IN ('ios','android','webos','alexa','other')),
  name          TEXT NOT NULL,
  room          TEXT,
  token_hash    TEXT,           -- device auth token (hashed)
  last_seen_at  TEXT
);

CREATE TABLE push_subscription (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE calendar_source (
  id               TEXT PRIMARY KEY,
  household_id     TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  person_id        TEXT REFERENCES person(id) ON DELETE SET NULL,  -- default owner of its events
  kind             TEXT NOT NULL CHECK (kind IN ('google','caldav','ics')),
  name             TEXT NOT NULL,
  config_enc       TEXT NOT NULL,  -- encrypted JSON: URL, calendar id, tokens
  is_write_target  INTEGER NOT NULL DEFAULT 0,
  sync_cursor      TEXT,
  last_synced_at   TEXT,
  last_error       TEXT
);

CREATE TABLE event (
  id              TEXT PRIMARY KEY,
  household_id    TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  source_id       TEXT REFERENCES calendar_source(id) ON DELETE CASCADE,  -- NULL = native
  external_id     TEXT,
  owner_id        TEXT REFERENCES person(id) ON DELETE SET NULL,
  title           TEXT NOT NULL,
  location        TEXT,
  starts_at       TEXT NOT NULL,
  ends_at         TEXT,
  all_day         INTEGER NOT NULL DEFAULT 0,
  dedupe_key      TEXT,          -- normalised title+start, used to merge duplicates
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (source_id, external_id)
);
CREATE INDEX event_household_start ON event (household_id, starts_at);
CREATE INDEX event_dedupe ON event (household_id, dedupe_key);

CREATE TABLE chore (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  assignee_id   TEXT REFERENCES person(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  recurrence    TEXT,          -- RFC 5545 RRULE, NULL = one-off
  due_on        TEXT,          -- date of next occurrence
  done_at       TEXT
);

-- e.g. {"when":"event.before","minutes":30} -> {"to":"owner","via":["push"]}
CREATE TABLE rule (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  trigger_json  TEXT NOT NULL,
  action_json   TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1
);

-- stops the same reminder being sent twice
CREATE TABLE notification_log (
  id          TEXT PRIMARY KEY,
  rule_id     TEXT REFERENCES rule(id) ON DELETE CASCADE,
  target_key  TEXT NOT NULL,   -- e.g. event id + occurrence
  device_id   TEXT REFERENCES device(id) ON DELETE CASCADE,
  sent_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (rule_id, target_key, device_id)
);
