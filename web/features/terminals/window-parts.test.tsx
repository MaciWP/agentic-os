import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { bannerFor, exitText, ToolGroup } from "./window-parts.tsx";

// The recolour lives on the inner `data-part="tools"` span: what sits there takes the group's
// ink, and `own` (the recording mic, red) stays outside it.
function parts() {
  const html = renderToStaticMarkup(
    <ToolGroup
      own={
        <button type="button" className="text-bad">
          mic
        </button>
      }
    >
      <button type="button">folder</button>
    </ToolGroup>,
  );
  const tools = html.match(/<span data-part="tools" class="([^"]*)">(.*)<\/span><\/span>$/);
  // React escapes the class: "[&_button]" comes out as "[&amp;_button]".
  const cls = (tools?.[1] ?? "").replaceAll("&amp;", "&");
  return { html, cls, inner: tools?.[2] ?? "" };
}

describe("ToolGroup", () => {
  test("the tools take the secondary ink; the own button stays outside the recolour", () => {
    const { html, cls, inner } = parts();
    expect(cls).toContain("[&_button]:text-ink-2");
    expect(inner).toContain("folder");
    expect(inner).not.toContain("mic");
    expect(html).toContain('class="text-bad">mic');
  });
});

describe("a hibernated terminal's banner", () => {
  test("offers to wake it whatever the socket says, also while reading", () => {
    for (const status of [{ kind: "missing" }, { kind: "live" }, { kind: "elsewhere" }] as const)
      for (const quiet of [true, false])
        expect(bannerFor(status, quiet, true)).toMatchObject({ action: "Wake", take: false });
    expect(bannerFor({ kind: "live" }, false)).toBeNull();
    expect(exitText({ state: "hibernated", code: null, signal: null, error: null })).toBe(
      "Hibernated.",
    );
  });
});
