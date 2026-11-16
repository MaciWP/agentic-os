import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useEffect } from "react";
import { z } from "zod";
import {
  isPanelId,
  MAX_MEMBERS,
  membership,
  type WorkspaceCommand,
  type WorkspaceIntent,
  WorkspaceSnapshot,
} from "../../../shared/workspace.ts";
import { readAccess } from "../../access.ts";
import { machineUrl } from "../../machine.ts";
import { storageKey } from "../../storage.ts";
import { createStore, useStore } from "../../store.ts";
import { readDecks, type Workspace, writeMembership } from "./decks.ts";
import { reconcile } from "./grid-state.ts";

export const WorkspaceReady = createContext(true);
// Membership, names, blocks and the Canvas places cross devices. The grid's layout, focus,
// active deck and the tabs' order stay in this browser; a Deck new to it goes last.
export function mergeWorkspace(local: Workspace, remote: WorkspaceSnapshot): Workspace {
  if (!remote.decks.length) return local;
  const at = (id: string) => {
    const i = local.decks.findIndex((m) => m.id === id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return {
    ...local,
    blocks: remote.blocks,
    activeId: remote.decks.some((m) => m.id === local.activeId)
      ? local.activeId
      : (remote.decks[0]?.id ?? local.activeId),
    decks: [...remote.decks]
      .sort((a, b) => at(a.id) - at(b.id))
      .map((m) => {
        const view = local.decks.find((l) => l.id === m.id);
        return {
          ...view,
          ...m,
          // A Deck taken out of its block, or given back to the Canvas's layout, on the server
          // has no key to overwrite this browser's with.
          block: m.block,
          at: m.at,
          pos: m.pos,
          max: view?.max && m.ids.includes(view.max) ? view.max : undefined,
          layout: reconcile(view?.layout ?? null, m.ids, { w: 960, h: 600 }),
        };
      }),
  };
}

// A request the server has not confirmed: a retry sends it again with the same id, so the
// server answers what it already did instead of doing it twice.
type Unconfirmed = { command: WorkspaceCommand; label: string };
type Sync = {
  ready: boolean;
  // Requests on their way. The server's Decks replace this browser's only when none is left,
  // so an answer never undoes a change sent after it.
  sending: number;
  error: string | null;
  unconfirmed: Unconfirmed[];
  // The newest state the server answered or pushed.
  remote: WorkspaceSnapshot | null;
};
// Exported for the tests, which read it and start each case from a clean one.
export const workspaceSync = createStore<Sync>({
  ready: false,
  sending: 0,
  error: null,
  unconfirmed: [],
  remote: null,
});
const sync = workspaceSync;
const patch = (change: Partial<Sync> | ((s: Sync) => Partial<Sync>)) =>
  sync.update((s) => ({ ...s, ...(typeof change === "function" ? change(s) : change) }));
// This browser's Decks as they were before its first import, kept once in case it went wrong.
const beforeSync = storageKey("aos.mesas.before-sync", {
  schema: z.unknown(),
  fallback: null,
  codec: "json",
});
const NOT_CONFIRMED = "The change was not confirmed. Retry the same request to check it.";
const Refusal = z.object({ error: z.string(), current: WorkspaceSnapshot.optional() });

const blockName = (id: string, remote: WorkspaceSnapshot | null) =>
  remote?.blocks.find((b) => b.id === id)?.name ??
  readDecks().blocks?.find((b) => b.id === id)?.name ??
  "the block";
const deckName = (id: string, remote: WorkspaceSnapshot | null) =>
  remote?.decks.find((m) => m.id === id)?.name ??
  readDecks().decks.find((m) => m.id === id)?.name ??
  "the deck";
// What a pending intent says in the list under a failure.
export function intentLabel(intent: WorkspaceIntent, remote: WorkspaceSnapshot | null): string {
  switch (intent.kind) {
    case "block-create":
      return `Create the block “${intent.name}”`;
    case "block-update":
      return `Change the block “${intent.name ?? blockName(intent.block, remote)}”`;
    case "block-remove":
      return `Delete the block “${blockName(intent.block, remote)}”`;
    case "block-move":
      return `Move the block “${blockName(intent.block, remote)}”`;
  }
  const name = `“${deckName(intent.deck, remote)}”`;
  const what = (tile: string) => (isPanelId(tile) ? "a panel" : "a terminal");
  switch (intent.kind) {
    case "add":
      return `Open ${what(intent.tile)} in ${name}`;
    case "remove":
      return `Remove ${what(intent.tile)} from ${name}`;
    case "move":
      return `Move ${what(intent.tile)} to ${name}`;
    case "create":
      return `Create “${intent.name}”`;
    case "close":
      return `Close ${name}`;
    case "rename":
      return `Rename to “${intent.name}”`;
    case "assign":
      return intent.block
        ? `Move ${name} to “${blockName(intent.block, remote)}”`
        : `Take ${name} out of its block`;
    case "place":
      return `Move ${what(intent.tile)} in ${name} on the Canvas`;
    case "place-deck":
      return `Move ${name} on the Canvas`;
    case "unplace":
      return `Arrange ${name} on the Canvas`;
  }
}
// Why the server refused an intent, in the user's words; `current` is the state it met.
export function refusalText(
  code: string,
  intent: WorkspaceIntent,
  current: WorkspaceSnapshot | null,
): string {
  if (code === "terminal_elsewhere" && "tile" in intent) {
    const tile = intent.tile;
    const owner = tile && current?.decks.find((m) => m.ids.includes(tile));
    if (owner) return `The terminal was already in “${owner.name}”.`;
  }
  if (code === "block_missing")
    return "The block no longer exists: it was deleted on another device.";
  if (code === "blocks_full") return "There are too many blocks: delete one first.";
  if (code === "deck_full" && "deck" in intent)
    return `“${deckName(intent.deck, current)}” already has ${MAX_MEMBERS} panels: remove one first.`;
  if (code === "deck_missing") return "The deck no longer exists: it was closed on another device.";
  if (code === "tile_missing")
    return "The card is no longer in that deck: it was moved on another device.";
  return `The change was not applied (${code}).`;
}

function learn(next: WorkspaceSnapshot) {
  patch((s) =>
    s.remote && next.revision < s.remote.revision
      ? {}
      : { remote: next, ready: s.ready || next.decks.length > 0 },
  );
}
function settle() {
  const { remote, sending, unconfirmed } = sync.get();
  if (!remote?.decks.length || sending || unconfirmed.length) return;
  writeMembership((local) => mergeWorkspace(local, remote));
}
async function deliver(item: Unconfirmed) {
  const { action } = item.command;
  const intent = action.kind === "intent" ? action.intent : undefined;
  patch((s) => ({ sending: s.sending + 1 }));
  const drop = () =>
    patch((s) => ({
      unconfirmed: s.unconfirmed.filter((u) => u.command.requestId !== item.command.requestId),
    }));
  try {
    const response = await fetch(machineUrl("/api/workspace/commands"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(item.command),
      // A hung request becomes unconfirmed, or the ones queued after it would never go.
      signal: AbortSignal.timeout(15_000),
    });
    const body: unknown = await response.json().catch(() => null);
    const refusal = Refusal.safeParse(body);
    if (response.ok) {
      learn(WorkspaceSnapshot.parse(body));
      drop();
      patch((s) => (s.unconfirmed.length ? {} : { error: null }));
    } else if (response.status === 409 && refusal.success) {
      // Refused, not lost: the server's state wins and nothing is kept to send again.
      if (refusal.data.current) learn(refusal.data.current);
      drop();
      if (refusal.data.error !== "already_initialized")
        patch({
          error: intent
            ? refusalText(refusal.data.error, intent, refusal.data.current ?? sync.get().remote)
            : `The change was not applied (${refusal.data.error}).`,
        });
    } else throw new Error(`workspace command ${response.status}`);
  } catch {
    patch((s) => ({
      error: NOT_CONFIRMED,
      unconfirmed: s.unconfirmed.some((u) => u.command.requestId === item.command.requestId)
        ? s.unconfirmed
        : [...s.unconfirmed, item],
    }));
  } finally {
    patch((s) => ({ sending: s.sending - 1 }));
    settle();
  }
}

// One request after another, in the order they were made: a drop and the place after it reach
// the server in that order, or an undo could land before what it undoes. A request waiting
// its turn counts as sending, so the server's state does not replace what it shows meanwhile.
const queue = createStore<Promise<void>>(Promise.resolve());
function inOrder(item: Unconfirmed) {
  patch((s) => ({ sending: s.sending + 1 }));
  queue.update((last) =>
    last
      .then(() => deliver(item))
      .finally(() => {
        patch((s) => ({ sending: s.sending - 1 }));
        settle();
      }),
  );
}

// Shows `change` here at once and asks the server for `intent`; the server's answer then
// decides. The only way a browser changes which terminals sit in which Deck.
export function sendIntent(
  intent: WorkspaceIntent,
  change: (s: Workspace) => Workspace,
): Workspace {
  const { remote } = sync.get();
  if (!remote?.decks.length) {
    patch({
      error: "The shared decks have not loaded yet. Your last change was not applied.",
    });
    return readDecks();
  }
  const next = writeMembership(change);
  inOrder({
    command: { requestId: crypto.randomUUID(), action: { kind: "intent", intent } },
    label: intentLabel(intent, remote),
  });
  return next;
}
// One intent per tile a Deck gains or loses between two of its tile lists (a legacy link).
export function tileIntents(deck: string, before: string[], after: string[]): WorkspaceIntent[] {
  return [
    ...before
      .filter((t) => !after.includes(t))
      .map((tile) => ({ kind: "remove" as const, deck, tile })),
    ...after
      .filter((t) => !before.includes(t))
      .map((tile) => ({ kind: "add" as const, deck, tile })),
  ];
}

// Sends every unconfirmed request again, each with its own id; with none, reads the server again.
export function retryWorkspace(readAgain: () => void) {
  if (sync.get().sending) return;
  patch({ error: null });
  const { unconfirmed } = sync.get();
  if (!unconfirmed.length) readAgain();
  for (const item of unconfirmed) inOrder(item);
}
// Gives up the unconfirmed requests and shows the server's Decks.
export function discardWorkspace(readAgain: () => void) {
  if (sync.get().sending) return;
  patch({ unconfirmed: [], error: null });
  settle();
  readAgain();
}

// The hook's entry for each snapshot the server sends (tests call it too).
export async function receive(next: WorkspaceSnapshot) {
  learn(next);
  if (next.decks.length) {
    settle();
    patch((s) => (s.unconfirmed.length ? {} : { error: null }));
    return;
  }
  const access = await readAccess();
  if (sync.get().remote?.decks.length) return;
  if (access.remote) {
    patch({ error: "Open Agentic OS on the Mac first to import its decks." });
    return;
  }
  if (beforeSync.get() === null) beforeSync.set(readDecks());
  await deliver({
    command: {
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      // Blocks travel with the Decks that name them, so the import stays whole.
      action: {
        kind: "import",
        decks: membership(readDecks().decks),
        blocks: readDecks().blocks ?? [],
      },
    },
    label: "Import this browser's decks",
  });
}

export function useWorkspaceSync() {
  const q = useQuery({
    queryKey: ["workspace"],
    queryFn: async () => {
      const response = await fetch(machineUrl("/api/workspace"));
      if (!response.ok) throw new Error("Could not read the shared decks.");
      return WorkspaceSnapshot.parse(await response.json());
    },
    staleTime: Infinity,
  });
  useEffect(() => {
    if (q.data) void receive(q.data).catch(() => patch({ error: "Could not sync the decks." }));
    if (q.isError) patch({ error: "Could not read the shared decks." });
  }, [q.data, q.isError]);
  return useStore(sync).ready;
}
export function WorkspaceNotice() {
  const s = useStore(sync);
  const client = useQueryClient();
  if (s.ready && !s.error) return null;
  const invalidate = () => void client.invalidateQueries({ queryKey: ["workspace"] });
  return (
    <div
      role={s.error ? "alert" : "status"}
      className="shrink-0 border-b border-line bg-panel px-3 py-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span>{s.error ?? "Loading shared decks…"}</span>
        {s.error && (
          <>
            <button type="button" className="btn" onClick={() => retryWorkspace(invalidate)}>
              Retry
            </button>
            {s.unconfirmed.length > 0 && (
              <button type="button" className="btn" onClick={() => discardWorkspace(invalidate)}>
                Use the server decks
              </button>
            )}
          </>
        )}
      </div>
      {s.error && s.unconfirmed.length > 0 && (
        <ul className="max-h-28 overflow-auto">
          {[...new Set(s.unconfirmed.map((u) => u.label))].map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
