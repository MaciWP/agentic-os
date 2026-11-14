import { describe, expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { terminal } from "../terminals/test-fixtures.ts";
import { UpdateDialog } from "./update-checkout.tsx";

const status = (over: Record<string, unknown> = {}) => ({
  repo: true,
  branch: "dev",
  oid: "abc1234",
  upstream: "origin/dev",
  ahead: 0,
  behind: 21,
  files: [{ path: ".claude/settings.json", kind: "modified", x: ".", y: "M" }],
  truncated: false,
  versions: {},
  ...over,
});

const render = (s: unknown, terminals = [] as ReturnType<typeof terminal>[]) =>
  renderWith(<UpdateDialog location="repo:backend" label="backend/dev" onClose={() => {}} />, [
    [["projects", "git", "status", "repo:backend"], s],
    [["terminals"], { terminals, locations: [] }],
  ]);

describe("UpdateDialog", () => {
  test("says what the update does, what stays and what is open, before it runs", async () => {
    const claude = terminal({
      id: "c1",
      location: "repo:backend",
      cwd: "/r/backend",
      agent: { sessionId: "s", state: "needs_you" },
    });
    // Ended, or in another checkout: not open here.
    const other = terminal({ id: "c2", location: "repo:front" });
    const ended = terminal({ id: "c3", location: "repo:backend", state: "exited" });
    const html = await render(status(), [claude, other, ended]);
    expect(html).toContain('aria-label="Update backend/dev"');
    expect(html).toContain("21 commits behind");
    expect(html).toContain("Fast-forward only");
    expect(html).toContain("Your changes · 1");
    expect(html).toContain(".claude/settings.json");
    expect(html).toContain("Open here · 1");
    expect(html).toContain(" · waiting for you");
    expect(html).toContain("Update anyway");
  });

  test("a clean checkout with nothing open just says Update; no upstream disables it", async () => {
    const clean = await render(status({ files: [] }));
    expect(clean).not.toContain("Your changes");
    expect(clean).not.toContain("Open here");
    expect(clean).toMatch(/>Update<\/button>/);
    const loose = await render(status({ upstream: null, files: [] }));
    expect(loose).toContain("does not track a remote branch");
    expect(loose).toMatch(/disabled="">Update<\/button>/);
  });
});
