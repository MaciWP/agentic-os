import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GitCounts } from "./panel.tsx";

describe("GitCounts", () => {
  const counts = (s: Parameters<typeof GitCounts>[0]["s"]) =>
    renderToStaticMarkup(<GitCounts s={s} />);

  test("clean and in step with the upstream shows nothing", () => {
    expect(counts({ branch: "main", ahead: 0, behind: 0, changed: 0, truncated: false })).toBe("");
    expect(counts(undefined)).toBe("");
  });

  test("commits to push and pull and the changed files, spelled out for screen readers", () => {
    const html = counts({ branch: "main", ahead: 1, behind: 2, changed: 4, truncated: false });
    expect(html).toContain("↑1 ↓2 · 4 changes");
    expect(html).toContain("1 commit ahead, 2 commits behind, 4 files changed");
    const capped = counts({
      branch: "x",
      ahead: null,
      behind: null,
      changed: 2000,
      truncated: true,
    });
    expect(capped).toContain("2000+ changes");
  });
});
