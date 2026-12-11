-- More than one person an event is for: owner_id is the first, also_for (a JSON list) the rest.
ALTER TABLE event ADD COLUMN also_for TEXT;
