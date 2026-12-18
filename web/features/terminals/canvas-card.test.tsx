import { expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { Card, Frame } from "./canvas-card.tsx";
import type { DeckSummary } from "./deck-view.tsx";
import { waitPillText } from "./panel.tsx";
import type { TerminalInfo } from "./queries.ts";
import { terminal } from "./test-fixtures.ts";

const none = () => {};
const card = (t: TerminalInfo) =>
  renderWith(
    <Card
      t={t}
      deckId="d"
      deckLabel="Deck 1"
      rect={{ id: t.id, deck: "d", x: 0, y: 0, w: 280, h: 150 }}
      detail="mid"
      waits={false}
      settled
      place=""
      kin=""
      selected={false}
      deciding={false}
      onHot={none}
      onOpen={none}
      onExpand={none}
    />,
  );
const permit = (sub: string | null) => ({
  id: "w",
  tool: "Bash",
  lead: "Remove the build folder",
  code: "rm -r dist",
  clipped: false,
  sub,
  askId: "",
});
const agent = (over: Partial<NonNullable<TerminalInfo["agent"]>>) =>
  terminal({
    harness: "claude",
    agent: { sessionId: "s", state: "working", lastMessage: "Reading the routes.", ...over },
  });

test("a subagent's permission shows on the card: what waits, and that its Deck answers it", async () => {
  const html = await card(agent({ permits: [permit("Explore"), permit("critic")] }));
  expect(html).toContain('data-wait="asks"');
  expect(html).toContain("Permission");
  expect(html).toContain("subagent asks permission");
  expect(html).toContain("Explore wants to run Bash: Remove the build folder (+1 more).");
  expect(html).toContain("Answer it in its Deck (Enter).");
  expect(html).not.toContain("Reading the routes.");
});

test("its own permission is answered on the Canvas: the card keeps its last words", async () => {
  const html = await card(
    agent({ state: "needs_you", asks: "permission", permits: [permit(null)] }),
  );
  expect(html).toContain("Permission");
  expect(html).not.toContain("data-permission");
  expect(html).toContain("Reading the routes.");
  const working = await card(agent({}));
  expect(working).not.toContain("data-wait");
  expect(working).not.toContain("Permission");
});

test("a Claude at work says on its card what it runs now, then its last words", async () => {
  const html = await card(agent({ tool: "Bash: bun test" }));
  expect(html).toContain("data-tool");
  expect(html).toContain("running Bash: bun test");
  expect(html).toContain("Bash: bun test");
  expect(html).toContain("Reading the routes.");
  expect(await card(agent({}))).not.toContain("data-tool");
});

const frame = (ids: string[]) =>
  renderWith(
    <Frame
      v={
        {
          deck: { id: "d", ids },
          label: "Deck 1",
          badge: null,
          text: "Deck 1",
          icon: null,
          loud: "asks",
          plan: { done: 1, total: 3 },
          planBy: null,
          project: null,
          waits: { asks: 1 },
          rank: 2,
          lead: null,
          size: ids.length,
        } as unknown as DeckSummary
      }
      rect={{ id: "d", x: 0, y: 0, w: 300, h: 200 }}
      detail="mid"
      open={false}
      onOpen={none}
    />,
  );

test("a Deck of one terminal draws no box nor its state, only a head with a grip over its card", async () => {
  const solo = await frame(["a"]);
  expect(solo).toContain("data-solo");
  expect(solo).toContain("border-transparent");
  expect(solo).toContain("cursor-grab");
  expect(solo).not.toContain("--kc");
  expect(solo).not.toContain("data-plan");
  expect(solo).not.toContain(waitPillText("asks"));
  const two = await frame(["a", "b"]);
  expect(two).not.toContain("data-solo");
  expect(two).not.toContain("border-transparent");
  expect(two).toContain("--kc");
  expect(two).toContain('data-plan="1/3"');
  expect(two).toContain(waitPillText("asks"));
});
