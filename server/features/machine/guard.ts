import { z } from "zod";
import type { Orphan } from "../../../shared/orphans.ts";
import { readJson, writeJson } from "../../json-file.ts";
import type { Proc } from "../system/orphans.ts";
import type { Tick } from "./episodes.ts";

// The leftovers the guard may pause: only what the PTY host started and no terminal owns any
// more. A parentless bun or node may be a launchd service or a nohup of the user's that the app
// never ran. A harness left behind is the owner's to close in the system panel, never paused.
export const pausableOrphans = (orphans: Orphan[], harnesses: ReadonlySet<string>) =>
  orphans
    .filter((o) => o.reason === "hostChildWithoutTerminal" && !harnesses.has(o.family))
    .map((o) => ({ pid: o.pid, label: o.command }));

// The memory guard: while the Mac's memory stays pressed, the tree of our own tooling that grows most is
// paused (SIGSTOP), and resumed when the pressure is gone. It never closes a process: a pause
// frees nothing, it only stops the growth, so it acts at "warning", before "critical".
//
// A tree is a shell an agent's harness started (a command of its Bash tool: tests, tsc, e2e) or
// a process the app left behind (system/orphans.ts), with everything under it. The harness, its
// MCP servers, the app, browsers and the system are never candidates, and neither is a tree that
// holds a harness (a command that runs `codex exec` or `claude -p`). No single process ran away
// that night (the largest held under half of the compressed memory), so the rule looks at trees.

// Rules count ticks, never wall-clock time: with the lid closed the Mac sleeps and a tick comes
// every 16 minutes, and a streak must still build.
export const PAUSE_AFTER_TICKS = 3;
export const CALM_TICKS = 2;
// What a tree must have grown during the streak to be paused.
export const GROW_KB = 256 * 1024;
// And what it must have grown since the tick before: a tree that grew and went flat is left to
// end, and one seen in a single tick (a tsc lasts seconds) is never stopped mid-flight.
export const RISING_KB = 16 * 1024;
// At "critical" the largest tree of this size that still rises is paused, whatever the streak.
export const BIG_KB = 1024 * 1024;
// Paused this long with the pressure still on, the owner is told once: the guard cannot do more.
export const TOLD_AFTER_MS = 30 * 60_000;

const Paused = z.object({
  key: z.string(),
  label: z.string(),
  // The agent terminal whose command this is; null for a process left behind.
  terminal: z.string().nullable().default(null),
  pausedAt: z.string(),
  mb: z.number(),
  // The harness the tree hangs from; null for a process left behind.
  owner: z.object({ pid: z.number(), startedAt: z.string() }).nullable(),
  procs: z.array(z.object({ pid: z.number(), startedAt: z.string() })),
  told: z.boolean().default(false),
});
export type Paused = z.infer<typeof Paused>;
// data/memory-guard.json; scripts/busy.ts reads it too.
export const GuardFile = z.array(Paused);

export type GuardEnv = {
  // ps's rows for this user's processes (system/orphans.ts psProcs).
  procs: () => Promise<Proc[]>;
  kb: (pid: number) => number | null;
  // The harness process of each running agent terminal.
  agents: () => Promise<Agent[]>;
  // Processes the app left behind.
  orphans: () => Promise<{ pid: number; label: string }[]>;
  shell: (name: string) => boolean;
  // An agent harness by its executable's name: a tree that holds one is never a candidate.
  harness: (name: string) => boolean;
  signal: (pid: number, signal: "SIGSTOP" | "SIGCONT") => void;
  notify?: (title: string, body: string) => void;
  // A line for the crew room of the agent whose command was paused or runs again.
  said?: (terminal: string, text: string) => void;
  now: () => number;
  // The paused list on disk: a restart must find what it left stopped. Both may throw.
  load: () => unknown;
  save: (list: Paused[]) => void;
};

// The paused list kept in a file. No file is no list; one that cannot be read throws, and is
// never taken for empty. Written whole or not at all: a half-written list would hide what is
// stopped.
export const pausedFile = (path: string): Pick<GuardEnv, "load" | "save"> => ({
  load: () => readJson(path, z.unknown()) ?? [],
  save: (list) => writeJson(path, list),
});

type Agent = { pid: number; label: string; terminal?: string };
type Tree = {
  key: string;
  label: string;
  terminal: string | null;
  owner: Proc | null;
  procs: Proc[];
  kb: number;
  // When its root started.
  born: number;
};

// A login shell is "-zsh" to ps.
const nameOf = (exe: string) => (exe.split("/").at(-1) ?? exe).replace(/^-/, "");
const idOf = (p: Proc) => ({ pid: p.pid, startedAt: p.startedAt.toISOString() });
const keyOf = (p: Proc) => `${p.pid}:${p.startedAt.toISOString()}`;

// Every candidate tree of one ps reading, each with its footprint.
export function trees(
  procs: Proc[],
  agents: Agent[],
  orphans: { pid: number; label: string }[],
  env: Pick<GuardEnv, "kb" | "shell" | "harness">,
): Tree[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map<number, Proc[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const under = (root: Proc): Proc[] => {
    const out: Proc[] = [];
    const seen = new Set<number>();
    const walk = (p: Proc) => {
      if (seen.has(p.pid)) return;
      seen.add(p.pid);
      out.push(p);
      for (const k of kids.get(p.pid) ?? []) walk(k);
    };
    walk(root);
    return out;
  };
  const tree = (root: Proc, label: string, owner: Proc | null, terminal?: string): Tree[] => {
    const all = under(root);
    if (all.some((p) => env.harness(nameOf(p.exe)))) return [];
    const top = all.reduce((a, b) => ((env.kb(b.pid) ?? 0) > (env.kb(a.pid) ?? 0) ? b : a));
    return [
      {
        key: keyOf(root),
        label: `${label}: ${nameOf(top.exe)}`,
        terminal: terminal ?? null,
        owner,
        procs: all,
        kb: all.reduce((n, p) => n + (env.kb(p.pid) ?? 0), 0),
        born: root.startedAt.getTime(),
      },
    ];
  };
  return [
    ...agents.flatMap((a) => {
      // A harness this reading does not show is not guessed at: without it as the owner, the
      // tree would not run again when the harness ends.
      const harness = byPid.get(a.pid);
      if (!harness) return [];
      return (kids.get(a.pid) ?? [])
        .filter((k) => env.shell(nameOf(k.exe)))
        .flatMap((k) => tree(k, a.label, harness, a.terminal));
    }),
    ...orphans.flatMap((o) => {
      const root = byPid.get(o.pid);
      return root ? tree(root, o.label, null) : [];
    }),
  ];
}

export class MemoryGuard {
  private streak = 0;
  private calm = 0;
  // When this streak began.
  private since = 0;
  // Each tree's footprint when this streak first saw it (nothing, for one born during it), and
  // at the tick before this one.
  private first = new Map<string, number>();
  private last = new Map<string, number>();
  private list: Paused[] = [];
  private busy = false;
  // Trees the owner let run with "Resume now": left alone for the rest of the streak.
  private spared = new Set<string>();
  // The stored list could not be read: nothing more is paused until it can, since the next
  // save would write over the only record of what is stopped.
  private unread = false;

  constructor(private env: GuardEnv) {}

  paused(): readonly Paused[] {
    return this.list;
  }

  // What an earlier server left stopped runs again: this one knows nothing of that streak. A
  // list that cannot be read throws, for the caller to log: it is never taken for an empty one.
  // Answers how many it found.
  async recover(): Promise<number> {
    this.unread = true;
    this.list = GuardFile.parse(this.env.load());
    this.unread = false;
    const found = this.list.length;
    await this.wake(this.list);
    return found;
  }

  // The server is stopping: everything runs again at once, with no ps reading (a signal to a
  // process that is not stopped does nothing), and the list empties with it: a list left behind
  // would hold every check while nothing is stopped.
  release(): void {
    for (const p of this.list) for (const x of p.procs) this.send(x.pid, "SIGCONT");
    try {
      this.set([]);
    } catch {
      // The next server's recover() empties it.
    }
  }

  // The owner's "Resume now": everything runs again, and none of it is paused again while this
  // streak lasts. The owner knows better than the rule what must finish.
  async resume(): Promise<void> {
    await this.wake(this.list, true);
  }

  async feed(t: Pick<Tick, "pressure">): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (t.pressure < 2) {
        this.streak = 0;
        this.first.clear();
        this.last.clear();
        this.spared.clear();
        if (++this.calm >= CALM_TICKS && this.list.length) await this.wake(this.list);
        return;
      }
      this.calm = 0;
      if (this.streak++ === 0) this.since = this.env.now();
      if (this.unread) await this.recover();
      const procs = await this.env.procs();
      const woken = await this.prune(procs);
      const [agents, orphans] = await Promise.all([this.env.agents(), this.env.orphans()]);
      const now = trees(procs, agents, orphans, this.env);
      const before = this.last;
      this.last = new Map(now.map((x) => [x.key, x.kb]));
      this.first = new Map(
        now.map((x) => [x.key, this.first.get(x.key) ?? (x.born > this.since ? 0 : x.kb)]),
      );
      const critical = t.pressure >= 4;
      if (critical || this.streak >= PAUSE_AFTER_TICKS) {
        const stopped = new Set(this.list.flatMap((p) => p.procs.map((x) => x.pid)));
        // Seen the tick before and larger now. A tree this tick just woke is left to run: its
        // end may be on its way.
        const rising = now.filter(
          (x) =>
            !woken.has(x.key) &&
            !this.spared.has(x.key) &&
            !x.procs.some((p) => stopped.has(p.pid)) &&
            x.kb - (before.get(x.key) ?? Number.POSITIVE_INFINITY) >= RISING_KB,
        );
        const grown = (x: Tree) => x.kb - (this.first.get(x.key) ?? x.kb);
        const growing = rising
          .filter((x) => grown(x) >= GROW_KB)
          .sort((a, b) => grown(b) - grown(a));
        const big = critical
          ? rising.filter((x) => x.kb >= BIG_KB).sort((a, b) => b.kb - a.kb)
          : [];
        const pick = growing[0] ?? big[0];
        if (pick) await this.pause(pick);
      }
      this.tell();
    } finally {
      this.busy = false;
    }
  }

  // Every process of these paused trees that is still the one that was stopped runs again. The
  // list is written last: a write that fails throws for the caller to log, with nothing left
  // stopped and nothing listed.
  private async wake(out: readonly Paused[], spare = false): Promise<void> {
    if (!out.length) return;
    const live = new Map((await this.env.procs()).map((p) => [p.pid, p.startedAt.toISOString()]));
    for (const p of out)
      for (const x of p.procs) if (live.get(x.pid) === x.startedAt) this.send(x.pid, "SIGCONT");
    if (spare) for (const p of out) this.spared.add(p.key);
    this.list = this.list.filter((p) => !out.includes(p));
    this.env.notify?.(
      "Agentic OS resumed what it had paused",
      `${out.map((p) => p.label).join(", ")}. A test that was mid-run may have timed out.`,
    );
    for (const p of out)
      if (p.terminal)
        this.env.said?.(
          p.terminal,
          `The command Agentic OS had paused runs again (${p.label}). A test that was mid-run may have failed on its timeout: run it again before trusting a red.`,
        );
    this.env.save(this.list);
  }

  private async pause(tree: Tree): Promise<void> {
    // A second reading right before the signal: a pid of the first may be another process now.
    const live = new Map((await this.env.procs()).map((p) => [p.pid, p.startedAt.toISOString()]));
    const procs = tree.procs.map(idOf).filter((x) => live.get(x.pid) === x.startedAt);
    if (!procs.length) return;
    const mb = Math.round(tree.kb / 1024);
    // Written before the signal: a stop the file does not name is one the next server could
    // never undo. When the write fails nothing is stopped.
    const next = [
      ...this.list,
      {
        key: tree.key,
        label: tree.label,
        terminal: tree.terminal,
        pausedAt: new Date(this.env.now()).toISOString(),
        mb,
        owner: tree.owner ? idOf(tree.owner) : null,
        procs,
        told: false,
      },
    ];
    this.env.save(next);
    this.list = next;
    for (const x of procs) this.send(x.pid, "SIGSTOP");
    this.env.notify?.(
      "Agentic OS paused a process: memory is short",
      `${tree.label}, ${mb} MB. It resumes when the pressure is gone.`,
    );
    if (tree.terminal)
      this.env.said?.(
        tree.terminal,
        `The Mac is short of memory: Agentic OS paused a command of this agent (${tree.label}, ${mb} MB). It runs again by itself when memory eases, or with "Resume now" in the system panel.`,
      );
  }

  // A tree whose processes are gone is forgotten; one whose harness is gone runs again, since a
  // stopped process cannot take the signal that would end it.
  private async prune(procs: Proc[]): Promise<Set<string>> {
    const live = new Map(procs.map((p) => [p.pid, p.startedAt.toISOString()]));
    const is = (x: { pid: number; startedAt: string }) => live.get(x.pid) === x.startedAt;
    const gone = this.list.filter((p) => !p.procs.some(is));
    if (gone.length) this.set(this.list.filter((p) => !gone.includes(p)));
    const orphaned = this.list.filter((p) => p.owner && !is(p.owner));
    for (const p of orphaned) await this.wake([p]);
    return new Set(orphaned.map((p) => p.key));
  }

  private tell(): void {
    const late = this.list.filter(
      (p) => !p.told && this.env.now() - Date.parse(p.pausedAt) >= TOLD_AFTER_MS,
    );
    if (!late.length) return;
    this.set(this.list.map((p) => (late.includes(p) ? { ...p, told: true } : p)));
    this.env.notify?.(
      "Agentic OS: memory is still short",
      `Paused for 30 minutes: ${late.map((p) => p.label).join(", ")}. Close what you do not need.`,
    );
  }

  private send(pid: number, signal: "SIGSTOP" | "SIGCONT"): void {
    try {
      this.env.signal(pid, signal);
    } catch {
      // Gone between the reading and the signal: nothing to stop or to wake.
    }
  }

  private set(list: Paused[]): void {
    this.list = list;
    this.env.save(list);
  }
}
