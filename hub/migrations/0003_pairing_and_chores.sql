-- M1: device pairing codes and chore completion history.

-- Short-lived 6-digit codes shown on a paired device to add a new one.
-- Only a hash is stored. Failed attempts count against every live code,
-- so guessing is capped (see hub/src/household.ts).
CREATE TABLE pair_code (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  code_hash     TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX device_token_hash ON device (token_hash);

-- Recurring chores roll due_on forward when completed; keep when it was last done.
ALTER TABLE chore ADD COLUMN last_done_at TEXT;
CREATE INDEX chore_household_due ON chore (household_id, due_on);
