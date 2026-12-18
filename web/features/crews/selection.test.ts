import { expect, test } from "bun:test";
import { terminalAlert } from "../alerts/alerts.ts";
import { deckTerminals, openInDeck, type Workspace } from "../terminals/decks.ts";
import { terminal } from "../terminals/test-fixtures.ts";
import {
  boxDraft,
  crewOf,
  pickIfMember,
  pickMember,
  roomCrewOf,
  setBoxDraft,
  setCrewMembers,
} from "./selection.ts";

const crews = [{ id: "c1", terminals: ["lead", "web"] }];

test("a crew's Deck holds its members without tiles, once each", () => {
  expect(deckTerminals({ id: "c1", ids: ["room:c1"] }, crews)).toEqual(["room:c1", "lead", "web"]);
  // A crew launched before members lost their tiles counts them once.
  expect(deckTerminals({ id: "c1", ids: ["room:c1", "lead"] }, crews)).toEqual([
    "room:c1",
    "lead",
    "web",
  ]);
  expect(deckTerminals({ id: "d", ids: ["t"] }, crews)).toEqual(["t"]);
});

test("a member's alert opens its crew's room", () => {
  expect(crewOf(crews, "web")).toBe("c1");
  expect(crewOf(crews, "other")).toBeNull();
  expect(terminalAlert(terminal({ id: "web" }), "c1")).toMatchObject({
    tile: "room:c1",
    terminal: "web",
  });
  expect(terminalAlert(terminal({ id: "x" })).tile).toBe("x");
});

test("opening a member or a room goes to the crew's Deck, its room put back if closed", () => {
  setCrewMembers(crews);
  pickMember("c1", null);
  const s = {
    activeId: "d",
    decks: [
      { id: "d", name: "Deck", ids: ["t"] },
      { id: "c1", name: "Crew", ids: ["room:c1"] },
    ],
  } as unknown as Workspace;
  expect(roomCrewOf("web")).toBe("c1");
  expect(roomCrewOf("room:c1")).toBe("c1");
  const next = openInDeck(s, "web");
  expect(next.activeId).toBe("c1");
  expect(next.decks).toBe(s.decks);
  expect(openInDeck(s, "room:c1").activeId).toBe("c1");
  // A room closed by hand comes back first; an old crew's member tile opens as a tile.
  const closed = { ...s, decks: [s.decks[0], { id: "c1", name: "Crew", ids: ["lead"] }] };
  const back = openInDeck(closed as Workspace, "web");
  expect(back.decks[1]?.ids).toEqual(["room:c1", "lead"]);
  const tile = openInDeck(closed as Workspace, "lead");
  expect(tile.decks[1]).toMatchObject({ ids: ["lead"], mobileId: "lead" });
  expect(tile.activeId).toBe("c1");
  pickIfMember("web");
  pickIfMember("t");
  setCrewMembers([]);
  expect(roomCrewOf("web")).toBeNull();
});

test("the room box keeps its draft per crew, outside the room's lifetime", () => {
  setBoxDraft("c1", { text: "@web check the form", replyTo: "p1" });
  setBoxDraft("c1", { text: "@web check the form now" });
  expect(boxDraft("c1")).toEqual({ text: "@web check the form now", replyTo: "p1" });
  expect(boxDraft("c2")).toEqual({ text: "", replyTo: null });
});
