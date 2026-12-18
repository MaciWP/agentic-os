import type { CoordMessage } from "../../../shared/coordination.ts";
import type { TerminalInfo } from "./queries.ts";

// How the sessions on the Canvas work together. "spawn": an agent launched the other with
// `aos create` (its `parent`, terminals/models.ts). "talk": they sent each other messages.
// One edge per pair; a pair that has both is drawn as spawn. `both`: a talk that went both ways.
export type Edge = { from: string; to: string; kind: "spawn" | "talk"; both?: boolean };
type Message = Pick<CoordMessage, "id" | "from" | "to" | "createdAt">;

const local = (address: string) => address !== "user" && !address.includes("@");
const pair = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);

export function relations(
  terminals: Pick<TerminalInfo, "id" | "parent">[],
  messages: Pick<Message, "from" | "to">[],
): Edge[] {
  const edges = new Map<string, Edge>();
  const known = new Set(terminals.map((t) => t.id));
  for (const t of terminals)
    if (t.parent && known.has(t.parent) && t.parent !== t.id)
      edges.set(pair(t.parent, t.id), { from: t.parent, to: t.id, kind: "spawn" });
  for (const m of messages) {
    const key = pair(m.from, m.to);
    if (m.from === m.to || !local(m.from) || !local(m.to)) continue;
    const had = edges.get(key);
    if (had) {
      if (had.kind === "talk" && had.from !== m.from) had.both = true;
      continue;
    }
    if (known.has(m.from) && known.has(m.to))
      edges.set(key, { from: m.from, to: m.to, kind: "talk" });
  }
  return [...edges.values()];
}

// What a card says about its edges, so the lines are never the only way to know:
// how many workers it runs, and who launched it.
export type Kin = { runs: number; parent: string | null };
export function kinOf(edges: Edge[], id: string): Kin {
  let runs = 0;
  let parent: string | null = null;
  for (const e of edges) {
    if (e.kind !== "spawn") continue;
    if (e.from === id) runs++;
    if (e.to === id) parent = e.from;
  }
  return { runs, parent };
}

// The messages that should travel on the Canvas now: new since the last snapshot and sent
// within WINDOW of the newest one it held (the server's clock on both sides, so a skewed
// browser clock changes nothing). The first snapshot, and the batch an SSE reconnect brings
// back, never travel.
export const WINDOW = 10_000;
export type Seen = { ids: Set<string>; newest: number };
export function arrivals(
  seen: Seen | null,
  messages: Message[],
): { travel: Message[]; seen: Seen } {
  const times = messages.map((m) => Date.parse(m.createdAt)).filter((n) => !Number.isNaN(n));
  const next = { ids: new Set(messages.map((m) => m.id)), newest: Math.max(0, ...times) };
  if (!seen) return { travel: [], seen: next };
  // Ids already rule out repeats; a sender a little behind the newest still travels.
  const since = next.newest - WINDOW;
  const travel = messages.filter(
    (m) => !seen.ids.has(m.id) && local(m.from) && local(m.to) && Date.parse(m.createdAt) >= since,
  );
  return { travel, seen: next };
}
