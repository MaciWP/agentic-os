import { describe, expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { StopDialog } from "./stop-dialog.tsx";

describe("StopDialog", () => {
  test("names the terminal and offers keeping it, closing it for good, or canceling", async () => {
    const html = await renderWith(
      <StopDialog name="Claude in repo" onChoose={() => {}} onClose={() => {}} />,
    );
    expect(html).toContain("Stop Claude in repo");
    expect(html).toContain("The process stops. Keep the terminal, or close it for good?");
    expect(html).toContain("Stop only");
    expect(html).toContain("Stop and close");
    expect(html).toContain("Cancel");
  });
  test("where a stopped terminal is not kept, it only confirms the close", async () => {
    const html = await renderWith(
      <StopDialog name="Claude in repo" keep={false} onChoose={() => {}} onClose={() => {}} />,
    );
    expect(html).toContain("The process stops and the terminal closes.");
    expect(html).not.toContain("Stop only");
    expect(html).toContain("Stop and close");
    expect(html).toContain("Cancel");
  });
  test("a hibernated terminal, with nothing running, is only asked to close", async () => {
    const html = await renderWith(
      <StopDialog
        name="Claude in repo"
        keep={false}
        asleep
        onChoose={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Close Claude in repo");
    expect(html).toContain("It is hibernated: the terminal closes and does not wake again.");
    expect(html).not.toContain("Stop only");
    expect(html).not.toContain("Stop and close");
    expect(html).toContain("Close terminal");
    expect(html).toContain("Cancel");
  });
});
