# ADR 0008 — Agent state, resume and usage

Status: accepted (2026-10-05). Extends ADR 0003 (terminals) and ADR 0007 (agent
monitor). The work item per ticket (ticket, env, terminals, PR, CI) is still to
come and will be added here.

## Context

The app guessed whether an agent was working by counting output bytes, lost its
agents for good when the PTY host restarted (the rows ended `lost` and nothing
read them), and did not know what any piece of work cost. The user wants three
things: the agent's real state, its terminal back after a host restart, and a
lasting record of tokens, cost and Poneglyph use (skills, commands, subagents,
tools, hooks) by session, ticket and env, to decide what to change in Poneglyph.

## Decision

- **State from the harness's own files.** Nothing is injected into a launch to read state.
  (Since 2026-11-17 a Claude launch carries one hook, only to bring what it asks to the page;
  [0002](0002-agent-runs.md). Its waits live in `agents/asks.ts`; the state below still comes
  from the files, and closes a wait whose dialog Claude left.)
  The server (`server/features/agents/state.ts`) reads, for each running agent
  terminal: Claude's `~/.claude/sessions/<pid>.json` (the pid is the terminal's,
  since argv[0] is the binary; a record that started over 10 s before the
  terminal belongs to an earlier process with that pid); Grok's
  `~/.grok/active_sessions.json` by pid; for agy (2026-12-08), the last
  `Streaming conversation <id>` line of its own log under
  `~/.gemini/antigravity-cli/log` (the log the process holds open on the most
  descriptors, as it may also hold another process's log once); for FreeHand (2026-12-08),
  which holds no session file open, the interactive `~/.freehand/sessions/<id>/session.json`
  of its folder started since the terminal did, one terminal per session, the newest terminal
  first, and a later `/new` followed only by a terminal alone in its folder (a server that
  restarts starts from each terminal's stored session id); and for Codex, the rollout under
  `~/.codex/sessions` that the terminal's process holds open (one `lsof` call for
  every running Codex). The session id is the end of the rollout's file name.
  Codex creates the file on the first message, appends to the old one on a
  resume and switches on `/resume` or `/new`, so the open file is always the
  current session (2026-10-07). It replaced a match by folder and start time,
  which gave several Codex terminals in one folder no session at all, missed
  resumed ones and took the Claude Codex plugin's rollouts. One `fs.watch` on
  Claude's sessions folder; Codex is read every 2 s while a Codex terminal
  runs. Only a change
  publishes the `terminals` topic. The PTY host and its protocol are unchanged:
  the server adds `agent: { sessionId, state }` to what the host returns.
- **Three states.** `working`: Claude `busy`, Codex `task_started`. `needs_you`:
  Claude `waiting` (a permission or a plan to approve) or `idle` (its turn
  ended), Codex `task_complete` or `turn_aborted`. `null`: unknown, so the UI
  falls back to the byte activity of ADR 0003. Codex records no approval
  request, so a Codex waiting on a permission reads as working. Grok, agy and
  FreeHand have no state source and stay `null`. FreeHand's quota is not read: it
  has no usage command, and sends to chatgpt.com/settings/usage. agy's plan quota comes from
  `agy usage --json` (about 2.4 s), refreshed in the background at most every
  10 minutes, a failed call after one; agy's per-conversation tokens are not
  read (they are only in protobuf blobs).
  Since 2026-10-27 a Codex `request_user_input` call with no output yet in the
  running turn reads as `needs_you` with `asks: "question"`, like Claude's
  AskUserQuestion, so alerts, the monitor and message delivery treat it the same.
  The reader shows its text under "waiting for your answer in the terminal"; it
  is answered in the terminal, as Codex's answer keys are not measured (none was
  found in the owner's rollouts up to 2026-12-13: Codex offers the call only in
  its Plan mode, and is launched in bypass).
- **What the reader's bar reads (2026-12-13).** Claude: the hud on its screen
  and the model and effort of its last answer. Codex: the rollout's last
  `turn_context` (model, effort, `approval_policy`, `sandbox_policy.type`) and
  last `token_count` (`last_token_usage.total_tokens` over
  `model_context_window`), read from the end up to 4 MB and kept while the
  file's size and time stay (`codexRunning`); bypass is shown only for `never`
  with `danger-full-access`, any other pair in Codex's words. The 5-hour and
  week windows are each plan's own (`plans.claude`, `plans.codex`).
- **agy's conversation (2026-12-13).** `~/.gemini/antigravity-cli/conversations/
  <session id>.db`, SQLite (rollback journal), table `steps`, one protobuf
  payload per step with no published schema. Read as an immutable snapshot
  (`file:…?immutable=1`): a read-only open of the file agy holds is refused,
  and a torn read fails and is not kept. Field numbers measured on 87 local
  conversations are listed in `agy-steps.ts`; a step it cannot decode is an
  `other` row, a file it cannot open gives no conversation (never an empty one).
  The reader has no state, title, tokens or controls for agy: plain box only.
- **Session id follows `/clear`.** The id read is written to
  `terminal_sessions.session_id` whenever it changes, so it is the one to
  resume, not the launch's.
- **What it works on (2026-10-07).** The tree's row says it: Claude's last
  `ai-title` and `last-prompt` records in its transcript
  (`~/.claude/projects/*/<session>.jsonl`), Codex's last `UserMessage` item in
  its rollout; Grok has none. Read backwards from the end, at most 4 MB, and
  again only when the file grew; clipped to 80 and 300 characters. Held in
  memory with the state and never stored; an ended agent keeps its last one.
  The same scan keeps what it last said (`lastMessage`: Claude's last
  assistant text, Codex's `task_complete` message; bold and code marks
  dropped, 300 characters) and, for Claude, the open question (`question`):
  an `AskUserQuestion` tool call with no tool result after it, shown only
  while the session file says it waits on input.
- **Resume after a host restart.** `terminal_sessions` keeps `name`, `model`,
  `effort` and a `resumes` count (migration 004). A host that shuts down leaves
  the rows of what it killed `running`; the next host marks them `lost` and
  `markLost` returns them. Each lost agent row with a session id and
  `resumes < 3` is relaunched with its own terminal id (Deck tiles and windows
  attach again), ticket, name, model and effort, with `--resume <id>` (Codex:
  `codex resume <id>`) and the same permission bypass flags as a new terminal.
  A lost Codex without an id comes back on `codex resume` without one: Codex's
  list of that folder's sessions. The row is claimed by one `UPDATE …
  WHERE state = 'lost'`, so two hosts cannot resume it twice. Nothing is typed:
  the agent waits for the user and spends no tokens. The cap guards against a
  crash loop, not a long life: `markLost` sets `resumes` back to 0 for a row
  that ran 10 min or more before it was lost. A row at the cap stays `lost`;
  one whose folder is gone, or that finds the running cap full, stays `lost`
  with the reason in `error`.
- **"Resume" (2026-10-07).** The attach of a lost row that could come back
  answers 404 `lost` instead of `not_found`, and the window offers "Resume".
  `POST /api/terminals/:id/resume` asks the host (protocol 10) to relaunch that
  row the same way, past the cap, which starts counting again.
- **Usage read from transcripts.** `server/features/usage/ingest.ts` reads, at
  server start and every 5 min (and before a report when the last read is over
  a minute old), every Claude transcript (`~/.claude/projects/*/*.jsonl` and
  their `subagents/`), Codex rollout and Grok event log. Reading is incremental:
  `agent_sources` keeps the bytes read per file; a read stops at the last
  complete line and a file that shrank is read again from the start. Rows and
  the offset are written in one transaction, keyed by the harness's own ids, so
  a repeat read never counts a call twice. Every session is counted (app, Orca,
  a terminal of the user's own), not only the app's.
- **What is kept.** Counters and names only, never text: per call (Claude
  `message.id`, Codex response id, Grok turn and model) the model and input,
  cache read, cache write (1 h apart) and output tokens, plus the skill Claude
  attributes it to and the subagent type; per event (`agent_events`) the skill
  loaded, the command typed, the subagent and the model asked for, the tool or
  MCP server called, and each hook run with its outcome (ok, block, error,
  timeout) and duration. Codex counts cached tokens inside its input; they are
  taken out so every harness means the same. Grok's tokens come from
  `grok usage <id>` (argv, 15 s), run only when its log grew; "No usage
  recorded" is no usage, not an error. Migration 005 holds the four tables.
  Each read ends by pruning calls and events older than `USAGE_KEEP_MS` (400
  days, `server/retention.ts`) and the offsets of transcripts that no longer
  exist; an existing file keeps its offset, so it is never read back in.
- **How a tool call ended (2026-12-06, no migration).** A Claude `tool` row's `detail` says
  how the call ended: empty (no error seen), `error`, `denied` (a hook or the crew guard),
  `interrupted` or `declined` (the user refused the permission). A Bash call that runs a test,
  type check, lint or e2e carries `check:<kind>` (test, types, lint, suite, e2e), or
  `check-fail:<kind>` / `check-<outcome>:<kind>` when its result is an error. Only the kind is
  stored, never the command or its output. The reader sees error results only, so the row is
  written again when its error arrives; rows read before this change keep an empty detail.
- **Spans of agent work (2026-12-05, migration 020).** `agent_spans` keeps, per
  harness id, turns (Claude `system/turn_duration`, Codex `task_complete`) with who
  started them (user, agent or harness, from the prompt's `origin`), waits on the
  user (an `AskUserQuestion` or `ExitPlanMode` call to its result; a permission from
  `agents/asks.ts`, keyed by the hook run, so a retry keeps the first open time) and
  compactions (`compact_boundary`, tokens before and after; idle when Claude's
  "compacted while idle" notice follows). Only names, times, outcomes and counters.
  A wait written again keeps its first start and its end (an upsert, never a
  replace). Files read before the table existed are reread for spans alone, the
  newest first, 128 MiB per ingest run, back 40 days; the cursor is
  `data/agent-spans-backfill.json`. Pruned with the calls.
- **Where the work happened.** A call's place is its folder and git branch
  (`agent_places`). The ticket is the configured Jira project's key in the
  branch, else in the folder, bounded (`ABC-10` is not `ABC-1033`), in any case.
  The location is the env under `envs.root`, else the worktree under
  `worktrees.root`, else the configured repo, else the git checkout the folder
  sits in, else the folder's name.
- **Cost is computed, never stored.** `pricing` in `data/config.json` maps a
  model prefix (the longest wins) to $/MTok for input, output, cache read,
  cache write and optionally the 1 h cache write. Changing a price re-prices
  all history. A model without a price shows "—" and is listed apart, never
  as zero. The page says "equivalente API": a subscription is not billed per
  token.
- **`/usage`.** `GET /api/usage?from&to` (local days, both included, zod
  checked) answers by ticket, location, session (the 100 that cost most), model,
  skill, subagent, command, tool, MCP server and hook. The page reads it every
  minute while visible (ADR 0007) and shows a failed transcript read as an
  alert, not as missing numbers.

## Consequences

- The state depends on files the harnesses do not document. Each read is
  zod-checked; a format change gives `null` and the byte activity, never an
  invented state.
- A resumed agent is a new process: what it was doing mid-turn is lost, the
  conversation is not.
- Claude deletes transcripts after 30 days; what was read before stays in the
  database. A transcript deleted before its first read is never counted.
- Hook blocks are read from the tool error text (`PreToolUse:Bash hook error:`);
  one that does not name its hook counts under the event name.
- The first read of about 500 MB of transcripts took 8 s; later reads only touch
  what grew.

## Verification

`server/features/agents/state.test.ts` covers Claude's status words, an earlier
process with the same pid, Grok by pid, Codex's last turn event, lsof's
output and a real lsof of an open file, the session id written once and
listeners told only on change, an ended agent with no state, Codex terminals in
one folder each taking the rollout their process holds, and a `/resume` moving
the session. `server/host/host.test.ts` covers agents killed by a host
shutdown coming back once with the next host, a crash loop stopping at the cap,
a long-lived session counting again, a Codex without id on its picker, and one
whose folder is gone staying lost with the reason;
`server/features/terminals/terminals.test.ts` the resume and picker argv with
permission bypass and no prompt, the `lost` attach and "Resume". A spike on
2026-10-07 confirmed that the Codex TUI (0.160.1) holds its rollout open from
the first message. Historical live verification before the 2026-10-06 permission change: a Claude launched from the Deck went working → needs you →
working; after a real host restart it came back with the same terminal id and
name, `resumes = 1`, in plan mode and in the same conversation.

`server/features/usage/usage.test.ts` covers the three readers (tokens and the
1 h cache, the attributed skill, synthetic messages skipped, tools, skills,
subagents, commands, hook outcomes and blocks, a long hook command read in
linear time, Codex records with the cache taken out and the older running
total), incremental reads (half-written line, rewrite, subagent files, Grok
without usage), the place rules, prices and the report and its route.
`web/features/usage/page.test.tsx` covers the page. Against the real data a
Claude session matched a hand count of its transcript deduplicated by
`message.id` (767 calls; input 1 564, cache read 96 990 221, cache write
3 218 492, output 539 405; 23 skill loads), and a Grok session matched
`grok usage` (3 550 841 / 3 304 320 / 59 100).
