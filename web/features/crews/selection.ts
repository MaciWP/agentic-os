import type { ButtonHTMLAttributes } from "react";
import { z } from "zod";
import { roomCrew } from "../../../shared/crews.ts";
import { storageFamily } from "../../storage.ts";
import { createStore, useStore } from "../../store.ts";

// The member each crew's room shows in its agent pane, by crew id. Outside React because the
// Deck page remounts on a switch, and an alert picks the member before the room mounts.
const picked = createStore<Readonly<Record<string, string | null>>>({});

export const useMember = (crew: string) => useStore(picked)[crew] ?? null;

export function pickMember(crew: string, terminal: string | null) {
  picked.update((all) => (all[crew] === terminal ? all : { ...all, [crew]: terminal }));
}

// The crew a terminal belongs to, from the crews list (`CrewSummary.terminals`).
export const crewOf = (
  crews: readonly { id: string; terminals?: string[] }[] | undefined,
  terminal: string,
) => crews?.find((c) => c.terminals?.includes(terminal))?.id ?? null;

// What the room's feed shows: "you" (posts to the user, the lead's, cards and notices) or "all".
type FeedView = "you" | "all";
const views = createStore<Readonly<Record<string, FeedView>>>({});
export const useFeedView = (crew: string): FeedView => useStore(views)[crew] ?? "you";
export const setFeedView = (crew: string, v: FeedView) =>
  views.update((all) => ({ ...all, [crew]: v }));

// The last post the user saw in each room, for the "New since you left" line.
const seenPosts = createStore<Readonly<Record<string, string>>>({});
export const lastSeen = (crew: string) => seenPosts.get()[crew] ?? null;
export const markSeen = (crew: string, post: string) =>
  seenPosts.update((all) => (all[crew] === post ? all : { ...all, [crew]: post }));

// Which crew each agent terminal belongs to, from the last crews read (useCrews sets it), so
// opening a member anywhere (a link, the palette, Home) goes to its crew's room, never a tile.
const memberOf = createStore<ReadonlyMap<string, string>>(new Map());
export function setCrewMembers(crews: readonly { id: string; terminals?: string[] }[]) {
  memberOf.set(new Map(crews.flatMap((c) => (c.terminals ?? []).map((t) => [t, c.id] as const))));
}
// Whether a Deck is a crew's own (same id): it always shows the crew's room.
export const useIsCrewDeck = (deck: string) => [...useStore(memberOf).values()].includes(deck);
// The crew whose room shows this tile: a member's, or the room's own.
export const roomCrewOf = (tile: string) => roomCrew(tile) ?? memberOf.get().get(tile) ?? null;
// Opening a member picks it in its room.
export function pickIfMember(tile: string) {
  const crew = memberOf.get().get(tile);
  if (crew) pickMember(crew, tile);
}

// The room box's unsent text and the post it replies to, by crew.
type BoxDraft = { text: string; replyTo: string | null };
const NO_BOX: BoxDraft = { text: "", replyTo: null };
const boxes = createStore<Readonly<Record<string, BoxDraft>>>({});
export const useBoxDraft = (crew: string) => useStore(boxes)[crew] ?? NO_BOX;
export const boxDraft = (crew: string) => boxes.get()[crew] ?? NO_BOX;
export const setBoxDraft = (crew: string, d: Partial<BoxDraft>) =>
  boxes.update((all) => ({ ...all, [crew]: { ...(all[crew] ?? NO_BOX), ...d } }));

// Each card's picked agent and edited mission or task, by post id (unique across crews): kept
// outside React so a Deck switch, which remounts the room, does not drop an edit.
type CardDraft = { agent?: string; edit?: string };
const drafts = createStore<Readonly<Record<string, CardDraft>>>({});
export const useCardDrafts = () => useStore(drafts);
export const setCardDraft = (post: string, d: CardDraft) =>
  drafts.update((all) => ({ ...all, [post]: { ...all[post], ...d } }));

// The room's sizes the user dragged (members, the member's pane, the decisions panel), in px,
// kept in this browser for every crew. 0: none kept, the default.
export const roomSizes = storageFamily("aos.crew-size:", {
  schema: z.coerce.number().positive(),
  fallback: 0,
});

// A button the room box armed ("/approve-all", "/stop"), by crew: the button asks, and only the
// user's next press on it decides. Leaving it or Esc puts the question away.
export type Armed = "approve" | "stop";
const armed = createStore<Readonly<Record<string, Armed | null>>>({});
export const useArmed = (crew: string) => useStore(armed)[crew] ?? null;
export const arm = (crew: string, what: Armed | null) =>
  armed.update((all) => (all[crew] === what ? all : { ...all, [crew]: what }));
// The armed buttons' ids, so the command can move the focus to them.
export const armedButton = (crew: string, what: Armed) => `crew-${what}-${crew}`;

// A button that asks on its first press, so focus stays on it, and acts on the second; leaving
// it or Esc puts the question away. Safari does not focus a clicked button, and without focus
// blur never puts the question away. `hold`: keep the question while the action runs.
export function twoPress(
  sure: boolean,
  setSure: (on: boolean) => void,
  act: () => void,
  hold = false,
): Pick<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "onBlur" | "onKeyDown"> {
  return {
    onClick: (e) => {
      if (sure) return act();
      e.currentTarget.focus();
      setSure(true);
    },
    onBlur: () => {
      if (!hold) setSure(false);
    },
    onKeyDown: (e) => {
      if (e.key !== "Escape" || !sure) return;
      e.stopPropagation();
      setSure(false);
    },
  };
}
