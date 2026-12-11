-- M6: routines planned backwards from a ready-by time (issues #76-#80).

-- Equipment the plans depend on: turning the dryer off lengthens drying.
CREATE TABLE resource (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  key           TEXT NOT NULL, -- what routine steps name, e.g. 'dryer'
  name          TEXT NOT NULL,
  available     INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX resource_household_key ON resource (household_id, key);

-- "Uniforms clean by Sunday 18:00": steps with durations, how often, by when, whose job.
CREATE TABLE routine (
  id              TEXT PRIMARY KEY,
  household_id    TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  times_per_week  INTEGER NOT NULL CHECK (times_per_week BETWEEN 1 AND 7),
  -- NULL: any time in the week (Monday to Sunday night).
  ready_by_day    TEXT CHECK (ready_by_day IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')),
  ready_by_time   TEXT NOT NULL DEFAULT '18:00',
  owner_id        TEXT REFERENCES person(id) ON DELETE SET NULL,
  steps_json      TEXT NOT NULL, -- [{name, minutes, resource?, minutes_with?}]
  template        TEXT,
  created_at      TEXT NOT NULL
);

-- Planned runs are ordinary chores; plan_key is the ready-by date they count towards.
ALTER TABLE chore ADD COLUMN routine_id TEXT;
ALTER TABLE chore ADD COLUMN plan_key TEXT;
CREATE INDEX chore_routine ON chore (routine_id, plan_key);
