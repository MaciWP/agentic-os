-- Hibernation: an agent at rest has its process stopped to free its memory (about 300 MiB each)
-- and comes back in the same row, with `--resume`, when the user types in it or a message
-- arrives. `hibernated_at` marks such a row, whose state is `lost` (it keeps its id and its
-- session, like one the host lost). `rest_since` is written by the server, which is the one that
-- knows the agent's state: since when the agent has been waiting for the user with no dialog
-- open; null while it works. The PTY host reads it at its start, so the sessions that were at
-- rest come back hibernated and only the ones that were working are reopened.
ALTER TABLE terminal_sessions ADD COLUMN hibernated_at TEXT;
ALTER TABLE terminal_sessions ADD COLUMN rest_since TEXT;
-- The host that restarts to load this code would otherwise find every row without `rest_since`
-- and reopen them all at once, which is the hang this migration is for. So every session open
-- now counts as at rest: the first restart brings them back hibernated, and each wakes when used.
UPDATE terminal_sessions SET rest_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE state = 'running' AND session_id IS NOT NULL;
