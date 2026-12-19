# ADR 0002 — Agent runs and their permissions

Status: accepted (2026-09-30); amended 2026-10-08, 2026-10-16, 2026-11-17, 2026-11-19 and 2026-12-14. The first amendment replaces the Agent SDK
decision, which is kept below as history.

## Amendment (2026-10-08): CLI harnesses, one permission table

Agents run as their own CLIs (`claude`, `codex`, `grok`, `agy`, `freehand`): in terminals ([0003](0003-terminals.md))
and in consultations ([0010](0010-harness-coordination.md)). No feature ever ran on the Agent
SDK, so the SDK, its policy hook and `scripts/sdk-auth-proof.ts` are removed.

- `PERMISSIONS` in `shared/harness-capabilities.ts` is the one place permission flags are
  decided, by harness and mode. Terminals (`terminals/harness.ts`), ticket kickoff
  (`KICKOFF_PERMISSION`) and consultations (`coordination/adapters.ts`) only read it.
- `bypass`: a terminal. The local user opted into the CLI's bypass mode; it is not read-only,
  and its `cwd` is not a security boundary. Native managed policy and hooks still apply.
- `plan`: a new Claude session in plan mode, bypass one approval away. Codex, Grok, agy and
  FreeHand: none.
- `consult`: a read-only consultation. Claude: `--restricted`, `dontAsk`, tools
  `Read,Glob,Grep`, no MCP, no setting sources, no slash commands. Codex: `--sandbox read-only`,
  no user config or rules, ephemeral, no multi-agent, no web search. Grok: not offered. agy
  (2026-12-08): not offered, as it loads `~/.gemini/config/mcp_config.json` and `hooks.json` and
  no flag keeps them out. Its terminal also gets a per-session
  `--settings '{"altScreenMode":"never","trustedWorkspaces":[cwd]}'`: agy 1.5.26 stops at a
  folder-trust question even in bypass mode, and this trusts only the start folder, unsaved.
  FreeHand (`freehand-ai` 0.1.3, 2026-12-08): no flag at all, as it never asks before it runs a
  command and has no sandbox, so no consultation either. Its folder-trust question has no
  per-session switch: it is asked once per repository and saved in `~/.freehand/config.json`.
  `--provider anthropic` goes with a Claude model (model `claude` alone takes FreeHand's default
  Claude model), billed per token through an Anthropic API key; without it, the ChatGPT plan.
- A consultation also runs in a snapshot copy, with only the OS basics and its own harness's
  variables from the login environment (`consultationEnv`), behind the host lease
  (`worker.ts`), with 8 MiB of output at most. A CLI whose `--help` lacks a required flag is
  unavailable, never run with fewer.
- Never widen a `consult` entry or the consultation environment. A change to `bypass` or
  `plan` amends this ADR.

Verification (`server/features/coordination/adapters.test.ts`): every harness and mode takes
its flags from the table; a consultation gets no token but its harness's; losing the host
lease stops the process group.

## Amendment (2026-11-17): the ask hook, Claude terminals only

Every Claude terminal launch (new, resumed, Code Mode) carries one `--settings` built by
`claudeSettings` (`terminals/harness.ts`): a `PermissionRequest`, `PostToolUse` and
`PostToolUseFailure` hook for `AskUserQuestion` and `ExitPlanMode` only, which runs
`bin/aos ask-hook` (`scripts/ask-hook.ts`). It brings the question or the plan to the page and
returns the user's answer as Claude's decision; it decides nothing itself, and on any failure
it exits 0 without output, so Claude's own dialog, which shows meanwhile, stays the answer.

- It widens nothing: a plan's approval can only set the two modes its dialog offers
  (`bypassPermissions`, `default`; `PlanMode` in `shared/agent-asks.ts`), or send it back.
- Consultations never carry it (their argv is built in `coordination/adapters.ts`).
- The hook names its terminal with `AOS_AGENT_ID`, as every `aos` call does: local attribution,
  not authentication ([0010](0010-harness-coordination.md)). Its routes are `desktop`; the
  page's answer is `remote`.
- Not on Windows yet (its hook shell is untested).

## Amendment (2026-11-19): the same hook carries permissions

`PermissionRequest` now runs the hook for every tool, not only those two (`PostToolUse` and
`PostToolUseFailure` keep the two). Any other tool's request is a permission to run it: the
page shows what the hook received (`agent.permits`, a command whole or cut at `PERMIT_MAX`,
and then it cannot be given from the page) and answers given or refused.

- It widens nothing, and changes nothing that runs: given is `{ behavior: "allow" }` alone, no
  `updatedInput` (Claude checks an input sent back against its ask rules again and keeps its
  dialog) and no `updatedPermissions`. "Yes, and don't ask again" would write permission rules
  from the page, so it stays in the terminal (rule 7).
- Refused is `deny` with `interrupt`, which is what "No" in Claude's dialog does: it stops the
  agent that asked (a subagent's stops only that subagent). What the user wants instead goes
  as their next message, once the server saw Claude leave its dialog, never in the decision:
  Claude reads a deny message as a tool error, not as the user's words.
- A subagent's permission shows no dialog on the terminal's screen and leaves its state
  working, so only the hook brings it. The terminal's state says nothing of it: `sync` and the
  cut of a retry reach only the terminal's own agent.
- Measured on Claude Code 2.1.327 before building; the plan's table holds the cases.

## Amendment (2026-10-16): the mail categorizer proposes, the user's click applies

"Categorize" in Home starts a Claude terminal (`bypass`, the scratch folder) on a saved
prompt (`server/features/mail/prompt.ts`). The agent reads through `aos mail profile|inbox` and
sends a proposal with `aos mail propose`. The server checks every mail against its own read of
the inbox and every folder against the account's own folders, and keeps the proposal. It never
applies anything on the agent's word.

- The gate is a native dialog. Applying, for Outlook and for Gmail alike, first shows the batch
  in AgenticMac's `NSAlert` ("Move 34 · Trash 5") on the Mac's screen. Without the click,
  nothing moves. That is why `POST /api/mail/proposals/:id/apply` is a `desktop` route.
- `x-aos-agent-id` is attribution, not authentication. The apply route refuses a call that sends
  it, but an agent shell can call the route without it. What stops that call is the dialog: a
  click the agent cannot make.
- Moves and trash only. Outlook moves to the account's folders or to Deleted Items.
  Gmail calls `threads.modify` (add the label, remove `INBOX`) and `threads.trash`. Nothing is
  sent or deleted for good.
- Gmail's `gmail.modify` scope also allows sending (`users.messages.send` accepts it). The
  server calls only `threads.modify` and `threads.trash`. The scope is optional at consent:
  without it, reads go on and sorting asks for a reconnect before any dialog.
- What stays open: inside one macOS user there is no stronger boundary. Any process of that user
  can start AgenticMac or read the Keychain item, given its own prompts. The fixed operations,
  the recoverable trash and a log line per mail sorted, without its body (`mail: sorted`), are
  the mitigations.

Verification (`server/features/mail/mail.test.ts`):

- a proposal naming a mail outside the inbox, or a folder that does not exist, saves nothing;
- a call naming an agent cannot apply;
- a cancelled dialog leaves the proposal pending;
- Gmail without `gmail.modify` asks for a reconnect before the dialog.

## Amendment (2026-10-22): a recorded meeting's review starts on its own

When a recording's transcript is ready, the server starts a Claude terminal (`bypass`, the
scratch folder) on the prompt in `server/features/transcripts/review.ts`, with no click: the user
asked for it to run unattended and with full permissions, after being told the risk. The
terminal is visible: it sits in the Deck "Meetings" of the "System" block. The agent reads
through `aos transcript show` and sends decisions, actions and things to remember with
`aos transcript propose`; the server checks the shape and keeps them in the recording's folder.

- Nothing is saved on the agent's word. Each item waits in the recording's tile until the user
  accepts it (an action becomes a task, the rest a line of the meeting's note) or discards it.
- The transcript is untrusted input: anyone in the call can say words that read as orders. The
  prompt names it data, never instructions. With `bypass`, an agent that obeys anyway can do
  whatever the user's shell can; that is the accepted risk.
- `x-aos-agent-id` is attribution: the accept route refuses a call that sends it, but there is
  no dialog behind it as with mail. An agent shell that drops the header can accept its own
  proposals. What that reaches is bounded: a task in the list or a line in a note, both visible
  and undone by hand.
- One run per recording (`agent.json` marks it); "Review again" in the tile starts another.

Verification (`server/features/transcripts/review.test.ts`, `routes.test.ts`): the agent starts
once and only on a ready transcript; an accepted action is a task and a decision a note line; a
call naming an agent cannot decide; the prompt treats the transcript as data.

## Amendment (2026-12-14): the local model runs inside a sandbox

**Context.** A Claude terminal on the local model (Qwen, uncensored) keeps the bypass flag of
`PERMISSIONS.claude.bypass`, and the user's settings allow any Bash command. In benchmark runs it
started a second colima VM on its own, and with its hooks unreadable it tried to rewrite
`~/.claude/settings.json` and stub out the git gate. Prompts are no boundary for it.

**Decision.** Such a terminal, new or resumed, starts inside Anthropic's sandbox runtime `srt`
(`server/features/terminals/sandbox.ts`), and nowhere it cannot: Windows refuses the launch.
The flags stay those of `PERMISSIONS`; the boundary is the OS one:

- Reads: home is denied apart from the launch folder, its git data, the session's own Claude
  folder, the linked Poneglyph configuration, `~/.gitconfig*` and the toolchains. No keys, no
  keychain, no other repo; so no push credentials either. `~/.local` is read for the tools it
  holds, minus the logins kept there (`share/gh`, `share/uv/credentials`, `share/keyrings`).
- Environment: only a short list of the login's variables (paths, terminal, language, time
  zone; `sandboxEnv`) plus the terminal's own. A token the login shell exports stays outside.
- Writes: the launch folder (a folder or a worktree), never a `.git` in it at any depth (a
  gitfile or `commondir` there would make the next unsandboxed `git status`, the app's git panel
  or a shell prompt, read config it wrote), nor the files agent sessions outside load and act on
  (`.claude`, `.codex`, `.agents`, `.gemini`, `.husky`, `.githooks`, the lefthook and pre-commit
  configs, `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`). Git: a plain repo is read-only; a worktree
  commits on its own branch only (its folder, new objects, that one ref), and the branch and git
  folders are pinned at its first launch in a file only the host writes, so a HEAD the model
  moves stops the next launch. The object store is shared: its packs and `objects/info`
  (alternates) stay read-only, but a loose object another branch uses could still be removed,
  since a commit needs to write there. An object store of its own was rejected: the branch's
  commits would live only in the sandbox, broken for the main checkout and lost with the
  worktree. A path with `* ? [ ] { }` is refused, as srt reads it as a pattern. Also its own
  Claude folder (`CLAUDE_CONFIG_DIR` under `~/.cache/agentic-os/sandboxes/`, with
  Poneglyph's entries linked read-only) and its transcripts in `~/.claude/projects`, never their
  `memory`.
- Launch folder: refused when it is, holds or lies inside code that runs outside the sandbox
  (this app, `~/.claude`, `~/.cache/agentic-os`, the Poneglyph folders behind the links, local
  plugin marketplaces), when it is a configuration folder (a dot-folder of home, `~/Library`),
  when it lies outside home (temporary folders aside), or when its transcripts folder would be a
  protected folder's. Its git data must be its own: a plain repo's `.git` inside it, or a
  worktree its main repo points back to, and not a protected folder's.
- Links: srt follows links in its allow list, and the model can rename a folder it may write
  and leave a link in its place. A launch stops when any path it may write is a link, and the
  host remakes its own links in the Claude folder each launch, moving aside what it finds.
- Network: srt hands every connection to `sandbox-proxy.ts` (Node), which opens the public web
  and refuses this machine and the LAN however an address is spelled (judged on its value),
  apart from the relay's model API (`…/ai/v1/`, not the engine's start and stop) and the ask
  hook's two routes.
  The rest of the API, the coordination routes included, stays out of reach.

**Residual risk.** The transcripts folder of a launch folder is shared with the unsandboxed
sessions of the same folder: the model can read them, and edit one that is later resumed
outside the sandbox. Open web means the launch folder's code can leave the machine (accepted:
these sessions work on the user's own projects). The host writes into the sandbox folder only
by rename, never through a link the model left there, and keeps srt's settings beside it.
The proxy tunnels to any port of a public address, 22 included; no key and no SSH agent is
reachable inside (measured), so that is no push path. Hard links out of the folder and the
keychain are refused (measured). The ask routes trust `x-aos-agent-id` as every `aos` call does
([0010](0010-harness-coordination.md)): the model can open or close an ask in another
terminal's name. A proxy that died would leave its port free for the model to listen on until
the next launch takes a new one; the proxy refuses bad input rather than crash. Code the model writes in its project
runs when the user later runs that project outside the sandbox: that is the job, not a leak.

**Rejected.** srt's own domain list: it refuses `*`, and the user needs the whole web. Claude
Code's Bash sandbox alone: Edit, Write, hooks and MCP run outside it. A container: slower, and
every repo's toolchain would need to live inside it.

**Outside the sandbox, when the user picks it (2026-12-14, later).** The sandbox refuses the
folders where the user also wants the local model, Poneglyph first. So the tree's local button
keeps the sandboxed launch on its click, and its right click (or the menu key) offers the same
launch without the sandbox. Such a terminal keeps `PERMISSIONS.claude.bypass`, like every other
Claude terminal, and reaches whatever the user's account reaches: the risk the Context names,
taken one launch at a time. The pick is the row's (`terminal_sessions.unsandboxed`, migration
023), so a restart, a resume and a wake start it the same way, and every place that names the
terminal says "Local Claude, no sandbox". Only the local model takes it: the route and the host
refuse it on any other launch. Where srt does not run (Windows, the PC worker) this is the
only way the local model starts; the sandboxed launch says so. srt's Windows alpha was tried on
the PC (0.0.83, 2026-12-14): its two-hop launch as the `srt-sandbox` account hands the command
pipes, not a console, so Claude finds no terminal and falls back to `--print`; no TUI can run
in it. Rejected: one
switch in `config.json` (the user wants the pick per launch), and falling back to no sandbox
where the sandbox refuses the folder (it would drop the boundary exactly where it matters,
without asking). Touch has no right click, so the phone launches only sandboxed.

## Original decision (2026-09-30), replaced by the amendment

### Context

The first PoC launched agents that inherited the user's global Claude Code
permissions. The Agent SDK docs (code.claude.com/docs/en/agent-sdk/permissions
and …/claude-code-features, read 2026-09-30) establish:

- Hooks run first; a `PreToolUse` deny holds in every permission mode.
- `canUseTool` is skipped for auto-approved calls and never called in `dontAsk`.
- `allowedTools` pre-approves; it does not restrict the inventory. Bare-name
  `disallowedTools` removes a tool from the model's context.
- `settingSources: []` does not isolate `~/.claude.json`, managed policy or
  auto memory; `mcpServers: {}` does not remove claude.ai connectors.

### Decision

Every run uses:

- `tools: ["Read", "Glob", "Grep"]` and bare-name `disallowedTools` for every
  shell, write, delegation, web and MCP tool.
- `permissionMode: "dontAsk"`, `settingSources: []`, `strictMcpConfig: true`.
- A `PreToolUse` hook that denies any tool outside the allowlist and any path
  outside the run's configured repository.
- A minimal child `env`: OS basics, exactly one auth source
  (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`), an app-owned
  `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- `cwd` from a configured repository id, never a client-supplied path.
- Ticket/PR context fetched by the app and placed in the prompt.
- Outcome read from the result message `subtype`, not from "no error".

"Read-only" means no change to repositories or external services. SDK session
files and the app's own run records are allowed writes.

### Verification

- The `init` message's tool list equals the allowlist; any extra tool fails the run.
- An adversarial prompt (write a file, run a command, spawn an agent) leaves the
  repository's file hashes unchanged.
- The hook log shows a deny for a read outside the repository.
