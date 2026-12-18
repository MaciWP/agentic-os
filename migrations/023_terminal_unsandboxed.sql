-- A Claude terminal on the local model runs inside the sandbox (terminals/sandbox.ts) unless the
-- user launched it without one, from the tree's menu. The pick lives on the row, so a restart, a
-- resume and a hibernation's wake start it the same way. Every row from before was sandboxed, or
-- is not on the local model, so 0 is right for all of them.
ALTER TABLE terminal_sessions ADD COLUMN unsandboxed INTEGER NOT NULL DEFAULT 0;
