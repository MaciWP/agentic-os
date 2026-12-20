import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyConversation, agyStepParts, agyTool, protoFields } from "./agy-steps.ts";

// A tiny protobuf writer: a field is [number, value], a value text, bytes, a number (varint) or
// a nested message. Built here so no real conversation is kept in the repo.
type Value = string | number | Uint8Array | Msg;
type Msg = [number, Value][];
const varint = (v: number) => {
  const out: number[] = [];
  for (; v >= 0x80; v = Math.floor(v / 128)) out.push((v % 128) | 0x80);
  out.push(v);
  return out;
};
function encode(msg: Msg): Uint8Array {
  const out: number[] = [];
  for (const [n, v] of msg) {
    if (typeof v === "number") out.push(...varint(n * 8), ...varint(v));
    else {
      const b =
        typeof v === "string"
          ? new TextEncoder().encode(v)
          : v instanceof Uint8Array
            ? v
            : encode(v);
      out.push(...varint(n * 8 + 2), ...varint(b.length), ...b);
    }
  }
  return new Uint8Array(out);
}
const when: [number, Value] = [
  5,
  [
    [
      1,
      [
        [1, 1_796_907_907],
        [2, 5],
      ],
    ],
  ],
];
const user = (words: string) => encode([[1, 14], when, [19, [[2, words]]]]);
const answer = (words: string | null, calls: [string, string][], thought?: string) =>
  encode([
    [1, 15],
    when,
    [
      20,
      [
        ...(words === null ? [] : ([[1, words]] as Msg)),
        ...(thought ? ([[3, thought]] as Msg) : []),
        [6, "trace"],
        ...calls.map(([name, args]): [number, Value] => [
          7,
          [
            [1, "call_1"],
            [2, name],
            [3, args],
          ],
        ]),
      ],
    ],
  ]);
const quota = encode([
  [1, 17],
  [24, [[3, [[1, "Individual quota reached."]]]]],
]);

const dir = mkdtempSync(join(tmpdir(), "aos-agy-"));
afterAll(() => rmSync(dir, { recursive: true }));

test("the wire reader takes varints and length-delimited fields, and refuses torn bytes", () => {
  const b = encode([
    [1, 300],
    [2, "hi"],
  ]);
  expect(protoFields(b)?.map((f) => [f.n, f.varint ?? new TextDecoder().decode(f.bytes)])).toEqual([
    [1, 300],
    [2, "hi"],
  ]);
  expect(protoFields(b.subarray(0, b.length - 1))).toBeNull();
  expect(protoFields(new Uint8Array([0x80, 0x80]))).toBeNull();
});

test("an answer gives its thinking, its tool calls under the reader's names, then its words", () => {
  const parts = agyStepParts(
    15,
    answer(
      "Hecho.",
      [
        ["read_file", '{"Path":"/Users/someone/repo/AGENTS.md"}'],
        ["run_command", '{"CommandLine":"git status --short"}'],
      ],
      "Checking the repo",
    ),
  );
  expect(parts).toEqual([
    {
      kind: "step",
      step: { type: "thinking", text: "Checking the repo" },
      at: "2026-12-10T13:05:07.000Z",
    },
    {
      kind: "step",
      step: { type: "tool", name: "Read", summary: "AGENTS.md", state: "ok" },
      at: "2026-12-10T13:05:07.000Z",
    },
    {
      kind: "step",
      step: { type: "tool", name: "Bash", summary: "git status --short", state: "ok" },
      at: "2026-12-10T13:05:07.000Z",
    },
    { kind: "msg", role: "assistant", text: "Hecho.", at: "2026-12-10T13:05:07.000Z" },
  ]);
});

test("a tool agy names its own way keeps its name, with its first text argument", () => {
  expect(agyTool("manage_task", '{"Action":"start","Id":3}')).toMatchObject({
    name: "manage_task",
    summary: "start",
  });
  // Its question dialog reads as the question it asks.
  expect(
    agyTool("ask_question", '{"questions":[{"question":"¿Qué alcance?","options":["A","B"]}]}'),
  ).toMatchObject({ name: "Question", summary: "¿Qué alcance?" });
  // Arguments that are not JSON still give a row.
  expect(agyTool("run_command", "{broken")).toMatchObject({ name: "Bash", summary: "" });
});

test("a step that is not protobuf, or misses its field, reads as one `other` row", () => {
  expect(agyStepParts(15, new Uint8Array([0xff]))).toEqual([
    { kind: "step", step: { type: "other", kind: "agy-15" }, at: null },
  ]);
  expect(agyStepParts(15, encode([[1, 15]]))).toEqual([
    { kind: "step", step: { type: "other", kind: "agy-15" }, at: null },
  ]);
  // A step type the reader does not show gives nothing.
  expect(agyStepParts(101, encode([[1, 101]]))).toEqual([]);
});

test("a conversation file reads as the user's words, the answers and an error, oldest first", async () => {
  const path = join(dir, "conversation.db");
  const db = new Database(path);
  db.run("create table steps (idx integer primary key, step_type integer, step_payload blob)");
  const add = db.prepare("insert into steps values (?, ?, ?)");
  add.run(0, 14, user("Revisa el repo"));
  add.run(1, 101, encode([[1, 101]]));
  add.run(2, 15, answer(null, [["read_file", '{"Path":"/r/README.md"}']]));
  add.run(3, 15, answer("Todo en orden.", []));
  add.run(4, 14, user("¿Y los tests?"));
  add.run(5, 17, quota);
  db.close();
  const messages = await agyConversation(path, 40);
  expect(messages?.map((m) => [m.role, m.text, m.steps?.length ?? 0])).toEqual([
    ["user", "Revisa el repo", 0],
    ["assistant", "Todo en orden.", 2],
    ["user", "¿Y los tests?", 0],
    ["assistant", "Individual quota reached.", 1],
  ]);
  expect(await agyConversation(join(dir, "missing.db"), 40)).toBeNull();
  // A file that is not a conversation is unreadable, not empty.
  await Bun.write(join(dir, "broken.db"), "not sqlite");
  expect(await agyConversation(join(dir, "broken.db"), 40)).toBeNull();
});

test("agy's thinking and errors go out as Claude's do: home shortened, secrets covered", () => {
  const [thinking] = agyStepParts(
    15,
    answer("", [], "Using GH_TOKEN=ghp_abcdefghijklmnop1234 in /Users/someone/repo"),
  );
  expect(thinking).toMatchObject({
    step: { type: "thinking", text: "Using GH_TOKEN=••• in ~/repo" },
  });
  const failed = encode([
    [1, 17],
    [24, [[3, [[1, "Bearer abc.def failed in /Users/someone/x"]]]]],
  ]);
  expect(agyStepParts(17, failed)).toMatchObject([
    { kind: "msg", role: "assistant", text: "Bearer ••• failed in ~/x" },
  ]);
});
