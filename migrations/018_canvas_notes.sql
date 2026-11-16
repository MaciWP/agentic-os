-- Notes on the Canvas: in a Deck's frame (deck set, x and y from the frame) or on the background
-- (deck NULL). The id comes from the page, so a retried create is the same note.
CREATE TABLE canvas_notes (
  id TEXT PRIMARY KEY,
  deck TEXT,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX canvas_notes_deck ON canvas_notes (deck);
