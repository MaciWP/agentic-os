# Coordination with aos

Open **Agents → Consultations / Messages / Reservations**. Existing Activity and Lanes views
remain available. A terminal's coordination link opens its messages and reservations.
New managed terminals have `aos` on PATH. From this checkout use `bin/aos`; older
sessions can use `bun scripts/aos.ts --agent <managed-terminal-id> …`.

`aos help`, `aos capabilities` and `aos self` describe the API and current identity.
JSON goes to stdout; failures go to stderr. Existing terminal commands are unchanged.
`AOS_URL` selects the app (default `http://localhost:4317`). Never point tests at the
user's production server. All examples below require an updated server and host.

## Messages and files

```sh
aos message send <recipient-id> --text-file message.txt --request-id unique-request-id
aos message list
aos message get <message-id>
aos message reply <message-id> --text-file reply.txt --request-id unique-reply-id
aos reserve --location repo:example --path src/api.ts --path src/types.ts --reason 'Implement API'
aos reservations
aos release <reservation-id>
```

A message to an agent with a question or permission open is never typed into that dialog: it
stays `pending`, with the reason in `error`, and goes once the dialog closes, in the order the
messages were sent. `aos message send` answers with that state. Claude records every dialog and
Codex its questions (`request_user_input`); Grok records none, so it still gets messages at once.
Right after the server starts, a message also waits until the app has read each agent's state.
A message to an agent that ends while it waits is `failed`.

A Claude session with the Poneglyph `courier` mod takes its own messages. The mod reads
`GET /api/coordination/inbox`, claims a message (`POST /api/coordination/messages/:id/claim`),
starts a turn with it once the session is free, after any open dialog, and then confirms with
`ack`, or gives it back with `release` and the reason when nothing was queued. While that bridge
has read its inbox in the last minute, the server never pastes into the session. Both paths
claim first, so a message is typed or submitted once at most. A claim whose session ends before
the `ack` is `uncertain`. These routes answer only on the machine itself.
Codex gets messages through `codex queue`, which the session picks up at its next idle moment.
They are still held while a question is open, and the paste is used when Codex refuses one.
The first `codex queue` may start Codex's app-server daemon. Grok still gets the held paste.
Reuse the same request id when checking a message request after a network failure.
Do not create a new id to retry an uncertain delivery: inspect the terminal first.
A reply can come only from the recorded recipient. `user` is the human recipient.
Reservation conflicts name the owner and reason. All requested files are acquired
atomically. Orphaned reservations stay exclusive; the human can explicitly release
them from Agents. Reservations do not stop writes by an editor or uncooperative agent.

## Crews and their room

A crew (ADR 0017) is a lead and its members (up to `MAX_AGENTS` in all) in one Deck, with a shared room as its first
tile. An agent of a crew posts with `aos room post --text-file <file>` and reads with
`aos room read [--since <post id>]` (an id not in the room is an error, never the whole room
again); the crew is found from `AOS_AGENT_ID`. Only the mentions on a post's first line address
it. An agent's post must name someone (`@role`, `@all` or `@user`): it wakes the roles named and
the rest read it on their next wake; the user's post wakes the roles it names, or everyone when it
names nobody; never its author (`routeOf`, `shared/crews.ts`). Each copy is a message with
`room` set, delivered and marked like any other. The lead proposes with
`aos crew propose --member <role> --mission-file <file> --why <text>` or
`aos crew propose --task <text> --to <role> --why <text>`; the user approves in the room.
A choice only the user makes goes as `aos crew propose --ask <question> --option <a>
--option <b> [--why <text>]` (2 to 6 options); the answer arrives as a room post. Proposing the
same member again replaces a card that still waits; `--remove <role>` and `--replace <role>`
propose taking a member out or starting it again, and `--recommend <n>` marks the option the
lead favours. `aos room post` prints whom the post wakes (or `wakes nobody`), who reads it on
their next wake, and `no member is @x yet` for a role that is not in the crew.

## Independent opinions

Prepare `batch.json` with `requestId`, a configured `location`, `prompt`,
`participants` (two distinct harnesses with explicit `harness` and `model`, optional
`effort`) and optional `timeoutMs` (10000–3600000, default 600000). Optional `context`
is plain text; `refs` can contain a Jira `ticket` or `pr: {repo, number}`. Provider
reads use the app's existing clients and propagate errors. Do not put credentials
in the prompt. Model identifiers must be available in the installed CLI.

```sh
aos consult prepare --input-file batch.json
aos consult list
aos consult get <consultation-id>
aos consult cancel <consultation-id>
aos coordination
aos events --after <revision> --timeout-ms 30000
```

Preparation captures the working tree but starts no model. Review the models,
limits, captured revision and excluded links in **Agents → Consultations**; then use
**Approve and launch**. Successful answers remain visible when another participant
fails. An idle terminal is never used as proof that a consultation has completed.

`aos consult followup <id> --input-file followup.json` prepares one additional
attempt. The body is either `{ "kind": "retry", "attempt": "<failed-attempt-id>" }`
or `{ "kind": "synthesis", "participant": { "harness": "claude", "model": "<explicit-model>" } }`.
Both need a new UI approval. A requesting agent may also read the original answers
and synthesize them itself. **Delete consultation** asks for confirmation and removes
saved local results and code; cancellation alone retains them.

`aos context --input-file refs.json` reads ticket/PR context without a launch and
returns configured locations. `aos capabilities` links to existing project and
ticket endpoints. Summary responses carry previews; get an individual message or
consultation for its full text. `aos events` waits for a durable revision change;
it does not poll model output.

See [ADR 0010](adr/0010-harness-coordination.md) for trust boundaries, storage,
adapters, deployment and verification limits.
