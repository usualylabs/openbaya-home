-- M2.5: chores become one kind of list item (car park, shopping, thinking leaf).
-- Existing rows stay on the 'chores' list and visible to the family.
ALTER TABLE chore ADD COLUMN list TEXT NOT NULL DEFAULT 'chores'
  CHECK (list IN ('chores', 'carpark', 'shopping', 'thinking'));
-- 'private' items are only visible to devices of the person who created them.
ALTER TABLE chore ADD COLUMN visibility TEXT NOT NULL DEFAULT 'family'
  CHECK (visibility IN ('family', 'private'));
ALTER TABLE chore ADD COLUMN created_by TEXT REFERENCES person(id) ON DELETE SET NULL;
-- Prep tasks: "buy a present" for a birthday party event.
ALTER TABLE chore ADD COLUMN event_id TEXT REFERENCES event(id) ON DELETE SET NULL;
CREATE INDEX chore_household_list ON chore (household_id, list, done_at);
