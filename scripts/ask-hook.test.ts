import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../server/app.ts";
import { ConfigSchema } from "../server/config.ts";
import { APP_ROOT } from "../server/config-host.ts";
import { openDb } from "../server/db.ts";
import { AgentAsks } from "../server/features/agents/asks.ts";
import type { TerminalInfo, Terminals } from "../server/features/terminals/contract.ts";
import { AttachTokens } from "../server/features/terminals/ws-guard.ts";
import { until } from "../server/test-wait.ts";
import { askHook, RETRY_MS, UNREACHABLE_MS } from "./ask-hook.ts";

const INPUT = { questions: [{ question: "Size?", options: [{ label: "S" }, { label: "L" }] }] };
const payload = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    hook_event_name: "PermissionRequest",
    session_id: "s1",
    tool_name: "AskUserQuestion",
    tool_input: INPUT,
    ...over,
  });
const DECISION = { behavior: "allow", updatedInput: { ...INPUT, answers: { "Size?": "L" } } };

class Down extends Error {}

// The hook against a fake server: each call answered in turn by `replies` (an error is thrown).
function harness(replies: unknown[]) {
  const calls: { path: string; body: unknown }[] = [];
  const out: string[] = [];
  let clock = 0;
  const deps = {
    api: async (_m: string, path: string, body?: unknown) => {
      calls.push({ path, body });
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
    unreachable: (err: unknown) => err instanceof Down,
    out: (s: string) => out.push(s),
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    id: () => "run-1",
  };
  return { deps, calls, out };
}

describe("askHook", () => {
  test("prints the page's decision as Claude's PermissionRequest output", async () => {
    const h = harness([{ decision: DECISION }]);
    await askHook(payload(), "t1", h.deps);
    expect(h.calls).toEqual([
      {
        path: "/api/agent-asks",
        body: { sessionId: "s1", agentId: "", tool: "AskUserQuestion", input: INPUT, retry: false },
      },
    ]);
    expect(JSON.parse(h.out[0] ?? "")).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: DECISION },
    });
  });

  test("prints nothing without a decision, outside agentic-os, or for another event", async () => {
    for (const [stdin, agent] of [
      [payload(), "t1"],
      [payload(), undefined],
      ["not json", "t1"],
      [payload({ hook_event_name: "PreToolUse" }), "t1"],
    ] as const) {
      const h = harness([{ decision: null }]);
      await askHook(stdin, agent, h.deps);
      expect(h.out).toEqual([]);
    }
  });

  test("any other tool's permission goes to the server too, with the subagent that asks", async () => {
    const input = { command: "rm -rf dist", description: "Clean the build" };
    const bash = { tool_name: "Bash", tool_input: input };
    const h = harness([{ decision: { behavior: "allow" } }]);
    await askHook(payload({ ...bash, agent_id: "a1", agent_type: "reviewer" }), "t1", h.deps);
    expect(h.calls).toEqual([
      {
        path: "/api/agent-asks",
        body: {
          sessionId: "s1",
          agentId: "a1",
          agentType: "reviewer",
          tool: "Bash",
          input,
          askId: "run-1",
          retry: false,
        },
      },
    ]);
    // Given as it came: an input printed back would leave Claude's dialog open.
    expect(JSON.parse(h.out[0] ?? "")).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
    // Its tool running is no news: only a question or a plan is closed that way.
    const ran = harness([{ ok: true }]);
    await askHook(payload({ ...bash, hook_event_name: "PostToolUse" }), "t1", ran.deps);
    expect(ran.calls).toEqual([]);
  });

  test("a refused call ends it without output; Claude keeps its dialog", async () => {
    const h = harness([new Error("403 unknown_agent")]);
    await askHook(payload(), "t1", h.deps);
    expect(h.calls).toHaveLength(1);
    expect(h.out).toEqual([]);
  });

  test("sends again, marked a retry, while the server restarts", async () => {
    const h = harness([new Down(), new Down(), { decision: DECISION }]);
    await askHook(payload({ agent_id: "sub" }), "t1", h.deps);
    expect(h.calls.map((c) => (c.body as { retry: boolean; agentId: string }).retry)).toEqual([
      false,
      true,
      true,
    ]);
    expect(h.calls[0]?.body).toMatchObject({ agentId: "sub" });
    expect(h.out).toHaveLength(1);
  });

  test("a permission keeps one id across its retries; a question or a plan carries none", async () => {
    let n = 0;
    const h = harness([new Down(), new Down(), { decision: null }]);
    const stdin = payload({ tool_name: "Bash", tool_input: { command: "ls" } });
    await askHook(stdin, "t1", { ...h.deps, id: () => `run-${++n}` });
    expect(h.calls.map((c) => (c.body as { askId: string }).askId)).toEqual([
      "run-1",
      "run-1",
      "run-1",
    ]);
    for (const tool of ["AskUserQuestion", "ExitPlanMode"]) {
      const asked = harness([{ decision: null }]);
      await askHook(payload({ tool_name: tool }), "t1", asked.deps);
      expect(asked.calls[0]?.body).not.toHaveProperty("askId");
    }
  });

  test("gives up once the server stays away", async () => {
    const tries = UNREACHABLE_MS / RETRY_MS + 1;
    const h = harness(Array.from({ length: tries + 5 }, () => new Down()));
    await askHook(payload(), "t1", h.deps);
    expect(h.calls).toHaveLength(tries);
    expect(h.out).toEqual([]);
  });

  test("tells the server the tool ran, or failed", async () => {
    for (const event of ["PostToolUse", "PostToolUseFailure"]) {
      const h = harness([{ ok: true }]);
      await askHook(payload({ hook_event_name: event, tool_name: "ExitPlanMode" }), "t1", h.deps);
      expect(h.calls).toEqual([
        {
          path: "/api/agent-asks/done",
          body: { sessionId: "s1", agentId: "", tool: "ExitPlanMode" },
        },
      ]);
    }
  });
});

describe("aos ask-hook against the app", () => {
  const claude: TerminalInfo = {
    id: "cl",
    harness: "claude",
    location: "app",
    cwd: "/work",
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
    activity: "idle",
    lastOutputAt: null,
    pid: null,
    startedAt: "2026-11-17T10:00:00Z",
    endedAt: null,
  };
  const terminals = {
    subscribe: () => () => {},
    list: () => [claude],
    get: (id: string) => (id === claude.id ? claude : undefined),
  } as unknown as Terminals;
  const asks = new AgentAsks();
  let app: ReturnType<typeof createApp> | undefined;
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (app as NonNullable<typeof app>).fetch(req, srv),
  });
  app = createApp({
    config: ConfigSchema.parse({ port: server.port }),
    db: openDb(":memory:"),
    terminals,
    tokens: new AttachTokens(),
    asks,
  });
  afterAll(() => server.stop(true));
  const base = `http://localhost:${server.port}`;

  // The real script, as Claude runs it: the command from harness.ts, stdin the payload.
  const hook = (stdin: string) => {
    const p = Bun.spawn([join(APP_ROOT, "bin", "aos"), "ask-hook"], {
      stdin: new TextEncoder().encode(stdin),
      stdout: "pipe",
      env: { ...process.env, AOS_AGENT_ID: claude.id, AOS_URL: base },
    });
    return { done: p.exited, out: new Response(p.stdout).text() };
  };

  test("the page's answer reaches Claude through the hook", async () => {
    const run = hook(payload());
    await until(() => asks.of(claude.id) !== undefined, 10_000);
    const ask = asks.of(claude.id);
    if (!ask) throw new Error("no ask");
    expect(ask).toMatchObject({ kind: "question", questions: [{ question: "Size?" }] });
    const res = await fetch(`${base}/api/agent-asks/${ask.id}/answer`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ answers: { "Size?": "L" } }),
    });
    expect(res.status).toBe(200);
    expect(await run.done).toBe(0);
    expect(JSON.parse(await run.out)).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: DECISION },
    });
    // Answered: a late answer from the page is told so.
    const late = await fetch(`${base}/api/agent-asks/${ask.id}/answer`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ answers: { "Size?": "S" } }),
    });
    expect(late.status).toBe(409);
  });

  test("a permission given on the page reaches Claude as a bare allow; refused, it stops it", async () => {
    const answer = async (permit: boolean) => {
      const run = hook(
        payload({
          tool_name: "Bash",
          tool_input: { command: "rm -rf dist", description: "Clean" },
        }),
      );
      await until(() => asks.permitsOf(claude.id).length > 0, 10_000);
      const [p] = asks.permitsOf(claude.id);
      expect(p).toMatchObject({ tool: "Bash", lead: "Clean", code: "rm -rf dist", sub: null });
      // The script named its run, and the route kept the name.
      expect(p?.askId).toMatch(/^[0-9a-f-]{36}$/);
      const res = await fetch(`${base}/api/agent-asks/${p?.id}/answer`, {
        method: "POST",
        headers: { origin: base, "content-type": "application/json" },
        body: JSON.stringify({ permit }),
      });
      expect(res.status).toBe(200);
      // Its dialog was never seen on the terminal (no state here): nothing says it left.
      expect(await res.json()).toEqual({ ok: true });
      expect(await run.done).toBe(0);
      return JSON.parse(await run.out).hookSpecificOutput.decision;
    };
    expect(await answer(true)).toEqual({ behavior: "allow" });
    expect(await answer(false)).toMatchObject({ behavior: "deny", interrupt: true });
  });

  test("an answer in the terminal (PostToolUse) ends the held hook without output", async () => {
    const run = hook(payload());
    await until(() => asks.of(claude.id) !== undefined, 10_000);
    const done = hook(payload({ hook_event_name: "PostToolUse" }));
    expect(await done.done).toBe(0);
    expect(await run.done).toBe(0);
    expect(await run.out).toBe("");
    expect(asks.of(claude.id)).toBeUndefined();
  });
});
