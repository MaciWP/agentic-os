import { describe, expect, test } from "bun:test";
import {
  attribute,
  cpuDelta,
  cpuSeconds,
  cwdName,
  footprintCheck,
  nameOf,
  type ProcRow,
  parseBattery,
  parseGpuInUse,
  parseProcs,
  parseSwapUsage,
  parseTopMem,
  parseVmStat,
  RUNTIMES,
  scriptOf,
} from "./sample.ts";

describe("cpuSeconds", () => {
  test("reads every TIME shape ps prints", () => {
    expect(cpuSeconds("0:00.12")).toBeCloseTo(0.12);
    expect(cpuSeconds("36:23.83")).toBeCloseTo(36 * 60 + 23.83);
    expect(cpuSeconds("2:01:00.50")).toBeCloseTo(2 * 3600 + 60 + 0.5);
    expect(cpuSeconds("3-04:05:06.00")).toBeCloseTo(3 * 86400 + 4 * 3600 + 5 * 60 + 6);
    expect(cpuSeconds("garbage")).toBeNull();
  });
});

describe("nameOf", () => {
  test("never lets a path or a user folder out", () => {
    const comms = [
      "/Applications/Brave Browser.app/Contents/Frameworks/Brave Browser Framework.framework/Helpers/Brave Browser Helper (Renderer).app/Contents/MacOS/Brave Browser Helper (Renderer)",
      "/Users/someone/.local/bin/codex",
      "/Library/Acme/bin/acme-agentd",
      "/opt/homebrew/Cellar/node/22/bin/node",
    ];
    const names = comms.map(nameOf);
    expect(names).toEqual(["Brave Browser", "codex", "acme-agentd", "node"]);
    for (const n of names) {
      expect(n).not.toContain("/");
      expect(n).not.toContain("someone");
    }
  });
});

describe("parseProcs", () => {
  test("takes the footprint where readable and RSS for root's processes", () => {
    const ps = [
      "  100     1   1:00.00  2048 /usr/sbin/rootd",
      "  200     1   0:30.50  4096 /Applications/Acme Guard.app/Contents/MacOS/acmed",
      "  300   200   0:01.00  1024 /Users/someone/bin/tool --secret=x",
      "not a row",
    ].join("\n");
    const rows = parseProcs(ps, (pid) => (pid === 300 ? 9000 : null));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ pid: 100, kb: 2048, footprint: false, cpuS: 60 });
    expect(rows[1]?.name).toBe("Acme Guard");
    // comm carries no argv on macOS, but a name with spaces or flags still yields the basename.
    expect(rows[2]).toMatchObject({ pid: 300, ppid: 200, kb: 9000, footprint: true });
    expect(JSON.stringify(rows)).not.toContain("someone");
  });
});

const row = (
  pid: number,
  ppid: number,
  name: string,
  kb: number,
  cpuS = 0,
  footprint = true,
): ProcRow => ({
  pid,
  ppid,
  name,
  kb,
  cpuS,
  footprint,
});

describe("parseTopMem", () => {
  test("reads every unit top prints and skips its header", () => {
    const top = [
      "Processes: 633 total, 7 running",
      "PhysMem: 15G used (2039M wired, 2507M compressor), 120M unused.",
      "PID    MEM",
      "436    774M",
      "47360  8480K",
      "1586   1.5G+",
      "99     512B",
    ].join("\n");
    expect([...parseTopMem(top)]).toEqual([
      [436, 774 * 1024],
      [47360, 8480],
      [1586, 1.5 * 1024 * 1024],
      [99, 1],
    ]);
  });

  test("top's footprint replaces RSS for a process the user cannot read, which stays system", () => {
    const ps = "  436     1   9:00.00  38000 /System/Library/WindowServer";
    const [r] = parseProcs(
      ps,
      () => null,
      (pid) => (pid === 436 ? 774 * 1024 : undefined),
    );
    expect(r).toMatchObject({ kb: 774 * 1024, footprint: false });
  });
});

describe("attribute", () => {
  const rows = [
    row(1, 0, "launchd", 10, 0, false),
    row(10, 1, "bun", 100, 5), // the server
    row(11, 10, "bun", 50, 1), // the PTY host under the server
    row(20, 11, "zsh", 5), // a terminal
    row(21, 20, "claude", 400, 30), // an agent inside it
    row(22, 21, "node", 60, 2), // an MCP server the agent spawned
    row(30, 1, "Brave Browser", 900, 40),
    row(40, 1, "acme-agentd", 300, 20, false),
    row(41, 1, "acme-envd", 30, 1),
    row(50, 1, "com.apple.Virtualization.VirtualMachine", 2000, 10),
    row(60, 1, "Slack", 250, 3),
    row(70, 1, "kernel_task", 1, 0, false),
  ];
  const roots = [
    { pid: 10, group: "agentic-os" as const, label: "Agentic OS" },
    { pid: 11, group: "agentic-os" as const, label: "Agentic OS" },
    { pid: 20, group: "agents" as const, label: "claude" },
  ];
  const groups = attribute(rows, roots, { corporate: ["acme-agentd"], devStacks: [] });
  const find = (label: string) => groups.find((g) => g.label === label);

  test("children go to the nearest known root, not to the server above it", () => {
    expect(find("claude")).toMatchObject({ group: "agents", kb: 465, cpuS: 32 });
    expect(find("Agentic OS")).toMatchObject({ group: "agentic-os", kb: 150, cpuS: 6 });
  });

  test("everything else goes to its kind by name", () => {
    expect(find("Brave Browser")?.group).toBe("browsers");
    expect(find("acme-agentd")?.group).toBe("corporate");
    expect(find("com.apple.Virtualization.VirtualMachine")?.group).toBe("dev-stacks");
    expect(find("Slack")?.group).toBe("apps");
    expect(find("kernel_task")?.group).toBe("system");
  });

  test("corporate and extra dev names come only from the config", () => {
    const none = attribute(rows, roots);
    expect(none.find((g) => g.label === "acme-agentd")?.group).toBe("system");
    const dev = attribute(rows, roots, { corporate: [], devStacks: ["acme-envd"] });
    expect(dev.find((g) => g.label === "acme-envd")?.group).toBe("dev-stacks");
  });

  test("the groups add up to every process: nothing counted twice or lost", () => {
    const sum = (xs: { kb: number; cpuS: number }[]) =>
      xs.reduce((s, x) => ({ kb: s.kb + x.kb, cpuS: s.cpuS + x.cpuS }), { kb: 0, cpuS: 0 });
    expect(sum(groups)).toEqual(sum(rows));
  });

  test("a child with no known root goes to the app launchd started it under", () => {
    const tree = [
      row(30, 1, "Brave Browser", 900),
      row(31, 30, "crashpad", 7),
      row(51, 50, "ssh", 3),
    ];
    const vm = row(50, 1, "limactl", 100);
    const g = attribute([...tree, vm], []);
    expect(g.find((x) => x.label === "Brave Browser")).toMatchObject({
      group: "browsers",
      kb: 907,
    });
    expect(g.find((x) => x.label === "limactl")).toMatchObject({ group: "dev-stacks", kb: 103 });
  });

  test("a parent loop does not hang the walk", () => {
    const loop = [row(5, 6, "a", 1), row(6, 5, "b", 1)];
    expect(attribute(loop, []).reduce((s, g) => s + g.kb, 0)).toBe(2);
  });
});

describe("cpuDelta", () => {
  test("a known pid counts its time since the last read; a new or reused one its whole time", () => {
    const now = [row(1, 0, "a", 0, 12), row(2, 0, "b", 0, 3), row(3, 0, "c", 0, 1)];
    const before = new Map([
      [1, 10],
      [3, 50],
    ]);
    expect(cpuDelta(now, before).map((r) => r.cpuS)).toEqual([2, 3, 1]);
  });
});

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            300000.
Pages inactive:                          290000.
Pages speculative:                         1000.
Pages throttled:                              0.
Pages wired down:                        100000.
Pages purgeable:                           5000.
"Translation faults":                 123456789.
Pages copy-on-write:                    1234567.
Pages zero filled:                     98765432.
Pages reactivated:                      1111111.
Pages purged:                            222222.
File-backed pages:                       200000.
Anonymous pages:                         391000.
Pages stored in compressor:              600000.
Pages occupied by compressor:            150000.
Decompressions:                         3333333.
Compressions:                           4444444.
Pageins:                                5555555.
Pageouts:                                  6666.
Swapins:                                  77777.
Swapouts:                                 88888.
`;

describe("parseVmStat", () => {
  test("reads pages as bytes and swap counters as counts", () => {
    const vm = parseVmStat(VM_STAT);
    expect(vm).toMatchObject({
      pageBytes: 16384,
      anonymous: 391000 * 16384,
      storedInCompressor: 600000 * 16384,
      free: 10000 * 16384,
      swapins: 77777,
      swapouts: 88888,
    });
  });

  test("a missing field is no reading, not a zero", () => {
    expect(parseVmStat(VM_STAT.replace(/^Swapins.*$/m, ""))).toBeNull();
    expect(parseVmStat("")).toBeNull();
  });
});

describe("parseGpuInUse", () => {
  test("sums every accelerator's in-use system memory; none is no reading", () => {
    const io = `+-o AGXAcceleratorG14X  <class AGXAcceleratorG14X>
    "PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=1416953856,"In use system memory"=648052736}`;
    expect(parseGpuInUse(io)).toBe(648052736);
    expect(parseGpuInUse("")).toBeNull();
  });
});

describe("footprintCheck", () => {
  test("compares the user footprints with anonymous + compressed pages", () => {
    const vm = parseVmStat(VM_STAT);
    if (!vm) throw new Error("vm_stat fixture");
    const systemBytes = (391000 + 600000) * 16384;
    // 96 % of the system total in footprints plus 2 % in a root process's RSS: what the groups sum.
    const rows = [
      row(1, 0, "a", (systemBytes * 0.96) / 1024),
      row(2, 0, "root", (systemBytes * 0.02) / 1024, 0, false),
    ];
    const c = footprintCheck(rows, vm);
    expect(c.system).toBe(systemBytes);
    expect(c.gap).toBeCloseTo(0.02, 5);
    // The W2 rule: groups add up to the system total within 5 %.
    expect(c.gap as number).toBeLessThan(0.05);
    // The GPU's memory sits in the footprints of whoever mapped it, so it joins the total.
    const gpu = systemBytes * 0.02;
    expect(
      footprintCheck([...rows, row(3, 0, "WindowServer", gpu / 1024)], vm, gpu).gap,
    ).toBeCloseTo(0.02 / 1.02, 5);
  });
});

describe("runtime names", () => {
  test("the script by its file name only; never an option's value, inline code or a module", () => {
    expect(scriptOf("/opt/bin/bun run --hot /Users/x/repo/sideapp/server/index.ts")).toBe(
      "index.ts",
    );
    expect(scriptOf("bun /Users/me/tool.ts")).toBe("tool.ts");
    expect(scriptOf("node /Users/me/My Drive/x.js")).toBe("x.js");
    expect(scriptOf("node --token ab/cd dist/main.js")).toBe("main.js");
    expect(scriptOf("node -r dotenv/config app.js")).toBe("app.js");
    expect(scriptOf("node -r ./register.js app.js")).toBe("app.js");
    expect(scriptOf("bun --preload ./setup.ts index.ts")).toBe("index.ts");
    expect(scriptOf("node -e require('/x/y.js')")).toBeNull();
    expect(scriptOf("python3 -m http.server")).toBeNull();
    expect(scriptOf("bun run dev")).toBeNull();
  });

  test("the cwd folder by name; none for the home folder or the root", () => {
    expect(cwdName("p12632\nfcwd\nn/Users/x/repo/sideapp\n", "/Users/x")).toBe("sideapp");
    expect(cwdName("fcwd\nn/Users/x\n", "/Users/x")).toBeNull();
    expect(cwdName("fcwd\nn/\n", "/Users/x")).toBeNull();
    expect(cwdName("", "/Users/x")).toBeNull();
  });

  test("a runtime launchd started is labelled with what it runs; others keep their name", () => {
    const row = (pid: number, name: string, detail?: string) => ({
      pid,
      ppid: 1,
      cpuS: 0,
      kb: 1024,
      footprint: true,
      name,
      detail,
    });
    const g = attribute([row(10, "bun", "sideapp"), row(11, "bun"), row(12, "Slack")], []);
    expect(g.map((x) => x.label).sort()).toEqual(["Slack", "bun", "bun sideapp"]);
    expect(RUNTIMES.test("python3.12")).toBe(true);
    expect(RUNTIMES.test("Slack")).toBe(false);
  });
});

describe("parseSwapUsage", () => {
  test("used and total in bytes, from sysctl's megabytes", () => {
    expect(
      parseSwapUsage("total = 5120.00M  used = 4425.75M  free = 694.25M  (encrypted)"),
    ).toEqual({
      totalBytes: 5120 * 1024 ** 2,
      usedBytes: Math.round(4425.75 * 1024 ** 2),
    });
    expect(parseSwapUsage("total = 0.00M  used = 0.00M  free = 0.00M")).toEqual({
      totalBytes: 0,
      usedBytes: 0,
    });
    expect(parseSwapUsage("")).toBeNull();
  });
});

describe("parseBattery", () => {
  test("the charge, whether it runs on the charger, and the estimate only when pmset has one", () => {
    expect(
      parseBattery(
        "Now drawing from 'AC Power'\n -InternalBattery-0 (id=23920739)\t100%; charged; 0:00 remaining present: true\n",
      ),
    ).toEqual({ percent: 100, onAc: true, state: "charged", remaining: null });
    expect(
      parseBattery(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t64%; discharging; 3:12 remaining present: true\n",
      ),
    ).toEqual({ percent: 64, onAc: false, state: "discharging", remaining: "3:12" });
    expect(
      parseBattery(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging; (no estimate) present: true\n",
      ),
    ).toEqual({ percent: 80, onAc: false, state: "discharging", remaining: null });
  });

  test("a Mac with no battery has none", () => {
    expect(parseBattery("Now drawing from 'AC Power'\n")).toBeNull();
  });
});
