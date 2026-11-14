import { expect, test } from "bun:test";
import { groupThreads, pathTree, relPath, replyTarget, usageFacts } from "./queries.ts";

const at = (min: number) => new Date(Date.UTC(2026, 9, 26, 10, min)).toISOString();

test("paths under a root become a tree; a lone folder chain joins into one row", () => {
  const root = "/repo";
  const tree = pathTree([
    { root, path: "/repo/src/features/a.ts" },
    { root, path: "/repo/src/features/b.ts" },
    { root, path: "/repo/README.md" },
  ]);
  expect(tree.files.map((f) => f.name)).toEqual(["README.md"]);
  expect(tree.dirs.map((d) => d.name)).toEqual(["src/features"]);
  expect(tree.dirs[0]?.files.map((f) => f.name)).toEqual(["a.ts", "b.ts"]);
});

test("a path outside its root (a realpath the root never had) keeps its whole path", () => {
  const r = { root: "/tmp/repo", path: "/private/tmp/repo/x.ts" };
  expect(relPath(r)).toBe(r.path);
  expect(pathTree([r]).files.map((f) => f.name)).toEqual([r.path]);
  expect(relPath({ root: "/repo/", path: "/repo/x.ts" })).toBe("x.ts");
});

test("threads read oldest first inside, newest thread first", () => {
  const threads = groupThreads([
    { id: "b2", threadId: "b", createdAt: at(5) },
    { id: "a1", threadId: "a", createdAt: at(1) },
    { id: "b1", threadId: "b", createdAt: at(2) },
    { id: "a2", threadId: "a", createdAt: at(9) },
  ]);
  expect(threads.map((t) => t.id)).toEqual(["a", "b"]);
  expect(threads[1]?.messages.map((m) => m.id)).toEqual(["b1", "b2"]);
  expect(threads[0]?.last.id).toBe("a2");
});

test("a reply goes to the last agent that wrote to the user; otherwise a new thread", () => {
  expect(
    replyTarget([
      { id: "1", from: "user", to: "x" },
      { id: "2", from: "x", to: "user" },
      { id: "3", from: "user", to: "x" },
    ]),
  ).toEqual({ to: "x", replyTo: "2" });
  // The store refuses a reply to the user's own message: the send starts a thread.
  expect(replyTarget([{ id: "1", from: "user", to: "x" }])).toEqual({ to: "x" });
  expect(replyTarget([{ id: "1", from: "x", to: "y" }])).toEqual({ to: "x" });
});

test("usage reads as each harness reported it, with a cost only when one was given", () => {
  expect(
    usageFacts({
      input_tokens: 12,
      cache_read_input_tokens: 40_000,
      cache_creation_input_tokens: 1_500,
      output_tokens: 900,
      total_cost_usd: 0.42,
      service_tier: "standard",
    }),
  ).toEqual(["$0.42", "input 12", "cache read 40 k", "cache write 1.5 k", "output 900"]);
  expect(
    usageFacts({ input_tokens: 2_000_000, cached_input_tokens: 1_200, output_tokens: 30 }),
  ).toEqual(["input 2 M", "cached 1.2 k", "output 30"]);
  expect(usageFacts(null)).toEqual([]);
  // A field of the wrong shape is left out, never shown as zero or as a dash.
  expect(usageFacts({ total_cost_usd: "free", output_tokens: 3 })).toEqual(["output 3"]);
});
