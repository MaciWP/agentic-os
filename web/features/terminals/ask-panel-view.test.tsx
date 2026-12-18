import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AskPanel } from "./ask-panel.tsx";

const q = (question: string) => ({
  question,
  header: "",
  multiSelect: false,
  options: [{ label: "Yes", description: "" }],
});
const ask = (n: number) =>
  ({
    id: "a1",
    key: "k1",
    kind: "question",
    questions: Array.from({ length: n }, (_, i) => q(`Question ${i + 1}?`)),
  }) as never;
const render = (n: number, onTerminal?: () => void) =>
  renderToStaticMarkup(<AskPanel ask={ask(n)} answer={async () => null} onTerminal={onTerminal} />);

// V1: the question's card has no header; "View terminal" is a text button on its line.
describe("AskPanel View terminal", () => {
  test("a text button after the step count", () => {
    const html = render(2, () => {});
    expect(html).toMatch(/1 of 2<\/span>.*<button type="button"[^>]*>View terminal<\/button>/);
  });

  test("on a single question, alone on the line", () => {
    const html = render(1, () => {});
    expect(html).not.toContain(" of ");
    expect(html).toContain(">View terminal</button>");
  });

  test("without onTerminal (a Canvas card), no button", () => {
    expect(render(2)).not.toContain("View terminal");
  });
});
