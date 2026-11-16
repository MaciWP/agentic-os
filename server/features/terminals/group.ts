import { keysFor, stopRefusal } from "../../../shared/interrupt.ts";
import { type ASK_KEY_NAMES, TERMINAL_KEYS, type TerminalKey } from "../../../shared/terminals.ts";
import { log } from "../../log.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";

// What the Canvas does to several terminals at once. Each terminal is read again here, just
// before its keys go, and skipped with its reason unless it still is what the user saw: the
// answer reaches only a Claude still asking the very same thing, the interrupt only a terminal
// still at work.
export type GroupResult = { sent: string[]; skipped: { id: string; reason: string }[] };
type Writer = Pick<Terminals, "get" | "write">;

// `keysOf` gives the keys for a terminal, or the reason it is skipped.
async function each(
  terminals: Writer,
  ids: readonly string[],
  keysOf: (t: TerminalInfo) => string | readonly TerminalKey[],
): Promise<GroupResult> {
  const out: GroupResult = { sent: [], skipped: [] };
  for (const id of new Set(ids)) {
    const t = await terminals.get(id);
    const keys = !t
      ? "it no longer exists"
      : t.state !== "running"
        ? "it is not running"
        : keysOf(t);
    if (typeof keys === "string") {
      out.skipped.push({ id, reason: keys });
      continue;
    }
    let went = 0;
    for (const key of keys) {
      if (!(await terminals.write(id, TERMINAL_KEYS[key]))) break;
      went++;
    }
    if (went === keys.length) out.sent.push(id);
    else
      out.skipped.push({
        id,
        // Some keys went: what it shows now is not what the user saw.
        reason: went ? `only ${went} of ${keys.length} keys went; look at it` : "it is not running",
      });
  }
  return out;
}

// The same keys to every Claude whose open ask is still `askKey` (doing.ts).
export async function answerAll(
  terminals: Writer,
  body: { ids: string[]; askKey: string; keys: (typeof ASK_KEY_NAMES)[number][] },
): Promise<GroupResult> {
  const result = await each(terminals, body.ids, (t) => {
    if (t.harness !== "claude") return "only a Claude agent's question is answered here";
    if (t.agent?.asks !== "question" || t.agent.askKey !== body.askKey)
      return "it no longer asks this question";
    return body.keys;
  });
  log("terminals").info(
    `answer: ${body.keys.length} keys to ${result.sent.length}, ${result.skipped.length} skipped`,
  );
  return result;
}

// Each terminal's own interrupt (shared/interrupt.ts), to the ones still at work.
export async function interruptAll(terminals: Writer, ids: string[]): Promise<GroupResult> {
  const result = await each(terminals, ids, (t) => stopRefusal(t) ?? keysFor(t) ?? []);
  log("terminals").info(`interrupt: ${result.sent.length} sent, ${result.skipped.length} skipped`);
  return result;
}
