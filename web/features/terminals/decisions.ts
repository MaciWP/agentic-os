import { plural, t as tx } from "../../i18n.ts";
import { phaseOf, subagentAsks } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";

// What waits on the user's decision: the Canvas grows its card to answer there
// (canvas-decision.tsx), and the view switch counts them. A terminal decides when its phase
// asks (a question, a permission, a decision in prose), or when its hook brought a question or
// a plan while the phase still reads working: Claude writes its dialog before its transcript
// says it waits (canvas-controls.tsx reads it the same).
// A permission only a subagent asks is none of these: no dialog is on the agent's screen, so
// keys would land on its work. Its card says where it is answered (canvas-card.tsx).
export const decides = (t: TerminalInfo) =>
  (phaseOf(t).key === "asks" && !subagentAsks(t)) ||
  (t.state === "running" && t.agent?.ask !== undefined && t.agent.ask.kind !== "decision");

// When it last wrote: a dialog that waits writes nothing, so this is about when it asked.
const lastAt = (t: TerminalInfo) => Date.parse(t.lastOutputAt ?? t.startedAt) || 0;

// The newest first, as "Next" goes (his call 2026-10-27), by when each one last wrote: the same
// order in every tab and after a reload, which the alerts' order is not. Ties keep the list's.
export const decisionList = (terminals: readonly TerminalInfo[]) =>
  terminals.filter(decides).sort((a, b) => lastAt(b) - lastAt(a));

// Where "send and go to next" goes once `id` is answered: the one below it, or above it at the
// end of the list; none when it was the last. The answered ones (`gone`: `id`, or every agent of
// a group answered together) may still be listed until the server says they carry on, so they
// are never the answer.
export function nextAfter(
  list: readonly TerminalInfo[],
  id: string,
  gone: ReadonlySet<string> = new Set([id]),
): string | null {
  const open = (t: TerminalInfo) => !gone.has(t.id);
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return list.find(open)?.id ?? null;
  return (list.slice(i + 1).find(open) ?? list.slice(0, i).findLast(open))?.id ?? null;
}

// J and K: the next or previous one, wrapping, from the one shown.
export function stepFrom(list: readonly TerminalInfo[], id: string | null, by: 1 | -1) {
  if (!list.length) return null;
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return list[0]?.id ?? null;
  return list[(i + by + list.length) % list.length]?.id ?? null;
}

// What it asks, in a few words: its kind and one plain line, without Markdown's marks.
export function askLine(t: TerminalInfo): { kind: string; text: string } {
  const line = askOf(t);
  return { ...line, text: line.text.replace(/\*\*|__|`/g, "") };
}
function askOf(t: TerminalInfo): { kind: string; text: string } {
  const a = t.agent;
  const ask = a?.ask;
  if (ask?.kind === "question") {
    const n = ask.questions.length;
    return {
      kind: plural(n, { one: "Question", other: "{n} questions" }, { n }),
      text: ask.questions[0]?.question ?? "",
    };
  }
  if (ask?.kind === "plan") return { kind: tx("Plan to approve"), text: tx("Approve the plan?") };
  if (ask?.kind === "decision")
    return { kind: tx("Decision in prose"), text: a?.question ?? a?.lastMessage ?? "" };
  if (a?.asks === "permission") return { kind: tx("Permission"), text: a.question ?? "" };
  return { kind: tx("Question"), text: a?.question ?? "" };
}
