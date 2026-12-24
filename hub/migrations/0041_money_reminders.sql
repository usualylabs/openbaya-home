-- M16 Money: each adult's reminder choices, and which reminders went out (so each goes once).
CREATE TABLE money_reminder_pref (
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  person_id      TEXT NOT NULL,
  settings       TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (household_id, person_id)
);
CREATE TABLE money_reminder_sent (
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  person_id      TEXT NOT NULL,
  key            TEXT NOT NULL,
  sent_on        TEXT NOT NULL,
  PRIMARY KEY (household_id, person_id, key)
);
