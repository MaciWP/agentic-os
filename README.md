<h1 align="center">Agentic OS</h1>

<p align="center">
  A local cockpit for a developer who works with several coding agents at once.<br>
  Jira tickets, GitHub pull requests, notes, saved prompts and live agent terminals in one browser window.
</p>

<p align="center">
  <img alt="macOS only" src="https://img.shields.io/badge/macOS-only-111?logo=apple&logoColor=white">
  <img alt="Bun 1.4.2 or later" src="https://img.shields.io/badge/Bun-1.4.2%2B-111?logo=bun&logoColor=white">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-111">
</p>

![A Deck with two shell terminals, the code view and the git tile](docs/images/deck.png)

The home page answers one question: **what needs me now?** Claude Code, Codex, Grok,
Antigravity and FreeHand run side by side, each in a real terminal.

I built it for my own daily work and use it every day. It is a single-user app: the server runs
on your Mac and listens on `127.0.0.1`. You can run it as it is, but it grew around one workflow (Jira for tickets, GitHub for
code, Claude Code as the main agent), and a few parts assume tools you may not have. Those parts
stay off until you configure them.

## What it does

| Area | What you get |
|---|---|
| **Home** | What waits on you: agents that finished their turn or asked something, pull requests that ask for your review, tickets that changed, today's tasks and meetings |
| **Deck** | Tabs of up to six tiles (agent terminals, code, a git diff, a note), as a mosaic or on a free canvas. Tabs group in blocks, and a tab's icon shows whether its agents are working, asking you or done |
| **Agent terminals** | Each CLI in a real PTY, in a separate host process: terminals survive a server restart, and sessions resume after a crash. An agent that waited an hour with nothing running under it hibernates, and wakes on the same session when you type or a message arrives |
| **Reader** | A Claude or Codex terminal as a conversation: messages, tool calls, questions and permission requests, with a composer that takes pasted images and files |
| **Crews** | A lead and up to 19 members in a Deck of their own, around a shared room. The lead proposes members, tasks or questions there, and you approve, reject or answer ([ADR 0017](docs/adr/0017-crews.md)) |
| **Tickets** | Your Jira boards. "Start ticket" hands an agent the description, acceptance criteria, comments and linked pages; "Review ticket" does the same for its pull requests. Both are prompts you can edit |
| **Projects** | Repos with their worktrees and branches, a Monaco code view, diffs, and stage, commit and push |
| **Agents** | Read-only consultations (one question to another model), messages between agents, and file reservations so two sessions never edit the same file ([coordination](docs/coordination.md)) |
| **Usage** | Tokens and the API-equivalent cost per ticket, model and week, read from the transcripts the CLIs keep |
| **Observe** | The pains of your agent work (quota, waits, compactions, cost), worst first, each with its figure, its change against the week before and the action it asks for. `bin/aos pains` prints the same report |
| **Health** | Errors and slow routes, with their p95 against the last week, for the server and the providers it calls, from the local OpenTelemetry store |
| **Status bar** | Your plan quotas, the Mac's CPU and memory, any worker PC, and processes an agent left behind without a terminal, which you can close from there |
| **Memory guard** | While the Mac's memory pressure stays at "warning", it pauses (`SIGSTOP`) the tree of your own tooling that grows most, such as a test run, a type check or an e2e browser an agent started, and resumes it once the pressure is gone. It never kills a process |
| **Notes** | Markdown files in `data/notes` with full-text search. A saved prompt can become a button in the Deck's top bar |
| **⌘K** | A palette that goes to any page, terminal, project, ticket or pull request, and runs the open Deck's commands |

<table>
  <tr>
    <td width="50%"><img src="docs/images/reader.png" alt="The reader: a Claude conversation with its tool calls and a question waiting for an answer"></td>
    <td width="50%"><img src="docs/images/palette.png" alt="The ⌘K palette over the Deck"></td>
  </tr>
  <tr>
    <td align="center"><sub>The reader, with a question from Claude</sub></td>
    <td align="center"><sub>⌘K over the Deck</sub></td>
  </tr>
</table>

### Optional features

Each one stays off until you configure it.

| Feature | What it needs | Guide |
|---|---|---|
| Dictation into terminals | A local speech model (Parakeet through `sherpa-onnx`) | [voice](docs/voice.md) |
| Meeting transcripts | Three `sherpa-onnx` models and the `AgenticAudio` helper (`bun run mac:build`) | [transcripts](docs/transcripts.md) |
| Phone or second PC | Tailscale | [remote workspace](docs/remote-workspace.md) |
| Windows worker with a local model | A Windows PC with a GPU | [remote workspace](docs/remote-workspace.md) |
| Gmail and Google Calendar on Home | A Google OAuth app | [Google](#configuration) |
| Outlook mail and calendar on Home | The Mac's Exchange account and `bun run mac:build` | [ADR 0013](docs/adr/0013-state-ownership.md) |

### Limits

- **Mac only** for the main machine. I use Apple silicon; Intel paths are handled but untested.
- **No login.** The app trusts whoever reaches `127.0.0.1`; remote access goes through
  Tailscale identity checks ([remote workspace](docs/remote-workspace.md)).
- **English or Spanish.** The `language` setting picks the interface, date and number formats,
  dictation and the language agents write in for you. A text the Spanish catalog lacks shows in
  English.
- **Two panels read my own setup.** The plan limits in the system indicator and the Log Pose tab
  in Usage read files from my agent tooling, and say "No data" without them. The reader's figure
  bar (context, cache, cost) reads the status bar my Claude Code setup draws, in Spanish; without
  it the bar shows only what the system read gives.

## Quick start

```sh
git clone https://github.com/MaciWP/agentic-os.git
cd agentic-os
bun install
mkdir -p data
cp config.example.json data/config.json   # then edit it, see Configuration
bun run build
bun run start
```

Open <http://localhost:4317>. The first start applies the SQLite migrations. Everything the app
writes stays in `data/`, which git ignores; set `AGENTIC_OS_DATA` to keep it somewhere else.

`bun run start` runs in the foreground. To keep the app running, start
`scripts/start-agentic-os.command` instead: a supervisor restarts the server after a crash,
writes the log to `data/server.log` and opens the browser. Add it to your Login Items to start
it with the Mac.

### Requirements

| Tool | Why | Required |
|---|---|---|
| macOS | Keychain, PTYs, the native helpers | Yes |
| [Bun](https://bun.sh) 1.4.2 or later | Runtime, tests and build | Yes |
| git | Projects, worktrees, diffs (`/usr/bin/git` from the Xcode command line tools) | Yes |
| [GitHub CLI](https://cli.github.com), signed in | Pull requests: every GitHub call goes through `gh api` | Unless `providers.github` is `false` |
| An agent CLI | Claude Code, Codex, Grok, Antigravity (`agy`) or FreeHand | To run agents |

Agent CLIs are looked for in `~/.local/bin` (`claude`, `codex`, `grok`, `agy`, `freehand`). A
missing one does not stop the server; launching it says where to set its path.

## Configuration

Everything lives in `data/config.json`, validated with zod when the server starts. A wrong value
stops it with a message that names the key; an empty file, or none, is valid.
[`config.example.json`](config.example.json) is a starting point that the tests check against
the schema.

| Key | What it sets | Default |
|---|---|---|
| `language` | `"en"` or `"es"`: interface, date and number formats, dictation, what agents write for you | `"en"` |
| `repos` | Your repos: `id`, `localPath`, and `owner`, `name`, `login` for GitHub ones | `[]` |
| `repos[].group` | The section of the Projects tree the repo shows in | "Other projects" |
| `providers` | Turns `github`, `jira`, `google` and `outlook` on or off | GitHub on, Jira on when `jira` is set |
| `jira` | `site`, `project` key, `boards` and custom `fields` (see Jira below) | Off |
| `github.bin` | Path to `gh` | `/opt/homebrew/bin/gh`, else `/usr/local/bin/gh` |
| `terminals.bins` | Paths to `claude`, `codex`, `grok`, `agy` and `freehand` | `~/.local/bin/<name>` |
| `terminals.editor` | The editor "Open folder" runs | None |
| `terminals.scratch` | Where a terminal starts when it is about no project | `~/agentic-os-scratch` |
| `terminals.hibernateAfterMin` | Minutes an idle agent waits before it hibernates; `0` never | `60` |
| `terminals.codeModeOff` | Claude plugins (`name@marketplace`) a terminal restarted in Code Mode turns off for its own session | `[]` |
| `worktrees.root` | Where new worktrees go; must exist outside every checkout | None |
| `git.autoUpdateMinutes` | Runs "Update repos" on a timer; `0` is off | `0` |
| `pricing` | Dollars per million tokens by model id, for Usage | `{}` |
| `projectColors` | A colour per project name | Picked by name |
| `voice`, `transcripts` | Model paths for dictation and meeting transcripts | Off |
| `remote`, `machines` | Remote access and Windows workers | Off |

Every key has a comment in [`server/config.ts`](server/config.ts) and
[`server/config-host.ts`](server/config-host.ts).

<details>
<summary><b>Secrets</b></summary>

Secrets live in the macOS Keychain, never in `data/`. Store one by piping its value to
`bun run secrets:set <name>`:

```sh
pbpaste | bun run secrets:set atlassian.client_id
```

Check what is on the clipboard first: the command stores whatever it receives.

</details>

<details>
<summary><b>GitHub</b></summary>

Run `gh auth login` once. The app never sees the token: it calls `gh api` for every request. For
each repo whose pull requests you want, set `owner`, `name` and `login` (your GitHub user) in
`repos`. A repo without them is local-only.

</details>

<details>
<summary><b>Jira</b></summary>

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

Boards are listed by hand. Each has an `id` you choose, a `name`, an optional `jql` filter and
its `columns`, each with the status ids that board setting shows. Ids are used instead of names
because Jira returns names in each user's language. The optional `fields.reviewer` is the id of
a multi-user picker field; without it the board shows no reviewers.

</details>

<details>
<summary><b>Google (optional)</b></summary>

Create a Desktop OAuth client in Google Cloud with the Gmail and Calendar APIs enabled, store its
credentials as `google.client_id` and `google.client_secret`, and set
`"providers": { "google": true }`. Home then shows your inbox and agenda. Reading needs
`gmail.readonly` and `calendar.readonly`; sorting mail into labels also needs `gmail.modify`.

</details>

## Agents and the decision line

Each terminal shows its agent's state, read from the transcript the CLI writes: working, asking a
question, asking for permission, or turn finished. A question asked with the agent's question
tool shows as "asking you". One asked in plain text counts as asking you only when the agent's
last message has a line that starts with `Waiting on your decision:` (or the Spanish
`Espera tu decisión:`); otherwise it shows as turn finished. Add that rule to your agent's
instructions if you want the two told apart.

Agents run with the permissions in
[`shared/harness-capabilities.ts`](shared/harness-capabilities.ts), and a consultation is always
read-only ([ADR 0002](docs/adr/0002-agent-runs.md)).

## How it works

The browser talks to one Bun server on port 4317. The agent CLIs run in a separate PTY host, so a
server restart leaves them running. Everything the app writes goes to SQLite under `data/`, and
secrets go to the Keychain.

![Processes and data: browser, server, PTY host, stores and providers](docs/diagrams/architecture.svg)

The code is split in three trees. `web/` may import only types from `server/`, `shared/` imports
nothing outside itself, and `scripts/layers.test.ts` fails the check when either rule breaks.

![Layers: web, shared and server, and what each may import](docs/diagrams/layers.svg)

An agent terminal moves between working, asking you, at rest and hibernated. The memory guard and
server restarts act on it from outside.

![The life of an agent terminal](docs/diagrams/lifecycle.svg)

Agents coordinate through the server with `bin/aos`: messages, file reservations, read-only
consultations and the room of a crew.

![Coordination between agents and inside a crew](docs/diagrams/coordination.svg)

Each diagram has its Excalidraw source next to it in [`docs/diagrams/`](docs/diagrams); open it
at [excalidraw.com](https://excalidraw.com) to edit it.

## Development

| Command | What it does |
|---|---|
| `bun run dev` | Server and Vite dev server with hot reload |
| `bun run check` | Type check, Biome and the unit tests |
| `bun run e2e:isolated <files> --project main` | Playwright against a throwaway server on port 4318 |
| `bun run refresh` | Rebuilds the web app for a running server |
| `bin/aos trace health` | Errors and slow routes from the local OpenTelemetry store |
| `bin/aos pains` | The pains of your agent work, worst first, as on the Observe page |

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
Shipped code reads real data only: fakes live inside tests, and a failed fetch shows as an error,
never as an empty list.

## License

[MIT](LICENSE). Built by [Oriol Macias](https://oriolmacias.dev).
