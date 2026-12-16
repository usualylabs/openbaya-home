-- Do not disturb for the Echos (M10): between these times nothing goes to Alexa (no
-- announcement, no yellow light) except critical alerts. Phones are unaffected. NULL = off.
-- The defaults keep the earlier fixed quiet time, 9 pm to 7 am.
ALTER TABLE household ADD COLUMN quiet_from TEXT DEFAULT '21:00';
ALTER TABLE household ADD COLUMN quiet_to TEXT DEFAULT '07:00';
