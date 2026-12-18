-- The cost coverage on the usage pages (period.ts, coverageOf) sums each checked session's calls
-- in a loop. With only the primary key's `harness` to go on, each lookup scanned every Claude
-- row: 1.9 s of the 2.1 s a week's page took. With this index the page took 185 ms (measured on
-- a copy of the live database, 164,000 rows, 2026-12-12).
CREATE INDEX agent_usage_session ON agent_usage (harness, session_id);
