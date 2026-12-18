import type { Database } from "bun:sqlite";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { AlwaysOnSampler, TracerProvider } from "@opentelemetry/sdk-trace";
import { footprintKb } from "../footprint.ts";
import { log } from "../log.ts";
import { TailProcessor } from "./processor.ts";
import {
  BUDGET_BYTES,
  openTelemetry,
  prune,
  routeHistos,
  telemetryPath,
  writeBatch,
} from "./store.ts";

// Starts tracing for this process: spans stay in this machine, in `<data>/telemetry.db`, read
// by `aos trace`. Configured here in full: no exporter, and no OTEL_* variable changes anything,
// so nothing can go to localhost:4317/4318, which are this app and its e2e server. TELEMETRY=off
// turns it all off; TELEMETRY=full keeps every request whole.

const HOUR = 3_600_000;

// The process's memory, once a minute beside the loop's lateness, so a leak shows as a slope
// over hours: the physical footprint (what Activity Monitor shows, server/footprint.ts) and the
// JavaScript heap in use (a footprint that grows while the heap stays flat is native memory).
// Stored as process gauges in MB; readers that print milliseconds leave out the keys ending
// in " MB".
export const MEMORY_GAUGES = { footprint: "footprint MB", heap: "heap MB" } as const;
const MB = 1024 * 1024;

export function sampleMemory(processor: Pick<TailProcessor, "gauge">, pid = process.pid) {
  const kb = footprintKb(pid);
  if (kb !== null) processor.gauge(MEMORY_GAUGES.footprint, kb / 1024);
  processor.gauge(MEMORY_GAUGES.heap, process.memoryUsage().heapUsed / MB);
}

// The PTY host's footprint, read from the server by pid: the host runs no telemetry, so these
// files stay out of its build (server/host/launch.ts) and an edit here never stales it. No heap:
// only the host itself can read that. A host that restarts while the server runs marks
// `host start`; one that restarts with the server falls on the server's own `start`.
export const HOST_GAUGES = { footprint: "host footprint MB", start: "host start" } as const;

// Where the host is: the pid of its file, and whether that pid is still a host. The file
// outlives a crashed host, and its pid can belong to another process by then.
export type HostProbe = { pid: () => number | null; isHost: (pid: number) => Promise<boolean> };

export function hostSampler(processor: Pick<TailProcessor, "gauge">, host: HostProbe) {
  let last: number | null = null;
  // One check per pid, answered by a later sample: until then that pid is not sampled.
  let seen: { pid: number; host: boolean | null } | null = null;
  return () => {
    const now = host.pid();
    if (now === null) return;
    if (seen?.pid !== now) {
      const check = { pid: now, host: null as boolean | null };
      seen = check;
      host.isHost(now).then(
        (yes) => {
          check.host = yes;
        },
        () => {
          check.host = false;
        },
      );
      return;
    }
    const kb = seen.host ? footprintKb(now) : null;
    if (kb === null) return;
    if (last !== null && now !== last) processor.gauge(HOST_GAUGES.start, 0);
    last = now;
    processor.gauge(HOST_GAUGES.footprint, kb / 1024);
  };
}

export type Telemetry = {
  path: string;
  db: Database;
  processor: TailProcessor;
  // Synchronous: writes what is held, for the last moments before an exit.
  flush: () => void;
  close: () => void;
};

// The running process's telemetry, for its API routes; null when off or not started.
let active: Telemetry | null = null;
export const activeTelemetry = () => active;

// `host`: the server passes the PTY host's, sampled beside its own memory.
export function startTelemetry(dataDir: string, proc: string, host?: HostProbe): Telemetry | null {
  if (process.env.TELEMETRY === "off") return null;
  const path = telemetryPath(dataDir, proc);
  let db: Database;
  try {
    db = openTelemetry(path);
  } catch (err) {
    // Tracing is never a reason for the app not to start.
    log("telemetry").warn("off: the trace file did not open", { path, err });
    return null;
  }
  const processor = new TailProcessor({ proc, write: (s, r, h) => writeBatch(db, s, r, h) });
  // TELEMETRY=full (the e2e server) stores every request whole for the life of the process.
  if (process.env.TELEMETRY === "full") processor.fullUntil = Number.POSITIVE_INFINITY;
  // A start marks its minute: the first minutes after it run cold and `health` leaves them out.
  processor.gauge("start", 0);
  const provider = new TracerProvider({
    sampler: new AlwaysOnSampler(),
    spanLimits: { attributeCountLimit: 64, attributeValueLengthLimit: 1024, eventCountLimit: 32 },
    spanProcessors: [processor],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
  const usual = () => {
    try {
      // Background runs (an ingest, a watcher's gh call) are slow against their own p95 too.
      const from = Date.now() - HOUR;
      processor.usual(new Map([...routeHistos(db, from, "op"), ...routeHistos(db, from)]));
    } catch (err) {
      processor.stats.lastError = String(err);
    }
  };
  const tidy = () => {
    try {
      prune(db, Date.now(), BUDGET_BYTES);
    } catch (err) {
      processor.stats.lastError = String(err);
    }
  };
  const sampleHost = host && hostSampler(processor, host);
  // A synchronous stretch (a large JSON, a heavy query) delays every request at once; each
  // request only shows it as its own time. The loop's lateness, per minute, names it.
  const loop = monitorEventLoopDelay({ resolution: 50 });
  loop.enable();
  const lateness = () => {
    if (loop.count) {
      processor.gauge("event loop p99", loop.percentile(99) / 1e6);
      processor.gauge("event loop max", loop.max / 1e6);
    }
    loop.reset();
    sampleMemory(processor);
    sampleHost?.();
  };
  const timers = [
    setInterval(usual, 60_000),
    setInterval(lateness, 60_000),
    setInterval(tidy, HOUR),
    setTimeout(tidy, 30_000),
  ];
  for (const t of timers) t.unref?.();
  usual();
  let closed = false;
  const flush = () => {
    if (!closed) processor.write(true);
  };
  // `process.exit` runs only synchronous handlers: the spans of a crash get written here.
  process.on("exit", flush);
  active = {
    path,
    db,
    processor,
    flush,
    close: () => {
      flush();
      closed = true;
      active = null;
      for (const t of timers) clearInterval(t);
      loop.disable();
      void provider.shutdown();
      db.close();
    },
  };
  return active;
}
