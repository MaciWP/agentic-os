# ADR 0017 — Crews: a lead, its members and a shared room

Status: implemented and unit tested (2026-11-17); the live run with real agents is pending the
server restart that applies migration 019. Amends ADR 0010 (coordination): adds the room, the
lead's proposals and a cooperative cap.

## Decision

A crew is one lead and up to 19 members, agent terminals (Claude, Codex or Grok) in one
Deck of their own, with a shared room as that Deck's first tile (`room:<crewId>`). The user
launches it from "+ Crew" in the Deck list or "New crew…" in ⌘K: a name, a purpose, one
checkout, and 1 to 20 agents, the first one the lead. With the lead alone, the lead proposes the
members it needs and the user approves each.

- **Ids.** The crew's id is the launch request's id (a UUID from the dialog). The Deck has the
  same id, so a retried launch lands on the same crew, Deck and room.
- **Launch order.** The Deck first, in the block "Crews" (without a block when all 20 are
  taken): a crew never runs without its room in sight, and a workspace no browser has synced
  (no Decks) refuses the launch. The route answers once the crew is stored; the agents start
  after it, because up to 20 terminal creates in an env (up to 45 s each) can outlast the request's
  idle timeout. The lead first, then each member with `parent = lead` (ADR 0002 worker marks;
  `setParent` again as a fallback). Each launched terminal is renamed to its role and added to
  the Deck; the room's roster shows the progress. A launch the server left half done (a restart
  mid-launch) carries on when the server starts again.
- **Partial failures.** Each slot keeps its own launch request id, stored before the launch.
  A failed lead stops the members. "Retry" asks the host (`launchStatus`): finished is adopted,
  refused or never seen starts again with a new id, pending, uncertain or a host that cannot be
  asked stays for the user to check; a slot still pending (say, after a server restart) starts
  under its own id, which the host never runs twice. A slot that may have started has "Start
  again" (`POST /api/crews/:id/slots/:role/restart`), which the user presses after checking the
  terminals; it starts a second terminal under a new id.
- **The room.** A post (`room_posts`) never reaches its author. An agent's post reaches the roles
  it names (`@role`, `@all`) and the lead. The user's post reaches the roles it names, or every
  agent when it names nobody, so a question to one member wakes that member alone; the box says
  whom a draft reaches before it is sent (`recipientsOf` in `shared/crews.ts`, used by both). A
  call without `x-aos-agent-id` counts as the user (ADR 0010), so it now wakes every agent when it
  names nobody. The room shows each post as a card with a chip per role (colour from its name),
  the roles it reached and its Markdown. Each copy is a coordination message with `room` set
  (`MessageRecord.room`), so delivery, the per-recipient marks and the hold behind an open dialog
  are the messenger's (ADR 0010). The copies are kept out of the Agents list and out of the
  7-day message prune; they leave with their crew.
- **Proposals.** Only the lead proposes (`aos crew propose --member` or `--task`), through a
  `desktop` route. Only the user decides, on the card in the room: the routes refuse
  `x-aos-agent-id`, which stops an agent's own `aos` call from approving, nothing more
  (attribution, not authentication, ADR 0010). An approved member starts under the lead on the
  agent the user picks (the lead's model and effort name a Claude model, so they apply only to
  Claude); an approved task is posted from the lead to its member, never to the lead itself.
  An approval that did not start (a full Deck, the lead not running) can be approved again once
  its cause is gone. The lead hears of each approval or rejection; "Ignore" closes the card
  silently. Proposing a member again for a role whose card still waits replaces it: the old card
  is marked `replacedBy` and ignored, so the lead never posts annexes to a card. "Approve all"
  (two presses, the second names who starts on what) approves the waiting member cards in order,
  with the agent picked on each, takes only as many as the crew has room for (the rest stay on
  their cards, said in the bar), and stops at the first that does not start.
- **Questions.** A choice only the user makes is a card too: `aos crew propose --ask <q>
  --option <a> --option <b>` (2 to 6 options). The user picks an option, writes another answer,
  or ignores it; the lead gets "The user answered «q»: a." or is told to decide itself or leave
  the work where it is. A question cannot be rejected, and its answer is stored on the card.
- **What waits on the user.** `waiting` counts the open cards (not decided and not replaced, or
  approved but not started and approvable again) and the agent posts naming `@user` after the
  user's last post in room order (a decision posts one) and newer than a silent Ignore
  (`waitingItems`). The room lists exactly those in a panel
  above the chat, «Waiting for you (N)», with Approve all in its header; each card leaves one
  line in the chat that leads to its row. `GET /api/crews`
  lists live crews with it; the web raises one alert per crew (favicon, title, Next opens the
  room), marks the crew's Deck loud and shows the lead as "waits for you".
- **Caps.** (Superseded by Crew size, 2026-12-02.) Five agents and the room fill a Deck (`MAX_MEMBERS = 6`). A Deck the user filled by
  hand refuses the next member, shown on the card. The cap and "never `aos create`" are in the
  prompts and checked by the routes the lead uses; an agent could still start terminals with
  `aos create`, so they are cooperative. A member (any terminal with a parent) runs with
  `PONEGLYPH_SUBAGENT_CAP=3`: Poneglyph's Agent hook refuses its fourth subagent in one turn (a
  turn opens on a prompt or a room wake; the critic and the router do not count) and tells it to
  ask the lead in the room. The lead is not capped.
- **Cost.** Each slot keeps every Claude session its terminal ran (`sessions`, appended on each
  new session id, so `/clear` keeps the old one). The room reads
  `GET /api/usage/sessions?ids=…&from=…` every 5 minutes and shows tokens and cost per member
  and in total (tokens alone when no model in it has a price), subagents included and listed by
  type under a «Subagents» disclosure. Sessions from before this field are not counted.
- **One checkout.** Every member works in the same checkout and reserves the files it edits
  (cooperative reservations, ADR 0010). A worktree per member waits until two members collide
  on a file despite reservations. Other terminals running in that checkout do not reserve: the
  New crew dialog names up to three and counts the rest, and the lead's prompt names up to eight
  and tells it to check `git status` before it edits.
- **Prompts** are built on the server (`server/features/crews/prompts.ts`), like the transcript
  review's: purpose, roster, the room commands, reservations, and for the lead: split the work,
  verify each member's work before calling it done, propose when someone is missing, which model
  fits (Opus medium by default, low for mechanical work, high only with a reason, Haiku only for
  read-only search), and while cards wait, post nothing about them and stop. Its closing summary
  names @user, so it waits on the user until Stop crew; no other post does unless it asks
  something. The room rules: no acknowledgements, a report of ten lines at most with
  `path:line` instead of pasted text, one line pointing to a post instead of posting it again,
  and `aos room post` prints whom a post reached (or "reached nobody", and each `@role` that is
  no member; nothing when the server is older than the CLI). Every field at its maximum stays under the 16 KiB launch prompt.
- **Lifecycle.** Stop crew marks the crew stopped, then stops every running terminal and removes a
  hibernated or lost one as it is, so no message or Resume brings it back; a launch still
  running starts no one else, and a terminal it adopts afterwards is stopped. The room stays to
  read. A crew stopped or ended more than 7 days ago is pruned with its posts and their copies on
  the next launch.

## Amendment (2026-11-18): the room as a common channel, members without tiles

Crews launched from this date carry `contract: 2`; older ones keep the rules above where this
section differs (each place that reads `contract` says so). It replaces, for contract 2, the
bullets on the room, what waits and the Deck cap.

- **Whom a post names.** Only the mentions on a post's first line address it
  (`addressedOf`); a name further down is a reference. Everyone in the room gets every post;
  being named decides who answers.
- **Who wakes** (`routeOf` in `shared/crews.ts`, the one reader, used by the server and the
  composer's «Reaches» line). The user's post with no mention wakes every agent; with mentions,
  only those named. An agent's post wakes only the roles it names (`@all`: everyone); the others
  get it without a turn (`fyi`, stored on the post) and read it at the head of their next wake
  («Also in the room since your last turn», the newest 8, each first line cut at 160
  characters, in room order). An agent's post that names no other role, `@all` or `@user` is
  refused with 400 `no_addressee`, listing the roles it can name.
- **The lead's pile** (D10). Posts between members reach the lead as `fyi`; once it has
  `LEAD_FYI_MAX` (4) unread or the oldest is older than 15 minutes, the next post wakes it too.
  No timer: the check runs on each new post.
- **Only the named answer the user.** After the user names roles, an agent outside them that
  names `@user` or replies to that post gets 403 `not_addressed` (the lead is told to use
  `crew propose --ask`), until one of the named has answered. Posts between agents are not
  checked. Internal posts (a task the user approved, a decision's notice) go through `postAs`
  and skip both rules.
- **A lost lead keeps its mail.** The messenger holds copies for a `lost` terminal (`LOST`)
  instead of failing them, and sends them when it runs again; answers and tasks go to a lead
  that is `running` or `lost` (`reachableLead`). `exited` and `failed` still fail the copy.
- **No member tiles.** A crew's Deck holds only its room. `adopt` no longer adds terminals to
  it, and the Deck-full refusal is gone (`crew_full` stays). `GET /api/crews` lists each crew's
  `terminals`, and `deckTerminals` counts them in the Deck's phase, waits and order. An alert
  from a member opens `room:<crew>` with that member picked; a member's finished turn raises no
  alert. Opening a member's terminal id from a link or the Canvas lands on the crew's Deck.
- **The room tile.** Three columns when it is at least 56rem wide: the members as Deck rail
  cards (phase, last line, model, time, plan bar, the wait tint), the chat, and the picked
  member's pane (its transcript through `ConversationReader`, «Open terminal», «Interrupt»,
  «Message @role»; Grok has only «Open terminal»). Narrower, the members fold into a list and
  the pane covers the chat. The chat has two views: «For you» (the user's posts, the lead's,
  posts naming `@user`, cards and notices) and «All», where posts between agents fold to one
  line. A line marks the first post since the user last looked. Picked member, view and last
  post seen live in memory (`web/features/crews/selection.ts`).
- **What waits** (contract 2). An agent post whose first line names `@user` waits until the
  user answers it: a reply to it (`replyTo`, from «Reply») or a post whose first line names its
  author. A decision's notice answers no question. Older crews keep the rule above, reading only
  the first mention other than the author. The alert says «N decisions · M mentions».
- **Decisions.** `aos crew propose --ask … --recommend <n>` marks the lead's pick: it is shown
  first, marked «Recommended», and its digit is 1. The user can edit a member's mission or a
  task's text before approving (`mission`, `text` in the decision, stored on it); the server
  rebuilds the member's prompt from the edit. A member or task card is closed with «Dismiss»
  (silent); a question with «Ignore» (the lead decides). A retry that starts a member clears its
  card's error, and at start an approved member with no slot gets one, so it can be approved
  again.

## Amendment (2026-11-25): direct messages and the room box

- **Direct message (D11).** The member's pane mounts the reader's composer
  (`ReaderComposer`) on that member's own terminal: voice, images, and for Claude its "/"
  commands, mode and Interrupt. What is typed there goes to that terminal through
  `/api/terminals/:id/send` and leaves no post in the room. The prompt tells each member that
  a message typed in its terminal is the user speaking to it alone, answered there. Crews
  started before this rule do not have it. The draft is the terminal's own
  (`aos.terminal.draft:<id>`), shared with the reader's window. A room copy that arrives within
  the enter delay of a direct message joins it in one turn, as in the reader today.
- **Room box.** It dictates (button and ⌃⌘) into its draft, takes pasted or dropped images as
  `/api/images/<id>` Markdown (the agent's copy and `aos room read` turn them into file paths),
  walks the user's earlier posts with ↑/↓ on an empty box, and runs "/" commands that are never
  posted: `/interrupt`, `/compact`, `/context`, `/dm`, `/open`, `/approve-all`, `/stop`. The
  last two only focus and arm their button; the user's next press decides.

## Amendment (2026-11-30): launching from any terminal

- **From a terminal's actions.** "New crew here…" opens the New crew dialog with that
  terminal's place already chosen.
- **From any agent's terminal.** `aos crew launch --name --purpose [--slot role=harness[:model[:effort]]]…
  [--mission role=text]… [--location id]` sends the dialog's body. Without `--slot`, the lead is
  `claude:opus:medium`. Without `--location`, it runs where the calling agent's terminal does. A
  shell outside an agent must name the place.
- **Who may launch.** `POST /api/crews` takes the user and any agent that is in no crew. A crew's
  own agent, or any terminal it started (its `parent` chain), is refused (403): it proposes members in its room, for the user to approve, so no
  crew grows past the user's decisions through a second crew.
- **Opening the Deck.** The server makes the crew's Deck. The page opens it only once this
  browser's Decks have it (`whenDeck`); before then the grid fell back to the open Deck. Ten seconds
  without it is an error in the dialog, and the crew keeps running. A terminal on a page of its own
  (`/terminal/<id>`) does not sync the Decks, so it does not offer "New crew here".

## Amendment (2026-12-02): clearing, member control, no prompts, two pools

- **Done.** A post to the user stops waiting once the user marks it done: "Done" on its row, or
  "Clear messages" for every one (two presses). `POST /api/crews/:id/done {posts}` stores `done`
  on each agent post; the room says nothing. Under contract 2 only a post whose first addressee
  is @user waits; a copy to @user after another role waits on that role.
- **The user controls members.** `POST /api/crews/:id/slots/:role/{stop|relaunch|remove}`, from
  the members list (a member that does not run: Start again, Remove) and the member's pane (a
  running one: Stop, Restart, Remove; each asks first). Start again restarts a running terminal,
  resumes a lost one, and otherwise starts a new terminal on the slot's mission, its prompt told
  to read the room first. Remove stops and deletes the terminal and frees the role. The lead is
  never removed (409 `lead_stays`). The lead hears of each change in a system post.
- **The lead proposes changes.** `aos crew propose --remove <role> --why …` and
  `--replace <role> [--mission-file f] --why …` post a card; the user's approval removes the
  member or starts it again in a new terminal (the new mission, if any). Neither names the lead.
- **No prompts in a crew.** Members already run with `--dangerously-skip-permissions`; the ask
  hook now refuses AskUserQuestion to a crew's terminal with how to ask in the room
  (`aos crew propose --ask`). A member that still waits on the user (a permission that the bypass
  does not cover) reads "blocked" in orange, on its card and in a strip above the room with
  "Answer", which opens its pane.
- **Two pools of running terminals.** The user's own (20, `MAX_RUNNING`) and the crews' members
  (30, `MAX_CREW_RUNNING`), counted by the server per launch (`features/terminals/capacity.ts`,
  one launch of a pool at a time). The PTY host holds the total (50, `MAX_TOTAL`). Resume and
  restart skip the pools. The status bar shows `N/20 terminals` and `M/30 in crews`.
- **Crew size.** A crew holds 20 agents (`MAX_AGENTS`), no longer the Deck's panel cap minus
  one: members have had no tile since round 4. The lead sizes the crew through its cards; the
  crews' pool still bounds the running terminals of all crews together.
- **Long posts.** A post holds 60 KB (`MAX_POST_BYTES`, as long as a paste to a terminal).
  Each agent's copy is a message (12 KB, `MAX_MESSAGE_BYTES`): a longer post reaches it cut,
  ending with the `aos room read` line that shows it whole. Typing to one agent (`/dm`, its
  pane, the reader) takes 60 KB too (`/send` checks `BRING.check` after `notePaths`).

## Amendment (2026-12-14): the queue

Measured on 7 crews (11-27 → 12-07): members sat idle while the lead was busy, and every item
went through the lead. Claude Code agent teams, beads and CooperBench (arXiv 2601.13295: a first
plan message halves conflicts; success falls from 68.6 % with 2 agents to 30.0 % with 4) pointed
to self-claimed work, checkable commitments and small crews. A pilot, judged on 3 crews against
the 2026-12-07 baseline in `aos pains`.

- **The queue** (`shared/crew-queue.ts`). The lead's lines `Q<n> @<role> <task> [after Q<m>, …]`
  define items; a later line with the same number changes one. Markers move them: the item's
  role posts `**Taking Q<n>.**` (with `Files:` and `Check:` lines) and `**Q<n> done.**`; the
  lead posts `**Q<n> accepted.**`, `**Q<n> reopened.**`, `**Q<n> dropped.**`. A marker counts
  when it opens a line (after a bullet or `@role` mentions) or follows another marker; one quoted
  inside a sentence, a card or an app line moves nothing. A claim counts only once the item is
  ready. A changed line replaces the item's
  `after` list, so restating one without it frees it; items after a dropped one never start
  until the lead queues them again.
- **Done or accepted.** A member's done closes an item nobody waits on; the items after one start
  only on the lead's accept. The lead checks in batches, dependencies first.
- **Wake on ready.** A post that makes an item ready wakes its role (`queueWakes`), unless that
  role holds a claimed item or wrote the post; its copy names the item instead of "do not
  answer it".
- **Stale claims.** Each minute (`Crews.nudgeStale`), a claimed item whose member's terminal has
  been idle for 20 minutes (`STALE_CLAIM_MS`) gets one reminder to the member, then, 20 minutes
  later, one system line to the lead. Each is a system post keyed `stale-claim:<claim post>:<step>`,
  so none goes out twice and `room_posts` counts them. Skipped: a terminal that is not running or
  hibernated, or whose activity cannot tell (agy), and a role that waits on the user (its own
  @user post, a card naming it, or any open question card).
- **Unread before posting.** `room post` returns `unread`: posts naming the author whose copy has
  not reached its terminal yet (pending or delivering); the CLI warns and the post goes out. Only
  a Claude member's bridge holds a copy until its next turn starts; a copy to Codex or agy is
  queued or pasted at once and reads as delivered, so they are never warned.
- **Size.** The lead starts with two or three members. `MAX_AGENTS` stays 20.

## Amendment (2026-12-16): the budget

A crew may carry a budget, set at launch: dollars at API prices, minutes since the launch, or
both (`CrewBudget` in `shared/crews.ts`). It is a challenge for the agents to work within, not a
cap: nothing stops the crew, the user decides. Without one a crew runs as before, so the queue
pilot's crews stay comparable with its baseline.

- **Set.** The New crew dialog's optional "Budget" fields, or `aos crew launch --budget <dollars>
  --minutes <n>`. Stored in the crew's record (`budget`, absent on older crews); no migration.
- **Measured.** Dollars are what the room already shows: the slots' `sessions`, priced by
  `sessionsUsage` from the rows the usage ingest stores every 5 minutes, so a step can come a few
  minutes late. A crew whose models have no price counts its minutes only and says its dollars
  are unknown. Minutes run from `createdAt` to now, or to `stoppedAt`.
- **Said.** The lead's and each member's launch prompt state the caps and that the budget never
  justifies skipping a check or a review (the lead's worst case stays under 16 KiB). Each room
  copy starts with the crew's use and its reader's own spend (`RoomPrefix.budget`). The room's
  header shows each part in percent of its cap, amber from 80 % and red from 100 %.
- **Steps.** Each minute, beside the stale claims, `Crews.checkBudgets` reads every running
  crew's spend. At 80 % of a part the lead gets one system line to wrap up within it; at 100 %
  one line to post @user a summary and ask with a card whether to go on. Each is keyed
  `budget:<crew>:<part>:<step>`, so none goes out twice; only the highest step reached is said.
- **Rejected.** A share of the plan's weekly quota (shared with every other session, so not the
  crew's own); a budget per member split by the lead (one more decision per member); stopping the
  crew at 100 % (a member cut mid-edit in the shared checkout).

## Ownership

`crews` and `room_posts` belong to `CrewStore` (`server/features/crews/store.ts`); the copies to
`CoordinationStore` (`roomMessage`, `pruneRoom`). The crew store publishes `coordination`, so the
room (query key `["coordination","crew",id]`) and its marks refresh together.

## Out of scope

A saved crew template, a cost cap that stops a crew (the budget only warns), a worktree per member, and scheduled jobs
for the lead. Each waits for its own trigger (the same crew relaunched twice, real costs from the
room's numbers, a file collision, a scheduler).
