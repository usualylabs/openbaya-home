-- Recovering the primary phone with the setup key: wrong keys lock it for a while.
ALTER TABLE household ADD COLUMN recover_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE household ADD COLUMN recover_locked_until TEXT;
