-- "Every month" on the 29th, 30th or 31st falls on the last day of a shorter month.
-- A to-do only keeps its next date, so it remembers the day it goes back to (29 to 31, else NULL).
ALTER TABLE chore ADD COLUMN month_day INTEGER;
UPDATE chore SET month_day = CAST(substr(due_on, 9, 2) AS INTEGER)
 WHERE recurrence LIKE 'FREQ=MONTHLY%' AND CAST(substr(due_on, 9, 2) AS INTEGER) > 28;

-- 0: made before this, so the cron adds the shorter months it missed, once.
ALTER TABLE event_series ADD COLUMN short_months INTEGER NOT NULL DEFAULT 1;
UPDATE event_series SET short_months = 0
 WHERE rrule = 'FREQ=MONTHLY' AND CAST(substr(json_extract(template, '$.anchor'), 9, 2) AS INTEGER) > 28;
