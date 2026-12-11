-- How many times a day the Echos may speak (Voice Monkey); 0 = never. Which notices were spoken.
ALTER TABLE household ADD COLUMN voice_daily_limit INTEGER NOT NULL DEFAULT 6;
ALTER TABLE voice_notice ADD COLUMN spoken INTEGER NOT NULL DEFAULT 0;
