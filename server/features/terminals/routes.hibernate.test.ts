import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app.ts";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import type { GithubClient } from "../github/prs.ts";
import type { Terminals } from "./contract.ts";
import { AttachTokens } from "./ws-guard.ts";

// One hibernated agent ("zz") and one that can rest ("ok"); "awake" cannot hibernate.
const resumed: string[] = [];
const written: string[] = [];
const hibernated: string[] = [];
const known = new Set(["zz", "ok", "awake"]);
const terminals = {
  subscribe: () => () => {},
  list: () => [],
  get: (id: string) => (known.has(id) ? { id } : undefined),
  read: (id: string) => (id === "zz" ? { text: "", seq: 7, state: "hibernated" } : undefined),
  resume: async (id: string) => {
    resumed.push(id);
    return { id };
  },
  write: (id: string) => {
    written.push(id);
    return true;
  },
  hibernate: (id: string) => {
    hibernated.push(id);
    return id === "ok";
  },
} as unknown as Terminals;

describe("hibernation routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "aos-hibernate-routes-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const app = createApp({
    config: ConfigSchema.parse({ repos: [] }),
    db: openDb(":memory:"),
    terminals,
    tokens: new AttachTokens(),
    github: {} as GithubClient,
    memoryRoots: { home: join(dir, "home"), dataDir: join(dir, "data"), repos: [] },
    pastesDir: join(dir, "pastes"),
  });
  const post = (path: string, body: unknown) =>
    app.request(`/api/terminals/${path}`, {
      method: "POST",
      headers: {
        host: "127.0.0.1:4317",
        origin: "http://127.0.0.1:4317",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  beforeEach(() => {
    resumed.length = 0;
    written.length = 0;
    hibernated.length = 0;
  });

  test("text or Enter to a hibernated agent wakes it once and asks to send again", async () => {
    for (const body of [{ text: "go on" }, { enter: true }, { text: "go on", enter: true }]) {
      resumed.length = 0;
      const r = await post("zz/send", body);
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ error: "waking" });
      expect(resumed).toEqual(["zz"]);
    }
    // The words are not typed into a process that is not there yet.
    expect(written).toEqual([]);
  });

  test("a lone key or interrupt to a hibernated agent is not_running and wakes nothing", async () => {
    for (const body of [{ keys: ["esc"] }, { interrupt: true }]) {
      const r = await post("zz/send", body);
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({ error: "not_running" });
    }
    expect(resumed).toEqual([]);
    expect(written).toEqual([]);
  });

  test("hibernate: 404 for an unknown id, otherwise whether it went to rest", async () => {
    const missing = await post("nope/hibernate", {});
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
    expect(await (await post("ok/hibernate", {})).json()).toEqual({ hibernating: true });
    expect(await (await post("awake/hibernate", {})).json()).toEqual({ hibernating: false });
    // The unknown id never reached the manager.
    expect(hibernated).toEqual(["ok", "awake"]);
  });
});
