import { describe, expect, test } from "bun:test";
import { AGENT_TONES, fnv1a, HASH_TONES, hashTone } from "../../../shared/agent-tones.ts";
import type { WorkspaceSnapshot } from "../../../shared/workspace.ts";
import { agentStyle, agentTone, toneIntents, tonePoll } from "./agent-tone.ts";

describe("agent tone", () => {
  // Reference values computed apart (FNV-1a 32 over the code units); "a" is the published vector.
  test("fnv1a is the 32-bit FNV-1a of the string", () => {
    expect(fnv1a("")).toBe(2166136261);
    expect(fnv1a("a")).toBe(3826002220);
    expect(fnv1a("d-ask")).toBe(2774826919);
    expect(fnv1a("775421f1-1217-4317-b592-3aec514a5809")).toBe(3517402367);
  });

  const id = "775421f1-1217-4317-b592-3aec514a5809";
  test("without a kept hue, an agent's hue comes from its id alone", () => {
    expect(agentTone({ id, harness: "claude" })).toBe("var(--agent-orchid)");
    // The harness does not move it: the same terminal keeps its hue.
    expect(agentTone({ id, harness: "codex" })).toBe("var(--agent-orchid)");
    expect(agentTone({ id: "a", harness: "grok" })).toBe("var(--agent-teal)");
    // A server with no hues at all (an older one) leaves the hash.
    expect(agentTone({ id, harness: "claude" }, undefined)).toBe("var(--agent-orchid)");
  });

  test("a hue the workspace kept wins over the hash", () => {
    expect(agentTone({ id, harness: "claude" }, { [id]: "fuchsia" })).toBe("var(--agent-fuchsia)");
    expect(agentTone({ id: "a", harness: "claude" }, { [id]: "fuchsia" })).toBe(
      "var(--agent-teal)",
    );
    // A hue later taken out of tokens.css paints the hash, not a missing colour.
    expect(agentTone({ id, harness: "claude" }, { [id]: "blush" })).toBe("var(--agent-orchid)");
  });

  // A hue renamed in tokens.css would leave its agents with no colour and no error, and a hue
  // added there and not here would never be given.
  test("the hues are exactly the --agent-* tokens of tokens.css", async () => {
    const css = await Bun.file(new URL("../../tokens.css", import.meta.url)).text();
    const tokens = [...css.matchAll(/--agent-([a-z]+):/g)].map((m) => m[1]);
    expect(tokens.toSorted()).toEqual([...AGENT_TONES].toSorted());
    for (const name of HASH_TONES) expect(AGENT_TONES).toContain(name);
  });

  // The hash runs modulo its own list: a longer AGENT_TONES must not recolour a running agent.
  test("a fixed id keeps its hue when the list of hues grows", () => {
    expect(HASH_TONES).toEqual(["teal", "orchid"]);
    expect(AGENT_TONES.length).toBeGreaterThan(HASH_TONES.length);
    expect(hashTone(id)).toBe("orchid");
    expect(hashTone("a")).toBe("teal");
    // With the full list, the same id would move (3517402367 % 3 = 2 is fuchsia).
    expect(fnv1a(id) % AGENT_TONES.length).toBe(2);
  });

  test("a terminal that is not an agent has none", () => {
    expect(agentTone({ id: "d-ask", harness: "shell" })).toBeNull();
    expect(agentTone({ id: "d-ask", harness: "shell" }, { "d-ask": "teal" })).toBeNull();
    expect(agentStyle(null)).toBeUndefined();
    expect(JSON.stringify(agentStyle("var(--agent-1)"))).toBe('{"--agent":"var(--agent-1)"}');
  });
});

describe("tone intents", () => {
  const at = (m: number) => `2026-12-06T20:0${m}:00.000Z`;
  const remote = (over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot => ({
    revision: 3,
    decks: [{ id: "d", name: "D", ids: ["old", "sh", "n2", "n1"] }],
    blocks: [],
    tones: { old: hashTone("old") },
    tonesSince: at(0),
    ...over,
  });
  // "old" was open when the server first kept hues: it was given its hash, and a wake since
  // gave it a later `startedAt` than everyone.
  const terminals = [
    { id: "old", harness: "claude" as const, startedAt: at(9) },
    { id: "sh", harness: "shell" as const, startedAt: at(1) },
    { id: "n1", harness: "claude" as const, startedAt: at(2) },
    { id: "n2", harness: "codex" as const, startedAt: at(3) },
    { id: "m1", harness: "claude" as const, startedAt: at(4) },
  ];

  test("each agent of a Deck without a hue asks once, oldest first, with the Deck's other agents", () => {
    expect(toneIntents(remote(), [], terminals)).toEqual([
      { kind: "tone", tile: "n1", peers: ["n2", "old"] },
      { kind: "tone", tile: "n2", peers: ["n1", "old"] },
    ]);
  });

  test("a woken agent that keeps a hue asks nothing, whatever its startedAt", () => {
    const all = remote({ tones: { old: hashTone("old"), n1: "teal", n2: "orchid" } });
    expect(toneIntents(all, [], terminals)).toEqual([]);
  });

  test("a crew's members count in its Deck; an agent with a hue and a shell ask nothing", () => {
    const crew = remote({
      decks: [{ id: "c", name: "C", ids: ["room:c", "sh"] }],
      tones: { n1: "teal", old: hashTone("old") },
    });
    expect(toneIntents(crew, [{ id: "c", terminals: ["n1", "m1", "old"] }], terminals)).toEqual([
      { kind: "tone", tile: "m1", peers: ["n1", "old"] },
    ]);
  });

  test("a server that keeps no hues is asked nothing", () => {
    expect(toneIntents(remote({ tonesSince: undefined }), [], terminals)).toEqual([]);
    expect(toneIntents(null, [], terminals)).toEqual([]);
  });
});

describe("tone poll", () => {
  const data = (over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot => ({
    revision: 1,
    decks: [],
    blocks: [],
    tonesSince: "2026-12-06T20:00:00.000Z",
    ...over,
  });

  test("an agent's window reads again until its hue is given, and after a failed read", () => {
    expect(tonePoll("a", data())).toBe(2000);
    expect(tonePoll("a", undefined, new Error("offline"))).toBe(2000);
    expect(tonePoll("a", data({ tones: { a: "teal" } }))).toBe(false);
  });

  test("a shell, or a server that keeps no hues, is never read again", () => {
    expect(tonePoll(undefined, data())).toBe(false);
    expect(tonePoll(undefined, undefined, new Error("offline"))).toBe(false);
    expect(tonePoll("a", data({ tonesSince: undefined }))).toBe(false);
  });
});
