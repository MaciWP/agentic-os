-- Spans of agent work (ADR 0008, plan 010): turns, waits on the user and compactions, read from
-- the transcripts by the usage ingest (server/features/usage/spans.ts) and, for permissions,
-- written by server/features/agents/asks.ts. Names, times, outcomes and token counters only,
-- never the text of a prompt, question or answer. Touches no existing table.
CREATE TABLE agent_spans (
  harness TEXT NOT NULL,
  -- The harness's own id: a wait's tool_use id (a permission: `ask:<hook run id>`), a turn's or
  -- compaction's line uuid, a Codex turn id.
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('turn', 'wait_question', 'wait_plan', 'wait_permit', 'compaction')
  ),
  session_id TEXT NOT NULL,
  -- Where it ran; NULL when the writer does not know (asks.ts).
  place_id INTEGER REFERENCES agent_places (id),
  -- The subagent's id; '' for the main conversation (subagents share the session id).
  agent_id TEXT NOT NULL DEFAULT '',
  -- The Agentic OS terminal; '' from transcripts.
  terminal_id TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  -- NULL while open.
  ended_at TEXT,
  -- turn: done, error. wait: open, answered, declined, denied, interrupted, error, terminal,
  -- gone, replaced. compaction: auto, manual, idle.
  outcome TEXT NOT NULL,
  -- Who started a turn: user, agent, system; '' when unknown.
  starter TEXT NOT NULL DEFAULT '' CHECK (starter IN ('', 'user', 'agent', 'system')),
  -- compaction: tokens before and after.
  n1 INTEGER,
  n2 INTEGER,
  PRIMARY KEY (harness, id, kind)
);

-- The measures read one kind over a time range; prune() reads by started_at.
CREATE INDEX agent_spans_kind_started ON agent_spans (kind, started_at);
CREATE INDEX agent_spans_started ON agent_spans (started_at);
