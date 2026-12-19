// aos: drives Agentic OS terminals and searches its notes from a script or an agent, over the
// app's own API.
// JSON on stdout, errors on stderr. Exit codes: 0 ok, 1 error, 2 usage, 3 the wait ended
// without its condition (time ran out, or the terminal exited before the --until text).
// Build: bun build --compile scripts/aos.ts --outfile bin/aos
import { readFileSync, writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { MAX_READ_LINES, MAX_WAIT_MS } from "../server/features/terminals/contract.ts";
import { addressedOfPost, CrewInput, Slot } from "../shared/crews.ts";
import { machinePath, PROXY_WRITE_MS } from "../shared/machines.ts";
import { askHook } from "./ask-hook.ts";

const USAGE = `usage:
  aos list
  aos create --harness <id> --location <id> [--prompt-file <file|->] [--model <id>] [--effort <e>]
             [--deck <id>]
  aos read <id> [--lines <n>] [--plain]
  aos send <id> [--text <text> | --text-file <file|->] [--enter] [--interrupt]
  aos wait <id> [--after <seq>] [--quiet-ms <n>] [--timeout-ms <n>] [--until <text>]
  aos stop <id>
  aos rm <id>
  aos capabilities | self | coordination
  aos context [--input-file <json|->]
  aos message list | get <id> | send <recipient> | reply <id> [--text <text> | --text-file <file|->] [--request-id <id>]
  aos reserve --location <id> --path <relative-file> [--path <file>] --reason <text>
  aos reservations | release <id>
  aos consult list | get <id> | prepare --input-file <json|-> | cancel <id>
  aos consult followup <id> --input-file <json|->
  aos events --after <revision> [--timeout-ms <n>]
  aos notes search <words> [--limit <n>] [--source <id>] | read <id>
  aos mail profile | inbox | decisions <work|personal>
  aos mail outside <work|personal> [--filed] [--page <token>] (flags: personal only) | size personal
  aos mail propose <work|personal> --input-file <json|->
  aos transcript show <id> | propose <id> --input-file <json|->
  aos room post [--text <text> | --text-file <file|->] [--reply <post id>] [--request-id <id>]
  aos room read [--since <post id>] [--json]
  aos crew launch --name <name> --purpose <text> [--slot <role>=<harness>[:<model>[:<effort>]] …]
                  [--mission <role>=<text> …] [--location <id>] [--request-id <id>]
                  [--budget <dollars>] [--minutes <n>]
  aos crew propose --member <role> --mission-file <file|-> --why <text> [--model <id>] [--effort <e>]
  aos crew propose --task <text> --to <role> --why <text>
  aos crew propose --ask <question> --option <a> --option <b> [--option …] [--recommend <n>] [--why <text>]
  aos crew propose --remove <role> --why <text>
  aos crew propose --replace <role> [--mission-file <file|->] --why <text>
  aos trace health [--since 24h] [--vs 7d] | errors [--since 1h] | <trace-or-request-id>
  aos trace slow [--since 1h] [--by total] | since <cursor> | status | full [<min> | off]
                                                                       [--flush] [--json]
  aos pains [--json] [--wide] [--since 7d] [--until <ISO>] [--project <name|path|all>]
  aos resources [--json] [--since 7d]
Consultation JSON: {requestId,location,prompt,participants:[{harness,model,effort?}],timeoutMs?}.
Notes search prints one line per note (id, title, what it is about); read prints the note.
Prepare freezes the batch; the user approves it in Agents → Consultations. No automatic retries.
Mail: work is Outlook, personal is Gmail. profile prints where the user files mail; inbox prints
the inbox with each mail's id; decisions prints what the user kept and unticked before;
outside prints 100 mails out of the inbox under no label, and the token of the next page;
--filed reads all mail out of the inbox, with the labels on each; size counts threads exactly.
For work, outside reads every mail in the user's Outlook folders at once, with its folder.
Proposal JSON: {items:[{id,op:"move"|"trash"|"archive",folder?,newFolder?,reason}]};
archive and newFolder are Gmail only; in Outlook the user creates folders.
The server checks it and keeps it for the user, who reviews and applies it in Home.
Transcript: show prints a recording's text, one line per utterance; propose sends
{summary,items:[{kind:"decision"|"action"|"memory",text,owner?,dueOn?,at?}]} for the user to
accept or discard in the recording's tile.
Room and crew work for an agent of a crew. A post's first line names who must answer
(@role, @all, or @user) and says the point in one bold sentence: @web **Contract ready.** Those
named are woken now; the other members read it on their next wake. Answer what names you,
with --reply <post id>; stay silent on what names others. room post prints whom it woke and
who reads it later; room read prints the room, "for you" on posts that name you. Only the
lead proposes; the user decides in the room. --ask takes 2 to 6 options, --recommend <n>
marks one (1 is the first); the answer comes back in the room.
Crew launch starts a crew as the "New crew" dialog does, from any terminal: its Deck and room
open in Agentic OS. The first --slot is the lead (default lead=claude:opus:medium); the lead
alone proposes the members it needs. It runs where the calling agent's terminal does, unless
--location names another place (aos list shows them; a shell outside an agent needs it). An
agent of a crew cannot launch one: it proposes in its room. --budget (dollars at API prices) and
--minutes set the crew's budget, a challenge: the lead is told at 80 % and 100 %, nothing stops.
Trace reads the server's traces from data/telemetry.db (AGENTIC_OS_DATA sets the folder), also
while the server is down: health is the place to start (new errors, regressions against the
baseline, heaviest calls, waits with no span, event loop, space); errors groups failures by
route and cause; slow gives p50/p95 per route and per outside call (--by total: where the time
goes); an id prints the waterfall with each span's own time, its logs and its uncovered gaps.
Pains reads the observability register from the databases, also while the server is down: one
line per pain, worst first, with its figure, the change against the window before, the verdict
and the action. --until defaults to the last ingest; --json adds the ingest cursor a rerun needs.
Each line fits 160 columns; --wide adds what a figure covers and the worst project. --project
takes a project name as /usage shows it, or a path (. is the current repository); all is the
default. Run it from any folder by bin/aos's full path.
Resources reads the whole Mac now (two reads 2 s apart): memory and CPU per group, agents
named by harness and project, and the episodes of memory pressure. With the server down it still
answers, without telling agents apart, and says so. --since (Nd or an ISO time, default 7d)
sets the window of the text output, which counts its episodes and lists the newest 10; --json
lists every episode in the file.
AOS_AGENT_ID identifies the managed session; --agent <id> supports older sessions.
AOS_URL sets the server (default http://localhost:4317).
--machine <id> (or AOS_MACHINE) runs list, create, read, send, wait, stop and rm on another
machine of the hub's config, through the hub.`;

const OPTIONS = {
  agent: { type: "string" },
  machine: { type: "string" },
  "request-id": { type: "string" },
  "input-file": { type: "string" },
  path: { type: "string", multiple: true },
  reason: { type: "string" },
  harness: { type: "string" },
  location: { type: "string" },
  "prompt-file": { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  deck: { type: "string" },
  lines: { type: "string" },
  limit: { type: "string" },
  page: { type: "string" },
  filed: { type: "boolean" },
  source: { type: "string" },
  plain: { type: "boolean" },
  text: { type: "string" },
  "text-file": { type: "string" },
  member: { type: "string" },
  "mission-file": { type: "string" },
  name: { type: "string" },
  purpose: { type: "string" },
  slot: { type: "string", multiple: true },
  mission: { type: "string", multiple: true },
  budget: { type: "string" },
  minutes: { type: "string" },
  task: { type: "string" },
  remove: { type: "string" },
  replace: { type: "string" },
  ask: { type: "string" },
  option: { type: "string", multiple: true },
  recommend: { type: "string" },
  reply: { type: "string" },
  to: { type: "string" },
  why: { type: "string" },
  enter: { type: "boolean" },
  interrupt: { type: "boolean" },
  after: { type: "string" },
  "quiet-ms": { type: "string" },
  "timeout-ms": { type: "string" },
  until: { type: "string" },
  since: { type: "string" },
  project: { type: "string" },
  wide: { type: "boolean" },
  vs: { type: "string" },
  by: { type: "string" },
  json: { type: "boolean" },
  flush: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export const DEFAULT_WAIT_MS = 30_000;
const NOTES_LIMIT = 5;
// The search's snippet marks (control characters 2 and 3).
const MARKS = new RegExp(`[${String.fromCharCode(2, 3)}]`, "g");
type NoteHit = {
  id: string;
  source: string;
  title: string;
  description: string | null;
  snippet: string;
};

export type Io = {
  out: (s: string) => void;
  err: (s: string) => void;
  readFile: (path: string) => string;
};

const nodeIo: Io = {
  // Synchronous: process.exit would cut an async pipe write at 64-128 KiB.
  out: (s) => outTo(writeAll)(s),
  err: (s) => process.stderr.write(`${s}\n`),
  readFile: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
};

// Writes every byte to a file descriptor, waiting out a full pipe (EAGAIN) instead of dropping it.
export function writeAll(fd: number, s: string, write = writeSync) {
  let rest = Buffer.from(s);
  while (rest.length) {
    try {
      rest = rest.subarray(write(fd, rest));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EAGAIN") throw err;
      Bun.sleepSync(1);
    }
  }
}

// A reader that closed early (`| head`) took what it wanted: not a failed command.
export const outTo = (write: (fd: number, s: string) => void) => (s: string) => {
  try {
    write(1, `${s}\n`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPIPE") throw err;
  }
};

class Usage extends Error {}

// `aos crew launch`: the body of the "New crew" dialog, built from flags. The body is checked
// against the server's own schema (CrewInput) before the request, so a usage error names the flag.
async function launchCrew(
  v: { [k: string]: string | boolean | string[] | undefined },
  io: Io,
  api: ReturnType<typeof client>,
): Promise<number> {
  const name = typeof v.name === "string" ? v.name.trim() : "";
  const purpose = typeof v.purpose === "string" ? v.purpose.trim() : "";
  if (!name || !purpose) throw new Usage("crew launch needs --name and --purpose");
  const missions = new Map<string, string>();
  for (const m of (v.mission as string[] | undefined) ?? []) {
    const at = m.indexOf("=");
    const role = m.slice(0, at);
    const text = m.slice(at + 1).trim();
    if (at < 1 || !text) throw new Usage(`--mission takes <role>=<text>: ${m}`);
    if (missions.has(role)) throw new Usage(`two --mission for @${role}`);
    missions.set(role, text);
  }
  const given = (v.slot as string[] | undefined) ?? [];
  const slots = (given.length ? given : ["lead=claude:opus:medium"]).map((s) => {
    const at = s.indexOf("=");
    const role = s.slice(0, at);
    // A model id may hold ":" (qwen3:8b): a last part of letters only is the effort, and Slot
    // checks it; any other last part belongs to the model.
    const [harness, ...rest] = s.slice(at + 1).split(":");
    const effort = rest.length > 1 && /^[a-z]+$/.test(rest.at(-1) ?? "") ? rest.pop() : undefined;
    const model = rest.join(":");
    const mission = missions.get(role);
    const slot = Slot.safeParse({
      role,
      harness,
      ...(model && { model }),
      ...(effort && { effort }),
      ...(mission && { mission }),
    });
    if (at < 1 || !slot.success)
      throw new Usage(
        `--slot takes <role>=<harness>[:<model>[:<effort>]]: ${s}${slot.success ? "" : ` (${slot.error.issues[0]?.message})`}`,
      );
    return slot.data;
  });
  for (const role of missions.keys())
    if (!slots.some((s) => s.role === role)) throw new Usage(`--mission names no --slot: ${role}`);
  // A flag left out is no part of the budget; a word that is no number is refused by CrewBudget.
  const number = (flag: string) =>
    typeof v[flag] === "string" ? Number((v[flag] as string).replace(/^\$/, "")) : undefined;
  const usd = number("budget");
  const minutes = number("minutes");
  const input = CrewInput.omit({ location: true }).safeParse({
    requestId: (v["request-id"] as string | undefined) ?? crypto.randomUUID(),
    name,
    purpose,
    slots,
    ...((usd !== undefined || minutes !== undefined) && {
      budget: {
        ...(usd !== undefined && { usd }),
        ...(minutes !== undefined && { minutes }),
      },
    }),
  });
  if (!input.success) {
    const issue = input.error.issues[0];
    throw new Usage(`crew launch: ${issue?.path.join(".") || "body"}: ${issue?.message}`);
  }
  let location = typeof v.location === "string" ? v.location : undefined;
  if (!location) {
    const me = (await api("GET", "/api/coordination/self")) as {
      terminal: { location?: string } | null;
    };
    location = me.terminal?.location;
    if (!location)
      throw new Usage(
        "crew launch needs --location outside an agent's terminal (aos list shows them)",
      );
  }
  const crew = (await api("POST", "/api/crews", { ...input.data, location })) as {
    id: string;
    name: string;
    status: string;
  };
  io.out(
    `launched crew ${crew.id} "${crew.name}" in ${location} · ${crew.status} · ${slots.map((s) => `@${s.role}`).join(", ")}\nIts Deck and room are open in Agentic OS; the user decides there.`,
  );
  return 0;
}
class Failed extends Error {}
// The server did not answer at all: down, or restarting.
class Unreachable extends Failed {}

export async function run(argv: string[], env: Record<string, string | undefined>, io = nodeIo) {
  const base = env.AOS_URL ?? "http://localhost:4317";
  // Claude's hook (ask-hook.ts), before any option or machine check: whatever happens, it
  // exits 0, since another code would be Claude's to act on.
  if (argv[0] === "ask-hook") {
    try {
      await askHook(io.readFile("-"), env.AOS_AGENT_ID, {
        api: client(base, env.AOS_AGENT_ID, ""),
        unreachable: (err) => err instanceof Unreachable,
        out: io.out,
      });
    } catch {}
    return 0;
  }
  try {
    return await dispatch(argv, base, io, env);
  } catch (err) {
    if (err instanceof Usage) {
      io.err(`aos: ${err.message}\n${USAGE}`);
      return 2;
    }
    io.err(`aos: ${(err as Error).message}`);
    return 1;
  }
}

// What another machine runs through the hub's door; coordination and notes stay on this one,
// where the agent's own identity is.
const ON_MACHINE = new Set(["list", "create", "read", "send", "wait", "stop", "rm"]);

async function dispatch(
  argv: string[],
  base: string,
  io: Io,
  env: Record<string, string | undefined>,
): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    throw new Usage((err as Error).message);
  }
  const { values: v, positionals } = parsed;
  const [command, id, ...extra] = positionals;
  if (v.help || command === "help" || !command) {
    io.out(USAGE);
    return v.help || command === "help" ? 0 : 2;
  }
  const machine = v.machine ?? env.AOS_MACHINE ?? "";
  if (machine && !ON_MACHINE.has(command))
    throw new Usage(`--machine works with ${[...ON_MACHINE].join(", ")}`);
  const api = client(base, v.agent ?? env.AOS_AGENT_ID, machine);
  const print = (data: unknown) => io.out(JSON.stringify(data, null, 2));
  const needId = () => {
    if (!id || extra.length) throw new Usage(`${command} takes one terminal id`);
    return encodeURIComponent(id);
  };

  switch (command) {
    case "capabilities":
    case "self":
    case "coordination":
      print(
        await api("GET", `/api/coordination${command === "coordination" ? "" : `/${command}`}`),
      );
      return 0;
    case "context":
      print(
        await api(
          "POST",
          "/api/coordination/context",
          v["input-file"] ? JSON.parse(io.readFile(v["input-file"])) : {},
        ),
      );
      return 0;
    case "reservations":
      print(((await api("GET", "/api/coordination")) as { reservations: unknown }).reservations);
      return 0;
    case "reserve":
      if (!v.location || !v.path?.length || !v.reason)
        throw new Usage("reserve needs --location, --path and --reason");
      print(
        await api("POST", "/api/coordination/reservations", {
          location: v.location,
          paths: v.path,
          reason: v.reason,
        }),
      );
      return 0;
    case "release":
      print(await api("DELETE", `/api/coordination/reservations/${needId()}`, {}));
      return 0;
    case "events": {
      if (v.after === undefined) throw new Usage("events needs --after");
      const timeoutMs =
        v["timeout-ms"] === undefined
          ? 30_000
          : Math.min(int(v["timeout-ms"], "--timeout-ms"), MAX_WAIT_MS);
      print(
        await api(
          "POST",
          "/api/coordination/wait",
          { after: int(v.after, "--after"), timeoutMs },
          timeoutMs,
        ),
      );
      return 0;
    }
    case "message":
    case "consult": {
      const resource = command === "message" ? "messages" : "consultations";
      const target = extra[0];
      const path = `/api/coordination/${resource}`;
      if (id === "list") {
        print(((await api("GET", "/api/coordination")) as Record<string, unknown>)[resource]);
        return 0;
      }
      if (id === "get" && target) {
        print(await api("GET", `${path}/${encodeURIComponent(target)}`));
        return 0;
      }
      if (command === "message" && (id === "send" || id === "reply") && target) {
        const text = textOf(v, io, "message");
        const parent =
          id === "reply"
            ? ((await api("GET", `${path}/${encodeURIComponent(target)}`)) as { from: string })
            : null;
        print(
          await api("POST", path, {
            requestId: v["request-id"] ?? crypto.randomUUID(),
            to: parent?.from ?? target,
            text,
            ...(parent && { replyTo: target }),
          }),
        );
        return 0;
      }
      if (command === "consult" && id === "prepare" && v["input-file"]) {
        print(await api("POST", path, JSON.parse(io.readFile(v["input-file"])), 100_000));
        return 0;
      }
      if (command === "consult" && id === "cancel" && target) {
        print(await api("POST", `${path}/${encodeURIComponent(target)}/cancel`, {}));
        return 0;
      }
      if (command === "consult" && id === "followup" && target && v["input-file"]) {
        print(
          await api(
            "POST",
            `${path}/${encodeURIComponent(target)}/followup`,
            JSON.parse(io.readFile(v["input-file"])),
          ),
        );
        return 0;
      }
      throw new Usage(`invalid ${command} command; see aos help`);
    }
    case "room":
    case "crew": {
      if (command === "crew" && id === "launch") {
        if (extra.length) throw new Usage("invalid crew command; see aos help");
        return await launchCrew(v, io, api);
      }
      // The crew is the calling agent's own: the server finds it from AOS_AGENT_ID.
      if (extra.length) throw new Usage(`invalid ${command} command; see aos help`);
      const room = command === "room" && (id === "post" || id === "read");
      if (!room && !(command === "crew" && id === "propose"))
        throw new Usage(`invalid ${command} command; see aos help`);
      // Every usage error before the first request.
      const text = id === "post" ? textOf(v, io, "room post") : undefined;
      let proposal: Record<string, unknown> | undefined;
      if (command === "crew") {
        const kinds = [v.member, v.task, v.ask, v.remove, v.replace].filter(
          (k) => k !== undefined,
        ).length;
        if (kinds !== 1)
          throw new Usage(
            "crew propose needs one of --member, --task, --ask, --remove or --replace",
          );
        if (!v.why && v.ask === undefined) throw new Usage("crew propose needs --why");
        const options = v.option ?? [];
        if (v.ask !== undefined && (options.length < 2 || options.length > 6))
          throw new Usage("crew propose --ask needs 2 to 6 --option");
        if (v.member !== undefined && !v["mission-file"])
          throw new Usage("crew propose --member needs --mission-file");
        if (v.task !== undefined && !v.to) throw new Usage("crew propose --task needs --to");
        const recommend = v.recommend === undefined ? undefined : int(v.recommend, "--recommend");
        if (
          recommend !== undefined &&
          (v.ask === undefined || recommend < 1 || recommend > options.length)
        )
          throw new Usage("--recommend names one of the --ask options, 1 for the first");
        proposal =
          v.member !== undefined
            ? {
                kind: "member",
                role: v.member,
                mission: io.readFile(v["mission-file"] as string),
                ...(v.model && { model: v.model }),
                ...(v.effort && { effort: v.effort }),
                why: v.why,
              }
            : v.task !== undefined
              ? { kind: "task", to: v.to, text: v.task, why: v.why }
              : v.remove !== undefined
                ? { kind: "remove", role: v.remove, why: v.why }
                : v.replace !== undefined
                  ? {
                      kind: "replace",
                      role: v.replace,
                      ...(v["mission-file"] && {
                        mission: io.readFile(v["mission-file"] as string),
                      }),
                      why: v.why,
                    }
                  : {
                      kind: "ask",
                      question: v.ask,
                      options,
                      ...(recommend && { recommend: recommend - 1 }),
                      ...(v.why && { why: v.why }),
                    };
      }
      const me = (await api("GET", "/api/crews/self")) as { crew: string; role: string };
      const path = `/api/crews/${encodeURIComponent(me.crew)}`;
      const requestId = v["request-id"] ?? crypto.randomUUID();
      if (id === "post") {
        const body = { requestId, text, ...(v.reply && { replyTo: v.reply }) };
        const posted = (await api("POST", `${path}/posts`, body)) as {
          id: string;
          reached?: string[];
          later?: string[];
          unmatched?: string[];
          unread?: string[];
        };
        // A server older than this CLI answers without `reached`: say nothing rather than "nobody".
        const roles = (rs: string[]) => rs.map((r) => `@${r}`).join(", ");
        const reached = posted.reached;
        const where = !reached
          ? ""
          : reached.length
            ? ` · wakes: ${roles(reached)}`
            : " · wakes nobody";
        const later = posted.later?.length
          ? ` · reads it on next wake: ${roles(posted.later)}`
          : "";
        io.out(
          [
            `posted ${posted.id}${where}${later}`,
            ...(posted.unmatched ?? []).map((r) => `no member is @${r} yet`),
            // Sent anyway: the warning says what crossed it, so a stale answer gets fixed.
            ...(posted.unread?.length
              ? [
                  `unread posts to you were waiting: ${posted.unread.join(", ")}. Read them (room read) and correct this post if they change it.`,
                ]
              : []),
          ].join("\n"),
        );
        return 0;
      }
      if (id === "read") {
        // Pasted images come back as the files they are, which the agent can open.
        const since = v.since ? `&since=${encodeURIComponent(v.since)}` : "";
        const view = (await api("GET", `${path}?paths=1${since}`)) as RoomView;
        if (v.json) print(view);
        else io.out(roomText(view, me.role));
        return 0;
      }
      print(await api("POST", `${path}/proposals`, { requestId, proposal }));
      return 0;
    }
    case "notes": {
      // Notes and memories of every project: search first, then read the ones that fit.
      const arg = extra.join(" ");
      if (id === "search" && arg) {
        const limit = v.limit === undefined ? NOTES_LIMIT : int(v.limit, "--limit");
        const { hits } = (await api("GET", `/api/memory/search?q=${encodeURIComponent(arg)}`)) as {
          hits: NoteHit[];
        };
        const shown = hits.filter((h) => !v.source || h.source === v.source).slice(0, limit);
        if (!shown.length) io.err("aos: no notes match");
        for (const h of shown) {
          const about = (h.description ?? h.snippet).replace(MARKS, "").replace(/\s+/g, " ").trim();
          io.out(`${h.id}\t${h.title}: ${about}`);
        }
        return 0;
      }
      if (id === "read" && extra.length === 1) {
        const path = `/api/memory/doc?id=${encodeURIComponent(arg)}`;
        io.out(((await api("GET", path)) as { doc: { body: string } }).doc.body);
        return 0;
      }
      throw new Usage("notes search <words> or notes read <id>");
    }
    case "mail": {
      // The mail categorizer: read where the user files mail and what the inbox holds, then
      // propose. Nothing here changes mail: only the user applies, from Home.
      const account = extra[0];
      if (extra.length !== 1 || (account !== "work" && account !== "personal"))
        throw new Usage("mail profile|inbox|outside|size|decisions|propose <work|personal>");
      const work = account === "work";
      // A cold read of every Outlook folder, or the Gmail profile within its quota, takes minutes.
      // The inbox is read fresh: the server's kept copy may be from before Home was closed,
      // and the proposal is checked against the copy this read leaves.
      const read = async (path: string) => {
        const data = (await api("GET", path, undefined, 300_000)) as { disabled?: boolean };
        if (data.disabled) throw new Failed(`${work ? "Outlook" : "Google"} is off in Agentic OS`);
        return data;
      };
      if (id === "profile") {
        print(await read(work ? "/api/mac/outlook/folders" : "/api/google/cleanup/profile"));
        return 0;
      }
      if (id === "size") {
        print(await read(`/api/mail/${account}/size`));
        return 0;
      }
      if (id === "outside") {
        const params = new URLSearchParams({
          ...(v.page && { page: v.page }),
          ...(v.filed && { filed: "1" }),
        });
        const query = params.size > 0 ? `?${params}` : "";
        const { threads, next, total } = (await read(`/api/mail/${account}/outside${query}`)) as {
          threads: {
            id: string;
            from: string;
            subject: string | null;
            at: string;
            unread: boolean;
            labels: string[];
          }[];
          next: string | null;
          total: number;
        };
        print({
          total,
          next,
          mails: threads.map(({ id, from, subject, at, unread, labels }) => ({
            id,
            from,
            subject,
            at,
            unread,
            ...((v.filed || work) && { labels }),
          })),
        });
        return 0;
      }
      if (id === "decisions") {
        print(await api("GET", `/api/mail/${account}/decisions`));
        return 0;
      }
      if (id === "inbox" && work) {
        const { total, messages } = (await read("/api/mac/outlook/inbox?fresh=1")) as {
          total: number;
          messages: {
            messageId: string;
            from: string;
            subject: string | null;
            at: string;
            unread: boolean;
            flagged: boolean;
          }[];
        };
        print({
          total,
          mails: messages.map(({ messageId, from, subject, at, unread, flagged }) => ({
            id: messageId,
            from,
            subject,
            at,
            unread,
            flagged,
          })),
        });
        return 0;
      }
      if (id === "inbox") {
        const { total, threads } = (await read("/api/google/inbox?fresh=1")) as {
          total: number;
          threads: {
            id: string;
            from: string;
            subject: string | null;
            at: string;
            unread: boolean;
            starred: boolean;
            snippet: string;
          }[];
        };
        print({
          total,
          mails: threads.map(({ id, from, subject, at, unread, starred, snippet }) => ({
            id,
            from,
            subject,
            at,
            unread,
            starred,
            snippet,
          })),
        });
        return 0;
      }
      if (id === "propose") {
        if (!v["input-file"]) throw new Usage("mail propose needs --input-file");
        const { proposal } = (await api(
          "POST",
          `/api/mail/${account}/proposals`,
          JSON.parse(io.readFile(v["input-file"])),
          90_000,
        )) as { proposal: { id: number; items: unknown[] } };
        print({
          proposal: proposal.id,
          items: proposal.items.length,
          next: "The user reviews and applies it in Home; nothing has moved.",
        });
        return 0;
      }
      throw new Usage("mail profile|inbox|outside|size|decisions|propose <work|personal>");
    }
    case "transcript": {
      // A meeting's review: read the text, then propose. The user decides each item in the tile.
      if (!id || extra.length !== 1) throw new Usage("transcript show|propose <id>");
      const path = `/api/transcripts/${encodeURIComponent(extra[0] as string)}`;
      if (id === "show") {
        const { transcript } = (await api("GET", path)) as {
          transcript: { status: string; markdown: string };
        };
        if (transcript.status !== "ready") io.err(`aos: the transcript is ${transcript.status}`);
        io.out(transcript.markdown);
        return 0;
      }
      if (id === "propose") {
        if (!v["input-file"]) throw new Usage("transcript propose needs --input-file");
        const { proposals } = (await api(
          "POST",
          `${path}/proposals`,
          JSON.parse(io.readFile(v["input-file"])),
        )) as { proposals: { items: { kind: string }[] } };
        const count = (kind: string) => proposals.items.filter((i) => i.kind === kind).length;
        print({
          decisions: count("decision"),
          actions: count("action"),
          memories: count("memory"),
          next: "The user accepts or discards each item in the meeting's tile; nothing is saved yet.",
        });
        return 0;
      }
      throw new Usage("transcript show|propose <id>");
    }
    case "list":
      if (id) throw new Usage("list takes no arguments");
      print(((await api("GET", "/api/terminals")) as { terminals: unknown }).terminals);
      return 0;
    case "create": {
      if (id) throw new Usage("create takes no positional arguments");
      if (!v.harness || !v.location) throw new Usage("create needs --harness and --location");
      const body = {
        requestId: v["request-id"] ?? crypto.randomUUID(),
        harness: v.harness,
        location: v.location,
        prompt: v["prompt-file"] === undefined ? undefined : io.readFile(v["prompt-file"]),
        model: v.model,
        effort: v.effort,
        deck: v.deck,
      };
      const made = (await api("POST", "/api/terminals", body)) as {
        terminal: object;
        deck?: string | null;
      };
      // Where its tile went: null is outside the decks.
      print({ ...made.terminal, deck: made.deck ?? null });
      return 0;
    }
    case "read": {
      const path = `/api/terminals/${needId()}/text`;
      const lines = v.lines === undefined ? "" : `?lines=${int(v.lines, "--lines")}`;
      const screen = (await api("GET", path + lines)) as { text: string };
      if (v.plain) io.out(screen.text);
      else print(screen);
      return 0;
    }
    case "send": {
      const path = `/api/terminals/${needId()}/send`;
      if (v.text !== undefined && v["text-file"] !== undefined)
        throw new Usage("--text or --text-file, not both");
      const text = v["text-file"] === undefined ? v.text : io.readFile(v["text-file"]);
      print(await api("POST", path, { text, enter: v.enter, interrupt: v.interrupt }));
      return 0;
    }
    case "wait": {
      const terminal = needId();
      let after = v.after === undefined ? undefined : int(v.after, "--after");
      const quietMs = v["quiet-ms"] === undefined ? undefined : int(v["quiet-ms"], "--quiet-ms");
      const total =
        v["timeout-ms"] === undefined ? DEFAULT_WAIT_MS : int(v["timeout-ms"], "--timeout-ms");
      let left = total;
      // The server holds one wait for MAX_WAIT_MS at most, and the hub relays a worker's for
      // less; a longer one is several in a row.
      const slice = machine ? Math.min(MAX_WAIT_MS, PROXY_WRITE_MS - 10_000) : MAX_WAIT_MS;
      // Quiet output is not a finished command: with --until, waiting goes on until the text
      // is on the screen, the terminal exits or the time runs out.
      for (;;) {
        const timeoutMs = Math.min(left, slice);
        const started = Date.now();
        const result = (await api(
          "POST",
          `/api/terminals/${terminal}/wait`,
          { after, quietMs, timeoutMs },
          timeoutMs,
        )) as { reason: string; seq: number };
        // A timed-out wait used its whole slice; a quiet one only what it took.
        left -= result.reason === "timeout" ? timeoutMs : Date.now() - started;
        let found: boolean | undefined;
        if (v.until !== undefined) {
          const path = `/api/terminals/${terminal}/text?lines=${MAX_READ_LINES}`;
          found = ((await api("GET", path)) as { text: string }).text.includes(v.until);
        }
        const done = found ?? result.reason !== "timeout";
        if (done || result.reason === "exit" || left <= 0) {
          print(found === undefined ? result : { ...result, found });
          return done ? 0 : 3;
        }
        // Quiet but not there yet: the next wait needs output newer than this.
        if (result.reason === "idle") after = result.seq;
      }
    }
    case "stop":
      print(await api("POST", `/api/terminals/${needId()}/stop`, {}));
      return 0;
    case "rm":
      print(await api("DELETE", `/api/terminals/${needId()}`, {}));
      return 0;
    case "trace": {
      if (
        !id ||
        extra.length > (id === "since" || id === "full" ? 1 : 0) ||
        (id === "since" && !extra[0])
      )
        throw new Usage("trace takes health, errors, slow, since <cursor>, status, full or an id");
      // Loaded here: the other commands never pay for the trace reader.
      const { trace } = await import("./aos-trace.ts");
      try {
        return await trace(
          {
            sub: id,
            arg: extra[0],
            since: v.since,
            vs: v.vs,
            by: v.by,
            json: v.json,
            flush: v.flush,
          },
          api,
          io.out,
        );
      } catch (err) {
        throw new Failed((err as Error).message);
      }
    }
    case "pains": {
      if (id || extra.length)
        throw new Usage(
          "pains takes no argument, only --json, --wide, --since, --until, --project",
        );
      // Loaded here, as trace: the other commands never pay for the measures.
      const { runPains } = await import("./aos-pains.ts");
      try {
        return await runPains(
          { since: v.since, until: v.until, json: v.json, wide: v.wide, project: v.project },
          io.out,
        );
      } catch (err) {
        throw new Failed((err as Error).message);
      }
    }
    case "resources": {
      if (id || extra.length) throw new Usage("resources takes no argument, only --json, --since");
      // Loaded here, as pains: the other commands never pay for the machine read.
      const { runResources, parseTerminals } = await import("./aos-resources.ts");
      // A frozen server must not hold up the machine read: it matters most when the Mac is short.
      const list = async () =>
        parseTerminals(
          (
            (await Promise.race([
              api("GET", "/api/terminals"),
              Bun.sleep(3000).then(() => {
                throw new Failed("terminal list timed out");
              }),
            ])) as { terminals: unknown }
          ).terminals,
        );
      try {
        return await runResources({ since: v.since, json: v.json }, io.out, list);
      } catch (err) {
        throw new Failed((err as Error).message);
      }
    }
    default:
      throw new Usage(`unknown command: ${command}`);
  }
}

// --text or --text-file (- reads stdin), exactly one.
function textOf(v: { text?: string; "text-file"?: string }, io: Io, what: string) {
  if (v.text !== undefined && v["text-file"] !== undefined)
    throw new Usage("--text or --text-file, not both");
  const text = v["text-file"] === undefined ? v.text : io.readFile(v["text-file"]);
  if (!text) throw new Usage(`${what} needs --text or --text-file`);
  return text;
}

type RoomView = {
  name: string;
  status: string;
  members: { role: string; terminalState: string | null; state: string }[];
  posts: {
    id: string;
    fromRole: string;
    kind: string;
    text: string;
    deliveries: { role: string }[];
    // Absent on posts from before the room said who must answer.
    addressed?: string[];
    replyTo?: string;
  }[];
};
// The room as an agent reads it: who is in it, then each post with its id for --since.
export function roomText(view: RoomView, me: string) {
  const members = view.members
    .map((m) => `@${m.role}${m.role === me ? " (you)" : ""} ${m.terminalState ?? m.state}`)
    .join(", ");
  const posts = view.posts.map((p) => {
    // Who must answer, not who was woken: the lead woken by a pile of posts is no addressee.
    const named = addressedOfPost(p);
    const to = named.length ? ` → ${named.map((r) => `@${r}`).join(", ")}` : "";
    const kind = p.kind === "post" ? "" : ` (${p.kind})`;
    const forYou = named.some((r) => r === me || r === "all") ? " (for you)" : "";
    const reply = p.replyTo ? ` ↳ ${p.replyTo}` : "";
    return `[${p.id}] @${p.fromRole}${to}${kind}${reply}${forYou}\n${p.text}`;
  });
  return [`Room "${view.name}" · ${view.status} · ${members}`, ...posts].join("\n\n");
}

function int(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Usage(`${flag} must be a whole number`);
  return n;
}

// The app's guard wants its own Origin and a JSON body type on every write.
function client(base: string, agent: string | undefined, machine: string) {
  const origin = new URL(base).origin;
  return async (method: string, path: string, body?: unknown, waitMs = 0) => {
    let res: Response;
    try {
      res = await fetch(`${origin}${machinePath(path, machine)}`, {
        method,
        headers: {
          ...(agent && { "x-aos-agent-id": agent }),
          ...(body === undefined ? {} : { origin, "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(waitMs + 30_000),
        // Bun's fetch gives up on its own after about 6 minutes without a byte, whatever the
        // signal says: a held ask was dropped and sent again under a new id each time.
        timeout: false,
      });
    } catch (err) {
      throw new Unreachable(`cannot reach ${origin}: ${(err as Error).message}`);
    }
    // A body that is JSON `null` (a worker mid-restart) reads like no body at all.
    const data = ((await res.json().catch(() => null)) ?? {}) as {
      error?: string;
      detail?: unknown;
    };
    if (!res.ok) {
      const detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
      throw new Failed(
        `${res.status} ${data.error ?? res.statusText}${detail ? `: ${detail}` : ""}`,
      );
    }
    return data;
  };
}

if (import.meta.main) process.exit(await run(process.argv.slice(2), process.env));
