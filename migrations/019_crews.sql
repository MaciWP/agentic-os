-- Crews: a lead and its members in one Deck with a shared room (docs/adr/0017-crews.md).
-- The id is the launch request's id, so a retried launch is the same crew. Bodies are JSON
-- checked with zod in shared/crews.ts; only server/features/crews/store.ts writes here.
CREATE TABLE crews (
  id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  body TEXT NOT NULL
);
-- What was said in a crew's room. The copy each recipient gets is a coordination message
-- that names its post (MessageRecord.room).
CREATE TABLE room_posts (
  id TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  request_key TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX room_posts_crew ON room_posts (crew_id, created_at);
