# ADR 0013 — State ownership

Status: accepted (2026-10-08). Scope: every piece of state the app keeps, across the three
processes (server, PTY host, supervisor), the browser and the user's Keychain.

## Context

The architecture review (`data/evidence/architecture-history/15-architecture-review.md`)
found state with no clear owner: twelve web files reading and writing browser storage under
unprefixed names, module-level `let`s, and SQLite tables written from two processes. A piece
of state with two writers drifts; one with no stated owner gets a second writer by accident.

## Decision

1. **One owner per piece of state.** The owner is one module: the only code that writes it.
   Everything else reads through the owner's functions, or over HTTP when it lives in
   another process. The tables below name the owner; a new piece of state gets a row here
   in the same change.
2. **Server state is the truth; the browser holds caches and preferences.** Nothing kept
   only in the browser is data the user would miss: losing browser storage loses a
   preference or a pending retry, never a record.
3. **Browser storage goes through `web/storage.ts`**: each key declared once with a zod
   schema, an `aos.` name and a default; reads never throw. Module state in the browser
   lives in a `web/store.ts` store. `scripts/layers.test.ts` enforces both and lists the
   files not moved yet.
4. **Secrets live only in the Keychain**, through `server/secrets.ts` (CLAUDE.md rule 6).
   The PTY host never reaches it (`server/host/host.test.ts`).

## Server: SQLite (`data/agentic-os.db`)

Both the server (`server/index.ts` (`openDb`)) and the PTY host (`server/host/main.ts` (`openDb`)) open the
database. Only the server migrates; the host opens it in `"check"` mode and refuses a schema
with pending migrations (`server/db.ts` (`openDb`)). WAL with a 3 s busy timeout lets both write; the coordination
and workspace stores take each write as one `BEGIN IMMEDIATE` transaction.

| Table | Holds | Owner module | Process that writes |
|---|---|---|---|
| `schema_migrations` | Migrations applied | `server/db.ts` (`migrate`) | server |
| `connections` | Provider accounts (no tokens) | `server/features/jira/oauth.ts` | server |
| `terminal_sessions` | Every terminal launched and its last state | `server/features/terminals/pty.ts` | host |
| ↳ `session_id` column | The harness session a terminal resumes | `server/features/agents/state.ts` (`AgentTracker`) | server |
| `terminal_launch_requests` | Launch ledger: a retried request joins the first | `server/features/terminals/launch-requests.ts` | host |
| `memory_docs` | Index of Markdown docs, rebuilt from the files | `server/features/memory/store.ts` | server |
| `memory_fts` | Full-text index over `memory_docs` (FTS5, same rowid) | `server/features/memory/store.ts` | server |
| `agent_sources`, `agent_places`, `agent_usage`, `agent_events` | Transcript read offsets, places, model calls, harness events | `server/features/usage/ingest.ts` | server |
| `agent_spans` | Turns, waits on the user and compactions (ADR 0008), written through `upsertSpans`: by the ingest from transcripts, and by `AgentAsks` for permission waits | `server/features/usage/ingest.ts` (`upsertSpans`) | server |
| `coordination_records`, `coordination_reservations`, `coordination_revision`, `coordination_audit` | Messages, consultations, file reservations, their revision and audit | `server/features/coordination/store.ts` | server and host (see below) |
| `workspace_state`, `workspace_requests` | Deck membership, work blocks and the Canvas places (a Deck's frame `at`, its cards' `pos`) shared across devices, and its request ledger; each request row keeps the whole result but its hues (a replay answers with today's), so a drag sends one `place` on drop, never during it; and each agent's hue (`tones`, given once by the server and kept across Decks; every terminal with a row at the first start that keeps hues, `tonesSince`, is given its id's hash then, and a store built without that list keeps no hues). A rollback to code without hues drops both on its first write, and the next start stamps again | `server/features/workspace/store.ts` | server |
| `crews`, `room_posts` | Crews (lead, members, their slots and launch request ids) and what was said in each room; idempotent by request key. The copy each recipient gets is a coordination message (`MessageRecord.room`) written through `CoordinationStore.roomMessage` and dropped with its crew (`pruneRoom`); ADR 0017 | `server/features/crews/store.ts` (`CrewStore`) | server |
| `canvas_notes` | Notes on the Canvas: in a Deck's frame (its `x`, `y` from the frame) or on the background. Idempotent by the note's own id, which the page makes: a retried create with the same content is the same note, other content a conflict; no request ledger. A Deck closed takes its notes (`prune`, chained to the workspace's change callback in `server/deps.ts`, not to the event bus, whose first subscriber would start its watchers) | `server/features/workspace/notes.ts` (`NotesStore`) | server |
| `objectives`, `terminal_objectives`, `session_objectives` | Tickets and goals worked on, each terminal's choice, the objective each agent session ran under | `server/features/objectives/store.ts` | server |

`server/backup.ts` copies the database before a migration (`server/db.ts` (`migrate`)) and, from the
`scripts/data.ts` CLI only, backs it up or marks terminals `lost` in a restored copy. It never
writes the live tables otherwise.

## Server and host: files on disk

`DATA_DIR` is `$AGENTIC_OS_DATA`, else `data/` (`data/dev/` in development;
`server/config-host.ts` (`DATA_DIR`)).

| Path | Holds | Owner (writer) |
|---|---|---|
| `data/config.json` | Settings | The user, by hand; the server rewrites only `repos` (`server/features/projects/places.ts` (`editRepos`)) |
| `data/agentic-os.db` (+ `-wal`, `-shm`) | The database above | `server/db.ts` (both processes write; only the server migrates) |
| `data/backups/pre-migration-*.sqlite` | Copy before a migration; only the last few kept | `server/db.ts` (`migrate`, `PRE_MIGRATION_KEEP`) |
| `data/backups/<ts>-<uuid>/` | Full backup | `server/backup.ts`, run by `scripts/data.ts` |
| `data/server.lock` | Single-instance lock of the server | `server/process-lock.ts` (`acquireProcessLock`) from `server/index.ts` |
| `data/pty-host.lock` | Single-instance lock of the host | `server/process-lock.ts` (`acquireProcessLock`) from `server/host/main.ts` |
| `data/pty-host.json` | Host port, token, pid, protocol (0600) | `server/host/files.ts` (`writeHostFile`), host only; the server reads it |
| `data/pty-host.log` | Host output | Opened by the server when it spawns the host (`server/host/launch.ts` (`connectHost`)) |
| `data/server.log` | Server and supervisor output | `scripts/start-agentic-os.command` (shell redirect) |
| `data/supervisor.pid` | Supervisor pid | `scripts/supervise.ts` (`supervise`) |
| `data/check-green.json` | The last green `bun run check`: its tree key, time and file hashes (always the repo's `data/`, never `DATA_DIR`) | `scripts/check.ts` |
| `data/workboard-sessions.json` | Workboard sessions and answers; each terminal's `plan` (done/total) in the terminal list is derived from it, kept in memory and refreshed on every write | `server/features/workboard/store.ts` (`WorkboardStore.plan`), decorated onto the list in `server/deps.ts` |
| `data/inbox-gmail.json`, `data/inbox-outlook.json` | Last inbox read (Gmail with its history ids, Outlook with its stamp), answered at once after a restart (0600) | `server/json-file.ts` (`fileCopy`) from `server/features/google/client.ts` and `server/features/mac/outlook.ts` |
| `data/notes/`, `data/memory/`, `data/prompts/` | The app's Markdown docs (the truth for `memory_docs`) | `server/features/memory/store.ts`; the user and agents may also edit the files |
| `data/recovery/<uuid>/` | A copy of a file before a destructive action, kept 30 days | `server/recovery.ts` (`saveRecovery`) |
| `data/pastes/` | Pasted images | `server/features/images/store.ts` (`saveImage`) |
| `data/kickoff/<KEY>/<mode>.md` | Ticket context for a kickoff agent | `server/features/kickoff/run.ts` (`Kickoffs`) |
| `data/consultations/<id>/` | Consultation snapshot, patch and output | `server/features/coordination/snapshot.ts` (server) and `server/features/coordination/adapters.ts` (`executor`, host) |
| Voice model folder (`config.voice.model`, an absolute path) | Speech model files | The user, by hand; the server only reads it (`server/config.ts` (`voice`)) |
| `dist/` (+ `dist.next`, `dist.prev`, `dist.lock`) | Built web app | `scripts/refresh.ts` |
| `data/observe-snapshots/<day>.json` | The first pains report of each UTC day, so a later report compares against it | `server/features/observe/snapshots.ts`, from the server's observe worker and from `bin/aos pains` |
| `data/observe-inventory.json` | The day each route and control entered the inventory, written once per entry (0600) | `server/features/observe/usage-left.ts`, from the server's observe worker and from `bin/aos pains`; unique temporary names keep two writers apart |
| `data/observe/crew-gold.json` | The user's labels of room posts, for the precision of D11 and D12 | The user, by hand; observe only reads it (`server/features/observe/crews.ts`) |

## Keychain

`atlassian.client_id`, `atlassian.client_secret`, `atlassian.tokens`, `claude.oauth_token`,
`anthropic.api_key`. Owner: `server/secrets.ts` (`setSecret` called only from
`server/oauth.ts` (`saveBundle`, shared by every OAuth provider) and the `scripts/secrets-set.ts` CLI).

## Server memory

Caches and in-flight work; all of it is rebuilt from the tables, files or providers after a
restart.

| State | Owner |
|---|---|
| Event subscribers and pending topics | `server/features/events/bus.ts` |
| Jira ticket and board lists (60 s) | `server/features/jira/routes.ts` |
| OAuth `state` values, token refresh in flight | `server/features/jira/oauth.ts` |
| GitHub login and PR inbox cache | `server/features/github/prs.ts` |
| WebSocket attach tokens | `server/features/terminals/ws-guard.ts` |
| Kickoff runs | `server/features/kickoff/run.ts` |
| Env CLI jobs and their output | `server/features/envs/jobs.ts` |
| Per-terminal agent state | `server/features/agents/state.ts` |
| What Claude agents ask through their hook (a question, a plan, or the permission to run a tool), each held open until the page or the terminal answers it (a restart drops them; the hooks send them again, marked a retry) | `server/features/agents/asks.ts` (`AgentAsks`) |
| Sockets to the host | `server/features/terminals/host-client.ts` |
| Usage ingest progress (and the span backfill's cursor, `data/agent-spans-backfill.json`) | `server/features/usage/ingest.ts` |
| Doc walk and per-doc write locks | `server/features/memory/store.ts` |
| Per-file write queue of the code tiles | `server/features/code/write.ts` (`writeCode`) |
| Per-recipient message delivery chain | `server/features/coordination/messages.ts` |
| Repos being synced | `server/features/git/sync.ts` |
| Voice engine worker and queue | `server/features/voice/engine.ts` |
| Clipboard watcher | `server/features/images/clipboard-watch.ts` |
| `caffeinate` holders | `server/features/system/keep-awake.ts` |
| The summary being written for each terminal («Summarize», one at a time per terminal; a retry with the same note id waits for it). Its result is a `canvas_notes` row; its cost is not stored here: the consultation keeps its Claude transcript, which the usage ingest reads like any session. The 0.25 USD cap is soft (Claude checks it after each step) | `server/features/usage/summary.ts` (`AgentSummaries`) |
| Pending restart | `server/restart.ts` |

## PTY host memory

The host outlives server restarts; terminals live here, and the host's record of them is the
`terminal_sessions` table.

| State | Owner |
|---|---|
| Live terminals: process, screen, waiters | `server/features/terminals/pty.ts` (`TerminalManager`) |
| Screen buffer and write queue per terminal | `server/features/terminals/screen.ts` |
| Launches in flight | `server/features/terminals/launch-requests.ts` |
| Output activity per terminal | `server/features/terminals/activity.ts` |
| Running consultations | `server/features/coordination/runner.ts` |
| Host token, connected servers, control sockets | `server/host/main.ts`, `server/host/app.ts` |
| Config read and login environment cache | `server/host/host.ts`, `server/features/terminals/env.ts` |

## Browser storage

Every key goes through `web/storage.ts` (`storageKey` / `storageFamily`, zod schema, `aos.`
prefix); `scripts/layers.test.ts` lists the files not moved yet. Browser storage is a
per-browser cache of the user's choices: losing it loses a preference, never data.

| Key | Area | Holds | Owner (only writer) |
|---|---|---|---|
| `aos.tree.open` | local | Open sections and tree nodes | `web/ui.tsx` (`useOpen`) |
| `aos.git.diff` | local | Unified or split diff | `web/features/git/diff-view.tsx` |
| `aos.diff-notes:<location>` | local | Notes on a checkout's diff, sent or not; sent ones drop after 7 days, 200 at most | `web/features/git/notes.ts` |
| `aos.code.file:<location>` | local | The file a checkout's code tile showed last, and its line | `web/features/code/open.ts` |
| `aos.mesas` | local | This browser's Decks: layout, focus, tab order, members as last synced | `web/features/terminals/decks.ts` |
| `aos.mesas.before-sync` | local | One copy of `aos.mesas` taken before the first server sync | `web/features/terminals/workspace-sync.tsx` |
| `aos.canvas.groups` | local | The Canvas's numbered groups 1-9 (terminal ids) | `web/features/terminals/canvas-selection.ts` (`keepGroup`) |
| `aos.grid`, `aos.grid.layout` | local | Pre-Deck grid, read once into `aos.mesas`; never written | none (read by `decks.ts`, `grid-state.ts`) |
| `aos.mesa.active` | session | Active Deck of this tab | `web/features/terminals/decks.ts` |
| `aos.machine` | session | Machine this tab works on; a worker's tab keeps every other key under `aos.@<machine>.` | `web/machine.ts` |
| `aos.chunk-reload` | session | When this tab last reloaded itself after a rebuild removed a chunk | `web/main.tsx` |
| `aos.rail.source` | local | The tab under the Decks in the rail: projects, tickets or PRs | `web/features/projects/rail-sources.tsx` |
| `aos.mesa.view` | local | The Deck page's last view: terminals or canvas (a stored `mosaic`, retired 2026-12-07, reads as terminals) | `web/features/terminals/overview.tsx` |
| `aos.projects.picked` | local | Row of the projects tree marked for the bar over it to launch in | `web/features/projects/tree-node.tsx` |
| `aos.rail-width:<rail>` | local | Rail width (was `rail-width:<rail>`) | `web/features/terminals/deck-rail.tsx` |
| `aos.crew-size:<part>` | local | Crew room sizes dragged by the user: `members`, `pane`, `waiting` (px) | `web/features/crews/selection.ts` |
| `aos.launch:<key>` | session | Request id of a launch in flight, so a retry joins it | `web/features/terminals/queries.ts` (removed by it; listed by `launch-recovery.tsx`) |
| `aos.terminal.draft:<id>` | local | Text in the phone composer of a terminal, kept across reloads | `web/features/terminals/drafts.ts` |
| `aos.attach-meta:<terminal>` | local | Draft file labels, sizes and interrupted selection flag. Removed when detached or sent. | `web/features/terminals/attachments.tsx` |
| `aos.attach:<box>` | local | Image history ids and terminal file UUIDs waiting in a box until it sends: a terminal's reader box (`<terminal>`) or a crew room's (`room:<crew>`). Like the draft, a box left with images when its terminal or crew goes keeps its key (at most 5 ids) | `web/features/terminals/attachments.tsx` |
| `aos.message.draft:<id>`, `aos.message.request:<id>` | local | Unsent message to a terminal and its request id (was `…draft:<id>:request`) | `web/features/terminals/mobile.tsx` |
| `aos.terminals.waiting` | session | Terminals that wait for the user unseen, so a reload or "Restart everything" keeps them | `web/features/terminals/attention.tsx` |
| `aos.chime.volume` | local | Volume of the alert chimes, 0 to 1 | `web/chime.ts` |
| `aos.bring-mode` | local | "Bring here" mode (was `bring-mode`) | `web/features/terminals/bring.ts` |
| `aos.terminal-view:<terminal>` | local | The view one terminal was left on: reader or terminal; none means terminal (the global `aos.terminal-touch-view` is retired and ignored) | `web/features/terminals/mobile.tsx` |
| `aos.terminal-font-size` | local | Touch font size (was `terminal-font-size`) | `web/features/terminals/mobile.tsx` |
| `aos.terminal-renderer` | local | Renderer choice (Auto/GPU/CPU) (was `terminal-renderer`) | `web/features/terminals/renderer.ts` |
| `aos.inicio.mail.gmail`, `aos.inicio.mail.outlook` | local | Last inbox Home read, drawn at once on a reopen and read again behind it | `web/features/today/queries.ts` |
| `aos.sort-agent:<account>`, `aos.sort-auto:<account>` | local | The "Categorize" agent started for each account, and when the inbox was last handed to it on its own, so a reload or a second tab never starts another | `web/features/home/mail-sort.tsx` |

## TanStack Query cache

One `QueryClient` (`web/main.tsx`). It is a cache of server reads, never a source: every
entry is written by its query function from an API answer. It is refreshed in three ways:
the query's own refetch; `web/events.ts` (`useServerEvents`), which invalidates a whole topic (`[topic]`) when
the server's event stream says it changed; and a mutation's `onSuccess`, which writes the
answer it got back (`setQueryData`) or invalidates its keys. The key roots and their reading
modules: `terminals`, `workspace`, `images` (terminals); `coordination`; `memory`; `projects`,
`envjobs`, `envs`, `envpreview`; git (`GIT`); `code`; `tickets`, `ticket`, `kickoff`; `files`;
`agents`, `agents-activity`, `conversation`; `usage`, `usage-jira`; `system`; `prs`; `voice`;
`connections`; `access`.

## Module stores (browser memory)

A module keeps state in a `web/store.ts` store (`createStore`), never in a loose `let` nor in a
module-level `Map` or `Set`; `scripts/layers.test.ts` names the few caches and registries no
view reads (`MODULE_CACHES`).

| State | Owner (only writer) |
|---|---|
| Alerts (chime, system notification, "Next") | `web/features/alerts/alerts.ts` (`raise`, `dismiss`, `dismissTerminals`) |
| Crew room view: picked member, For you/All, last post seen (memory only) | `web/features/crews/selection.ts` (`pickMember`, `setFeedView`, `markSeen`) |
| Audio context, last chime and volume | `web/chime.ts` |
| Which system dialog is open (Subscriptions, Computer, the restart), the last one seen and what its door pointed at (this tab, lost on reload) | `web/features/system/open.ts` (`openSystem`, `closeSystem`, `toggleSystem`) |
| Spinner step, its timer and the times the page became visible | `web/motion.ts` (`spinRef`, `useRise`) |
| The Mermaid library's load and the count that names each drawing | `web/features/memory/rich-code.tsx` (`draw`) |
| Unsaved drafts by key and the reload guard; each editor creates its own and is its only writer | `web/drafts.ts` (`createDrafts`) |
| Unsaved note text while its editor is closed | `web/features/memory/editor.tsx` (`drafts.keep`) |
| Launch ids not yet confirmed, in memory beside `aos.launch:` | `web/features/terminals/queries.ts` (`createTerminal`, `forgetLaunch`) |
| A change to a phone composer draft, for the open composer | `web/features/terminals/drafts.ts` (`setDraft`) |
| A box's attached files changing, why some were left out, and how many are uploading | `web/features/terminals/attachments.tsx` (`attachIds`, `attachFiles`, `attachPicked`, `detach`, `clearAttached`) |
| Terminal uploads, progress and held insertions across remounts | `web/features/terminals/images.tsx` (`useImagePaste`) |
| Terminals whose prompt holds attachment paths: a Send whose words failed after them, or paths inserted while the tile reads | `web/features/terminals/bring.ts` (`sendWithImages`, `pathsTyped`) |
| Notes on each checkout's diff, mirrored to `aos.diff-notes:` | `web/features/git/notes.ts` (`addNote`, `removeNote`, `clearSent`, `sendNotes`) |
| Images in each terminal's Claude draft, as its socket last said | `web/features/terminals/draft-strip.tsx` (`publishDrafts`) |
| The hud's last figures per terminal, kept while an ask stops the screen reads | `web/features/terminals/hud-strip.tsx` (`keepHud`) |
| What the reader is doing to a terminal over several steps (a model change, a mode walk, a command), one at a time | `web/features/terminals/driving.ts` (`drive`) |
| File and line each code tile shows | `web/features/code/open.ts` (`openIn`) |
| Highlight worker and the texts waiting for its colours (a `const` record: nothing renders from it) | `web/features/code/highlight.ts` (`paint`) |
| Unsaved code editor text while its file is closed (drafts) | `web/features/code/editor.tsx` (`drafts.keep`) |
| Monaco's theme and the grammars it has registered (a `const` record: nothing renders from it) | `web/features/code/monaco.ts` (`prepare`) |
| Dictation in progress, audio graph | `web/features/voice/capture.ts` |
| Dictations on their way to text | `web/features/voice/use-dictation.ts` (`createPendingStore`) |
| Terminals waiting for the user | `web/features/terminals/attention.tsx` |
| Decks workspace snapshot | `web/features/terminals/decks.ts` |
| Renderer choice and WebGL addons | `web/features/terminals/renderer.ts` |
| Workspace sync state and the commands not yet confirmed | `web/features/terminals/workspace-sync.tsx` (`workspaceSync`) |
| The Canvas camera while the page lives, so "Back" finds it where it was | `web/features/terminals/canvas-camera.ts` (`camera`) |
| A card the Canvas camera should bring into sight: set only through `focusOn`, read and cleared only by the Canvas | `web/features/terminals/canvas-camera.ts` (`cameraTarget`) |
| The card the Canvas camera follows with the cards it launches: set and cleared only through `follow` (the open card's button, the user moving the camera) | `web/features/terminals/canvas-camera.ts` (`following`) |
| The row the Canvas bands wrap at: set when the Canvas first measures itself and by Arrange, never by a resize | `web/features/terminals/canvas-camera.ts` (`canvasRow`) |
| An answer half given to an agent's ask (step, picks, own words), by terminal and ask content, so a remount or a reopened ask keeps it; this tab only, lost on reload. Written only by `useKept` (and its unit test); dropped by `forget` once sent or answered first in the terminal (409), and by `pruneDrafts` (the Canvas, on each terminal list) when its terminal is gone, asks something else or went back to work | `web/features/terminals/ask-panel.tsx` (`askDrafts`) |
| The words half written with a "No" in a hook permission card, by terminal and what is asked, each with the permission it was written for: read back only for that permission or for the one the same hook run sent again after a server restart (`askId`), never for a later ask of the same command; this tab only, lost on reload. Dropped once its card is answered; one answered elsewhere stays until the tab reloads, read back by nobody | `web/features/terminals/permission-card.tsx` (`written`) |
| This tab's Canvas moves it can undo (up to 50, lost on reload): pushed only by `commit` once the move shows, popped only by `undoLast` | `web/features/terminals/canvas-drag.ts` (`canvasUndo`) |
| A note launched as an agent's first message, waiting for that agent to take a prompt (this tab, lost on reload; the note stays): set by `awaitFirst`, marked sending and failed only by `sendFirstMessages`, cleared by `forgetFirst` | `web/features/terminals/canvas-notes.ts` (`firstMessages`) |
| The terminals whose summary this tab is waiting for, so the card's button says so and asks once (component state of the Canvas, lost on reload; the server's own guard holds anyway) | `web/features/terminals/canvas.tsx` (`summarizingIds`) |
| Where each of those summaries will land, kept clear for it so two asked together never share a place (a ref beside `summarizingIds`, set and cleared by `summarizeAgent` only) | `web/features/terminals/canvas.tsx` (`summaryPlaces`) |
| The cards picked on the Canvas for the group bar (this tab, lost on reload): a lasso, S, a numbered group | `web/features/terminals/canvas-selection.ts` (`selection`) |
| The one card panel open on the Canvas and what opened it (a rest of the pointer or the focus; the latest wins, the pointer never while the focus is in the panel): component state, set only through `useCardPanel` | `web/features/terminals/canvas-panel.ts` (`useCardPanel`) |
| The Canvas's numbered groups 1-9, this browser's: written only by `keepGroup` (Alt+N), kept under `aos.canvas.groups` | `web/features/terminals/canvas-selection.ts` (`canvasGroups`) |

## Consequences

- A reviewer can answer "who writes this?" from one table, and `scripts/layers.test.ts`
  fails when a web file reaches browser storage, declares a key without `aos.`, or keeps
  module state in a loose `let`.
- Known exceptions, kept on purpose or pending:
  - The coordination tables and `data/consultations/` are written from both processes: the
    server records requests, the host runs consultations. One module owns the tables
    (`CoordinationStore`), each write is one `BEGIN IMMEDIATE` transaction that bumps
    `coordination_revision`.
  - `terminal_sessions` is split by column: the host owns the row and its state
    (`pty.ts`); the server writes only `session_id` (`server/features/agents/state.ts` (`AgentTracker`)).
    The server reads it for the agent hues and never writes it: `server/deps.ts` hands
    `WorkspaceStore` a callback that lists every row's id and whether it is open (running
    or lost, hibernated or not). The store calls it when it stamps `tonesSince`, to seed every row's hash
    (its write drops an id that `Id` refuses), and on each "tone" intent, so that pruning past
    500 hues never takes an open terminal's or that of a Deck's own tile (a crew
    member shown only through its room panel is kept only while open).
  - The old unprefixed browser keys (`bring-mode`, `terminal-*`, `rail-width:*`) and
    `aos.message.draft:<id>:request` are read once under their old name and moved to the
    new one (`legacy` in `web/storage.ts`), so no setting is lost.
  - `data/recovery/` keeps a copy 30 days (`RECOVERY_KEEP_MS`); the next save prunes older ones.
  - `agent_usage` and `agent_events` keep 400 days (`USAGE_KEEP_MS`); each usage read prunes them,
    and the `agent_places` neither cites any more.
  - `data/kickoff/` keeps a ticket's context 30 days (`KICKOFF_KEEP_MS`); each round prunes older
    files and the folders they empty.
  - `data/server.log` and `data/pty-host.log` rotate at 10 MB, keeping one `.1` copy
    (`rotate` in `server/log.ts`, run by `serverRoot` in `server/deps.ts`).
