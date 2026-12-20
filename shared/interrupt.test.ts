import { describe, expect, test } from "bun:test";
import { keysFor, stopRefusal } from "./interrupt.ts";

const agent = (state: "working" | "needs_you" | null, asks?: string) => ({ state, asks });

describe("keysFor", () => {
  test("a working Claude turn stops with Esc, never Ctrl+C", () => {
    expect(keysFor({ harness: "claude", agent: agent("working") })).toEqual(["esc"]);
  });

  test("Codex is never interrupted: waiting on a permission it reads as working", () => {
    // Codex sets no `asks` for a permission: an Esc there would decline it.
    expect(keysFor({ harness: "codex", agent: agent("working") })).toBeNull();
    expect(stopRefusal({ harness: "codex", agent: agent("working") })).toBe(
      "Codex's interrupt key is not checked yet",
    );
  });

  test("an idle, asking or stateless agent gets nothing", () => {
    expect(keysFor({ harness: "claude", agent: agent("needs_you") })).toBeNull();
    expect(keysFor({ harness: "claude", agent: agent("working", "permission") })).toBeNull();
    // Its own permission through the hook, before its state says it asks; a subagent's has no
    // dialog on its screen, so its turn still stops.
    const held = (sub: string | null) => ({ ...agent("working"), permits: [{ sub }] });
    expect(keysFor({ harness: "claude", agent: held(null) })).toBeNull();
    expect(keysFor({ harness: "claude", agent: held("Explore") })).toEqual(["esc"]);
    expect(keysFor({ harness: "claude", agent: null })).toBeNull();
    expect(keysFor({ harness: "codex", agent: agent(null) })).toBeNull();
  });

  test("a shell stops with Ctrl+C; Grok and env commands are never interrupted", () => {
    expect(keysFor({ harness: "shell" })).toEqual(["ctrl-c"]);
    expect(keysFor({ harness: "grok", agent: null })).toBeNull();
    expect(keysFor({ harness: "env" })).toBeNull();
  });
});
