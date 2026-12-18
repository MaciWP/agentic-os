import { z } from "zod";
import { type CanvasPoint, MAX_MEMBERS } from "../../../shared/workspace.ts";
import { t as tr } from "../../i18n.ts";
import { BRING_MIME, decodeBring, PROMPT_MIME } from "./bring.ts";
import { clamp, frameAt } from "./canvas-drag.ts";
import { CARD, FRAME, type Rect } from "./canvas-layout.ts";
import {
  activeDeck,
  createDeck,
  moveTerminal,
  placeDeck,
  placeTile,
  readDecks,
  updateDeck,
  type Workspace,
} from "./decks.ts";
import { sendIntent } from "./workspace-sync.tsx";

// What an agent is launched for, from a drop on the Canvas or from ⌘K: a ticket, a PR to
// review, or a place (a project's checkout or a branch's worktree, dragged from the tree).
// None (and a note): the place is picked in the dialog.
export type LaunchSeed =
  | { ticket: string }
  | { pr: { repo: string; number: number } }
  | { location: string; label: string }
  // A Canvas note: its text is the agent's first message once it takes one (canvas-notes.ts).
  | { note: { id: string; text: string } }
  | Record<string, never>;

// A row of the projects tree, dragged: the place it launches in.
export const LOCATION_MIME = "application/x-aos-location";
const DraggedPlace = z.strictObject({
  location: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
});
export const encodePlace = (place: z.infer<typeof DraggedPlace>) => JSON.stringify(place);

// Whether a drag may launch something here: only its types are readable before the drop.
// A prompt dragged from the work bar is not a launch.
export const launches = (types: readonly string[]) =>
  types.includes(LOCATION_MIME) || (types.includes(BRING_MIME) && !types.includes(PROMPT_MIME));

// What a drop launches for; null for anything else (images, a prompt, a file).
export function seedOf(data: Pick<DataTransfer, "getData">): LaunchSeed | null {
  const place = DraggedPlace.safeParse(parse(data.getData(LOCATION_MIME)));
  if (place.success) return place.data;
  const item = decodeBring(data.getData(BRING_MIME));
  if (item && "ticket" in item) return { ticket: item.ticket };
  if (item && "pr" in item) return { pr: item.pr };
  return null;
}
const parse = (raw: string): unknown => {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

// Where the launched terminal lands: in the Deck whose frame took the drop, centred on the
// point (`at` from the frame; `abs`, the drop on the Canvas, for when that Deck is gone or full
// by then); on the background, in a new Deck there.
export type Landing = { deck: string; at: CanvasPoint; abs: CanvasPoint } | { at: CanvasPoint };
export type Frame = Rect & { id: string };

// The landing for a drop at `p` (canvas units), or why it is refused.
export function landingAt(
  frames: readonly Frame[],
  p: CanvasPoint,
  sizeOf: (deck: string) => number,
): Landing | { refused: string } {
  const abs = { x: clamp(p.x), y: clamp(p.y) };
  const frame = frameAt(frames, p);
  if (!frame) return { at: abs };
  if (sizeOf(frame.id) >= MAX_MEMBERS)
    return {
      refused: tr(
        "That Deck already has {n} panels: drop it on the background to start a new Deck.",
        { n: MAX_MEMBERS },
      ),
    };
  return {
    deck: frame.id,
    // Inside the frame, never over its title.
    at: {
      x: clamp(p.x - frame.x - CARD.w / 2, FRAME.pad),
      y: clamp(p.y - frame.y - CARD.h / 2, FRAME.head),
    },
    abs,
  };
}

// The launched terminal goes where it was dropped. A Deck closed or filled meanwhile (another
// device) sends it to a new Deck at the drop, so it is never left outside every Deck.
export function landingPlan(
  s: { decks: readonly { id: string; ids: readonly string[] }[] },
  landing: Landing,
): { deck: string; at: CanvasPoint } | { newDeckAt: CanvasPoint } {
  if ("deck" in landing) {
    const target = s.decks.find((m) => m.id === landing.deck);
    if (target && target.ids.length < MAX_MEMBERS) return { deck: landing.deck, at: landing.at };
    return { newDeckAt: landing.abs };
  }
  return { newDeckAt: landing.at };
}

export function land(tile: string, landing: Landing) {
  const s = readDecks();
  const plan = landingPlan(s, landing);
  if ("deck" in plan) {
    const { deck, at } = plan;
    const local = (w: Workspace) =>
      placeTile(
        updateDeck(w, deck, {
          ids: [...activeDeck(w, deck).ids.filter((id) => id !== tile), tile],
        }),
        deck,
        tile,
        at,
      );
    sendIntent({ kind: "add", deck, tile }, local);
    sendIntent({ kind: "place", deck, tile, ...at }, (w) => placeTile(w, deck, tile, at));
    return;
  }
  const at = plan.newDeckAt;
  const deck = crypto.randomUUID();
  // On the Canvas: the open Deck stays the one open.
  const local = (w: Workspace) => ({
    ...moveTerminal(createDeck(w, deck), tile, deck),
    activeId: w.activeId,
  });
  const made = activeDeck(local(s), deck);
  sendIntent(
    { kind: "create", deck, name: made.name, tile, ...(made.block && { block: made.block }) },
    local,
  );
  sendIntent({ kind: "place-deck", deck, ...at }, (w) => placeDeck(w, deck, at));
}
