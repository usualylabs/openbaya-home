-- Whether a device rings for critical alerts (it still gets normal notifications either way).
ALTER TABLE device ADD COLUMN critical_alerts INTEGER NOT NULL DEFAULT 1;
