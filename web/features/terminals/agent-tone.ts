import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { AGENT_TONES, hashTone } from "../../../shared/agent-tones.ts";
import { isAgentHarness } from "../../../shared/harness-capabilities.ts";
import type { WorkspaceIntent, WorkspaceSnapshot } from "../../../shared/workspace.ts";
import { deckTerminals } from "./decks.ts";
import type { TerminalInfo } from "./queries.ts";
import { sendIntent, workspaceQuery, workspaceSync } from "./workspace-sync.tsx";

// One colour per agent (docs/DESIGN_SYSTEM.md): an agent's terminal keeps one hue of tokens.css
// `--agent-*` for its whole life. Only agents get one; a shell, a panel or an env
// has none. The name always sits beside the colour, since hues repeat.
type Agent = Pick<TerminalInfo, "id" | "harness">;
type Tones = WorkspaceSnapshot["tones"];

// The agent's hue as a CSS value, or null for a terminal that is not an agent: the one the
// workspace gave it after its launch (`tones`), else its id's hash. Never its place, so it
// does not move when tiles are reordered or the terminal changes Deck.
export function agentTone(t: Agent, tones?: Tones): string | null {
  return isAgentHarness(t.harness)
    ? `var(--agent-${keptTone(t.id, tones) ?? hashTone(t.id)})`
    : null;
}
// A kept hue still in the list: one taken out of tokens.css since falls back to the hash.
const keptTone = (id: string, tones: Tones) => {
  const kept = tones?.[id];
  return kept && (AGENT_TONES as readonly string[]).includes(kept) ? kept : undefined;
};

// How often a terminal's own window reads the hues again: every 2 s while the server keeps hues
// and has not given this agent one, or while the last read failed; never for a shell (no id).
export const tonePoll = (id: string | undefined, data?: WorkspaceSnapshot, error?: unknown) =>
  id && (data ? data.tonesSince && !data.tones?.[id] : error) ? 2000 : false;

// The hues the workspace keeps, for the parts that paint an agent's colour: the synced ones in
// the Shell, else (a terminal's own window, which holds no event stream) the server's, read
// again every 2 s while `agent`'s hue has not been given (a failed read keeps trying; a shell
// never asks). The same object until a hue changes, so a push about anything else repaints no
// tile.
export function useAgentTones(agent?: Agent): Tones {
  const id = agent && isAgentHarness(agent.harness) ? agent.id : undefined;
  const seen = useRef<{ remote: unknown; json: string }>({ remote: undefined, json: "null" });
  const snapshot = () => {
    const remote = workspaceSync.get().remote;
    if (remote !== seen.current.remote)
      seen.current = { remote, json: JSON.stringify(remote ? (remote.tones ?? {}) : null) };
    return seen.current.json;
  };
  const json = useSyncExternalStore(workspaceSync.subscribe, snapshot, snapshot);
  const synced = useMemo(() => JSON.parse(json) as Tones | null, [json]);
  const read = useQuery({
    ...workspaceQuery,
    enabled: !synced,
    refetchInterval: (q) => tonePoll(id, q.state.data, q.state.error),
  });
  return synced ?? read.data?.tones;
}

// The "tone" intents a browser sends for what it shows: one per agent of a Deck (its tiles
// and a crew's members) still without a hue, oldest first, with the Deck's other agents as
// `peers`, whose hues the server reads in the same transaction. Agents open when the server
// first kept hues were given their hash then (WorkspaceStore). A server that keeps no hues
// (no `tonesSince`, an older one) is sent nothing.
export function toneIntents(
  remote: WorkspaceSnapshot | null,
  crews: readonly { id: string; terminals?: string[] }[] | undefined,
  terminals: readonly Pick<TerminalInfo, "id" | "harness" | "startedAt">[],
): Extract<WorkspaceIntent, { kind: "tone" }>[] {
  if (!remote?.tonesSince) return [];
  const byId = new Map(terminals.filter((t) => isAgentHarness(t.harness)).map((t) => [t.id, t]));
  return remote.decks.flatMap((deck) => {
    const own = deckTerminals(deck, crews)
      .flatMap((id) => byId.get(id) ?? [])
      .toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
    return own
      .filter((t) => !remote.tones?.[t.id])
      .map((t) => ({
        kind: "tone" as const,
        tile: t.id,
        peers: own.filter((o) => o !== t).map((o) => o.id),
      }));
  });
}

// Sends the "tone" intents of what this view shows, one ask per agent whatever the server
// answers. Two views open at once may both ask: the server gives the hue once.
export function useGiveAgentTones(
  crews: readonly { id: string; terminals?: string[] }[] | undefined,
  terminals: readonly TerminalInfo[] | undefined,
) {
  const remote = useSyncExternalStore(
    workspaceSync.subscribe,
    () => workspaceSync.get().remote,
    () => workspaceSync.get().remote,
  );
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!terminals) return;
    for (const intent of toneIntents(remote, crews, terminals)) {
      if (asked.current.has(intent.tile)) continue;
      asked.current.add(intent.tile);
      sendIntent(intent, (s) => s);
    }
  }, [remote, crews, terminals]);
}

// The custom property an agent's tile sets, read by its parts with today's colour as fallback.
export const agentStyle = (tone: string | null): CSSProperties | undefined =>
  tone ? ({ "--agent": tone } as CSSProperties) : undefined;
