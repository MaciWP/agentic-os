import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  Orphan,
  OrphansResponse,
  StopOrphanResult,
  StopOrphansResult,
} from "../../../shared/orphans.ts";
import type { Services } from "../../deps.ts";
import type { CoordinationStore } from "../coordination/store.ts";
import type { Terminals } from "../terminals/contract.ts";
import {
  appContext,
  type Context,
  classify,
  listOrphans,
  type OrphanEnv,
  type Proc,
  parseProcs,
  psProcs,
  shortCommand,
  stopOrphan,
  stopOrphans,
} from "./orphans.ts";
import { systemRoutes } from "./routes.ts";

const NOW = Date.parse("2026-12-06T18:00:00Z");
const MIN = 60_000;
const proc = (pid: number, ppid: number, exe: string, ageMin: number): Proc => ({
  pid,
  ppid,
  exe,
  startedAt: new Date(NOW - ageMin * MIN),
});
const HOST = 500;
const ctx = (over: Partial<Context> = {}): Context => ({
  now: NOW,
  keep: new Set([100, HOST, 300]),
  host: HOST,
  terminals: new Set([501]),
  consulting: false,
  ...over,
});
const named = (procs: Proc[], c = ctx()) =>
  classify(procs, c).map((x) => [x.proc.pid, x.family, x.reason]);

describe("parseProcs", () => {
  test("reads pid, parent, start and an executable with spaces; anything else is skipped", () => {
    const text = [
      "  362     1 Sun Dec  6 10:01:09 2026     /usr/libexec/logd",
      "92177 91458 Sat Dec 05 23:59:59 2026     /Users/me/.local/bin/claude",
      " 4082  2614 Mon Nov 30 09:00:00 2026     /Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "garbage",
      "",
    ].join("\n");
    const rows = parseProcs(text);
    expect(rows.map((r) => [r.pid, r.ppid, r.exe])).toEqual([
      [362, 1, "/usr/libexec/logd"],
      [92177, 91458, "/Users/me/.local/bin/claude"],
      [4082, 2614, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    ]);
    expect(rows[0]?.startedAt.toISOString()).toBe("2026-12-06T10:01:09.000Z");
  });

  test("the real ps names this process with its start, among this user's; a gone pid is none", async () => {
    const [me] = await psProcs(process.pid);
    expect(me?.pid).toBe(process.pid);
    expect(me?.startedAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(Date.now() - (me?.startedAt.getTime() ?? 0)).toBeLessThan(10 * MIN);
    const mine = await psProcs();
    expect(mine.some((p) => p.pid === process.pid)).toBe(true);
    expect(mine.some((p) => p.pid === 1)).toBe(false); // launchd is root's
    expect(await psProcs(2 ** 22 + 7)).toEqual([]);
  });
});

describe("classify", () => {
  test("a parentless process of a family the app starts, over an hour old", () => {
    expect(
      named([
        proc(1, 1, "/Users/me/.local/bin/claude", 61),
        proc(2, 1, "/opt/homebrew/bin/node", 120),
        proc(3, 1, "/opt/homebrew/bin/bun", 59), // too young
        proc(4, 1, "/usr/libexec/containermanagerd --bundle", 600), // holds "bun"
        proc(5, 1, "/bin/zsh", 600), // the user's own shell
        proc(6, 1, "/usr/libexec/logd", 600),
        proc(7, 1, "chrome-headless-shell", 90),
        proc(8, 42, "/opt/homebrew/bin/node", 600), // has a parent
      ]),
    ).toEqual([
      [1, "claude", "parentless"],
      [2, "node", "parentless"],
      [7, "chrome-headless-shell", "parentless"],
    ]);
  });

  test("never this server, its supervisor, the host or a live terminal", () => {
    expect(
      named([
        proc(100, 1, "/opt/homebrew/bin/bun", 600),
        proc(300, 1, "/opt/homebrew/bin/bun", 600),
        proc(HOST, 1, "/opt/homebrew/bin/bun", 600),
        proc(501, HOST, "/Users/me/.local/bin/claude", 600),
      ]),
    ).toEqual([]);
  });

  test("a host child no terminal owns, after two minutes; a login shell counts as a shell", () => {
    const procs = [
      proc(502, HOST, "/Users/me/.local/bin/claude", 3),
      proc(503, HOST, "-zsh", 30),
      proc(504, HOST, "/Users/me/.local/bin/codex", 1), // too young
      proc(505, HOST, "/usr/bin/git", 30), // no family
    ];
    expect(named(procs)).toEqual([
      [502, "claude", "hostChildWithoutTerminal"],
      [503, "shell", "hostChildWithoutTerminal"],
    ]);
    // A consultation is a host child with no terminal: while one runs, the rule waits.
    expect(named(procs, ctx({ consulting: true }))).toEqual([]);
    expect(named(procs, ctx({ host: null }))).toEqual([]);
  });
});

test("the short command keeps the executable and its script, never an argument's value", () => {
  const node = "/opt/homebrew/bin/node";
  expect(shortCommand(node, `${node} /x/y/app-server-broker.mjs --token abc`)).toBe(
    "node app-server-broker.mjs",
  );
  expect(shortCommand("/u/.local/bin/claude", "/u/.local/bin/claude --resume 01a0fc0a")).toBe(
    "claude",
  );
  expect(shortCommand("bun", "bun sk-secret-value /x/run.ts")).toBe("bun run.ts");
  // The executable comes from comm, which keeps a folder's spaces.
  const spaced = "/Users/me/Library/Application Support/x/node";
  expect(shortCommand(spaced, `${spaced} /x/a.js`)).toBe("node a.js");
  expect(shortCommand("-zsh", "")).toBe("zsh");
});

test("the app's context keeps this server, its supervisor and a live host", async () => {
  const deps = (state: string) => ({
    terminals: { pids: async () => new Set([501]) } as unknown as Terminals,
    coordination: { consultations: () => [{ state }] } as unknown as CoordinationStore,
  });
  const live = await appContext(deps("running"), async () => HOST)();
  expect(live).toEqual({
    keep: new Set([process.pid, process.ppid, HOST]),
    host: HOST,
    terminals: new Set([501]),
    consulting: true,
  });
  const none = await appContext(deps("finished"), async () => null)();
  expect(none.keep).toEqual(new Set([process.pid, process.ppid]));
  expect(none.host).toBeNull();
  expect(none.consulting).toBe(false);
});

// A fake machine: ps's rows change as signals land.
function machine(
  rows: Proc[],
  over: { onTerm?: "dies" | "stays" | "reused"; refuse?: string; psFails?: boolean } = {},
) {
  const signals: string[] = [];
  let live = [...rows];
  const env: OrphanEnv = {
    procs: async (pid) => {
      if (over.psFails) throw new Error("ps failed (timed out)");
      return pid ? live.filter((r) => r.pid === pid) : live;
    },
    context: async () => {
      const { now: _, ...rest } = ctx();
      return rest;
    },
    command: async (pid) => {
      if (pid === 2) throw new Error("gone");
      return "/opt/homebrew/bin/node /a/broker.mjs --key v";
    },
    footprintKb: (pid) => (pid === 1 ? 465 * 1024 : null),
    signal: (pid, signal) => {
      if (over.refuse) throw Object.assign(new Error(over.refuse), { code: over.refuse });
      signals.push(`${pid} ${signal}`);
      if (signal === "SIGKILL" || over.onTerm === "dies") live = live.filter((r) => r.pid !== pid);
      if (signal === "SIGTERM" && over.onTerm === "reused")
        live = live.map((r) => (r.pid === pid ? { ...r, startedAt: new Date(NOW) } : r));
    },
    now: () => NOW,
    sleep: async () => {},
  };
  return { env, signals };
}
const broker = proc(1, 1, "/opt/homebrew/bin/node", 120);
const started = broker.startedAt.toISOString();

test("the list carries what the panel shows, in the shared shape", async () => {
  const { env } = machine([broker, proc(2, 1, "/opt/homebrew/bin/bun", 61)]);
  const orphans = await listOrphans(env);
  expect(OrphansResponse.parse({ orphans }).orphans).toEqual([
    {
      pid: 1,
      startedAt: started,
      command: "node broker.mjs",
      family: "node",
      ageS: 7200,
      footprintMb: 465,
      reason: "parentless",
    },
    {
      pid: 2,
      startedAt: new Date(NOW - 61 * MIN).toISOString(),
      command: "bun", // its command line could not be read
      family: "bun",
      ageS: 3660,
      footprintMb: null,
      reason: "parentless",
    },
  ]);
});

describe("stopOrphan", () => {
  test("SIGTERM, and nothing more when it ends", async () => {
    const { env, signals } = machine([broker], { onTerm: "dies" });
    expect(await stopOrphan(env, 1, started)).toEqual({ pid: 1, stoppedWith: "term" });
    expect(signals).toEqual(["1 SIGTERM"]);
  });

  test("SIGKILL after 5 s only while it is still the same process", async () => {
    const stays = machine([broker], { onTerm: "stays" });
    expect(await stopOrphan(stays.env, 1, started)).toEqual({ pid: 1, stoppedWith: "kill" });
    expect(stays.signals).toEqual(["1 SIGTERM", "1 SIGKILL"]);
    // It ended and its pid went to a new process during the wait: that one is never killed.
    const reused = machine([broker], { onTerm: "reused" });
    expect(await stopOrphan(reused.env, 1, started)).toEqual({ pid: 1, stoppedWith: "term" });
    expect(reused.signals).toEqual(["1 SIGTERM"]);
  });

  test("a signal refused for any reason but a gone process is an error, never a stop", async () => {
    await expect(
      stopOrphan(machine([broker], { refuse: "EPERM" }).env, 1, started),
    ).rejects.toThrow("EPERM");
    expect(await stopOrphan(machine([broker], { refuse: "ESRCH" }).env, 1, started)).toEqual({
      pid: 1,
      stoppedWith: "term",
    });
  });

  test("a failed ps is an error, never an empty list", async () => {
    const { env } = machine([broker], { psFails: true });
    await expect(listOrphans(env)).rejects.toThrow("ps failed");
    await expect(stopOrphan(env, 1, started)).rejects.toThrow("ps failed");
  });

  test("refuses, with no signal, a pid that is no orphan now or that another start holds", async () => {
    const { env, signals } = machine([broker, proc(9, 1, "/usr/libexec/logd", 600)]);
    expect(await stopOrphan(env, 1, new Date(NOW - MIN).toISOString())).toBeNull();
    expect(await stopOrphan(env, 9, new Date(NOW - 600 * MIN).toISOString())).toBeNull();
    expect(await stopOrphan(env, 77, started)).toBeNull();
    expect(signals).toEqual([]);
  });
});

describe("stopOrphans", () => {
  const two = proc(2, 1, "/opt/homebrew/bin/bun", 61);
  const twoAt = two.startedAt.toISOString();

  test("signals every match once, waits once, and kills only what is still the same process", async () => {
    const dies = machine([broker, two], { onTerm: "dies" });
    expect(
      await stopOrphans(dies.env, [
        { pid: 1, startedAt: started },
        { pid: 2, startedAt: twoAt },
      ]),
    ).toEqual({
      stopped: [
        { pid: 1, stoppedWith: "term" },
        { pid: 2, stoppedWith: "term" },
      ],
      refused: [],
      failed: [],
    });
    expect(dies.signals).toEqual(["1 SIGTERM", "2 SIGTERM"]);
    const stays = machine([broker, two], { onTerm: "stays" });
    expect((await stopOrphans(stays.env, [{ pid: 1, startedAt: started }])).stopped).toEqual([
      { pid: 1, stoppedWith: "kill" },
    ]);
    expect(stays.signals).toEqual(["1 SIGTERM", "1 SIGKILL"]);
    const reused = machine([broker], { onTerm: "reused" });
    expect((await stopOrphans(reused.env, [{ pid: 1, startedAt: started }])).stopped).toEqual([
      { pid: 1, stoppedWith: "term" },
    ]);
    expect(reused.signals).toEqual(["1 SIGTERM"]);
  });

  test("a stale start or a process that is no orphan is refused unsignalled; a refused signal is that one's failure", async () => {
    const { env, signals } = machine([broker, proc(9, 1, "/usr/libexec/logd", 600)]);
    expect(
      await stopOrphans(env, [
        { pid: 1, startedAt: new Date(NOW - MIN).toISOString() },
        { pid: 9, startedAt: new Date(NOW - 600 * MIN).toISOString() },
      ]),
    ).toEqual({ stopped: [], refused: [1, 9], failed: [] });
    expect(signals).toEqual([]);
    const eperm = machine([broker], { refuse: "EPERM" });
    expect(await stopOrphans(eperm.env, [{ pid: 1, startedAt: started }])).toEqual({
      stopped: [],
      refused: [],
      failed: [{ pid: 1, error: "EPERM" }],
    });
  });
});

describe("routes", () => {
  const app = (env: OrphanEnv) =>
    new Hono().route("/api/system", systemRoutes({} as Services, undefined, undefined, env));
  const stop = (a: Hono, pid: string, body: unknown) =>
    a.request(`/api/system/orphans/${pid}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("lists, stops with the start it saw, and refuses a stale or a bad request", async () => {
    const { env, signals } = machine([broker], { onTerm: "dies" });
    const a = app(env);
    const list = OrphansResponse.parse(await (await a.request("/api/system/orphans")).json());
    expect(list.orphans.map((o) => Orphan.parse(o).pid)).toEqual([1]);
    expect((await stop(a, "1", { startedAt: "2026-01-01T00:00:00.000Z" })).status).toBe(409);
    expect((await stop(a, "x", { startedAt: started })).status).toBe(400);
    expect((await stop(a, "1", {})).status).toBe(400);
    expect(signals).toEqual([]);
    const ok = await stop(a, "1", { startedAt: started });
    expect(ok.status).toBe(200);
    expect(StopOrphanResult.parse(await ok.json())).toEqual({ pid: 1, stoppedWith: "term" });
    expect((await stop(a, "1", { startedAt: started })).status).toBe(409);
  });

  test("closes several in one request, and refuses a bad body", async () => {
    const { env } = machine([broker], { onTerm: "dies" });
    const a = app(env);
    const post = (body: unknown) =>
      a.request("/api/system/orphans/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ orphans: [] })).status).toBe(400);
    const ok = await post({
      orphans: [
        { pid: 1, startedAt: started },
        { pid: 3, startedAt: started },
      ],
    });
    expect(StopOrphansResult.parse(await ok.json())).toEqual({
      stopped: [{ pid: 1, stoppedWith: "term" }],
      refused: [3],
      failed: [],
    });
  });
});

test("a machine without ps answers 501 to both, never an empty list", async () => {
  const a = new Hono().route(
    "/api/system",
    systemRoutes({} as Services, undefined, undefined, null),
  );
  expect((await a.request("/api/system/orphans")).status).toBe(501);
  const stop = await a.request("/api/system/orphans/1/stop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ startedAt: started }),
  });
  expect(stop.status).toBe(501);
});
