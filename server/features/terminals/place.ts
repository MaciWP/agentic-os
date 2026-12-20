import { errorMessage } from "../../error-message.ts";
import { log } from "../../log.ts";
import type { WorkspaceStore } from "../workspace/store.ts";

type Workspace = Pick<WorkspaceStore, "read" | "apply">;

// The Deck a new terminal joins: the one asked for, else the Deck of the agent that asked
// (the Deck its tile is in, else its crew's, whose id is the crew's), else none: it then waits
// under "Outside the decks". Undefined for a Deck asked for that does not exist.
export function deckFor(
  workspace: Workspace,
  crewOf: (agent: string) => { id: string } | undefined,
  o: { asked?: string; parent?: string },
): { deck: string | null } | undefined {
  const decks = workspace.read().decks;
  if (o.asked !== undefined)
    return decks.some((d) => d.id === o.asked) ? { deck: o.asked } : undefined;
  if (!o.parent) return { deck: null };
  const own = decks.find((d) => d.ids.includes(o.parent as string));
  if (own) return { deck: own.id };
  const crew = crewOf(o.parent)?.id;
  return { deck: crew && decks.some((d) => d.id === crew) ? crew : null };
}

// Adds the tile to the Deck and returns its id; a full Deck, one closed meanwhile, or a tile
// already in another Deck leaves it outside (null): the terminal runs either way, so this never
// fails the launch.
export function placeOnDeck(workspace: Workspace, deck: string, tile: string): string | null {
  try {
    workspace.apply({
      requestId: crypto.randomUUID(),
      action: { kind: "intent", intent: { kind: "add", deck, tile } },
    });
    return deck;
  } catch (err) {
    log("terminals").warn(`${tile} not placed in Deck ${deck}: ${errorMessage(err)}`);
    return null;
  }
}
