import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DETAIL } from "../../../shared/terminals.ts";
import { detailOf, writtenBy } from "./details.ts";
import { assemble, claudeRunning, claudeTurnLine, type Part, redact, titled } from "./turns.ts";

const clean = (text: string, max: number) => redact(text).slice(0, max);
const of = (name: string, input: unknown) => detailOf(name, input, clean)?.detail;

describe("detailOf", () => {
  test("a proposed plan gives its Markdown, cut and with secrets covered", () => {
    expect(of("ExitPlanMode", { plan: "# Plan\n\n1. Do it" })).toEqual({
      kind: "plan",
      text: "# Plan\n\n1. Do it",
    });
    const long = of("ExitPlanMode", { plan: "x".repeat(DETAIL.plan + 50) });
    expect(long?.kind === "plan" && long.text.length).toBe(DETAIL.plan);
    expect(of("ExitPlanMode", { plan: "  " })).toBeUndefined();
    expect(of("ExitPlanMode", {})).toBeUndefined();
    expect(of("ExitPlanMode", { plan: 3 })).toBeUndefined();
  });

  test("a workboard call gives its tasks, by the tool's full name only", () => {
    const input = {
      update: {
        replace: true,
        tasks: [
          { id: "a", title: "Reader controls" },
          { id: "a1", title: "Mode", parent: "a", state: "running" },
          { id: "a2", state: "completed" },
          { id: "a3", state: "odd" },
        ],
      },
    };
    expect(of("mcp__workboard__progress", input)).toEqual({
      kind: "tasks",
      tasks: [
        { id: "a", title: "Reader controls" },
        { id: "a1", title: "Mode", state: "running", parent: "a" },
        { id: "a2", title: "", state: "completed" },
        { id: "a3", title: "" },
      ],
    });
    // Another server's tool of the same short name is not the workboard's.
    expect(of("mcp__other__progress", input)).toBeUndefined();
    expect(of("mcp__workboard__progress", { update: { tasks: "no" } })).toBeUndefined();
    const many = { update: { tasks: Array.from({ length: 40 }, (_, i) => ({ id: `t${i}` })) } };
    const cut = of("mcp__workboard__progress", many);
    expect(cut?.kind === "tasks" && [cut.tasks.length, cut.more]).toEqual([DETAIL.rows, 10]);
  });

  test("vista gives a comparison, cards or a draft; an unknown kind gives nothing", () => {
    expect(
      of("mcp__vista__show", {
        kind: "compare",
        title: "Where the mode comes from",
        options: ["Screen", "Transcript"],
        topics: [
          {
            name: "Fresh",
            rows: [
              { label: "After a key", values: ["200 ms", "next message"], best: 0 },
              { label: "By value", values: ["yes", "no"], best: "yes" },
              { label: "No best", values: [1, 2] },
            ],
          },
        ],
        verdict: "The screen.",
      }),
    ).toEqual({
      kind: "compare",
      title: "Where the mode comes from",
      options: ["Screen", "Transcript"],
      topics: [
        {
          name: "Fresh",
          rows: [
            { label: "After a key", values: ["200 ms", "next message"], best: 0 },
            { label: "By value", values: ["yes", "no"], best: 0 },
            { label: "No best", values: ["1", "2"] },
          ],
        },
      ],
      verdict: "The screen.",
    });
    expect(
      of("mcp__vista__show", {
        kind: "cards",
        title: "Slowest",
        items: [{ name: "/api/x", metric: "1.2 s", image: "a.png" }],
      }),
    ).toEqual({ kind: "cards", title: "Slowest", items: [{ name: "/api/x", metric: "1.2 s" }] });
    const draft = of("mcp__vista__show", {
      kind: "draft",
      title: "Commit",
      subject: "Fix it",
      body: `API_TOKEN=abc123\n${"x".repeat(5000)}`,
    });
    expect(draft?.kind === "draft" && draft.body.startsWith("API_TOKEN=•••\n")).toBe(true);
    expect(draft?.kind === "draft" && draft.body.length).toBe(DETAIL.chars);
    expect(of("mcp__vista__show", { kind: "chart", title: "x" })).toBeUndefined();
  });

  test("log-pose and dock", () => {
    expect(of("mcp__log-pose__set", { effort: "high", reason: "Risky change" })).toEqual({
      kind: "effort",
      effort: "high",
      reason: "Risky change",
    });
    expect(
      of("mcp__dock__actions", {
        title: "Open",
        items: [
          { label: "The reader", kind: "file", path: "web/reader.tsx", line: 12 },
          { label: "Docs", kind: "url", href: "https://example.com" },
          { label: "Folder", kind: "finder" },
        ],
      }),
    ).toEqual({
      kind: "links",
      title: "Open",
      items: [
        { label: "The reader", kind: "file", target: "web/reader.tsx:12" },
        { label: "Docs", kind: "url", target: "https://example.com" },
        { label: "Folder", kind: "finder" },
      ],
    });
  });

  test("a message to another session or to the room, by each way agents send one", () => {
    expect(of("SendMessage", { to: "canvas", message: "Done.", summary: "x" })).toEqual({
      kind: "message",
      via: "session",
      to: "canvas",
      text: "Done.",
    });
    expect(of("SendMessage", { message: "to nobody" })).toBeUndefined();
    const bash = (command: string) => detailOf("Bash", { command }, clean);
    expect(bash('bin/aos message send t9 --text "Are you \\"done\\"?"')?.detail).toEqual({
      kind: "message",
      via: "session",
      to: "t9",
      text: 'Are you "done"?',
    });
    expect(bash("cd /app && aos room post --reply 0a1b --text 'Ship it.'")?.detail).toEqual({
      kind: "message",
      via: "room",
      to: "",
      text: "Ship it.",
    });
    // Written to a file by a heredoc of the same command, or read from stdin.
    const heredoc =
      "cat > /tmp/m.md <<'EOF'\nFirst line\n\nSecond.\nEOF\nbin/aos room post --text-file /tmp/m.md";
    expect(bash(heredoc)).toEqual({
      detail: { kind: "message", via: "room", to: "", text: "First line\n\nSecond." },
    });
    expect(
      bash("bin/aos message send t9 --text-file - <<EOF\nFrom stdin\nEOF")?.detail,
    ).toMatchObject({ to: "t9", text: "From stdin" });
    // Only named: the caller looks for the Write that made the file. A variable names nothing.
    expect(bash("bin/aos message send t9 --text-file /tmp/later.md")).toEqual({
      detail: { kind: "message", via: "session", to: "t9", text: "" },
      needs: "/tmp/later.md",
    });
    expect(bash('bin/aos room post --text-file "$f"')).toEqual({
      detail: { kind: "message", via: "room", to: "", text: "" },
    });
    // Another aos command, and a command that only mentions it, are plain rows.
    expect(bash("bin/aos message list")).toBeUndefined();
    expect(bash("grep -n 'room post' scripts/aos.ts")).toBeUndefined();
  });

  test("a Write keeps what it wrote", () => {
    expect(writtenBy("Write", { file_path: "/tmp/m.md", content: " Hello \n" }, clean)).toEqual({
      path: "/tmp/m.md",
      text: "Hello",
    });
    expect(writtenBy("Edit", { file_path: "/tmp/m.md", content: "x" }, clean)).toBeUndefined();
  });
});

const record = (blocks: unknown[], at = "2026-11-20T10:00:00.000Z") =>
  JSON.stringify({ type: "assistant", timestamp: at, message: { content: blocks } });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

describe("details in a turn", () => {
  const steps = (lines: string[], limit = 10) =>
    assemble(lines.flatMap(claudeTurnLine), limit).flatMap((m) => m.steps ?? []);

  test("a message sent with --text-file reads the Write before it; a plan keeps its titles", () => {
    const out = steps([
      record([use("w", "Write", { file_path: "/tmp/m.md", content: "Written before." })]),
      record([use("b", "Bash", { command: "bin/aos message send t9 --text-file /tmp/m.md" })]),
      record([
        use("p1", "mcp__workboard__progress", { update: { tasks: [{ id: "a", title: "Mode" }] } }),
      ]),
      record([
        use("p2", "mcp__workboard__progress", {
          update: {
            tasks: [
              { id: "a", state: "completed" },
              { id: "z", state: "running" },
            ],
          },
        }),
      ]),
    ]);
    expect(out.map((s) => s.type === "tool" && s.detail)).toEqual([
      undefined,
      { kind: "message", via: "session", to: "t9", text: "Written before." },
      { kind: "tasks", tasks: [{ id: "a", title: "Mode" }] },
      {
        kind: "tasks",
        tasks: [
          { id: "a", title: "Mode", state: "completed" },
          { id: "z", title: "", state: "running" },
        ],
      },
    ]);
    // Nothing of the bookkeeping goes out.
    expect(JSON.stringify(out)).not.toContain("wrote");
    expect(JSON.stringify(out)).not.toContain("needs");
  });

  test("the details of one read fit their budget, the newest kept", () => {
    const body = "x".repeat(DETAIL.chars);
    const parts: Part[] = Array.from({ length: 30 }, (_, i) => ({
      kind: "step",
      at: null,
      id: `d${i}`,
      step: {
        type: "tool",
        name: "show",
        summary: "",
        state: "running",
        detail: { kind: "draft", title: `Draft ${i}`, body },
      },
    }));
    const [answer] = assemble(parts, 10);
    const kept = (answer?.steps ?? []).map((s) => s.type === "tool" && Boolean(s.detail));
    const fits = Math.floor(
      DETAIL.bytes / JSON.stringify({ kind: "draft", title: "Draft 10", body }).length,
    );
    expect(kept.filter(Boolean)).toHaveLength(fits);
    expect(kept.at(-1)).toBe(true);
    expect(kept[0]).toBe(false);
  });

  test("a plan read without its first call takes its titles from the workboard", () => {
    const messages = assemble(
      [
        record([
          use("p", "mcp__workboard__progress", {
            update: {
              tasks: [
                { id: "a", state: "completed" },
                { id: "b", title: "Named here" },
              ],
            },
          }),
        ]),
      ].flatMap(claudeTurnLine),
      10,
    );
    const kept = new Map([
      ["a", "Kept by the workboard, API_TOKEN=abc123"],
      ["b", "Not this one"],
    ]);
    const out = titled(messages, kept);
    expect(out.flatMap((m) => m.steps ?? []).map((s) => s.type === "tool" && s.detail)).toEqual([
      {
        kind: "tasks",
        tasks: [
          { id: "a", title: "Kept by the workboard, API_TOKEN=•••", state: "completed" },
          { id: "b", title: "Named here" },
        ],
      },
    ]);
    // What was read is left as read (a cache holds it), and is the same when nothing is missing.
    expect(JSON.stringify(messages)).not.toContain("Kept by");
    expect(titled(messages, new Map())).toBe(messages);
    expect(titled(out, kept)).toBe(out);
  });
});

describe("claudeRunning", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-running-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const answer = (model: string, extra = {}) =>
    `${JSON.stringify({ type: "assistant", message: { model, content: [] }, ...extra })}\n`;

  test("the model and effort of the last answer of the session itself", async () => {
    const path = join(dir, "s.jsonl");
    writeFileSync(path, answer("claude-opus-5-5", { effort: "high" }));
    expect(await claudeRunning(path)).toEqual({ model: "claude-opus-5-5", effort: "high" });
    // A subagent's answer and Claude Code's own notice are not the session's model.
    appendFileSync(
      path,
      answer("claude-fable-5-2") +
        answer("claude-haiku-5-5", { isSidechain: true, effort: "low" }) +
        answer("<synthetic>") +
        `${JSON.stringify({ type: "user", message: { content: 'the "assistant" said' } })}\n`,
    );
    expect(await claudeRunning(path)).toEqual({ model: "claude-fable-5-2" });
    expect(await claudeRunning(join(dir, "none.jsonl"))).toEqual({});
  });
});
