import { expect, test } from "bun:test";
import type { TerminalInfo } from "../terminals/queries.ts";
import { commandMatches, commandWord, isCommand, plan, ROOM_COMMANDS } from "./commands.ts";
import { appendDictation, pastPosts } from "./composer.tsx";
import { boxDraft, setBoxDraft } from "./selection.ts";

type Crew = Parameters<typeof plan>[1];
const member = (role: string, terminalId: string | null, harness = "claude", running = true) => ({
  role,
  terminalId,
  harness,
  terminalState: running ? "running" : "exited",
});
const crew = {
  members: [
    member("lead", "t1"),
    member("api", "t2", "codex"),
    member("qa", null),
    member("docs", "t4", "claude", false),
  ],
} as unknown as Crew;
const term = (id: string, agent: Record<string, unknown>) =>
  ({
    id,
    state: "running",
    agent: { permits: [], asks: null, ...agent },
  }) as unknown as TerminalInfo;
const free = [term("t1", { state: "needs_you" }), term("t2", { state: "needs_you" })];
const busy = [term("t1", { state: "working" }), term("t2", { state: "working" })];
const asking = [term("t1", { state: "needs_you", asks: "permission" })];

test("the list opens on the command's word and filters by its start", () => {
  expect(commandWord("/")).toBe("");
  expect(commandWord("/co")).toBe("co");
  expect(commandWord("/compact @lead")).toBeUndefined();
  expect(commandWord("hello /co")).toBeUndefined();
  expect(commandMatches("co").map((c) => c.name)).toEqual(["compact", "context"]);
  expect(commandMatches("").length).toBe(ROOM_COMMANDS.length);
  expect(isCommand("/stop")).toBe(true);
  expect(isCommand("/ not a command")).toBe(false);
  expect(isCommand("see /stop")).toBe(false);
  // A post that starts with a path is a post.
  expect(isCommand("/tmp/out.log has the trace")).toBe(false);
  expect(isCommand("/api/crews returns 500")).toBe(false);
  expect(isCommand("/stop\n")).toBe(true);
});

test("/interrupt reaches one running member, or every one", () => {
  expect(plan("/interrupt @lead", crew, busy)).toEqual({ kind: "interrupt", terminals: ["t1"] });
  expect(plan("/interrupt @all", crew, busy)).toEqual({
    kind: "interrupt",
    terminals: ["t1", "t2"],
  });
  expect(plan("/interrupt", crew, busy)).toMatchObject({
    kind: "refused",
    why: "Use /interrupt @role|all",
  });
  expect(plan("/interrupt @qa", crew, busy)).toMatchObject({ why: "@qa has not started yet" });
  expect(plan("/interrupt @docs", crew, busy)).toMatchObject({ why: "@docs is not running" });
  expect(plan("/interrupt @ghost", crew, busy)).toMatchObject({ why: "No member is @ghost" });
});

test("/compact and /context run only on a free Claude member; /context opens its terminal", () => {
  expect(plan("/compact @lead", crew, free)).toEqual({
    kind: "send",
    terminal: "t1",
    text: "/compact",
  });
  expect(plan("/context @lead", crew, free)).toEqual({
    kind: "send",
    terminal: "t1",
    text: "/context",
    opens: "terminal",
  });
  expect(plan("/compact @lead", crew, busy)).toMatchObject({
    kind: "refused",
    why: "/compact runs when @lead is free; nothing was sent",
  });
  // A question or a permission is no free turn.
  expect(plan("/compact @lead", crew, asking)).toMatchObject({ kind: "refused" });
  expect(plan("/compact @api", crew, free)).toMatchObject({
    why: "/compact is for Claude members",
  });
});

test("/dm sends the rest of the line to one member, never while it asks", () => {
  expect(plan("/dm @api use the test key\nand stub Redsys", crew, busy)).toEqual({
    kind: "send",
    terminal: "t2",
    text: "use the test key\nand stub Redsys",
  });
  expect(plan("/dm @api", crew, busy)).toMatchObject({ why: "Use /dm @role text" });
  expect(plan("/dm @lead hi", crew, asking)).toMatchObject({
    why: "@lead asks you something: answer it first",
  });
});

test("/open needs a started member; /approve-all and /stop only arm their button", () => {
  expect(plan("/open @docs", crew, busy)).toEqual({ kind: "open", terminal: "t4" });
  expect(plan("/open @qa", crew, busy)).toMatchObject({ kind: "refused" });
  expect(plan("/approve-all", crew, busy)).toEqual({ kind: "arm", what: "approve" });
  expect(plan("/stop", crew, busy)).toEqual({ kind: "arm", what: "stop" });
  expect(plan("/stop now", crew, busy)).toMatchObject({ why: "Use /stop" });
  expect(plan("/deploy", crew, busy)).toMatchObject({ why: "No room command is /deploy" });
  // A known command with a malformed rest says how to use it.
  expect(plan("/open @lead.", crew, busy)).toMatchObject({ why: "Use /open @role" });
  expect(plan("/dm @lead:hi", crew, busy)).toMatchObject({ why: "Use /dm @role text" });
});

test("↑ walks the user's own posts, newest first", () => {
  const posts = [
    { from: "user", kind: "post", text: "first" },
    { from: "t1", kind: "post", text: "lead" },
    { from: "user", kind: "system", text: "answered" },
    { from: "user", kind: "post", text: "second" },
  ] as unknown as Parameters<typeof pastPosts>[0]["posts"];
  expect(pastPosts({ posts })).toEqual(["second", "first"]);
});

test("a dictation lands after the room's draft, one space apart", () => {
  setBoxDraft("c1", { text: "" });
  appendDictation("c1", "mundo");
  expect(boxDraft("c1").text).toBe("mundo");
  setBoxDraft("c1", { text: "hola" });
  appendDictation("c1", "mundo");
  expect(boxDraft("c1").text).toBe("hola mundo");
  setBoxDraft("c1", { text: "@lead\n" });
  appendDictation("c1", "mira");
  expect(boxDraft("c1").text).toBe("@lead\nmira");
  // Another crew's draft is untouched.
  expect(boxDraft("c2").text).toBe("");
});
