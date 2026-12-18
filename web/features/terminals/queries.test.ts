import { afterEach, expect, test } from "bun:test";
import { memoryStorage } from "../../test-storage.ts";
import { closeTerminal, createTerminal, pendingLaunches, terminalAction } from "./queries.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answering = (status: number, body: unknown, sent: string[]) => {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push((JSON.parse(String(init?.body)) as { requestId: string }).requestId);
    return Response.json(body, { status });
  }) as typeof fetch;
};

test("the Code Mode action posts a restart that asks for Code Mode", async () => {
  const sent: [string, unknown][] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push([String(input), JSON.parse(String(init?.body))]);
    return Response.json({ terminal: {} });
  }) as typeof fetch;
  await terminalAction("t 1", "code-mode");
  await terminalAction("t 1", "restart");
  expect(sent.map(([url, body]) => [url.replace(/^.*\/api/, "/api"), body])).toEqual([
    ["/api/terminals/t%201/restart", { codeMode: true }],
    ["/api/terminals/t%201/restart", {}],
  ]);
});

test("a refused launch is forgotten, so the next click is a new request", async () => {
  const sent: string[] = [];
  answering(400, { error: "launch_rejected", detail: "at most 12 terminals" }, sent);
  await expect(createTerminal("shell", "refused")).rejects.toThrow("launch_rejected");
  await expect(createTerminal("shell", "refused")).rejects.toThrow("launch_rejected");
  expect(sent).toHaveLength(2);
  expect(sent[0]).not.toBe(sent[1]);
});

test("an unconfirmed launch keeps its request id for the retry", async () => {
  const sent: string[] = [];
  answering(502, { error: "host_unavailable", detail: "" }, sent);
  await expect(createTerminal("shell", "unconfirmed")).rejects.toThrow();
  await expect(createTerminal("shell", "unconfirmed")).rejects.toThrow();
  expect(sent).toHaveLength(2);
  expect(sent[0]).toBe(sent[1]);
});

test("a launch left pending by a reload of the tab is retried with its id, then forgotten", async () => {
  const key = JSON.stringify({ harness: "shell", location: "reloaded" });
  const id = crypto.randomUUID();
  const disk = memoryStorage("session", { [`aos.launch:${key}`]: id });
  try {
    expect(pendingLaunches.ids()).toEqual([key]);
    const sent: string[] = [];
    answering(201, { terminal: {} }, sent);
    await createTerminal("shell", "reloaded");
    expect(sent).toEqual([id]);
    expect(pendingLaunches.ids()).toEqual([]);
  } finally {
    disk.restore();
  }
});

// The DELETE answers in turn, after the stop: `removed: false` while the process is still alive.
const closing = (removals: unknown[], sent: string[]) => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api/, "/api");
    sent.push(`${init?.method} ${url}`);
    if (init?.method === "POST") return Response.json({ stopping: true });
    const next = removals.shift();
    return next === 404
      ? Response.json({ error: "not_found" }, { status: 404 })
      : Response.json({ removed: next });
  }) as typeof fetch;
};
const noWait = { sleep: async () => {} };

test("closing a running terminal stops it, then frees it once its process is gone", async () => {
  const sent: string[] = [];
  closing([false, false, true], sent);
  await closeTerminal("t 1", true, noWait);
  expect(sent).toEqual([
    "POST /api/terminals/t%201/stop",
    "DELETE /api/terminals/t%201",
    "DELETE /api/terminals/t%201",
    "DELETE /api/terminals/t%201",
  ]);
});

test("closing an ended terminal only frees it, and one already gone is closed", async () => {
  const sent: string[] = [];
  closing([true], sent);
  await closeTerminal("t1", false, noWait);
  expect(sent).toEqual(["DELETE /api/terminals/t1"]);
  closing([404], sent);
  await closeTerminal("t1", true, noWait);
});

test("a terminal that never stops fails the close after the wait", async () => {
  const sent: string[] = [];
  closing(Array(10).fill(false), sent);
  await expect(closeTerminal("t1", true, { ...noWait, wait: 500, every: 250 })).rejects.toThrow(
    "it did not stop",
  );
  // The stop, then one removal at 0, 250 and 500 ms.
  expect(sent).toHaveLength(4);
});
