-- 12- or 24-hour clock for the whole household (phones and TV); 12-hour (am/pm) by default.
ALTER TABLE household ADD COLUMN clock TEXT NOT NULL DEFAULT '12h' CHECK (clock IN ('12h', '24h'));

-- One primary device per household: it alone can remove other devices.
ALTER TABLE device ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
-- The first phone set up in each household (or its first device, if it has no phone).
UPDATE device SET is_primary = 1
 WHERE id IN (
   SELECT (SELECT d.id FROM device d
            WHERE d.household_id = h.id
            ORDER BY d.kind = 'phone' DESC, d.rowid
            LIMIT 1)
     FROM household h
 );