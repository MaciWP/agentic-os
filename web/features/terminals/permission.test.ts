import { expect, test } from "bun:test";
import { keysFor, parsePermission, sameAsk, writtenFor } from "./permission.ts";

// A row of the conversation, with the right panel's border at column 60.
const row = (text: string, panel = "") => `${text.padEnd(60)}│ ${panel}`;

const BASH = [
  row("⏺ Regenerate the diff"),
  row("  ⎿  $ git diff …"),
  row(""),
  row("─".repeat(59)),
  row(" Bash command", "Done (16)"),
  row(" Regenerate the diff"),
  row("╌".repeat(59)),
  row(" │ S=/tmp/x; cd $S && git diff -- docs/DESIGN.md"),
  row(" │ web/src/ui.tsx > $S/w.diff; echo"),
  row("╌".repeat(59)),
  row(" Rule Bash(rm -rf *) from user settings says to ask."),
  row(" /permissions to update rules"),
  row(""),
  row(" Do you want to proceed?"),
  row(" ❯ 1. Yes", "● connected"),
  row("   2. No"),
  row(""),
  "  Esc to cancel · Tab to amend",
].join("\n");

test("a Bash permission reads as title, sentence, command, reason and options", () => {
  const p = parsePermission(BASH);
  expect(p).toEqual({
    title: "Bash command",
    lead: "Regenerate the diff",
    code: "S=/tmp/x; cd $S && git diff -- docs/DESIGN.md\nweb/src/ui.tsx > $S/w.diff; echo",
    notes: ["Rule Bash(rm -rf *) from user settings says to ask."],
    question: "Do you want to proceed?",
    options: [
      { n: 1, label: "Yes" },
      { n: 2, label: "No" },
    ],
    selected: 0,
  });
});

test("a wrapped command keeps the rows the box drew, cut inside a word or between two", () => {
  // Both rows reach the box's edge: "…/s" + "cratchpad" was one word, "git" + "diff" two.
  const wrapped = BASH.replace(
    row(" │ S=/tmp/x; cd $S && git diff -- docs/DESIGN.md"),
    [row(` │ ${"a".repeat(54)}/s`), row(` │ cratchpad ${"b".repeat(42)} git`)].join("\n"),
  ).replace(row(" │ web/src/ui.tsx > $S/w.diff; echo"), row(" │ diff --stat"));
  expect(parsePermission(wrapped)?.code).toBe(
    `${"a".repeat(54)}/s\ncratchpad ${"b".repeat(42)} git\ndiff --stat`,
  );
});

test("an edit without a box, a marked second option, wrapped labels and key hints", () => {
  const screen = [
    "─".repeat(40),
    " Edit file",
    " src/login.ts",
    "  12 -  return a;",
    "  12 +  return b;",
    "",
    " Do you want to make this edit to login.ts?",
    "   1. Yes",
    " ❯ 2. Yes, allow all edits during this session",
    "      (shift+tab)",
    "   3. No, and tell Claude what to do differently (esc)",
  ].join("\n");
  const p = parsePermission(screen);
  expect(p?.title).toBe("Edit file");
  expect(p?.lead).toBe("src/login.ts");
  expect(p?.code).toBe("  12 -  return a;\n  12 +  return b;");
  expect(p?.options.map((o) => o.label)).toEqual([
    "Yes",
    "Yes, allow all edits during this session",
    "No, and tell Claude what to do differently",
  ]);
  expect(p?.selected).toBe(1);
  if (p) {
    expect(keysFor(p, 0)).toEqual(["up", "enter"]);
    expect(keysFor(p, 2)).toEqual(["down", "enter"]);
    expect(keysFor(p, 1)).toEqual(["enter"]);
  }
});

test("a screen that is not a permission dialog reads as nothing", () => {
  expect(parsePermission("")).toBeNull();
  expect(parsePermission("$ ls\n1. one\n2. two")).toBeNull();
  // A numbered list in prose, no rule above the question.
  expect(parsePermission(" Which one?\n 1. A\n 2. B")).toBeNull();
});

test("two reads of one dialog match; another dialog does not", () => {
  const a = parsePermission(BASH);
  const b = parsePermission(BASH.replace(row(" Regenerate the diff"), row(" Delete the diff")));
  const c = parsePermission(BASH.replace("echo", "rm -rf /"));
  if (!a || !b || !c) throw new Error("not parsed");
  expect(sameAsk(a, parsePermission(BASH) ?? a)).toBe(true);
  // The sentence is the agent's words; the command decides.
  expect(sameAsk(a, c)).toBe(false);
  expect(b.lead).toBe("Delete the diff");
});

test("words written in a hook's card belong to that wait or to its hook run sent again", () => {
  const w = { permit: "p-1", askId: "run-1" };
  expect(writtenFor(w, { id: "p-1", askId: "run-1" })).toBe(true);
  // The server restarted: a new wait, the same hook run.
  expect(writtenFor(w, { id: "p-2", askId: "run-1" })).toBe(true);
  // The same command asked later, and that later ask sent again: another permission.
  expect(writtenFor(w, { id: "p-3", askId: "run-2" })).toBe(false);
  // A hook that names no run: only the wait itself.
  expect(writtenFor({ permit: "p-1", askId: "" }, { id: "p-2", askId: "" })).toBe(false);
  expect(writtenFor({ permit: "p-1", askId: "" }, { id: "p-1", askId: "" })).toBe(true);
  expect(writtenFor(undefined, { id: "p-1", askId: "run-1" })).toBe(false);
  // A server on the code before the run id sends none at all.
  const none = undefined as unknown as string;
  expect(writtenFor({ permit: "p-1", askId: none }, { id: "p-2", askId: none })).toBe(false);
});
