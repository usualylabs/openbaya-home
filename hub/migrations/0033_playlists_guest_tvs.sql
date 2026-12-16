-- M10: YouTube playlists in the Library, and guest TVs (a TV lent a key until a set time).

-- A playlist item: JSON [{"id": "<11-char YouTube id>", "title": "..."}], played in this order.
ALTER TABLE library_item ADD COLUMN playlist TEXT;

-- What a TV shows from the Library, now per TV: target '' is every home TV, otherwise one
-- device (a home TV on its own, or a guest TV). track = which video of a playlist.
CREATE TABLE library_cast_new (
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  target        TEXT NOT NULL DEFAULT '',
  item_id       TEXT REFERENCES library_item(id) ON DELETE CASCADE,
  page          INTEGER NOT NULL DEFAULT 1,
  track         INTEGER NOT NULL DEFAULT 0,
  playing       INTEGER NOT NULL DEFAULT 1,
  command       TEXT,
  seq           INTEGER NOT NULL DEFAULT 0,
  until         TEXT,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (household_id, target)
);
INSERT INTO library_cast_new (household_id, target, item_id, page, track, playing, command, seq, until, updated_at)
  SELECT household_id, '', item_id, page, 0, playing, command, seq, until, updated_at FROM library_cast;
DROP TABLE library_cast;
ALTER TABLE library_cast_new RENAME TO library_cast;

-- A guest TV only shows what a phone sends to it, and its key stops working at expires_at.
ALTER TABLE device ADD COLUMN guest INTEGER NOT NULL DEFAULT 0;
ALTER TABLE device ADD COLUMN expires_at TEXT;
ALTER TABLE tv_pair ADD COLUMN guest_until TEXT;
