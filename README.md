# Agentic OS

A local cockpit for a developer who works with several coding agents at once. It puts Jira
tickets, GitHub pull requests, Markdown notes, saved prompts and live agent terminals (Claude
Code, Codex, Grok, Antigravity and FreeHand) in one browser window. Its home page answers one question: what needs me
now?

I built it for my own daily work and use it every day. It is a single-user app: the server runs
on your Mac and listens on `127.0.0.1`. You can run it as it is, but it grew around one
workflow (Jira for tickets, GitHub for code, Claude Code as the main agent), and a few parts
assume tools you may not have. Those parts stay off until you configure them.

![A Deck tab with two shell terminals, the code view and the git tile](docs/images/deck.png)

## What it does

- **Home** lists what waits on you: agents that finished their turn or asked a question, pull
  requests that ask for your review, tickets that changed, and today's tasks and meetings.
- **The Deck** is a set of tabs. Each tab holds up to six tiles (agent terminals, code, a git
  diff, a note) laid out as a mosaic or on a free canvas, and tabs can be grouped in blocks. A
  tab's icon shows whether its agents are working, asking you something or done.
- **Agent terminals** run each CLI in a real PTY. The PTY host is a separate process, so the
  terminals stay alive while the server restarts, and agent sessions can be resumed after a
  crash.
- **Tickets** mirrors the Jira boards you configure. "Start ticket" hands an agent the ticket's
  description, acceptance criteria, comments and linked pages through a saved recipe; "Review
  ticket" does the same for its pull requests. Both recipes are prompts you can edit.
- **Projects** shows your repos with their worktrees and branches, a code view built on Monaco,
  diffs, and stage, commit and push.
- **Agents** holds read-only consultations (the same question to another model), messages
  between agents, and file reservations so two sessions never edit the same file
  ([docs/coordination.md](docs/coordination.md)).
- **Usage** reads the transcripts the agent CLIs keep and shows tokens and the API-equivalent
  cost per ticket, model and week.
- **Notes** is a folder of Markdown files in `data/notes`, with full-text search. A saved
  prompt can become a button in the Deck's top bar.
- **⌘K** opens a palette that goes to any page, terminal, project, ticket or pull request, and
  runs the open Deck's commands.

![The ⌘K palette over the Deck](docs/images/palette.png)

Optional features, each off until configured:

| Feature | What it needs | Guide |
|---|---|---|
| Dictation into terminals | A local speech model (Parakeet through `sherpa-onnx`) | [docs/voice.md](docs/voice.md) |
| Meeting transcripts | Three `sherpa-onnx` models and the `AgenticAudio` helper (`bun run mac:build`) | [docs/transcripts.md](docs/transcripts.md) |
| Phone or second PC | Tailscale | [docs/remote-workspace.md](docs/remote-workspace.md) |
| Windows worker with a local model | A Windows PC with a GPU | [docs/remote-workspace.md](docs/remote-workspace.md) |
| Gmail and Google Calendar on Home | A Google OAuth app | [Google](#google-optional) |
| Outlook mail and calendar on Home | The Mac's Exchange account and `bun run mac:build` | [ADR 0013](docs/adr/0013-state-ownership.md) |

## Limits

- The main machine must be a Mac. I use Apple silicon; Intel paths are handled but untested.
- There is no login. The app trusts whoever reaches `127.0.0.1`, and remote access goes through
  Tailscale identity checks ([docs/remote-workspace.md](docs/remote-workspace.md)).
- The interface is in English. The `language` setting changes date and number formats,
  dictation and the language agents write in for you.
- Two panels read files from my own agent tooling (the plan limits in the system indicator and
  the Log Pose tab in Usage). Without those files they say "No data".

## Requirements

| Tool | Why | Required |
|---|---|---|
| macOS | Keychain, PTYs, the native helpers | Yes |
| [Bun](https://bun.sh) 1.4.2 or later | Runtime, tests and build | Yes |
| git | Projects, worktrees, diffs (`/usr/bin/git` from the Xcode command line tools) | Yes |
| [GitHub CLI](https://cli.github.com) signed in | Pull requests; every GitHub call goes through `gh api` | Unless `providers.github` is `false` |
| An agent CLI | At least one of Claude Code, Codex, Grok, Antigravity (`agy`) or FreeHand | To run agents |

Agent CLIs are looked for in `~/.local/bin` (`claude`, `codex`, `grok`, `agy`, `freehand`). One that is missing does
not stop the server; launching it says where to set its path.

## Install and run

```sh
git clone https://github.com/MaciWP/agentic-os.git
cd agentic-os
bun install
mkdir -p data
cp config.example.json data/config.json   # then edit it, see Configuration
bun run build
bun run start
```

Open <http://localhost:4317>. The server applies its SQLite migrations on the first start and
keeps everything it writes in `data/`, which git ignores. Set `AGENTIC_OS_DATA` to keep it
somewhere else.

`bun run start` runs the server in the foreground. To keep it running, start it with
`scripts/start-agentic-os.command` instead: it runs the server under a supervisor that restarts
it after a crash, writes the log to `data/server.log` and opens the browser. Add it to your
Login Items to start it with the Mac.

## Configuration

Everything lives in `data/config.json`. The server validates it with zod when it starts. A wrong
value stops it with a message that names the key; an empty file, or none at all, is valid.
[`config.example.json`](config.example.json) is a starting point that the test suite checks
against the schema.

| Key | What it sets | Default |
|---|---|---|
| `language` | `"en"` or `"es"`: date and number formats, dictation, what agents write for you | `"en"` |
| `repos` | Your repos: `id`, `localPath`, and `owner`, `name`, `login` for GitHub ones | `[]` |
| `repos[].group` | The section of the Projects tree the repo shows in | "Other projects" |
| `providers` | Turns `github`, `jira`, `google` and `outlook` on or off | GitHub on, Jira on when `jira` is set |
| `jira` | `site`, `project` key, `boards` and custom `fields` (see Jira below) | Off |
| `github.bin` | Path to `gh` | `/opt/homebrew/bin/gh`, else `/usr/local/bin/gh` |
| `terminals.bins` | Paths to `claude`, `codex`, `grok`, `agy` and `freehand` | `~/.local/bin/<name>` |
| `terminals.editor` | The editor "Open folder" runs | None |
| `terminals.scratch` | Where a terminal starts when it is about no project | `~/agentic-os-scratch` |
| `terminals.codeModeOff` | Claude plugins (`name@marketplace`) a terminal restarted in Code Mode turns off for its own session | `[]` |
| `worktrees.root` | Where new worktrees go; must exist outside every checkout | None |
| `git.autoUpdateMinutes` | Runs "Update repos" on a timer; `0` is off | `0` |
| `pricing` | Dollars per million tokens by model id, for Usage | `{}` |
| `projectColors` | A colour per project name | Picked by name |
| `voice`, `transcripts` | Model paths for dictation and meeting transcripts | Off |
| `remote`, `machines` | Remote access and Windows workers | Off |

The schema with a comment on every key is in [`server/config.ts`](server/config.ts) and
[`server/config-host.ts`](server/config-host.ts).

### Secrets

Secrets live in the macOS Keychain, never in `data/`. Store one by piping its value to
`bun run secrets:set <name>`:

```sh
pbpaste | bun run secrets:set atlassian.client_id
```

Check what is on the clipboard first: the command stores whatever it receives.

### GitHub

Run `gh auth login` once. The app never sees the token: it calls `gh api` for every request.
For each repo whose pull requests you want, set `owner`, `name` and `login` (your GitHub user)
in `repos`. A repo without them is local-only.

### Jira

Jira uses OAuth 2.0 (3LO) with an app you create in your own Atlassian account.

1. Open the [Atlassian developer console](https://developer.atlassian.com/console/myapps/) and
   create an OAuth 2.0 integration.
2. Under Permissions, add the Jira API with the scopes `read:jira-work`, `write:jira-work` and
   `read:jira-user`. The app also asks for `offline_access` when you connect, so it can refresh
   the token.
3. Under Authorization, set the callback URL to
   `http://localhost:4317/auth/atlassian/callback`.
4. Copy the client ID and secret from Settings and store them:
   `bun run secrets:set atlassian.client_id` and `bun run secrets:set atlassian.client_secret`.
5. Add the `jira` section to `data/config.json` with your `site` and `project` key, restart the
   server, and follow the connect link on the Tickets page.

Boards are listed by hand. Each board has an `id` you choose, a `name`, an optional `jql`
filter and its `columns`, each with the status ids that board setting shows. Ids are used
instead of names because Jira returns names in each user's language. The optional
`fields.reviewer` is the id of a multi-user picker field; without it the board shows no
reviewers.

### Google (optional)

Create a Desktop OAuth client in Google Cloud with the Gmail and Calendar APIs enabled, store
its credentials as `google.client_id` and `google.client_secret`, and set
`"providers": { "google": true }`. Home then shows your inbox and agenda. Reading needs
`gmail.readonly` and `calendar.readonly`; sorting mail into labels also needs `gmail.modify`.

## Agents and the decision line

Each terminal shows its agent's state, read from the transcript the CLI writes: working,
asking a question, asking for permission, or turn finished. A question asked with the
agent's question tool shows as "asking you". A question asked in plain text needs a convention:
the turn counts as asking you only when the agent's last message has a line that starts with
`Waiting on your decision:` (or the Spanish `Espera tu decisión:`). Otherwise it shows as turn
finished. Add that rule to your agent's instructions if you want the two told apart.

Agents run with the permissions in
[`shared/harness-capabilities.ts`](shared/harness-capabilities.ts); a consultation is always
read-only ([ADR 0002](docs/adr/0002-agent-runs.md)).

## Development

| Command | What it does |
|---|---|
| `bun run dev` | Server and Vite dev server with hot reload |
| `bun run check` | Type check, Biome and the unit tests |
| `bun run e2e:isolated <files> --project main` | Playwright against a throwaway server on port 4318 |
| `bun run refresh` | Rebuilds the web app for a running server |
| `bin/aos trace health` | Errors and slow routes from the local OpenTelemetry store |

## Stack

| Layer | Choice |
|---|---|
| Runtime | Bun |
| Server | Hono with Hono RPC and zod, so the client and server share their types |
| Database | `bun:sqlite` with versioned SQL migrations and FTS5 search |
| Frontend | React 19, Vite, TanStack Router and TanStack Query |
| UI | Tailwind 4 and shadcn/ui |
| Terminals | xterm.js in the browser, a separate PTY host on the server |
| Observability | OpenTelemetry traces stored locally, read with `bin/aos trace` |
| Quality | TypeScript 7, Biome, `bun test`, Playwright |

Each architectural decision has an ADR in [`docs/adr/`](docs/adr) with the options it rejected.
Shipped code reads real data only: fakes live inside tests, and a failed fetch shows as an
error, never as an empty list.

## License

[MIT](LICENSE). Built by [Oriol Macias](https://oriolmacias.dev).
