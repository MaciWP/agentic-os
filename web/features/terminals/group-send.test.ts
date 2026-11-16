import { afterEach, describe, expect, test } from "bun:test";
import { answerGroup, groupReport, promptTargets, stopGroup } from "./group-send.ts";
import { terminal } from "./test-fixtures.ts";

const agent = (state: "working" | "needs_you", asks?: "permission" | "question") => ({
  sessionId: "s",
  state,
  ...(asks && { asks }),
});

const free = terminal({ id: "free", agent: agent("needs_you") });
const busy = terminal({ id: "busy", agent: agent("working") });
const asks = terminal({ id: "asks", agent: agent("needs_you", "permission") });
const sh = terminal({ id: "sh", harness: "shell" });
const done = terminal({ id: "done", state: "exited", agent: agent("needs_you") });

describe("promptTargets", () => {
  test("only an agent waiting for its next message takes a prompt; each other says why", () => {
    const { ready, skipped } = promptTargets([free, busy, asks, sh, done]);
    expect(ready.map((t) => t.id)).toEqual(["free"]);
    expect(skipped).toEqual([
      { id: "busy", reason: "the agent is working" },
      { id: "asks", reason: "the agent is waiting for your answer" },
      { id: "sh", reason: "only a Claude or Codex agent takes a prompt" },
      { id: "done", reason: "the terminal is not running" },
    ]);
  });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
// Answers each request by its path; records the paths asked.
const server = (reply: (path: string) => Response, asked: string[] = []) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://x").pathname;
    asked.push(path);
    return reply(path);
  }) as typeof fetch;
  return asked;
};

describe("group calls", () => {
  test("an answer the server never takes skips every id with the same reason", async () => {
    server(() => Response.json({ error: "down" }, { status: 503 }));
    const r = await answerGroup(["a", "b"], "db", ["enter"]);
    expect(r.sent).toEqual([]);
    expect(r.skipped.map((s) => s.id)).toEqual(["a", "b"]);
    expect(r.skipped[0]?.reason).toBeTruthy();
    expect(r.skipped[1]?.reason).toBe(r.skipped[0]?.reason ?? "");
  });

  test("a stop reaches each running terminal; an ended one and a refused one are skipped", async () => {
    const asked = server((path) =>
      path.includes("/busy/") ? Response.json({ error: "no" }, { status: 409 }) : Response.json({}),
    );
    const r = await stopGroup([free, terminal({ id: "busy" }), done]);
    expect(asked).toEqual(["/api/terminals/free/stop", "/api/terminals/busy/stop"]);
    expect(r.sent).toEqual(["free"]);
    expect(r.skipped.map((s) => s.id)).toEqual(["done", "busy"]);
    expect(r.skipped[0]?.reason).toBe("it is not running");
  });

  test("the report names what went and each one skipped with its reason", () => {
    const name = (id: string) => id.toUpperCase();
    expect(groupReport({ sent: ["a", "b"], skipped: [] }, name)).toBe("Sent to 2.");
    expect(
      groupReport(
        { sent: [], skipped: [{ id: "c", reason: "it is not running" }] },
        name,
        "Stopped",
      ),
    ).toBe("Nothing was sent. Skipped 1: C (it is not running).");
  });
});
