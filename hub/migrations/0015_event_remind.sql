-- Per-event reminders, chosen when the event is made: a JSON list such as ["eve","morning"].
ALTER TABLE event ADD COLUMN remind TEXT;
