import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineTick } from "../server/features/machine/sampler.ts";
import { emptyHisto, record } from "../server/telemetry/histogram.ts";
import { openTelemetry, writeBatch } from "../server/telemetry/store.ts";
import { historyLine, parseTerminals, render, runResources } from "./aos-resources.ts";

const tick: MachineTick = {
  at: Date.parse("2026-12-06T11:00:00Z"),
  pressure: 2,
  swapins: 0,
  busyCores: 3.5,
  cores: 8,
  groups: [
    { group: "agents", label: "claude repo:demo aaaaaaaa", kb: 4 * 1024 * 1024, cpuS: 2 },
    { group: "agents", label: "claude repo:demo bbbbbbbb", kb: 2 * 1024 * 1024, cpuS: 0 },
    { group: "agents", label: "codex repo:demo cccccccc", kb: 1024 * 1024, cpuS: 1 },
    { group: "browsers", label: "Brave Browser", kb: 1024 * 1024, cpuS: 4 },
  ],
  freeDiskBytes: 60e9,
  intervalS: 30,
  gap: 0.034,
  outside: {
    kernelKb: 2 * 1024 * 1024,
    gpuKb: 512 * 1024,
    compressorKb: 1024 * 1024,
    cacheKb: 3 * 1024 * 1024,
  },
  costMs: 30,
};

describe("aos resources render", () => {
  test("pressure, groups, agents by harness, busiest and the episodes since the cut", () => {
    const ep = {
      start: "2026-12-06T10:00:00.000Z",
      end: "2026-12-06T10:03:00.000Z",
      reasons: ["pressure" as const],
      peakAt: "2026-12-06T10:01:00.000Z",
      atStart: [],
      atPeak: [{ group: "agents", label: "claude repo:demo aaaaaaaa", mb: 4096 }],
      grewBefore: { group: "agents", label: "claude repo:demo aaaaaaaa", mb: 1500 },
    };
    const text = render(tick, 2, [ep], Date.parse("2026-12-06T00:00:00Z"), null);
    expect(text).toContain("memory pressure warning");
    expect(text).toContain("within 3.4 %");
    expect(text).toContain(
      "Outside the groups: kernel (wired) 2.0 GiB · compressor 1.0 GiB · file cache 3.0 GiB · GPU 0.5 GiB",
    );
    expect(text).toContain("Agents by harness: claude 6.0 GiB (2) · codex 1.0 GiB (1)");
    expect(text).toContain("Busiest over 2 s: Brave Browser 2.00 cores");
    expect(text).toContain("Episodes since 2026-12-06T00:00:00.000Z: 1");
    expect(text).toContain("grew before: claude repo:demo aaaaaaaa +1500 MB");
  });

  test("server down: a real read still answers, and says agents are not told apart", async () => {
    const lines: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "resources-"));
    const code = await runResources(
      {},
      (s) => lines.push(s),
      async () => {
        throw new Error("cannot reach http://localhost:4317: refused");
      },
      dir,
    );
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("Agents by harness: server down");
  }, 15_000);

  test("any other list failure keeps its message instead of claiming the server is down", () => {
    const text = render(tick, 2, [], 0, "terminal list unavailable (HTTP 500)");
    expect(text).toContain("terminal list unavailable (HTTP 500)");
    expect(text).not.toContain("server down");
  });

  test("stored history: average and peak per group, cores, pressure minutes since the cut", () => {
    const db = openTelemetry(":memory:");
    const at = Date.parse("2026-12-06T10:00:00Z");
    const minute = at / 60_000;
    const row = (m: number, key: string, values: number[]) => {
      const h = emptyHisto();
      for (const v of values) record(h, v, false);
      return { minute: m, metric: "process", key, h };
    };
    writeBatch(
      db,
      [],
      [],
      [
        row(minute, "machine agents MB", [1024, 3072]),
        row(minute + 1, "machine agents MB", [2048, 2048]),
        row(minute, "machine agents cores", [0.5, 1.5]),
        row(minute, "machine browsers MB", [512, 512]),
        row(minute, "machine pressure", [1, 2]),
        row(minute + 1, "machine pressure", [4, 4]),
        row(minute - 600, "machine pressure", [4, 4]),
        row(minute, "event loop max", [900]),
      ],
    );
    const text = historyLine(db, at);
    expect(text).toContain("Stored history since 2026-12-06T10:00:00.000Z");
    expect(text).toContain(
      "agents 2.0 GiB avg, 3.0 GiB peak, 1.00 cores · browsers 0.5 GiB avg, 0.5 GiB peak",
    );
    expect(text).toContain("warning or worse 2, critical 1");
    expect(historyLine(db, at + 3_600_000)).toContain("no sampler minutes since");
  });

  test("the terminal list is checked at the boundary", () => {
    expect(() => parseTerminals([{ id: "x" }])).toThrow();
  });
});
