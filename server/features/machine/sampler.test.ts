import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Episode, openPath, readEpisodes, recoverOpen } from "./episodes.ts";
import {
  busyCores,
  compact,
  MachineSampler,
  type MachineTick,
  machineRoots,
  nameRuntimes,
  reader,
  recordTick,
  STALE_MS,
} from "./sampler.ts";

describe("busyCores", () => {
  test("sums each core's non-idle share of the interval", () => {
    const before = [
      { idle: 0, total: 0 },
      { idle: 0, total: 0 },
    ];
    const now = [
      { idle: 50, total: 100 },
      { idle: 0, total: 100 },
    ];
    expect(busyCores(before, now)).toBe(1.5);
  });
});

describe("reader", () => {
  // G4: the live gap moves with what the Mac runs (0.4-5.1 % seen), so it is logged here, never
  // gated; the 5 % rule is held on fixtures in sample.test.ts (footprintCheck).
  test("a real read of this Mac: every process grouped, the gap measured and logged", async () => {
    const read = reader();
    const t = await read([{ pid: process.pid, group: "agentic-os", label: "Agentic OS" }]);
    expect([1, 2, 4]).toContain(t.pressure);
    expect(t.cores).toBeGreaterThan(0);
    expect(t.groups.find((g) => g.label === "Agentic OS")?.kb).toBeGreaterThan(0);
    expect(t.gap).not.toBeNull();
    console.info(`live attribution gap: ${((t.gap as number) * 100).toFixed(2)} %`);
    expect(t.outside?.kernelKb).toBeGreaterThan(0);
    expect(JSON.stringify(t.groups)).not.toContain("/Users/");
  });
});

const tick = (at: number, pressure = 1): MachineTick => ({
  at,
  pressure,
  swapins: 0,
  busyCores: 1,
  cores: 8,
  groups: [{ group: "agents", label: "claude", kb: 1024, cpuS: 0 }],
  freeDiskBytes: 1,
  intervalS: 30,
  gap: 0.01,
  outside: null,
  costMs: 20,
});

// A tick with one process big enough to keep its own name after `compact`.
const heavy = (at: number, pressure: number): MachineTick => ({
  ...tick(at, pressure),
  groups: [{ group: "apps", label: "bun", kb: 6 * 1024 * 1024, cpuS: 0 }],
});

describe("recordTick", () => {
  test("every group's memory and cores, zero for an empty one, and the pressure", () => {
    const got = new Map<string, number>();
    const t = {
      ...tick(0, 2),
      groups: [{ group: "agents" as const, label: "a", kb: 2048, cpuS: 15 }],
    };
    recordTick(t, (k, v) => got.set(k, v));
    expect(got.get("machine pressure")).toBe(2);
    expect(got.get("machine agents MB")).toBe(2);
    expect(got.get("machine agents cores")).toBe(0.5);
    expect(got.get("machine browsers MB")).toBe(0);
    expect(got.size).toBe(1 + 8 * 2);
  });

  test("the first read's CPU is each process's whole life: no cores then", () => {
    const got = new Map<string, number>();
    recordTick({ ...tick(0), intervalS: null }, (k, v) => got.set(k, v));
    expect([...got.keys()].some((k) => k.endsWith(" cores"))).toBe(false);
    expect(got.get("machine agents MB")).toBe(1);
  });
});

describe("compact", () => {
  test("keeps big groups, folds small ones into one other per kind, keeps the total", () => {
    const t = {
      ...tick(0),
      groups: [
        { group: "apps" as const, label: "Slack", kb: 300 * 1024, cpuS: 1 },
        { group: "apps" as const, label: "a", kb: 1024, cpuS: 1 },
        { group: "apps" as const, label: "b", kb: 2048, cpuS: 2 },
        { group: "system" as const, label: "c", kb: 10, cpuS: 0 },
      ],
    };
    const c = compact(t).groups;
    expect(c.map((g) => g.label)).toEqual(["Slack", "other", "other"]);
    expect(c.find((g) => g.group === "apps" && g.label === "other")).toMatchObject({
      kb: 3072,
      cpuS: 3,
    });
    expect(c.reduce((s, g) => s + g.kb, 0)).toBe(t.groups.reduce((s, g) => s + g.kb, 0));
  });
});

describe("MachineSampler", () => {
  test("a stale tick is no reading; a closed episode is saved once", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const gauges: string[] = [];
    const s = new MachineSampler({
      roots: () => [],
      episodesPath: path,
      gauge: (k) => gauges.push(k),
    });
    const seen: number[] = [];
    s.onTick((t) => seen.push(t.at));
    const t0 = Date.parse("2026-12-06T10:00:00Z");
    const pressures = [1, 2, 2, 2, 1, 1, 1, 1];
    for (const [i, p] of pressures.entries()) s.add(tick(t0 + i * 30_000, p));
    s.add(tick(t0 + 8 * 30_000));
    expect(seen).toHaveLength(9);
    expect(gauges.filter((k) => k === "machine pressure")).toHaveLength(9);
    expect(readEpisodes(path).episodes).toHaveLength(1);
    const last = t0 + 8 * 30_000;
    expect(s.current(last + 1000)?.at).toBe(last);
    expect(s.current(last + STALE_MS + 1)).toBeNull();
  });

  test("an open episode is on disk every tick, keeps its first start past the window, and goes when it closes", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const s = new MachineSampler({ roots: () => [], episodesPath: path });
    const t0 = Date.parse("2026-12-06T23:00:00Z");
    // Three hours of warning pressure: longer than the two hours of ticks the sampler keeps.
    const n = (3 * 3_600_000) / 30_000;
    for (let i = 0; i < n; i++) s.add(heavy(t0 + i * 30_000, 2));
    expect(existsSync(openPath(path))).toBe(true);
    const open = readEpisodes(path).episodes;
    expect(open).toHaveLength(1);
    expect(open[0]?.start).toBe(new Date(t0).toISOString());
    expect(open[0]?.atPeak[0]?.label).toBe("bun");
    for (let i = n; i < n + 4; i++) s.add(heavy(t0 + i * 30_000, 1));
    expect(existsSync(openPath(path))).toBe(false);
    const closed = readEpisodes(path).episodes;
    expect(closed).toHaveLength(1);
    expect(closed[0]?.start).toBe(new Date(t0).toISOString());
  });

  test("past the window, the open and the closed episode keep who was there first and the worst tick", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const s = new MachineSampler({ roots: () => [], episodesPath: path });
    const t0 = Date.parse("2026-12-06T23:00:00Z");
    const GiB = 1024 * 1024;
    const at = (i: number, label: string, gib: number, pressure: number): MachineTick => ({
      ...tick(t0 + i * 30_000, pressure),
      groups: [{ group: "apps", label, kb: gib * GiB, cpuS: 0 }],
    });
    // Ten quiet minutes, then "leaky" grows into warning pressure and peaks at critical; for the
    // next three hours "Brave" is the largest and the pressure stays at warning.
    for (let i = 0; i < 20; i++) s.add(at(i, "leaky", 1 + i * 0.2, 1));
    for (let i = 20; i < 30; i++) s.add(at(i, "leaky", 6, i === 25 ? 4 : 2));
    for (let i = 30; i < 30 + 360; i++) s.add(at(i, "Brave", 8, 2));
    const check = (e: Episode | undefined) => {
      expect(e?.start).toBe(new Date(t0 + 20 * 30_000).toISOString());
      expect(e?.atStart[0]?.label).toBe("leaky");
      expect(e?.grewBefore?.label).toBe("leaky");
      expect(e?.peakAt).toBe(new Date(t0 + 25 * 30_000).toISOString());
      expect(e?.atPeak[0]?.label).toBe("leaky");
    };
    check(readEpisodes(path).episodes[0]);
    for (let i = 390; i < 394; i++) s.add(at(i, "Brave", 8, 1));
    const closed = readEpisodes(path).episodes;
    expect(closed).toHaveLength(1);
    check(closed[0]);
  });

  test("an episode kept open by flapping pressure past the window is written, not lost", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const s = new MachineSampler({ roots: () => [], episodesPath: path });
    const t0 = Date.parse("2026-12-07T01:00:00Z");
    // A minute of warning pressure opens it; two and a half hours of 2,1,2,1 keep it open.
    for (let i = 0; i < 3; i++) s.add(heavy(t0 + i * 30_000, 2));
    for (let i = 3; i < 3 + 300; i++) s.add(heavy(t0 + i * 30_000, i % 2 ? 1 : 2));
    const all = readEpisodes(path).episodes;
    expect(all.at(-1)?.start).toBe(new Date(t0).toISOString());
    expect(all.at(-1)?.atStart[0]?.label).toBe("bun");
  });

  test("one notification after 15 min of pressure, naming the largest; none for CPU alone", () => {
    const sent: string[] = [];
    const run = (pressure: number, busy: number, minutes: number) => {
      const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
      const s = new MachineSampler({
        roots: () => [],
        episodesPath: path,
        notify: (_title, body) => sent.push(body),
      });
      const t0 = Date.parse("2026-12-07T05:00:00Z");
      for (let i = 0; i <= (minutes * 60_000) / 30_000; i++)
        s.add({ ...heavy(t0 + i * 30_000, pressure), busyCores: busy });
    };
    run(2, 1, 14);
    expect(sent).toHaveLength(0);
    run(2, 1, 40);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("bun 6.0 GB");
    run(1, 8, 40);
    expect(sent).toHaveLength(1);
    // Forty minutes of CPU with one swap tick in it is still no memory alert.
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const s = new MachineSampler({
      roots: () => [],
      episodesPath: path,
      notify: (_title, body) => sent.push(body),
    });
    const t0 = Date.parse("2026-12-07T05:00:00Z");
    for (let i = 0; i <= 80; i++)
      s.add({ ...heavy(t0 + i * 30_000, 1), busyCores: 8, swapins: i === 4 ? 10_000 : 0 });
    expect(s.open?.reasons).toContain("swap");
    expect(sent).toHaveLength(1);
  });

  test("an open episode left by a dead server moves to the closed file at start", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const s = new MachineSampler({ roots: () => [], episodesPath: path });
    const t0 = Date.parse("2026-12-07T05:00:00Z");
    for (let i = 0; i < 10; i++) s.add(heavy(t0 + i * 30_000, 4));
    const left = readFileSync(openPath(path), "utf8");
    expect(recoverOpen(path)).toMatchObject({ start: new Date(t0).toISOString() });
    expect(existsSync(openPath(path))).toBe(false);
    expect(readFileSync(path, "utf8").trim()).toBe(left);
    expect(recoverOpen(path)).toBeNull();
  });

  test("start() recovers an open episode left on disk", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const dead = new MachineSampler({ roots: () => [], episodesPath: path });
    const t0 = Date.parse("2026-12-07T05:00:00Z");
    for (let i = 0; i < 10; i++) dead.add(heavy(t0 + i * 30_000, 4));
    const s = new MachineSampler({ roots: () => [], episodesPath: path, intervalMs: 60_000 });
    s.start();
    s.stop();
    expect(existsSync(openPath(path))).toBe(false);
    expect(readEpisodes(path).episodes[0]?.start).toBe(new Date(t0).toISOString());
  });

  test("the worker answers within a tick", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "sampler-")), "e.jsonl");
    const s = new MachineSampler({ roots: () => [], episodesPath: path, intervalMs: 60_000 });
    const first = new Promise<MachineTick>((resolve) => s.onTick(resolve));
    s.start();
    try {
      const t = await first;
      expect(t.groups.length).toBeGreaterThan(0);
    } finally {
      s.stop();
    }
  }, 20_000);
});

describe("nameRuntimes", () => {
  const row = (pid: number, name = "bun", ppid = 1) => ({
    pid,
    ppid,
    cpuS: 0,
    kb: 1024,
    footprint: true,
    name,
  });
  const ok = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    timedOut: false,
    truncated: false,
  });
  // A fake ps and lsof: `args` and `cwd` per pid, every call recorded.
  const fake = (args: Record<number, string>, cwd: Record<number, string>, psFails = false) => {
    const calls: string[][] = [];
    const exec = async (argv: string[]) => {
      calls.push(argv);
      if (argv[0] === "/bin/ps") {
        if (psFails) throw new Error("ps failed");
        const pids = (argv.at(-1) as string).split(",").map(Number);
        return ok(
          pids
            .filter((p) => args[p])
            .map((p) => `${p} ${args[p]}`)
            .join("\n"),
        );
      }
      const pid = Number(argv.at(-1));
      return cwd[pid] ? ok(`p${pid}\nfcwd\nn${cwd[pid]}\n`) : { ...ok(""), code: 1 };
    };
    return { calls, exec: exec as never };
  };

  test("an orphan runtime gets its folder and script, once; a child or an app is never asked", async () => {
    const details = new Map<string, string>();
    const { calls, exec } = fake(
      { 10: "bun index.ts", 11: "node run dev" },
      { 10: "/r/sideapp", 11: "/h" },
    );
    const rows = [
      row(10),
      row(11, "node"),
      row(12, "bun", 500),
      row(13, "Slack"),
      { ...row(14), footprint: false },
    ];
    await nameRuntimes(rows, details, exec, "/h");
    expect(rows.map((r) => (r as { detail?: string }).detail)).toEqual([
      "sideapp index.ts",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(calls[0]).toEqual(["/bin/ps", "-o", "pid=,args=", "-p", "10,11"]);
    const asked = calls.length;
    await nameRuntimes([row(10), row(11, "node")], details, exec, "/h");
    expect(calls).toHaveLength(asked);
  });

  test("a failed ps or lsof is asked again next tick; an ended or reused pid is forgotten", async () => {
    const details = new Map<string, string>();
    await nameRuntimes([row(10)], details, fake({ 10: "bun a.ts" }, {}, true).exec, "/h");
    expect(details.size).toBe(0);
    await nameRuntimes([row(10)], details, fake({ 10: "bun a.ts" }, {}).exec, "/h");
    expect(details.size).toBe(0);
    await nameRuntimes([row(10)], details, fake({ 10: "bun a.ts" }, { 10: "/r/x" }).exec, "/h");
    expect(details.get("10:bun")).toBe("x a.ts");
    await nameRuntimes([row(10, "node")], details, fake({}, {}).exec, "/h");
    expect(details.has("10:bun")).toBe(false);
  });
});

describe("machineRoots", () => {
  test("the app, the host and each running terminal, labelled by harness, project and id", async () => {
    const t = (id: string, harness: string, state: string, pid: number | null) =>
      ({ id, harness, location: "repo:demo", state, pid }) as never;
    const roots = await machineRoots(
      {
        list: async () => [
          t("aaaaaaaa-1", "claude", "running", 501),
          t("bbbbbbbb-2", "shell", "running", 502),
          t("cccccccc-3", "codex", "exited", null),
        ],
      },
      async () => ({ pid: 400, stale: false }),
    );
    expect(roots).toContainEqual({ pid: process.pid, group: "agentic-os", label: "Agentic OS" });
    expect(roots).toContainEqual({ pid: 400, group: "agentic-os", label: "Agentic OS" });
    expect(roots).toContainEqual({ pid: 501, group: "agents", label: "claude repo:demo aaaaaaaa" });
    expect(roots).toContainEqual({
      pid: 502,
      group: "terminals",
      label: "shell repo:demo bbbbbbbb",
    });
    expect(roots.some((r) => r.label.includes("cccccccc"))).toBe(false);
  });
});
