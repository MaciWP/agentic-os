import { afterEach, expect, test } from "bun:test";
import { memoryStorage } from "../../test-storage.ts";
import { recall, sentHistory } from "./composer.tsx";
import { appendDraft, draftOf, draftTranscriptions, setDraft } from "./drafts.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a dictation goes after what is written, one space apart, and an empty draft is removed", () => {
  const disk = memoryStorage("local");
  try {
    expect(appendDraft("t1", "hola ")).toBe(true);
    expect(draftOf("t1")).toBe("hola ");
    appendDraft("t1", "mundo ");
    expect(draftOf("t1")).toBe("hola mundo ");
    setDraft("t1", "revisa");
    appendDraft("t1", "el login ");
    expect(disk.data.get("aos.terminal.draft:t1")).toBe("revisa el login ");
    // The agent's coordination draft is another key.
    expect(disk.data.has("aos.message.draft:t1")).toBe(false);
    setDraft("t1", "");
    expect(disk.data.size).toBe(0);
  } finally {
    disk.restore();
  }
});

test("a phone dictation lands in the draft and never types into the terminal", async () => {
  const disk = memoryStorage("local");
  const posts: string[] = [];
  globalThis.fetch = (async (path: string) => {
    posts.push(path);
    return Response.json({ text: "hola" });
  }) as typeof fetch;
  try {
    setDraft("t2", "already typed");
    const result = await draftTranscriptions.transcribe("t2", new Int16Array(160));
    expect(result).toEqual({ outcome: "done", text: "hola" });
    // Kept on disk, so the draft is there when the composer opens again, after a reload too.
    expect(disk.data.get("aos.terminal.draft:t2")).toBe("already typed hola ");
    expect(posts).toEqual(["/api/voice/transcribe"]);
  } finally {
    disk.restore();
  }
});

test("↑ walks back through what was sent, ↓ forward and past the newest to the draft", () => {
  // Three messages, the draft being written is null.
  expect(recall(3, null, "back")).toBe(2);
  expect(recall(3, 2, "back")).toBe(1);
  expect(recall(3, 0, "back")).toBe(0);
  expect(recall(3, 1, "forward")).toBe(2);
  expect(recall(3, 2, "forward")).toBe(null);
  expect(recall(3, null, "forward")).toBe(null);
  expect(recall(0, null, "back")).toBe(null);
});

test("the history keeps the user's own words, without image markers or repeats", () => {
  const user = (text: string, from?: string) => ({ role: "user" as const, text, at: null, from });
  expect(
    sentHistory([
      user("revisa el login"),
      { role: "assistant", text: "hecho", at: null },
      user("[Image #1] ¿qué es esto?"),
      user("[Image #2]"),
      user("from the room", "room"),
      user("sigue"),
      user("sigue"),
    ]),
  ).toEqual(["revisa el login", "¿qué es esto?", "sigue"]);
});
