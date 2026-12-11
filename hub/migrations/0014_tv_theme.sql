-- The TV's theme, chosen from a phone (the TV remote can't use a drop-down).
ALTER TABLE household ADD COLUMN tv_theme TEXT NOT NULL DEFAULT 'forest';
