import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { z } from "zod";
import * as wire from "../../shared/host-contract.ts";

// Every protocol the host has spoken, with the hash of its wire shapes. A change to the shapes
// fails here until it gets a new entry, and a new entry needs a new PROTOCOL: a server never
// talks to a host whose shapes differ under the same number.
const HISTORY = [
  { protocol: 10, hash: "ea890db52ec78489" },
  { protocol: 11, hash: "9207b8772e54fbaa" }, // LaunchSpec.parent: a worker's launching agent
  { protocol: 12, hash: "d98fc4f518a5a472" }, // RestartBody.codeMode, refusal not_claude
  { protocol: 13, hash: "6d0de00ee807a49a" }, // ScreenAnsi: the visible screen in colour (Canvas peek)
  { protocol: 14, hash: "b9d21ccad671d09b" }, // TerminalState "hibernated", lastInputAt, POST /terminals/:id/hibernate
  { protocol: 15, hash: "ab1f70c2cec5037e" }, // Harness "agy" (Antigravity CLI)
  { protocol: 16, hash: "1a23aaabde48c808" }, // Harness "freehand" (Microsoft FreeHand)
  { protocol: 17, hash: "aa741dcbdac40ce7" }, // LaunchSpec.codeMode: a new Claude in Code Mode
  { protocol: 18, hash: "116caf80100485f9" }, // LaunchSpec.unsandboxed: the local model, no sandbox
];

// The shapes as JSON Schema, plus the frames and limits; refinements and transforms are not
// representable, so a change to one of those alone needs a manual bump.
function contractHash(): string {
  const shapes: Record<string, unknown> = { ...wire };
  const flat = Object.keys(shapes)
    .sort()
    .filter((k) => k !== "PROTOCOL")
    .map((k) => {
      const v = shapes[k];
      return [k, v instanceof z.ZodType ? z.toJSONSchema(v, { unrepresentable: "any" }) : v];
    });
  return createHash("sha256").update(JSON.stringify(flat)).digest("hex").slice(0, 16);
}

test("PROTOCOL changes whenever the host's wire shapes do", () => {
  expect(HISTORY.at(-1)).toEqual({ protocol: wire.PROTOCOL, hash: contractHash() });
  expect(new Set(HISTORY.map((h) => h.protocol)).size).toBe(HISTORY.length);
  expect(new Set(HISTORY.map((h) => h.hash)).size).toBe(HISTORY.length);
});
