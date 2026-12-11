-- M3: event kinds drive icons, colours, lead times and reminders (issue #52).
ALTER TABLE event ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'
  CHECK (kind IN ('birthday', 'appointment', 'school', 'social', 'bin', 'observance', 'renewal', 'other'));
ALTER TABLE event ADD COLUMN notes TEXT;
-- How it arrived: typed in the app (NULL), or captured from a paste, photo, PDF, share or voice.
ALTER TABLE event ADD COLUMN captured_via TEXT
  CHECK (captured_via IN ('paste', 'photo', 'pdf', 'share', 'voice'));
-- Small JSON object for kind-specific details: {"amount": 412.5, "provider": "...", "bins": ["blue"]}.
-- Never card, policy or account numbers.
ALTER TABLE event ADD COLUMN meta TEXT;
