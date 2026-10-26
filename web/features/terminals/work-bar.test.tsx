import { describe, expect, test } from "bun:test";
import { failQuery, renderWith } from "../../test-render.tsx";
import { WorkBar } from "./work-bar.tsx";

const BAR = ["memory", "bar"];
const buttons = [
  { id: "prompts:a.md", title: "What is left", label: "Left?", order: 1 },
  { id: "prompts:b.md", title: "Go on", order: 2, description: "Carry on as proposed" },
];

describe("WorkBar", () => {
  test("each ritual is a draggable chip in the Work bar list, with a New ritual link", async () => {
    const html = await renderWith(<WorkBar />, [[BAR, { buttons }]]);
    expect(html).toContain('aria-label="Work bar"');
    expect(html.match(/draggable="true"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Ritual Left?: double click or Enter');
    // The title stands in for a missing label, and the description leads the tooltip.
    expect(html).toContain('title="Carry on as proposed. Double click');
    expect(html).toContain('aria-label="New ritual"');
    // Before it is measured nothing is hidden, so there is no "⋯".
    expect(html).not.toContain("more rituals");
  });

  test("with no rituals it says how to add one; a failed read is an error with Retry", async () => {
    expect(await renderWith(<WorkBar />, [[BAR, { buttons: [] }]])).toContain(
      "No rituals: mark a prompt “On the bar”",
    );
    const failed = await renderWith(<WorkBar />, [], failQuery(BAR));
    expect(failed).toContain("Rituals do not load");
    expect(failed).toContain(">Retry</button>");
    expect(failed).not.toContain('aria-label="Work bar"');
  });

  test("renders nothing while the bar loads", async () => {
    expect(await renderWith(<WorkBar />)).toBe("");
  });
});
