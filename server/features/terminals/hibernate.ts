// Hibernation: an agent that only waits for the user keeps a process of about 300 MiB alive.
// On a Mac with 16 GB and 24 sessions open, 23 of them at rest, that was 5 GB and the cause of
// its hangs. This module decides which ones to stop; the PTY host stops them and keeps their
// row, id and session (pty.ts `hibernate`), and `resume` wakes one when the user types in it or
// a message arrives. It also keeps `rest_since`, which the host reads at its start to bring the
// sessions that were at rest back hibernated, not reopened.
import type { Database } from "bun:sqlite";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { log } from "../../log.ts";
import { run } from "../../run.ts";
import type { TerminalInfo, Terminals } from "./contract.ts";

export const TICK_MS = 60_000;
// With memory to spare an agent sleeps after an hour: its prompt cache (1 h) has expired by
// then, so stopping it costs no quota. Under memory pressure it sleeps after ten minutes.
export const AFTER_MS = 60 * 60_000;
export const PRESSED_MS = 10 * 60_000;

export type Level = "ok" | "warn" | "critical";

export type Facts = {
  // Epoch ms; null when unknown.
  restSince: number | null;
  lastInputAt: number | null;
  // The newest write to its transcript or to a subagent's: work in the background.
  lastWriteAt: number | null;
  // Shells running under it: a command the agent left in the background.
  shells: number;
};

// Every rule at once. An unknown transcript time blocks: no proof that it is idle.
export const due = (f: Facts, now: number, afterMs: number): boolean =>
  f.restSince !== null &&
  now - f.restSince >= afterMs &&
  (f.lastInputAt === null || now - f.lastInputAt >= afterMs) &&
  f.lastWriteAt !== null &&
  now - f.lastWriteAt >= afterMs &&
  f.shells === 0;

export const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash"]);
// How many shells run under each pid, at any depth. An agent's MCP servers are its children
// for its whole life, so "no children" would never hold: a shell is what a background command is.
export function shellsUnder(ps: string, roots: number[]): Map<number, number> {
  const kids = new Map<number, { pid: number; shell: boolean }[]>();
  for (const line of ps.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const name = (m[3] ?? "").trim().split("/").at(-1)?.replace(/^-/, "") ?? "";
    const list = kids.get(Number(m[2])) ?? [];
    list.push({ pid: Number(m[1]), shell: SHELLS.has(name) });
    kids.set(Number(m[2]), list);
  }
  const count = (pid: number): number =>
    (kids.get(pid) ?? []).reduce((n, k) => n + (k.shell ? 1 : 0) + count(k.pid), 0);
  return new Map(roots.map((pid) => [pid, count(pid)]));
}

async function mtime(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}
// The newest write among the session's transcript and its subagents' files. A folder's own
// time does not move when a file inside it grows, so each file is read.
export async function lastWrite(
  transcript: (t: TerminalInfo) => Promise<string | null>,
  t: TerminalInfo,
): Promise<number | null> {
  const path = await transcript(t);
  if (!path) return null;
  const dir = join(path.replace(/\.jsonl$/, ""), "subagents");
  const files = await readdir(dir).catch(() => [] as string[]);
  const times = await Promise.all([path, ...files.map((f) => join(dir, f))].map(mtime));
  const known = times.filter((x): x is number => x !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

const ps = async (): Promise<string> =>
  (await run(["/bin/ps", "-axo", "pid=,ppid=,comm="], { timeoutMs: 5_000 })).stdout;

export type HibernatorDeps = {
  terminals: Pick<Terminals, "list" | "hibernate" | "subscribe">;
  db: Database;
  // At rest: its turn ended and it waits for the user with no dialog open. A permission prompt,
  // a question card or a plan approval is a dialog: stopping the process would lose it. Given
  // by the composition root, which knows the agents' rule (agents/asks.ts `onDialog`).
  atRest: (t: TerminalInfo) => boolean;
  // The file the agent's session is written to (Claude's transcript, Codex's rollout); null
  // when it has none, and then it is never hibernated.
  transcript: (t: TerminalInfo) => Promise<string | null>;
  // Machine memory pressure; "ok" until something measures it.
  level?: () => Level;
  // 0 turns hibernation off: `rest_since` is still kept, for the host's start.
  afterMs?: number;
  pressedMs?: number;
  now?: () => number;
  ps?: () => Promise<string>;
  lastWrite?: (t: TerminalInfo) => Promise<number | null>;
};

export class Hibernator {
  // What `rest_since` holds for each running agent, so the row is written only on a change.
  private rest: Map<string, number | null> | null = null;
  private busy = false;

  constructor(private readonly deps: HibernatorDeps) {}

  private load(): Map<string, number | null> {
    const rows = this.deps.db
      .query<{ id: string; rest: string | null }, []>(
        "SELECT id, rest_since AS rest FROM terminal_sessions WHERE state = 'running'",
      )
      .all();
    return new Map(rows.map((r) => [r.id, r.rest === null ? null : Date.parse(r.rest)]));
  }

  // Keeps `rest_since` in step with each agent's state. Cheap: called on every terminals change.
  mark(list: TerminalInfo[], now = (this.deps.now ?? Date.now)()): void {
    this.rest ??= this.load();
    const seen = new Set<string>();
    for (const t of list) {
      if (t.state !== "running") continue;
      seen.add(t.id);
      const was = this.rest.get(t.id) ?? null;
      const is = this.deps.atRest(t) ? (was ?? now) : null;
      if (is === was) continue;
      this.rest.set(t.id, is);
      this.deps.db
        .query("UPDATE terminal_sessions SET rest_since = ? WHERE id = ? AND state = 'running'")
        .run(is === null ? null : new Date(is).toISOString(), t.id);
    }
    for (const id of [...this.rest.keys()]) if (!seen.has(id)) this.rest.delete(id);
  }

  // Hibernates what is due, the longest at rest first. Under pressure one per tick, so it
  // stops as soon as the level is back to ok. Returns the ids it hibernated.
  async tick(): Promise<string[]> {
    if (this.busy) return [];
    this.busy = true;
    try {
      const now = (this.deps.now ?? Date.now)();
      const list = await this.deps.terminals.list();
      this.mark(list, now);
      const pressed = (this.deps.level?.() ?? "ok") !== "ok";
      const afterMs = pressed
        ? (this.deps.pressedMs ?? PRESSED_MS)
        : (this.deps.afterMs ?? AFTER_MS);
      if ((this.deps.afterMs ?? AFTER_MS) <= 0) return [];
      const resting = list
        .filter((t) => this.deps.atRest(t) && t.pid !== null)
        .map((t) => ({ t, restSince: this.rest?.get(t.id) ?? null }))
        .filter((c) => c.restSince !== null && now - c.restSince >= afterMs)
        .sort((a, b) => (a.restSince ?? 0) - (b.restSince ?? 0));
      if (resting.length === 0) return [];
      const shells = shellsUnder(
        await (this.deps.ps ?? ps)(),
        resting.map((c) => c.t.pid as number),
      );
      const done: string[] = [];
      for (const { t, restSince } of resting) {
        const facts: Facts = {
          restSince,
          lastInputAt: t.lastInputAt ? Date.parse(t.lastInputAt) : null,
          lastWriteAt: await (this.deps.lastWrite ?? ((x) => lastWrite(this.deps.transcript, x)))(
            t,
          ),
          shells: shells.get(t.pid as number) ?? 0,
        };
        if (!due(facts, now, afterMs)) continue;
        // The host checks the input again: this list is seconds old by now.
        if (!(await this.deps.terminals.hibernate(t.id, afterMs))) continue;
        log("terminals").info(
          `${t.id} hibernated after ${Math.round((now - (restSince ?? now)) / 60_000)} min at rest`,
        );
        done.push(t.id);
        if (pressed) break;
      }
      return done;
    } finally {
      this.busy = false;
    }
  }

  // Marks on every terminals change and ticks every minute. Returns the stop.
  start(): () => void {
    const { terminals } = this.deps;
    // One list at a time: the changes that arrive meanwhile are covered by one more.
    let reading = false;
    let again = false;
    const read = () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      void Promise.resolve(terminals.list())
        .then((l) => this.mark(l))
        .catch(() => {})
        .finally(() => {
          reading = false;
          if (again) {
            again = false;
            read();
          }
        });
    };
    const off = terminals.subscribe(read);
    const timer = setInterval(() => {
      void this.tick().catch((err) => log("terminals").error("hibernation failed", { err }));
    }, TICK_MS);
    timer.unref?.();
    return () => {
      off();
      clearInterval(timer);
    };
  }
}

// A hibernated terminal that wakes starts a new generation (`startedAt`): its file reservations
// are handed to it, or coordination would see them as an ended owner's.
export function waking(
  inner: Terminals,
  adopt: (owner: string, from: string, to: string) => void,
): Terminals {
  return {
    ...inner,
    get env() {
      return inner.env;
    },
    resume: async (id) => {
      const before = await inner.get(id);
      const after = await inner.resume(id);
      if (before?.state === "hibernated" && after) adopt(id, before.startedAt, after.startedAt);
      return after;
    },
  };
}
