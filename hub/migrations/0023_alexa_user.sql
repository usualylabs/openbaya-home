-- The Alexa accounts that use the skill, so notifications go to them by name (Unicast),
-- and whether Alexa says the notifications permission is granted.
CREATE TABLE alexa_user (
  user_id      TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  can_notify   INTEGER NOT NULL DEFAULT 0,
  seen_at      TEXT NOT NULL
);
