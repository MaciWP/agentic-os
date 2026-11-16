-- The managed agent that launched a terminal (`aos create` from inside a session), so the Canvas
-- can draw orchestrator → worker, and a resumed worker keeps its variables. The PTY host writes
-- it with the row (LaunchSpec.parent); the server backfills a timed-out launch
-- (terminals/models.ts). Null: launched by the user, or before this column.
ALTER TABLE terminal_sessions ADD COLUMN parent_id TEXT;
