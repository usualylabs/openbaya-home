-- M0 push spike only; drop in M2.
CREATE TABLE spike_push (
  id        TEXT PRIMARY KEY,
  endpoint  TEXT NOT NULL,
  send_at   TEXT NOT NULL,
  sent_at   TEXT,
  status    INTEGER
);
