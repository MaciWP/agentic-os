import type { TerminalKey } from "./terminals.ts";

// The keys that stop what a terminal is doing now, or null when nothing should be sent. An
// agent's turn stops with Esc (Claude says "esc to interrupt"); Ctrl+C there would ask to quit.
// A shell's command stops with Ctrl+C. An agent known to be idle or asking has no turn to stop,
// and an Esc into a question would dismiss it.
// ponytail: Codex reads `working` while it waits on a permission (contract.ts), where Esc
// declines it, and Grok records no state: neither is interrupted from here until its key is
// checked by hand in its TUI.
export function keysFor(t: Stoppable): TerminalKey[] | null {
  return stopRefusal(t) ? null : t.harness === "shell" ? ["ctrl-c"] : ["esc"];
}

type Stoppable = {
  harness: string;
  agent?: {
    state: "working" | "needs_you" | null;
    asks?: string;
    // What its hook holds for leave to run a tool; `sub` null is the agent's own.
    permits?: readonly { sub: string | null }[];
  } | null;
};

// Why a terminal is not interrupted now, in words a group's report shows, or null when it is.
export function stopRefusal(t: Stoppable): string | null {
  if (t.harness === "shell") return null;
  if (t.harness === "codex") return "Codex's interrupt key is not checked yet";
  if (t.harness !== "claude") return "this kind of terminal is not interrupted from here";
  // Its own permission through the hook is on its screen before its state says it asks: an Esc
  // there is a "no". A subagent's shows no dialog, so the Esc still stops the agent's turn.
  if (t.agent?.asks || t.agent?.permits?.some((p) => p.sub === null))
    return "it is waiting for your answer";
  if (!t.agent?.state) return "it is not known whether it is at work";
  return t.agent.state === "working" ? null : "it is not at work";
}
