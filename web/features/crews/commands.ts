import { t as tx } from "../../i18n.ts";
import { phaseOf } from "../terminals/panel.tsx";
import type { TerminalInfo } from "../terminals/queries.ts";
import type { CrewView } from "./queries.ts";

// The room box's "/" commands (docs/adr/0017-crews.md, 2026-11-25): run from the box and never
// posted. Each names what it takes and what happens; `plan` turns a line into one action or the
// reason it does nothing, so a refusal sends nothing anywhere.

export type RoomCommand = { name: string; arg: string; hint: string; tag?: string };

export const ROOM_COMMANDS: readonly RoomCommand[] = [
  { name: "interrupt", arg: "@role|all", hint: tx("Interrupt a member, or everyone") },
  { name: "dm", arg: "@role text", hint: tx("Message one member in its terminal; not posted") },
  { name: "open", arg: "@role", hint: tx("Open a member's pane") },
  {
    name: "compact",
    arg: "@role",
    hint: tx("Compact a Claude member's context"),
    tag: tx("when free"),
  },
  {
    name: "context",
    arg: "@role",
    hint: tx("Show a Claude member's context in its terminal"),
    tag: tx("opens terminal"),
  },
  { name: "approve-all", arg: "", hint: tx("Arm “Approve all members”"), tag: tx("you confirm") },
  { name: "stop", arg: "", hint: tx("Arm “Stop crew”"), tag: tx("you confirm") },
];

// The command word being typed: the box starts with "/" and has no space yet.
export const commandWord = (text: string) => /^\/([a-z-]*)$/.exec(text)?.[1];

export const commandMatches = (word: string) =>
  ROOM_COMMANDS.filter((c) => c.name.startsWith(word));

// Whether the box holds a command line rather than a post: a bare "/word" first, so a post that
// starts with a path ("/tmp/out.log has the trace") is still posted.
export const isCommand = (text: string) => /^\/[a-z][a-z-]*(?:\s|$)/.test(text);

export type Planned =
  | { kind: "interrupt"; terminals: string[] }
  | { kind: "send"; terminal: string; text: string; opens?: "terminal" }
  | { kind: "open"; terminal: string }
  | { kind: "arm"; what: "approve" | "stop" }
  | { kind: "refused"; why: string };

const refuse = (why: string): Planned => ({ kind: "refused", why });

export function plan(
  line: string,
  crew: Pick<CrewView, "members">,
  terminals: readonly TerminalInfo[],
): Planned {
  const word = line.trim().split(/\s/)[0] ?? "";
  const command = ROOM_COMMANDS.find((c) => `/${c.name}` === word);
  if (!command) return refuse(tx("No room command is {word}", { word }));
  const usage = tx("Use /{name} {arg}", { name: command.name, arg: command.arg }).trim();
  const m = /^\/[a-z-]+(?:\s+@([a-z0-9-]+))?(?:\s+([\s\S]*))?$/.exec(line.trim());
  if (!m) return refuse(usage);
  const role = m[1];
  const rest = (m[2] ?? "").trim();
  if (command.arg === "")
    return rest || role ? refuse(usage) : { kind: "arm", what: armOf(command) };
  if (!role) return refuse(usage);
  const live = crew.members.filter((x) => x.terminalId && x.terminalState === "running");
  if (command.name === "interrupt") {
    if (rest) return refuse(usage);
    if (role === "all")
      return live.length
        ? { kind: "interrupt", terminals: live.flatMap((x) => x.terminalId ?? []) }
        : refuse(tx("No member is running"));
  }
  const member = crew.members.find((x) => x.role === role);
  if (!member) return refuse(tx("No member is @{role}", { role }));
  if (!member.terminalId) return refuse(tx("@{role} has not started yet", { role }));
  if (command.name === "open")
    return rest ? refuse(usage) : { kind: "open", terminal: member.terminalId };
  if (!live.includes(member)) return refuse(tx("@{role} is not running", { role }));
  const t = terminals.find((x) => x.id === member.terminalId);
  if (command.name === "interrupt") return { kind: "interrupt", terminals: [member.terminalId] };
  if (command.name === "dm") {
    if (!rest) return refuse(usage);
    if (t && phaseOf(t).key === "asks")
      return refuse(tx("@{role} asks you something: answer it first", { role }));
    return { kind: "send", terminal: member.terminalId, text: rest };
  }
  // compact, context: Claude's own commands, only between turns, as the reader runs them.
  if (rest) return refuse(usage);
  if (member.harness !== "claude")
    return refuse(tx("/{name} is for Claude members", { name: command.name }));
  if (!t || phaseOf(t).key !== "turn")
    return refuse(
      tx("/{name} runs when @{role} is free; nothing was sent", { name: command.name, role }),
    );
  return {
    kind: "send",
    terminal: member.terminalId,
    text: `/${command.name}`,
    ...(command.name === "context" && { opens: "terminal" as const }),
  };
}

const armOf = (c: RoomCommand) => (c.name === "stop" ? "stop" : "approve");
