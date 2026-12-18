import { run } from "../../run.ts";
import { type Proc, parseProcs } from "../system/orphans.ts";

// Whether an earlier generation of an agent terminal may still run, so its reservations stay
// exclusive (ADR 0010). Every agent process inherits AOS_AGENT_ID (terminals/pty.ts), so one that
// carries the owner's id and neither descends from the current leader nor started after it
// belongs to an earlier generation. A daemon the agent forks into its own group (Claude's git
// fsmonitor) still descends from the leader. Fails closed: true when the leader is not among the
// processes shown with that id (another machine's terminal, an environment ps cannot read).
export function earlierAlive(
  procs: Proc[],
  owner: string,
  leader: number,
  startedAt: string,
): boolean {
  const tag = ` AOS_AGENT_ID=${owner} `;
  const own = procs.filter((p) => ` ${p.exe} `.includes(tag));
  if (!own.some((p) => p.pid === leader)) return true;
  const parent = new Map(procs.map((p) => [p.pid, p.ppid]));
  const fromLeader = (pid: number) => {
    for (let p = pid, hops = 0; p > 1 && hops < 64; p = parent.get(p) ?? 0, hops++)
      if (p === leader) return true;
    return false;
  };
  // lstart has whole seconds: one that started in the leader's own second counts as earlier.
  const leaderSecond = Math.floor(Date.parse(startedAt) / 1000) * 1000;
  return own.some((p) => !fromLeader(p.pid) && p.startedAt.getTime() <= leaderSecond);
}

// This user's processes with their environment (`-E`, macOS), lstart in UTC as orphans.ts reads
// it. A failed or late ps is an error, never "nothing left".
export async function psWithEnv(): Promise<Proc[]> {
  const uid = String(process.getuid?.() ?? 0);
  const res = await run(["/bin/ps", "-E", "-ww", "-U", uid, "-o", "pid=,ppid=,lstart=,command="], {
    env: { LC_ALL: "C", TZ: "UTC", PATH: "/usr/bin:/bin" },
    timeoutMs: 5_000,
    maxBytes: 16 * 1024 * 1024,
  });
  if (res.code !== 0) throw new Error(`ps failed (${res.code ?? "timed out"})`);
  return parseProcs(res.stdout);
}
