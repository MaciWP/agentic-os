// The local model for Claude terminals: llama-server on loopback, started by the first request
// or "Turn on", stopped after idle minutes, by "Turn off", or when game mode turns on, so the GPU
// is only held while someone uses it. Only a process this server started is ever stopped: a
// leftover of ours (its pid file, our binary and port in its command line) is ended before a
// new start, never anything else on the port.
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { LOCAL_MODEL } from "../../../shared/harness-capabilities.ts";
import type { HostConfig } from "../../config-host.ts";
import { errorMessage } from "../../error-message.ts";
import { readJson as readJsonFile } from "../../json-file.ts";
import { log } from "../../log.ts";
import { DROP } from "../../machines.ts";
import { commandLine, killTree } from "../../run.ts";
import type { Timer } from "../system/keep-awake.ts";
import { type Counters, type EngineSpeed, parseMetrics, since, speedOf } from "./speed.ts";

export type EngineConfig = NonNullable<NonNullable<HostConfig["ai"]>["engine"]>;

export type AiState = {
  state: "off" | "starting" | "ready" | "failed";
  gameMode: boolean;
  // Requests answering right now; the engine serves one at a time, the rest wait their turn.
  inFlight: number;
  idleMinutes: number;
  detail: string | null;
  // The last answer's and the session's speed, from the engine's /metrics; null until measured.
  // Optional on the wire: a worker on an older version sends none.
  speed?: EngineSpeed;
};

export class AiError extends Error {
  constructor(
    readonly code: "ai_game_mode" | "ai_unavailable",
    message: string,
  ) {
    super(message);
  }
}

export type EngineProcess = {
  pid: number;
  exited: Promise<number>;
  stderr: ReadableStream<Uint8Array>;
  kill(): void;
};
export type EngineSpawn = (argv: string[]) => EngineProcess;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type EngineDeps = {
  dataDir: string;
  spawn?: EngineSpawn;
  fetch?: Fetch;
  timer?: Timer;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  commandLine?: (pid: number) => Promise<string>;
  killTree?: (pid: number) => void;
  alive?: (pid: number) => boolean;
  // A 27B model with its drafter loads in about 9 s from an NVMe disk.
  startMs?: number;
};

export const aiPaths = (dataDir: string) => ({
  pid: join(dataDir, "ai-engine.json"),
  log: join(dataDir, "ai-engine.log"),
  mode: join(dataDir, "ai-mode.json"),
});

const PidFile = z.object({ pid: z.number().int().positive() });
const ModeFile = z.object({ gameMode: z.boolean() });
const START_MS = 180_000;
const POLL_MS = 500;
const HEALTH_MS = 2_000;
const MEASURE_DELAY_MS = 250;

// The flags measured in the 2026-10-11 trial. One slot: the MTP
// drafter only loads with one, and requests queue for it. No prompt logging flag.
// Qwen4 (2026-12-13): its MTP layer is built in, and its embedding table stays in RAM.
// Measured 2026-12-14 on the RTX 5090: loading without a memory map holds 1.5 GB of RAM instead
// of 23.5 GB (the mapped copy of weights already in VRAM) and starts in 4 s instead of 8; a
// physical batch of 2048 reads prompts at 12,400 tok/s instead of 8,000 for 1 GB more VRAM.
export function engineArgv(cfg: EngineConfig): string[] {
  return [
    cfg.bin,
    "-m",
    cfg.model,
    ...(cfg.draft ? ["-md", cfg.draft, "-ngld", "99", "--spec-draft-n-max", "8"] : []),
    ...(cfg.mtp ? ["--spec-type", "draft-mtp", "--spec-draft-n-max", "2"] : []),
    ...(cfg.cpuTensor ? ["-ot", `${cfg.cpuTensor}=CPU`] : []),
    ...["-ngl", "99", "-c", String(cfg.contextTokens), "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0"],
    ...["-ub", "2048", "-lm", "none"],
    ...["-np", "1", "--host", "127.0.0.1", "--port", String(cfg.port), "--alias", LOCAL_MODEL],
    ...["--temp", "0.6", "--top-p", "0.95", "--top-k", "20", "--jinja", "--metrics"],
    ...(cfg.template ? ["--chat-template-file", cfg.template] : []),
    ...(cfg.reasoningBudget >= 0 ? ["--reasoning-budget", String(cfg.reasoningBudget)] : []),
  ];
}

const bunSpawn: EngineSpawn = (argv) =>
  Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
const unrefTimer: Timer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A missing or broken file reads as none.
function readJson<T>(path: string, schema: z.ZodType<T>): T | null {
  try {
    return readJsonFile(path, schema);
  } catch {
    return null;
  }
}

export class AiEngine {
  private proc: EngineProcess | null = null;
  private starting: Promise<void> | null = null;
  private status: Pick<AiState, "state" | "detail"> = { state: "off", detail: null };
  private inFlight = 0;
  private cancelIdle: (() => void) | null = null;
  private gameMode: boolean;
  private counters: Counters | null = null;
  private speed: EngineSpeed = { last: null, session: null };
  private readonly paths: ReturnType<typeof aiPaths>;
  private readonly fetch: Fetch;

  constructor(
    private readonly cfg: EngineConfig,
    private readonly deps: EngineDeps,
  ) {
    this.paths = aiPaths(deps.dataDir);
    this.gameMode = readJson(this.paths.mode, ModeFile)?.gameMode ?? false;
    this.fetch = deps.fetch ?? ((url, init) => fetch(url, init));
  }

  state(): AiState {
    return {
      ...this.status,
      gameMode: this.gameMode,
      inFlight: this.inFlight,
      idleMinutes: this.cfg.idleMinutes,
      speed: this.speed,
    };
  }

  // Starts the engine unless it runs; concurrent callers share one start.
  async ensure(): Promise<void> {
    if (this.gameMode)
      throw new AiError(
        "ai_game_mode",
        "Game mode is on at the PC: local AI will not start until you turn it off.",
      );
    if (this.proc && this.status.state === "ready") return;
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  // One request to the engine, path and query included (`/v1/messages?beta=true`). The engine
  // counts as busy until the answer's body ends or the caller leaves.
  async forward(path: string, init: RequestInit): Promise<Response> {
    await this.ensure();
    this.inFlight++;
    this.cancelIdle?.();
    this.cancelIdle = null;
    let open = true;
    const finish = () => {
      if (!open) return;
      open = false;
      this.inFlight--;
      this.armIdle();
      void this.measure();
    };
    let res: Response;
    try {
      res = await this.fetch(`http://127.0.0.1:${this.cfg.port}${path}`, init);
    } catch (err) {
      finish();
      throw new AiError("ai_unavailable", `the engine is not responding: ${errorMessage(err)}`);
    }
    const headers = new Headers();
    res.headers.forEach((value, name) => {
      if (!DROP.has(name)) headers.set(name, value);
    });
    if (!res.body) {
      finish();
      return new Response(null, { status: res.status, headers });
    }
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(ctl) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            finish();
            ctl.close();
          } else ctl.enqueue(chunk.value);
        } catch (err) {
          finish();
          ctl.error(err);
        }
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, headers });
  }

  stop(why = "stopped"): void {
    this.cancelIdle?.();
    this.cancelIdle = null;
    const proc = this.proc;
    this.proc = null;
    this.status = { state: "off", detail: null };
    this.counters = null;
    this.speed = { last: null, session: null };
    if (!proc) return;
    rmSync(this.paths.pid, { force: true });
    proc.kill();
    log("ai").info(`engine ${proc.pid} ${why}`);
  }

  setGameMode(on: boolean): void {
    this.gameMode = on;
    writeFileSync(this.paths.mode, JSON.stringify({ gameMode: on }));
    if (on) this.stop("stopped for game mode");
  }

  // Ends an engine a previous server of ours left running (a crash, or a restart on Windows,
  // where the parent's end does not end its children), so it does not hold the GPU unseen.
  async reapLeftover(): Promise<void> {
    const file = readJson(this.paths.pid, PidFile);
    if (!file || file.pid === this.proc?.pid) return;
    const alive = this.deps.alive ?? isAlive;
    if (alive(file.pid)) {
      const cmd = (await (this.deps.commandLine ?? commandLine)(file.pid)).toLowerCase();
      const bin = this.cfg.bin.replaceAll("\\", "/").split("/").pop()?.toLowerCase() ?? "";
      if (cmd.includes(bin) && cmd.includes(`--port ${this.cfg.port}`)) {
        (this.deps.killTree ?? killTree)(file.pid);
        for (let i = 0; i < 20 && alive(file.pid); i++) await this.sleep(POLL_MS);
        log("ai").info(`ended leftover engine ${file.pid}`);
      }
    }
    rmSync(this.paths.pid, { force: true });
  }

  private sleep(ms: number): Promise<void> {
    return (this.deps.sleep ?? Bun.sleep)(ms);
  }

  // After an answer: its speed and the session's. The engine adds an answer to its counters as
  // it ends, so the reading waits a moment; one with nothing new keeps the last figures.
  private async measure(): Promise<void> {
    const proc = this.proc;
    await this.sleep(MEASURE_DELAY_MS);
    try {
      const res = await this.fetch(`http://127.0.0.1:${this.cfg.port}/metrics`, {
        signal: AbortSignal.timeout(HEALTH_MS),
      });
      const now = res.ok ? parseMetrics(await res.text()) : null;
      // Stopped meanwhile: the figures belong to an engine that is gone.
      if (!now || !proc || this.proc !== proc) return;
      const added = since(now, this.counters);
      this.counters = now;
      if (added.genTokens === 0 && added.promptTokens === 0) return;
      this.speed = { last: speedOf(added), session: speedOf(now) };
    } catch (err) {
      log("ai").warn(`engine speed not read: ${errorMessage(err)}`);
    }
  }

  private async healthy(): Promise<boolean> {
    try {
      const res = await this.fetch(`http://127.0.0.1:${this.cfg.port}/health`, {
        signal: AbortSignal.timeout(HEALTH_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async start(): Promise<void> {
    this.status = { state: "starting", detail: null };
    try {
      await this.reapLeftover();
      if (await this.healthy())
        throw new AiError(
          "ai_unavailable",
          `port ${this.cfg.port} already answers and is not an engine started by Agentic OS`,
        );
      const proc = (this.deps.spawn ?? bunSpawn)(engineArgv(this.cfg));
      this.proc = proc;
      writeFileSync(this.paths.pid, JSON.stringify({ pid: proc.pid }));
      log("ai").info(`engine ${proc.pid} starting`);
      void this.keepLog(proc.stderr);
      void proc.exited.then((code) => {
        if (this.proc !== proc) return;
        this.proc = null;
        this.cancelIdle?.();
        this.cancelIdle = null;
        rmSync(this.paths.pid, { force: true });
        this.status = { state: "failed", detail: `the engine exited with code ${code}` };
        log("ai").error(`engine ${proc.pid} exited ${code}`);
      });
      const now = this.deps.now ?? Date.now;
      const deadline = now() + (this.deps.startMs ?? START_MS);
      while (!(await this.healthy())) {
        if (this.proc !== proc)
          throw new AiError(
            "ai_unavailable",
            this.status.detail ?? "the engine stopped while starting",
          );
        if (now() > deadline) {
          this.stop("did not become healthy");
          throw new AiError("ai_unavailable", "the engine did not start in time");
        }
        await this.sleep(POLL_MS);
      }
      if (this.proc !== proc)
        throw new AiError("ai_unavailable", "the engine stopped while starting");
      this.status = { state: "ready", detail: null };
      log("ai").info(`engine ${proc.pid} ready`);
      this.armIdle();
    } catch (err) {
      const error = err instanceof AiError ? err : new AiError("ai_unavailable", errorMessage(err));
      if (this.status.state === "starting")
        this.status = { state: "failed", detail: error.message };
      throw error;
    }
  }

  private armIdle(): void {
    if (this.inFlight > 0 || !this.proc) return;
    this.cancelIdle?.();
    this.cancelIdle = (this.deps.timer ?? unrefTimer)(() => {
      this.cancelIdle = null;
      if (this.inFlight === 0) this.stop(`stopped after ${this.cfg.idleMinutes} idle minutes`);
    }, this.cfg.idleMinutes * 60_000);
  }

  // The engine's own lines (load, slots, timings; no prompts) go to ai-engine.log, which the
  // system logs show.
  private async keepLog(stderr: ReadableStream<Uint8Array>): Promise<void> {
    try {
      for await (const chunk of stderr) appendFileSync(this.paths.log, chunk);
    } catch (err) {
      log("ai").warn(`engine log stopped: ${errorMessage(err)}`);
    }
  }
}
