import { expect, test } from "bun:test";
import { hashTone } from "../shared/agent-tones.ts";
import { ConfigSchema } from "./config.ts";
import { openDb } from "./db.ts";
import { wire } from "./deps.ts";
import { TerminalManager } from "./features/terminals/pty.ts";
import { AttachTokens } from "./features/terminals/ws-guard.ts";

// The workspace keeps hues only when deps.ts hands it the terminal rows (store.ts): without them
// the first start would never mark `tonesSince`, and every agent would keep its bare hash.
test("the workspace store is given every terminal row: the first start seeds their hues", () => {
  const config = ConfigSchema.parse({ port: 4317, terminals: { shell: "/bin/sh" } });
  const db = openDb(":memory:");
  db.run("INSERT INTO workspace_state VALUES (1,4,?)", [
    JSON.stringify({ decks: [{ id: "d", name: "D", ids: [] }], blocks: [] }),
  ]);
  for (const [id, state] of [
    ["ended", "exited"],
    ["open", "running"],
  ] as const)
    db.run(
      "INSERT INTO terminal_sessions (id,harness,location,cwd,state,started_at) VALUES (?,'claude','app','/tmp',?,'2026-12-06')",
      [id, state],
    );
  const terminals = new TerminalManager(config, db, () => Promise.resolve({}));
  const snapshot = wire({ config, db, terminals, tokens: new AttachTokens() }).workspace.read();
  expect(snapshot.tonesSince).toBeString();
  expect(snapshot.tones).toEqual({ ended: hashTone("ended"), open: hashTone("open") });
  db.close();
});

// Pruning past 500 hues keeps an open terminal's: running, or lost (a lost agent can be resumed
// by hand, hibernated or not). Both sit first in the stored order, so only being open keeps them.
test("past 500 hues a running and a lost terminal keep theirs, an ended one goes", () => {
  const config = ConfigSchema.parse({ port: 4317, terminals: { shell: "/bin/sh" } });
  const db = openDb(":memory:");
  const ended = Array.from({ length: 498 }, (_, i) => `ended${i}`);
  const tones = Object.fromEntries(["run", "hib", ...ended].map((id) => [id, hashTone(id)]));
  db.run("INSERT INTO workspace_state VALUES (1,4,?)", [
    JSON.stringify({
      decks: [{ id: "d", name: "D", ids: [] }],
      blocks: [],
      tones,
      tonesSince: "2026-12-06T20:00:00.000Z",
    }),
  ]);
  db.run(
    "INSERT INTO terminal_sessions (id,harness,location,cwd,state,started_at,hibernated_at) VALUES ('run','claude','app','/tmp','running','2026-12-06',NULL),('hib','claude','app','/tmp','lost','2026-12-06',NULL)",
  );
  const terminals = new TerminalManager(config, db, () => Promise.resolve({}));
  const after = wire({ config, db, terminals, tokens: new AttachTokens() }).workspace.apply({
    requestId: crypto.randomUUID(),
    action: { kind: "intent", intent: { kind: "tone", tile: "new", peers: [] } },
  }).tones;
  expect(Object.keys(after ?? {})).toHaveLength(500);
  expect([after?.run, after?.hib]).toEqual([hashTone("run"), hashTone("hib")]);
  expect(after?.ended0).toBeUndefined();
  db.close();
});
