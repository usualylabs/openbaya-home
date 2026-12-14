-- Routines: several ready-by days (comma list, e.g. 'tue,fri'). NULL = use ready_by_day.
ALTER TABLE routine ADD COLUMN ready_by_days TEXT;
