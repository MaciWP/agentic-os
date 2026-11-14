import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { renderWith } from "../../test-render.tsx";
import { type Pick, resolvePick } from "./changes.ts";
import type { GitStatus } from "./queries.ts";
import { SourceControl } from "./source-control.tsx";
import { SyncNote } from "./sync-note.tsx";
import { status } from "./test-fixtures.ts";

const column = (s: GitStatus, pick: Pick | null = null) =>
  renderWith(<SourceControl location="repo:alpha" s={s} pick={pick} onPick={() => {}} />);

const between = (html: string, from: string, to?: string) =>
  html.slice(html.indexOf(from), to ? html.indexOf(to) : undefined);

describe("SourceControl", () => {
  test("branch, upstream and counts; files by group as a tree, each with its actions", async () => {
    const html = await column(status(), { path: "src/a.txt", staged: false });
    expect(html).toContain(">main<");
    expect(html).toContain("→ origin/main");
    expect(html).toContain("1 commit ahead, 2 commits behind");
    const staged = between(html, 'aria-label="Staged"', 'aria-label="Changes"');
    expect(staged).toContain('aria-label="both.txt, modified"');
    expect(staged).toContain('aria-label="new name.txt, renamed"');
    expect(staged).toContain("← old name.txt");
    expect(staged).toContain('aria-label="Unstage both.txt"');
    expect(staged).toContain('aria-label="Unstage everything in Staged"');
    expect(staged).not.toContain("src/a.txt");
    const unstaged = between(html, 'aria-label="Changes"', 'aria-label="Untracked"');
    // The tree: a folder row, then the file by its name under it.
    expect(unstaged).toMatch(/>src<.*aria-label="src\/a.txt, modified"/s);
    expect(unstaged).toContain('aria-label="Stage src/a.txt"');
    expect(unstaged).toContain('aria-label="Discard changes of src/a.txt"');
    expect(unstaged).not.toContain("fresh/x.txt");
    expect(unstaged).toMatch(/aria-pressed="true"[^>]*aria-label="src\/a.txt, modified"/);
    // New files have their own group: staged or left there, never discarded from here.
    const untracked = between(html, 'aria-label="Untracked"', 'aria-label="Commit"');
    expect(untracked).toContain('aria-label="fresh/x.txt, new"');
    expect(untracked).toContain('aria-label="Stage fresh/x.txt"');
    expect(untracked).toContain('aria-label="Stage everything in Untracked"');
    expect(untracked).not.toContain("Discard");
    expect(untracked).not.toContain("Unstage");
  });

  test("a staged new file is in Staged, and only there", async () => {
    const html = await column(
      status({ files: [{ path: "fresh/x.txt", orig: null, x: "A", y: ".", kind: "changed" }] }),
    );
    expect(html).toContain('aria-label="Unstage fresh/x.txt"');
    expect(html).not.toContain('aria-label="Untracked"');
    expect(html).not.toContain('aria-label="Changes"');
  });

  test("conflicts come first and are marked resolved, not staged; commit waits for them", async () => {
    const html = await column(
      status({
        truncated: true,
        files: [{ path: "both.ts", orig: null, x: "U", y: "U", kind: "conflict" }],
      }),
    );
    const conflicts = between(html, 'aria-label="Conflicted"', 'aria-label="Commit"');
    expect(conflicts).toContain('aria-label="both.ts, conflicted"');
    expect(conflicts).toContain('aria-label="Mark both.ts as resolved"');
    expect(conflicts).not.toContain('aria-label="Stage both.ts"');
    expect(html).toContain("the first 1 are shown");
    expect(html).toContain('title="Resolve the conflicts before the commit."');
  });

  test("the commit button counts what is staged and says why it is off", async () => {
    const some = await column(status());
    expect(some).toContain("Commit (2)");
    expect(some).toContain('title="Write the commit message."');
    const none = await column(status({ files: [status().files[0] as GitStatus["files"][number]] }));
    expect(none).toContain("Commit (0)");
    expect(none).toContain("Stage files for the commit.");
    const clean = await column(status({ files: [], ahead: 0, behind: 0 }));
    expect(clean).toContain("the working tree is clean");
    expect(clean).not.toContain("ahead");
  });

  test("fetch with an upstream; fast-forward when behind; push when ahead or unpublished", async () => {
    const both = await column(status());
    expect(both).toContain(">Fetch<");
    expect(both).toContain(">Advance<");
    expect(both).toContain(">Push<");
    const even = await column(status({ behind: 0, ahead: 0 }));
    expect(even).toContain(">Fetch<");
    expect(even).not.toContain(">Advance<");
    expect(even).not.toContain(">Push<");
    const alone = await column(status({ upstream: null, ahead: null, behind: null }));
    expect(alone).not.toContain("Fetch");
    expect(alone).toContain(">Publish branch<");
    const detached = await column(status({ branch: null, upstream: null }));
    expect(detached).toContain("detached HEAD");
    expect(detached).not.toContain(">Advance<");
    expect(detached).not.toContain("Publish branch");
    expect(detached).not.toContain("no upstream");
  });
});

describe("resolvePick", () => {
  test("the same side, then the same path on the other side, then the first file", () => {
    const s = status();
    expect(resolvePick(s, { path: "both.txt", staged: false })).toEqual({
      path: "both.txt",
      staged: false,
    });
    expect(resolvePick(s, { path: "new name.txt", staged: false })).toEqual({
      path: "new name.txt",
      staged: true,
    });
    expect(resolvePick(s, { path: "gone", staged: false })).toEqual({
      path: "both.txt",
      staged: true,
    });
    expect(resolvePick(status({ files: [] }), null)).toBeNull();
  });
});

describe("SyncNote", () => {
  const note = (p: Omit<Parameters<typeof SyncNote>[0], "location">) =>
    renderToStaticMarkup(<SyncNote location="repo:a" {...p} />);
  const pulled = { branch: "main", from: "1111111aaaa", to: "2222222bbbb", submodules: null };

  test("says what the fetch, the fast-forward or the push did", () => {
    expect(note({ op: undefined, result: undefined, error: null })).toBe("");
    expect(note({ op: "fetch", result: null, error: null })).toContain("Remote checked");
    const moved = note({
      op: "pull",
      result: { ...pulled, result: "updated", commits: 2 },
      error: null,
    });
    expect(moved).toContain('role="status"');
    expect(moved).toContain("main advanced 2 commits: 1111111 → 2222222.");
    const even = note({
      op: "pull",
      result: { ...pulled, result: "up_to_date", commits: 0 },
      error: null,
    });
    expect(even).toContain("main was already up to date with its upstream.");
    const pushed = { branch: "main", remote: "origin", upstreamSet: false, commits: 3 };
    expect(note({ op: "push", result: pushed, error: null })).toContain(
      "main pushed to origin: 3 commits.",
    );
    expect(note({ op: "push", result: { ...pushed, upstreamSet: true }, error: null })).toContain(
      "main published to origin; it now follows it.",
    );
  });

  test("a refusal is an alert in the server's own words", () => {
    const html = note({
      op: "pull",
      result: undefined,
      error: new Error("There is 1 changed file"),
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Not advanced: There is 1 changed file");
    expect(note({ op: "fetch", result: undefined, error: new Error("x") })).toContain(
      "Could not fetch: x",
    );
    expect(note({ op: "push", result: undefined, error: new Error("y") })).toContain(
      "Not pushed: y",
    );
  });
});
