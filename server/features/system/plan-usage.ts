import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { agentDefault } from "../../config-host.ts";
import { killTree, run } from "../../run.ts";
import { traced } from "../../telemetry/span.ts";

// How fast a window fills, from the readings of the last hour or so (pace.ts): percent per hour,
// and when it reaches 100 % at that rate; null when it renews first or does not grow.
export type Pace = { perHour: number; fullAt: string | null };

// A subscription's limit windows (Claude: 5 h and the week; Codex: what its plan has), each in
// percent with when it renews, and when the harness last wrote them. `off`: the harness says the
// window does not apply now (agy's 5 h while its week is spent), so it has no percent.
export type LimitWindow = {
  minutes: number;
  percent: number | null;
  resetAt: string | null;
  off?: boolean;
  // The group of models the window belongs to, as the harness names it (agy's two groups).
  group?: string;
  pace?: Pace;
};
export type PlanUsage =
  // plan: the tier as the harness names it (Codex "team", Grok "SuperGrok"), when it says.
  | { windows: LimitWindow[]; updatedAt: string; plan?: string }
  // failed: the harness was asked and did not answer (agy's quota call timed out or exited).
  // reading: the first answer since the server started has not come yet (backgroundReader).
  | { error: "no_source" | "bad_data" | "failed" | "reading" };

export const failedRead = (r: PlanUsage) => "error" in r && r.error === "failed";

// What a plan poll gets while a CLI's first answer is still coming.
const FIRST_READ = { waitMs: 300, meanwhile: { error: "reading" } as PlanUsage };

// One reading shared by every poll. A stale one is refreshed in the background and served
// meanwhile, so a poll never waits on a CLI. The first one waits `first.waitMs` at most, then
// gets `first.meanwhile` while the answer is still coming (agy takes ~3 s, the Codex app-server
// ~1 s: a fresh server's /api/system waited on both). A `read` that rejects is retried on the
// next poll, never left pending.
export function backgroundReader<T>(
  read: () => Promise<T>,
  everyMs: number,
  retryMs: number,
  failed: (value: T) => boolean,
  first?: { waitMs: number; meanwhile: T },
) {
  let last: { value: T; at: number } | null = null;
  let pending: Promise<T> | null = null;
  const refresh = () => {
    pending ??= read().then(
      (value) => {
        last = { value, at: Date.now() };
        pending = null;
        return value;
      },
      (err: unknown) => {
        pending = null;
        throw err;
      },
    );
    return pending;
  };
  return (now = Date.now()): Promise<T> => {
    if (last === null) {
      if (!first) return refresh();
      const answer = refresh();
      answer.catch(() => {});
      let timer: Timer | undefined;
      const meanwhile = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(first.meanwhile), first.waitMs);
      });
      return Promise.race([answer, meanwhile]).finally(() => clearTimeout(timer));
    }
    if (now - last.at >= (failed(last.value) ? retryMs : everyMs)) void refresh().catch(() => {});
    return Promise.resolve(last.value);
  };
}

// Asks a CLI's JSON-RPC server on stdio: each call waits for its answer before the next, and the
// last call's result is returned. An error answer, an early exit or the deadline throws. The CLI
// runs in its own process group, killed whole at the end, so nothing it started outlives it.
export async function rpcOnce(
  argv: string[],
  calls: { method: string; params: unknown }[],
  timeoutMs: number,
): Promise<unknown> {
  const proc = Bun.spawn(argv, {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    detached: process.platform !== "win32",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(proc.pid);
  }, timeoutMs);
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const answer = async (id: number): Promise<unknown> => {
    for (;;) {
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        let msg: { id?: unknown; result?: unknown; error?: { message?: unknown } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== id) continue;
        if (msg.error) throw new Error(`rpc error: ${String(msg.error.message ?? "unknown")}`);
        return msg.result;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error(timedOut ? `rpc: no answer in ${timeoutMs} ms` : "rpc: exited");
      buffered += decoder.decode(value, { stream: true });
    }
  };
  try {
    let result: unknown = null;
    for (const [i, call] of calls.entries()) {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...call })}\n`);
      await proc.stdin.flush();
      result = await answer(i + 1);
    }
    return result;
  } finally {
    clearTimeout(timer);
    // Closing stdin lets it exit on its own; the group is killed after a grace either way.
    await Promise.resolve(proc.stdin.end()).catch(() => {});
    await Promise.race([proc.exited, Bun.sleep(RPC_GRACE_MS)]);
    killTree(proc.pid);
    void reader.cancel().catch(() => {});
  }
}
const RPC_GRACE_MS = 1_000;

// Claude: the current 5-hour session and the week. Poneglyph's hud mod writes them from the
// rate limits each response reports; ccstatusline caches them after asking Anthropic's usage
// API. Both use one shape and need no credentials; the file written last wins.
export const PLAN_USAGE_FILES = [
  join(homedir(), ".cache", "poneglyph", "usage.json"),
  join(homedir(), ".cache", "ccstatusline", "usage.json"),
];

const Cached = z.object({
  sessionUsage: z.number().nullable().optional(),
  sessionResetAt: z.string().nullable().optional(),
  weeklyUsage: z.number().nullable().optional(),
  weeklyResetAt: z.string().nullable().optional(),
});

export async function readPlanUsage(files = PLAN_USAGE_FILES): Promise<PlanUsage> {
  const read = await Promise.all(files.map(readUsageFile));
  const fresh = read
    .filter((r) => "windows" in r)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return (
    fresh ?? read.find((r) => "error" in r && r.error === "bad_data") ?? { error: "no_source" }
  );
}

async function readUsageFile(file: string): Promise<PlanUsage> {
  let text: string;
  let mtime: Date;
  try {
    [text, mtime] = await Promise.all([readFile(file, "utf8"), stat(file).then((s) => s.mtime)]);
  } catch {
    return { error: "no_source" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: "bad_data" };
  }
  const parsed = Cached.safeParse(json);
  if (!parsed.success) return { error: "bad_data" };
  const d = parsed.data;
  if (d.sessionUsage == null && d.weeklyUsage == null) return { error: "bad_data" };
  return {
    windows: [
      { minutes: 300, percent: d.sessionUsage ?? null, resetAt: d.sessionResetAt ?? null },
      { minutes: 10_080, percent: d.weeklyUsage ?? null, resetAt: d.weeklyResetAt ?? null },
    ],
    updatedAt: mtime.toISOString(),
  };
}

// Codex: each rollout's token_count events carry the plan's rate limits, as Codex got them
// from its API. The newest reading is in the rollout written last. A session writes into the
// directory of the day it started, so a few days back are searched.
export const CODEX_SESSIONS = join(homedir(), ".codex", "sessions");
const CODEX_DAYS = 3;
const CODEX_FILES = 5;
// The poll runs every few seconds and a rollout grows to megabytes: only its end is read.
const TAIL_BYTES = 256 * 1024;

const CodexWindow = z.object({
  used_percent: z.number(),
  window_minutes: z.number().int().positive(),
  resets_at: z.number(),
});
const CodexLine = z.looseObject({
  timestamp: z.iso.datetime(),
  payload: z.looseObject({
    type: z.literal("token_count"),
    rate_limits: z.looseObject({
      primary: CodexWindow.nullish(),
      secondary: CodexWindow.nullish(),
    }),
  }),
});

const listDesc = async (dir: string) => {
  try {
    return (await readdir(dir)).sort().reverse();
  } catch {
    return [];
  }
};

// The newest rollouts by modification time, from the last few day directories.
async function recentRollouts(root: string): Promise<string[]> {
  const days: string[] = [];
  for (const y of await listDesc(root))
    for (const m of await listDesc(join(root, y)))
      for (const d of await listDesc(join(root, y, m))) {
        if (days.length === CODEX_DAYS) break;
        days.push(join(root, y, m, d));
      }
  const files: { path: string; mtime: number }[] = [];
  for (const day of days)
    for (const name of await listDesc(day)) {
      if (!/^rollout-.*\.jsonl$/.test(name)) continue;
      const path = join(day, name);
      const s = await stat(path).catch(() => undefined);
      if (s) files.push({ path, mtime: s.mtimeMs });
    }
  return files
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, CODEX_FILES)
    .map((f) => f.path);
}

async function tail(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(length);
    await file.read(buf, 0, length, size - length);
    return buf.toString("utf8");
  } finally {
    await file.close();
  }
}

// The last rate-limit reading in a rollout's end, or undefined when it has none.
function lastLimits(text: string): PlanUsage | undefined {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string;
    if (!line.includes('"rate_limits":{')) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = CodexLine.safeParse(json);
    if (!parsed.success) return { error: "bad_data" };
    const { primary, secondary } = parsed.data.payload.rate_limits;
    const windows = [primary, secondary].flatMap((w) =>
      w
        ? [
            {
              minutes: w.window_minutes,
              percent: w.used_percent,
              resetAt: new Date(w.resets_at * 1000).toISOString(),
            },
          ]
        : [],
    );
    if (windows.length === 0) return { error: "bad_data" };
    // Shortest window first, as Claude's 5 h comes before its week.
    windows.sort((a, b) => a.minutes - b.minutes);
    return { windows, updatedAt: new Date(parsed.data.timestamp).toISOString() };
  }
  return undefined;
}

export async function readCodexRollouts(root = CODEX_SESSIONS): Promise<PlanUsage> {
  for (const path of await recentRollouts(root)) {
    const found = lastLimits(await tail(path).catch(() => ""));
    if (found) return found;
  }
  return { error: "no_source" };
}

// Codex's own client asked through its app-server (`account/rateLimits/read`), as current as
// Codex's API, with no session running. A rollout is only as fresh as the last Codex turn: on
// 2026-12-14 it said 18 % for the 5 h while the app-server said 55 %.
const CodexRpcWindow = z.object({
  usedPercent: z.number(),
  windowDurationMins: z.number().int().positive(),
  resetsAt: z.number(),
});
const CodexRpcLimits = z.looseObject({
  rateLimits: z.looseObject({
    primary: CodexRpcWindow.nullish(),
    secondary: CodexRpcWindow.nullish(),
    planType: z.string().nullish(),
  }),
});

export function codexRpcUsage(result: unknown, at: Date): PlanUsage {
  const parsed = CodexRpcLimits.safeParse(result);
  if (!parsed.success) return { error: "bad_data" };
  const { primary, secondary, planType } = parsed.data.rateLimits;
  const windows = [primary, secondary]
    .flatMap((w) =>
      w
        ? [
            {
              minutes: w.windowDurationMins,
              percent: w.usedPercent,
              resetAt: new Date(w.resetsAt * 1000).toISOString(),
            },
          ]
        : [],
    )
    .sort((a, b) => a.minutes - b.minutes);
  if (windows.length === 0) return { error: "bad_data" };
  return { windows, updatedAt: at.toISOString(), ...(planType ? { plan: planType } : {}) };
}

// The app-server takes about 2 s to answer: asked only while the newest rollout is older than
// 10 minutes (no Codex turn since), at most every 5 minutes, again after one when it failed.
// ponytail: one Codex process every 5 min while Codex is idle; raise CODEX_EVERY_MS if
// `aos trace slow` shows it weighing on the Mac.
const CODEX_FRESH_MS = 10 * 60_000;
const CODEX_EVERY_MS = 5 * 60_000;
const CODEX_RETRY_MS = 60_000;
const CODEX_TIMEOUT_MS = 15_000;

export type CodexAsk = (bin: string) => Promise<unknown>;
const askCodex: CodexAsk = (bin) =>
  traced("codex rateLimits", "cmd", {}, () =>
    rpcOnce(
      [bin, "app-server"],
      [
        { method: "initialize", params: { clientInfo: { name: "agentic-os", version: "1" } } },
        { method: "account/rateLimits/read", params: {} },
      ],
      CODEX_TIMEOUT_MS,
    ),
  );

const newer = (a: PlanUsage, b: PlanUsage): PlanUsage => {
  if (!("windows" in a)) return "windows" in b ? b : a;
  if (!("windows" in b)) return a;
  return b.updatedAt > a.updatedAt ? b : a;
};

// The newest rollout's reading, read on every poll as before; while it is stale, the
// app-server's too, and whichever was taken later wins. With no rollout and no app-server
// answer, the app-server's error says why (failed, or no Codex installed).
export function codexUsageReader(
  ask: CodexAsk = askCodex,
  rollouts: () => Promise<PlanUsage> = () => readCodexRollouts(),
) {
  let fromRpc: ((now?: number) => Promise<PlanUsage>) | null = null;
  return async (bin = agentDefault("codex"), now = Date.now()): Promise<PlanUsage> => {
    const files = await rollouts();
    if ("windows" in files && now - Date.parse(files.updatedAt) < CODEX_FRESH_MS) return files;
    fromRpc ??= backgroundReader(
      async (): Promise<PlanUsage> => {
        if (!(await Bun.file(bin).exists())) return { error: "no_source" };
        return ask(bin).then(
          (result) => codexRpcUsage(result, new Date()),
          (): PlanUsage => ({ error: "failed" }),
        );
      },
      CODEX_EVERY_MS,
      CODEX_RETRY_MS,
      failedRead,
      FIRST_READ,
    );
    return newer(await fromRpc(now), files);
  };
}

export const readCodexUsage = codexUsageReader();

// agy: `agy usage --json` asks Google for the account's quota. Each group of models (Gemini,
// "Claude and GPT models") shares a 5-hour and a weekly window; every group is shown, named as
// agy names it. A window not yet started has no reset time (absent, or the epoch); one agy marks
// disabled does not apply now (its 5 h while the week is spent).
const AgyUsage = z.looseObject({
  status: z.literal("SUCCESS"),
  command: z.looseObject({
    data: z.looseObject({
      groups: z
        .array(
          z.looseObject({
            name: z.string(),
            buckets: z.array(
              z.looseObject({
                window: z.string(),
                remaining_fraction: z.number().min(0).max(1),
                reset_time: z.iso.datetime({ offset: true }).optional(),
                disabled: z.boolean().optional(),
              }),
            ),
          }),
        )
        .min(1),
    }),
  }),
});
const AGY_WINDOWS: Record<string, number> = { "5h": 300, weekly: 10_080 };
// `agy usage` takes about 2.4 s and writes a new log each call: it runs at most every 10
// minutes, a failed call again after one.
// ponytail: up to 144 logs a day (about 18 KB each) if agy never prunes its log folder; read
// only while an agy terminal runs if that folder passes 50 MB.
const AGY_EVERY_MS = 10 * 60_000;
const AGY_RETRY_MS = 60_000;
const AGY_TIMEOUT_MS = 15_000;

export function agyPlanUsage(stdout: string, at: Date): PlanUsage {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { error: "bad_data" };
  }
  const parsed = AgyUsage.safeParse(json);
  if (!parsed.success) return { error: "bad_data" };
  // Gemini first, as agy starts on a Gemini model; each group's 5 h before its week.
  const groups = [...parsed.data.command.data.groups].sort(
    (a, b) => Number(!a.name.startsWith("Gemini")) - Number(!b.name.startsWith("Gemini")),
  );
  const windows = groups.flatMap((g) =>
    g.buckets
      .flatMap((b): LimitWindow[] => {
        const minutes = AGY_WINDOWS[b.window];
        if (minutes === undefined) return [];
        if (b.disabled)
          return [{ minutes, percent: null, resetAt: null, off: true, group: g.name }];
        const reset = b.reset_time === undefined ? 0 : Date.parse(b.reset_time);
        const resetAt = reset > 0 ? new Date(reset).toISOString() : null;
        return [{ minutes, percent: (1 - b.remaining_fraction) * 100, resetAt, group: g.name }];
      })
      .sort((a, b) => a.minutes - b.minutes),
  );
  return windows.length > 0 ? { windows, updatedAt: at.toISOString() } : { error: "bad_data" };
}

type AgyCall = (bin: string) => Promise<{ code: number | null; stdout: string } | null>;
const callAgy: AgyCall = (bin) =>
  run([bin, "usage", "--json"], { timeoutMs: AGY_TIMEOUT_MS }).catch(() => null);

// One reader per server, shared by every poll (backgroundReader): a poll never waits on Google.
export function agyUsageReader(call: AgyCall = callAgy) {
  const readers = new Map<string, (now?: number) => Promise<PlanUsage>>();
  return (bin: string, now = Date.now()): Promise<PlanUsage> => {
    let read = readers.get(bin);
    if (!read) {
      read = backgroundReader(
        async (): Promise<PlanUsage> => {
          if (!(await Bun.file(bin).exists())) return { error: "no_source" };
          const r = await call(bin);
          if (r === null || r.code !== 0) return { error: "failed" };
          return agyPlanUsage(r.stdout, new Date());
        },
        AGY_EVERY_MS,
        AGY_RETRY_MS,
        failedRead,
        FIRST_READ,
      );
      readers.set(bin, read);
    }
    return read(now);
  };
}

export const readAgyUsage = agyUsageReader();
