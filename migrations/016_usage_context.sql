-- What Poneglyph adds to the context, and how its turns keep its rules (C1 in Usage). New kinds:
-- 'context', the text a hook added to the prompt; 'skill_text', a skill's body as it loaded;
-- 'turn', one interactive turn, its detail the rules it kept (JSON {rule: 0|1}); 'nudge', one
-- kind of nudge turn-nudges gave. `size` holds the text's bytes. SQLite cannot widen a CHECK in
-- place: the table is built again with the rows it holds; no other table points at it.
CREATE TABLE agent_events_016 (
  harness TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('skill', 'command', 'subagent', 'tool', 'hook', 'context', 'skill_text', 'turn', 'nudge')
  ),
  session_id TEXT NOT NULL,
  place_id INTEGER NOT NULL REFERENCES agent_places (id),
  agent TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  -- skill: ''; subagent: the model asked for ('' inherits); hook: ok, block, error, timeout;
  -- turn: the rules it kept, as JSON.
  detail TEXT NOT NULL DEFAULT '',
  ms INTEGER,
  at TEXT NOT NULL,
  size INTEGER,
  PRIMARY KEY (harness, id, kind)
);
INSERT INTO agent_events_016 (harness, id, kind, session_id, place_id, agent, name, detail, ms, at)
  SELECT harness, id, kind, session_id, place_id, agent, name, detail, ms, at FROM agent_events;
DROP TABLE agent_events;
ALTER TABLE agent_events_016 RENAME TO agent_events;
CREATE INDEX agent_events_at ON agent_events (at);

-- Read Claude's transcripts again so past turns get their context and rules, and the run log
-- its nudges: both are Claude sources. Rows keep their ids, so the second read replaces them.
DELETE FROM agent_sources WHERE harness = 'claude';
