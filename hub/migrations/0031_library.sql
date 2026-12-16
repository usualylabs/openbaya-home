-- Library (M10): cards of things to show on the TV or open on a phone: learning for the
-- children, adults' daily practice, and Plans (the originals of menus, diet plans and term
-- calendars). Files live in the database in pieces (no separate file store yet).

CREATE TABLE library_card (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  emoji         TEXT,
  audience      TEXT NOT NULL DEFAULT 'everyone',  -- children | adults | everyone | person
  person_id     TEXT REFERENCES person(id) ON DELETE SET NULL,
  system        TEXT,                               -- 'plans' for the Plans card
  position      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);
CREATE INDEX library_card_household ON library_card(household_id, position);

CREATE TABLE library_item (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  card_id       TEXT NOT NULL REFERENCES library_card(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  type          TEXT NOT NULL,                      -- image | pdf | video | html | youtube
  mime          TEXT,
  size          INTEGER NOT NULL DEFAULT 0,
  pages         INTEGER NOT NULL DEFAULT 0,         -- PDF pages kept as pictures for the TV
  youtube_id    TEXT,
  note          TEXT,
  days          TEXT,                               -- JSON weekdays for daily practice, or NULL
  for_ids       TEXT NOT NULL DEFAULT '[]',         -- who does the daily practice ([] = the card's people)
  view_key      TEXT NOT NULL,                      -- in the address that shows the file
  thumb         TEXT,                               -- small picture (data URL)
  state         TEXT,                               -- what an HTML page saved (its storage)
  position      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX library_item_card ON library_item(card_id, position);

-- A file in pieces of up to 1.5 MB. part 0 is the file itself; part 1.. are a PDF's pages.
CREATE TABLE library_chunk (
  item_id       TEXT NOT NULL REFERENCES library_item(id) ON DELETE CASCADE,
  part          INTEGER NOT NULL,
  seq           INTEGER NOT NULL,
  data          BLOB NOT NULL,
  PRIMARY KEY (item_id, part, seq)
);

-- Daily practice ticks.
CREATE TABLE library_done (
  item_id       TEXT NOT NULL REFERENCES library_item(id) ON DELETE CASCADE,
  person_id     TEXT NOT NULL,
  date          TEXT NOT NULL,
  PRIMARY KEY (item_id, person_id, date)
);

-- What the TV is showing from the Library, set from a phone.
CREATE TABLE library_cast (
  household_id  TEXT PRIMARY KEY REFERENCES household(id) ON DELETE CASCADE,
  item_id       TEXT REFERENCES library_item(id) ON DELETE CASCADE,
  page          INTEGER NOT NULL DEFAULT 1,
  playing       INTEGER NOT NULL DEFAULT 1,
  command       TEXT,                               -- a one-off: scroll-up, scroll-down, space
  seq           INTEGER NOT NULL DEFAULT 0,
  until         TEXT,
  updated_at    TEXT NOT NULL
);
