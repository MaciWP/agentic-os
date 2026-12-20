import { describe, expect, test } from "bun:test";
import { failQuery, renderWith } from "../../test-render.tsx";
import type { TerminalInfo } from "./queries.ts";
import { terminal } from "./test-fixtures.ts";
import { TurnReplies } from "./turn-replies.tsx";

const BAR = ["memory", "bar"];
const bar = {
  buttons: ["What is missing", "What do you propose", "Investigate", "Not working", "Sure"].map(
    (label, i) => ({
      id: `prompts:${i}.md`,
      title: label,
      label,
    }),
  ),
};
const agent = (
  over: Partial<NonNullable<TerminalInfo["agent"]>>,
  harness: TerminalInfo["harness"] = "claude",
) => terminal({ harness, agent: { sessionId: "s", state: "needs_you", ...over } });
const render = (t: TerminalInfo, limit?: number, buttons = bar) =>
  renderWith(<TurnReplies t={t} limit={limit} />, [[BAR, buttons]]);
const pills = (html: string) => html.match(/<fieldset[\s\S]*?<\/fieldset>/)?.[0] ?? "";

describe("TurnReplies", () => {
  test("a finished turn offers the bar's first rituals as pills, in its order", async () => {
    const html = await render(agent({}));
    expect(html).toContain('aria-label="Reply with a ritual"');
    expect(pills(html).match(/<button/g)).toHaveLength(4);
    expect(html.indexOf("What is missing")).toBeLessThan(html.indexOf("What do you propose"));
    expect(pills(html)).not.toContain("Sure");
    expect(pills(await render(agent({}), 2)).match(/<button/g)).toHaveLength(2);
  });

  test("no pills while the agent works, asks, has no known state, or the bar is empty", async () => {
    for (const t of [
      agent({ state: "working" }),
      agent({ asks: "question" }),
      agent({}, "grok"),
      terminal({ harness: "shell" }),
      { ...agent({}), state: "exited" as const },
    ])
      expect(await render(t)).not.toContain('aria-label="Reply with a ritual"');
    expect(await render(agent({}), undefined, { buttons: [] })).not.toContain(
      'aria-label="Reply with a ritual"',
    );
  });

  test("the Rituals menu is on every tile, busy, a shell, with an empty or a failed bar", async () => {
    for (const html of [
      await render(agent({ state: "working" })),
      await render(terminal({ harness: "shell" })),
      await render(agent({}), undefined, { buttons: [] }),
      await renderWith(<TurnReplies t={agent({})} />, [], failQuery(BAR)),
    ])
      expect(html).toContain('aria-label="Rituals"');
  });
});
