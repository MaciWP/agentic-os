import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../db.ts";
import { onDialog } from "../agents/asks.ts";
import { claudeTranscript } from "../agents/doing.ts";
import type { TerminalInfo } from "./contract.ts";
import { due, Hibernator, lastWrite, shellsUnder, waking } from "./hibernate.ts";

// The rule the composition root gives the Hibernator (server/deps.ts).
const atRest = (t: TerminalInfo) =>
  t.state === "running" && t.agent?.state === "needs_you" && onDialog(t.agent) === false;

const MIN = 60_000;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (min: number) => NOW - min * MIN;

const terminal = (id: string, over: Partial<TerminalInfo> = {}): TerminalInfo => ({
  id,
  harness: "claude",
  location: "app",
  cwd: "/x",
  ticket: null,
  name: null,
  env: null,
  action: null,
  state: "running",
  exitCode: null,
  signal: null,
  error: null,
  overflowed: false,
  attached: false,
  activity: null,
  lastOutputAt: null,
  pid: 100,
  startedAt: "2026-12-06T07:00:00Z",
  endedAt: null,
  agent: { sessionId: "s", state: "needs_you" },
  ...over,
});

describe("what may hibernate", () => {
  test("an agent is at rest when its turn ended, also on a question in prose, never on a dialog", () => {
    expect(atRest(terminal("a"))).toBe(true);
    const decision = {
      sessionId: "s",
      state: "needs_you",
      asks: "question",
      ask: { kind: "decision" },
    };
    expect(atRest(terminal("a", { agent: decision as TerminalInfo["agent"] }))).toBe(true);
    for (const asks of ["permission", "question", "plan"]) {
      const agent = { sessionId: "s", state: "needs_you", asks } as TerminalInfo["agent"];
      expect(atRest(terminal("a", { agent }))).toBe(false);
    }
    const working = { sessionId: "s", state: "working" } as TerminalInfo["agent"];
    expect(atRest(terminal("a", { agent: working }))).toBe(false);
    expect(atRest(terminal("a", { agent: null }))).toBe(false);
    expect(atRest(terminal("a", { state: "exited" }))).toBe(false);
  });

  test("every rule must hold: rest, no input, no transcript write and no background shell", () => {
    const idle = { restSince: ago(61), lastInputAt: null, lastWriteAt: ago(61), shells: 0 };
    expect(due(idle, NOW, 60 * MIN)).toBe(true);
    expect(due({ ...idle, restSince: ago(59) }, NOW, 60 * MIN)).toBe(false);
    expect(due({ ...idle, restSince: null }, NOW, 60 * MIN)).toBe(false);
    expect(due({ ...idle, lastInputAt: ago(5) }, NOW, 60 * MIN)).toBe(false);
    expect(due({ ...idle, lastWriteAt: ago(5) }, NOW, 60 * MIN)).toBe(false);
    // No transcript found is no proof that it is idle.
    expect(due({ ...idle, lastWriteAt: null }, NOW, 60 * MIN)).toBe(false);
    expect(due({ ...idle, shells: 1 }, NOW, 60 * MIN)).toBe(false);
  });

  test("a shell at any depth under an agent counts; its MCP servers do not", () => {
    const ps = [
      "  100     1 /Users/x/.local/bin/claude",
      "  101   100 node",
      "  102   101 /bin/zsh",
      "  200     1 claude",
      "  201   200 /opt/homebrew/bin/node",
      "  300     1 claude",
      "  301   300 -zsh",
    ].join("\n");
    expect([...shellsUnder(ps, [100, 200, 300, 999])]).toEqual([
      [100, 1],
      [200, 0],
      [300, 1],
      [999, 0],
    ]);
  });

  test("the newest write is a subagent's file that grew, not the folder's own time", async () => {
    const home = mkdtempSync(join(tmpdir(), "aos-rest-"));
    const sid = "0f0e0d0c-0b0a-4908-8706-050403020100";
    const project = join(home, ".claude", "projects", "-x");
    mkdirSync(join(project, sid, "subagents"), { recursive: true });
    const old = new Date(ago(120));
    const sub = join(project, sid, "subagents", "agent-1.jsonl");
    for (const f of [join(project, `${sid}.jsonl`), sub]) {
      writeFileSync(f, "{}\n");
      utimesSync(f, old, old);
    }
    utimesSync(join(project, sid, "subagents"), old, old);
    const transcript = async (t: TerminalInfo) =>
      t.agent?.sessionId ? claudeTranscript(home, t.agent.sessionId) : null;
    const t = terminal("a", { agent: { sessionId: sid, state: "needs_you" } });
    expect(await lastWrite(transcript, t)).toBe(ago(120));
    const fresh = new Date(ago(2));
    utimesSync(sub, fresh, fresh);
    utimesSync(join(project, sid, "subagents"), old, old);
    expect(await lastWrite(transcript, t)).toBe(ago(2));
    expect(
      await lastWrite(
        transcript,
        terminal("b", { agent: { sessionId: null, state: "needs_you" } }),
      ),
    ).toBeNull();
  });
});

describe("Hibernator", () => {
  const setup = (list: () => TerminalInfo[], over: Record<string, unknown> = {}) => {
    const db = openDb(":memory:");
    const insert = db.query(
      `INSERT INTO terminal_sessions (id, harness, location, cwd, state, started_at, resumes)
       VALUES (?, 'claude', 'app', '/x', 'running', '2026-12-06T07:00:00Z', 0)`,
    );
    for (const t of list()) insert.run(t.id);
    const hibernated: string[] = [];
    let now = NOW;
    const h = new Hibernator({
      db,
      transcript: async () => null,
      atRest,
      terminals: {
        subscribe: () => () => {},
        list: async () => list(),
        hibernate: async (id: string) => {
          hibernated.push(id);
          return true;
        },
      },
      now: () => now,
      ps: async () => "",
      lastWrite: async () => ago(600),
      ...over,
    });
    const rest = (id: string) =>
      db
        .query<{ r: string | null }, [string]>(
          "SELECT rest_since AS r FROM terminal_sessions WHERE id = ?",
        )
        .get(id)?.r ?? null;
    return { h, hibernated, rest, at: (ms: number) => (now = ms) };
  };

  test("rest_since is written when an agent comes to rest and cleared when it works again", () => {
    let list = [terminal("a"), terminal("b", { agent: { sessionId: "s", state: "working" } })];
    const { h, rest } = setup(() => list);
    h.mark(list, NOW);
    expect(rest("a")).toBe(new Date(NOW).toISOString());
    expect(rest("b")).toBeNull();
    // Still at rest later: the first moment is kept.
    h.mark(list, NOW + 5 * MIN);
    expect(rest("a")).toBe(new Date(NOW).toISOString());
    list = [terminal("a", { agent: { sessionId: "s", state: "working" } })];
    h.mark(list, NOW + 6 * MIN);
    expect(rest("a")).toBeNull();
  });

  test("after an hour at rest it hibernates, the longest at rest first; before that, nothing", async () => {
    const list = [terminal("a", { pid: 1 }), terminal("b", { pid: 2 })];
    const { h, hibernated, at } = setup(() => list);
    h.mark([list[0] as TerminalInfo], NOW);
    h.mark(list, NOW + 10 * MIN);
    at(NOW + 59 * MIN);
    expect(await h.tick()).toEqual([]);
    at(NOW + 61 * MIN);
    expect(await h.tick()).toEqual(["a"]);
    at(NOW + 71 * MIN);
    expect(await h.tick()).toEqual(["a", "b"]);
    expect(hibernated).toEqual(["a", "a", "b"]);
  });

  test("under memory pressure ten minutes are enough, one per tick", async () => {
    const list = [terminal("a", { pid: 1 }), terminal("b", { pid: 2 })];
    const { h, at } = setup(() => list, { level: () => "warn", lastWrite: async () => ago(30) });
    h.mark(list, NOW);
    at(NOW + 11 * MIN);
    expect(await h.tick()).toHaveLength(1);
  });

  test("a background shell or a fresh subagent write keeps it awake; 0 turns it off", async () => {
    const list = [terminal("a", { pid: 100 })];
    const shell = setup(() => list, { ps: async () => " 101 100 /bin/zsh" });
    shell.h.mark(list, NOW);
    shell.at(NOW + 90 * MIN);
    expect(await shell.h.tick()).toEqual([]);
    const writing = setup(() => list, { lastWrite: async () => NOW + 89 * MIN });
    writing.h.mark(list, NOW);
    writing.at(NOW + 90 * MIN);
    expect(await writing.h.tick()).toEqual([]);
    const off = setup(() => list, { afterMs: 0 });
    off.h.mark(list, NOW);
    off.at(NOW + 90 * MIN);
    expect(await off.h.tick()).toEqual([]);
    expect(off.rest("a")).not.toBeNull();
  });
});

describe("waking", () => {
  test("a hibernated terminal that wakes hands its reservations to its new generation", async () => {
    const adopted: string[][] = [];
    const inner = {
      env: Promise.resolve({}),
      get: async (id: string) =>
        id === "h"
          ? terminal("h", { state: "hibernated", startedAt: "old" })
          : terminal("l", { state: "lost" }),
      resume: async (id: string) => terminal(id, { startedAt: "new" }),
    };
    const t = waking(inner as never, (...args) => adopted.push(args));
    expect((await t.resume("h"))?.startedAt).toBe("new");
    await t.resume("l");
    expect(adopted).toEqual([["h", "old", "new"]]);
  });
});
