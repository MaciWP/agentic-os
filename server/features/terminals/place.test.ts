import { expect, test } from "bun:test";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { GithubClient } from "../github/prs.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";
import { deckFor } from "./place.ts";
import { AttachTokens } from "./ws-guard.ts";

const ws = (decks: { id: string; ids: string[] }[]) =>
  ({ read: () => ({ decks, blocks: [] }), apply: () => {} }) as unknown as Parameters<
    typeof deckFor
  >[0];
const crewOf = (agent: string) => (agent === "member" ? { id: "crew-1" } : undefined);

test("a new terminal joins the Deck asked for, else the asking agent's, else its crew's", () => {
  const w = ws([
    { id: "main", ids: ["lead"] },
    { id: "crew-1", ids: ["room:crew-1"] },
  ]);
  expect(deckFor(w, crewOf, { asked: "crew-1", parent: "lead" })).toEqual({ deck: "crew-1" });
  expect(deckFor(w, crewOf, { asked: "gone" })).toBeUndefined();
  expect(deckFor(w, crewOf, { parent: "lead" })).toEqual({ deck: "main" });
  expect(deckFor(w, crewOf, { parent: "member" })).toEqual({ deck: "crew-1" });
  // No agent, an agent in no Deck, or a crew whose Deck was closed: outside the decks.
  expect(deckFor(w, crewOf, {})).toEqual({ deck: null });
  expect(deckFor(w, crewOf, { parent: "loose" })).toEqual({ deck: null });
  expect(deckFor(ws([{ id: "main", ids: [] }]), crewOf, { parent: "member" })).toEqual({
    deck: null,
  });
});

test("POST /api/terminals puts an agent's terminal in its Deck, and refuses an unknown one", async () => {
  const info = (id: string) =>
    ({ id, harness: "claude", cwd: "/w", state: "running" }) as TerminalInfo;
  const list = [info("lead")];
  let next = 0;
  const launched = new Map<string, { fingerprint: string; terminal: TerminalInfo }>();
  const terminals = {
    subscribe: () => () => {},
    list: () => list,
    get: (id: string) => list.find((t) => t.id === id),
    create: async (spec: { requestId?: string; requestFingerprint: string }) => {
      const terminal = info(`new-${++next}`);
      if (spec.requestId)
        launched.set(spec.requestId, { fingerprint: spec.requestFingerprint, terminal });
      return terminal;
    },
    launchStatus: async (id: string) => launched.get(id),
    setParent: () => {},
  } as unknown as Terminals;
  const app = createApp({
    config: ConfigSchema.parse({ repos: [] }),
    db: openDb(":memory:"),
    terminals,
    tokens: new AttachTokens(),
    github: {} as GithubClient,
  });
  const headers = {
    host: "127.0.0.1:4317",
    origin: "http://127.0.0.1:4317",
    "content-type": "application/json",
  };
  const call = (path: string, body: object, agent?: string) =>
    app.request(path, {
      method: "POST",
      headers: { ...headers, ...(agent && { "x-aos-agent-id": agent }) },
      body: JSON.stringify(body),
    });
  const seed = await call("/api/workspace/commands", {
    requestId: crypto.randomUUID(),
    expectedRevision: 0,
    action: {
      kind: "import",
      decks: [
        { id: "main", name: "Main", ids: ["lead"] },
        { id: "other", name: "Other", ids: [] },
      ],
    },
  });
  expect(seed.status).toBe(200);
  const decks = async () =>
    Object.fromEntries(
      (
        (await (await app.request("/api/workspace", { headers })).json()) as {
          decks: { id: string; ids: string[] }[];
        }
      ).decks.map((d) => [d.id, d.ids]),
    );

  expect((await call("/api/terminals", { harness: "codex", location: "app" }, "lead")).status).toBe(
    201,
  );
  expect(
    (await call("/api/terminals", { harness: "codex", location: "app", deck: "other" })).status,
  ).toBe(201);
  expect((await call("/api/terminals", { harness: "codex", location: "app" })).status).toBe(201);
  expect(await decks()).toEqual({ main: ["lead", "new-1"], other: ["new-2"] });
  // The body says where the tile went, and a retry of a launch the Deck missed places it.
  const first = await call(
    "/api/terminals",
    { harness: "codex", location: "app", requestId: "6f1c1f4e-6a8f-4f69-9a52-2a8f3f5f8d01" },
    "lead",
  );
  expect(((await first.json()) as { deck: string }).deck).toBe("main");
  await call("/api/workspace/commands", {
    requestId: crypto.randomUUID(),
    action: { kind: "intent", intent: { kind: "remove", deck: "main", tile: "new-4" } },
  });
  const retry = await call(
    "/api/terminals",
    { harness: "codex", location: "app", requestId: "6f1c1f4e-6a8f-4f69-9a52-2a8f3f5f8d01" },
    "lead",
  );
  expect(retry.status).toBe(200);
  expect((await decks()).main).toEqual(["lead", "new-1", "new-4"]);
  const unknown = await call("/api/terminals", { harness: "codex", location: "app", deck: "gone" });
  expect(unknown.status).toBe(400);
  expect(next).toBe(4);
});
