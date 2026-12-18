import { describe, expect, test } from "bun:test";
import { ClaudeState, checkKind, claudeLines, toolDetail } from "./claude.ts";

// D4: how a tool call ended, and test/type/lint/e2e runs among Bash calls, in agent_events'
// detail. Names and flags only: never the command or its output.

const base = {
  isSidechain: false,
  entrypoint: "cli",
  cwd: "/w/app",
  gitBranch: "main",
  sessionId: "s-1",
};
const line = (o: object) => JSON.stringify({ ...base, ...o });
const use = (id: string, name: string, input: object, at: string) =>
  line({
    type: "assistant",
    uuid: `a-${id}`,
    timestamp: at,
    message: {
      id: `m-${id}`,
      model: "claude-opus-5-5",
      content: [{ type: "tool_use", id, name, input }],
    },
  });
const fail = (id: string, content: string, at: string) =>
  line({
    type: "user",
    uuid: `r-${id}`,
    timestamp: at,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, is_error: true, content }],
    },
  });

describe("tool outcome and check tags", () => {
  test("checkKind names the kind of check, and nothing else", () => {
    expect(checkKind("nice -n 19 bun test server/x.test.ts")).toBe("test");
    expect(checkKind("bunx tsc --noEmit -p .")).toBe("types");
    expect(checkKind("bunx biome check --write a.ts")).toBe("lint");
    expect(checkKind("bun run check --force")).toBe("suite");
    expect(checkKind("bun run e2e:isolated e2e/a.e2e.ts --project main")).toBe("e2e");
    expect(checkKind("git status")).toBe("");
    expect(checkKind("cd /w/app && timeout 600 bun run typecheck")).toBe("types");
    expect(checkKind("FORCE=1 bun run lint")).toBe("lint");
    expect(checkKind("bun lint")).toBe("lint");
    expect(checkKind("bunx playwright test e2e/a.e2e.ts")).toBe("e2e");
  });

  test("checkKind ignores a tool's name inside an argument", () => {
    expect(checkKind('git commit -m "fix tsc error"')).toBe("");
    expect(checkKind("cat biome.json")).toBe("");
    expect(checkKind("git grep biome")).toBe("");
    expect(checkKind('bin/aos room post --text "bun run check green"')).toBe("");
    expect(checkKind("cat playwright.config.ts")).toBe("");
    expect(checkKind("bunx playwright install")).toBe("");
    expect(checkKind('bin/aos room post --text "done (bun test ok)"')).toBe("");
    expect(checkKind('git commit -m "a; tsc"')).toBe("");
    expect(checkKind("cat > p.md <<'EOF'\nbun run check green\nEOF")).toBe("");
    expect(checkKind("cat > p.md <<'EOF'\nx\nEOF\nbun test")).toBe("test");
  });

  test("toolDetail keeps a check's kind and says how it ended", () => {
    expect(toolDetail("", "answered")).toBe("");
    expect(toolDetail("", "error")).toBe("error");
    expect(toolDetail("test", "answered")).toBe("check:test");
    expect(toolDetail("test", "error")).toBe("check-fail:test");
    expect(toolDetail("types", "denied")).toBe("check-denied:types");
  });

  test("an error result marks its tool's row at the tool's own time; the command is never stored", () => {
    const T = "2026-12-05T10:00:";
    const lines = [
      use("t1", "Bash", { command: "bun test secret-path.test.ts" }, `${T}00.000Z`),
      use("t2", "Bash", { command: "bunx tsc --noEmit" }, `${T}01.000Z`),
      use("t3", "Edit", { file_path: "/w/app/a.ts" }, `${T}02.000Z`),
      use("t4", "Bash", { command: "rm -r build" }, `${T}03.000Z`),
      fail("t1", "Exit code 1\n(fail) one", `${T}10.000Z`),
      fail("t3", "String to replace not found", `${T}11.000Z`),
      fail("t4", "PreToolUse:Bash hook error: blocked", `${T}12.000Z`),
    ];
    const state = ClaudeState.parse({ cwd: "", branch: "" });
    const out = claudeLines(lines, { sessionId: "s-1", agent: "" }, state);
    const tools = out.events
      .filter((e) => e.kind === "tool")
      .map((e) => [e.id, e.name, e.detail, e.at]);
    // The last row of an id is the one the table keeps (INSERT OR REPLACE).
    const last = new Map(tools.map((t) => [t[0], t]));
    expect([...last.values()]).toEqual([
      ["t1", "Bash", "check-fail:test", `${T}00.000Z`],
      ["t2", "Bash", "check:types", `${T}01.000Z`],
      ["t3", "Edit", "error", `${T}02.000Z`],
      ["t4", "Bash", "denied", `${T}03.000Z`],
    ]);
    expect(JSON.stringify(out)).not.toContain("secret-path");
    expect(JSON.stringify(state)).not.toContain("secret-path");
    // Marked tools leave the open list; the one with no error stays until it is pushed out.
    expect(state.tools?.map((t) => t.id)).toEqual(["t2"]);
  });

  test("a failure a pipe hid marks its check as failed, through the line filter", () => {
    const T = "2026-12-05T13:00:";
    const hidden = (id: string, kind: string) =>
      line({
        type: "user",
        uuid: `r-${id}`,
        timestamp: `${T}09.000Z`,
        toolUseResult: { stdout: "out", hiddenRunFailure: kind },
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: "(fail) x" }],
        },
      });
    const state = ClaudeState.parse({ cwd: "", branch: "" });
    const out = claudeLines(
      [
        use("h1", "Bash", { command: "bun test 2>&1 | tail -5" }, `${T}00.000Z`),
        use("h2", "Bash", { command: "bun run check | tail" }, `${T}01.000Z`),
        hidden("h1", "tests"),
        hidden("h2", "other"),
      ],
      { sessionId: "s-1", agent: "" },
      state,
    );
    const last = new Map(
      out.events.filter((e) => e.kind === "tool").map((e) => [e.id, e.detail] as const),
    );
    expect([...last]).toEqual([
      ["h1", "check-fail:test"],
      ["h2", "check-fail:suite"],
    ]);
  });

  test("the error row keeps the place of its call, not of its result", () => {
    const T = "2026-12-05T12:00:";
    const state = ClaudeState.parse({ cwd: "", branch: "" });
    const out = claudeLines(
      [
        use("t5", "Bash", { command: "git checkout -b x && bun test" }, `${T}00.000Z`),
        fail("t5", "Exit code 1", `${T}05.000Z`).replace('"gitBranch":"main"', '"gitBranch":"x"'),
      ],
      { sessionId: "s-1", agent: "" },
      state,
    );
    const rows = out.events.filter((e) => e.kind === "tool" && e.id === "t5");
    expect(rows.at(-1)).toMatchObject({ detail: "check-fail:test", branch: "main" });
  });

  test("a result read in a later slice still finds its tool through the saved state", () => {
    const T = "2026-12-05T11:00:";
    const state = ClaudeState.parse({ cwd: "", branch: "" });
    claudeLines(
      [use("t9", "Bash", { command: "bun run check" }, `${T}00.000Z`)],
      { sessionId: "s-1", agent: "" },
      state,
    );
    const saved = ClaudeState.parse(JSON.parse(JSON.stringify(state)));
    const out = claudeLines(
      [fail("t9", "Exit code 1", `${T}30.000Z`)],
      { sessionId: "s-1", agent: "" },
      saved,
    );
    expect(out.events.find((e) => e.kind === "tool")).toMatchObject({
      id: "t9",
      detail: "check-fail:suite",
      at: `${T}00.000Z`,
    });
  });
});
