import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { TerminalInfo } from "./queries.ts";
import { conversationQuery } from "./reader.tsx";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// A query keeps the options of the observer that set them last, and a retry reads them again:
// the controls (reader-controls.tsx) watching the same key while the reader's read waits for its
// retry must not leave that retry without the read.
test("the reader's retry still reads after the controls start watching the conversation", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input).replace(/^.*\/api/, "/api"));
    return asked.length === 1
      ? Response.json({ error: "busy", detail: "" }, { status: 503 })
      : Response.json({ messages: [] });
  }) as typeof fetch;
  const info = { id: "t1" } as TerminalInfo;
  const client = new QueryClient();
  const reader = new QueryObserver(client, {
    ...conversationQuery(info),
    retry: 1,
    retryDelay: 20,
  });
  const read = new Promise<void>((resolve) => {
    reader.subscribe((r) => {
      if (r.status !== "pending") resolve();
    });
  });
  while (asked.length === 0) await Bun.sleep(1);
  const controls = new QueryObserver(client, { ...conversationQuery(info), enabled: false });
  const stopControls = controls.subscribe(() => {});
  try {
    await read;
    const result = reader.getCurrentResult();
    expect(result.error).toBeNull();
    expect(result.data).toEqual({ messages: [] });
    expect(asked).toEqual([
      "/api/agents/t1/conversation?steps=1",
      "/api/agents/t1/conversation?steps=1",
    ]);
  } finally {
    stopControls();
    reader.destroy();
    client.clear();
  }
});
