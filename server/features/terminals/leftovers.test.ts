import { describe, expect, test } from "bun:test";
import { ConfigSchema } from "../../config.ts";
import { openDb } from "../../db.ts";
import { until } from "../../test-wait.ts";
import { cleanEnv } from "./env.ts";
import { leftoversOf, RUN_VAR, sweepLeftovers } from "./leftovers.ts";
import { TerminalManager } from "./pty.ts";

const T = "6f1c2a7e-0000-4000-8000-000000000001";
// `ps -axEww -o pid=,ppid=,command=`: the command, its arguments, then its environment.
const PS = [
  `    1     0 /sbin/launchd`,
  `  100     1 /usr/local/bin/bun supervise.ts HOME=/Users/u ${RUN_VAR}=${T}`,
  `  200   100 /usr/local/bin/bun server/index.ts HOME=/Users/u ${RUN_VAR}=${T}`,
  `  300     1 /usr/local/bin/node app-server-broker.mjs --token=abc ${RUN_VAR}=${T} PATH=/bin`,
  `  301   300 /bin/sleep 300 ${RUN_VAR}=${T}`,
  `  400     1 /bin/sleep 300 ${RUN_VAR}=${T}0`,
  `  500     1 /usr/bin/grep ${RUN_VAR}=${T}x`,
].join("\n");

describe("leftovers of a launch", () => {
  test("its token alone, never the caller or its ancestors, and only the executable's name", () => {
    expect(leftoversOf(PS, T, 200)).toEqual([
      { pid: 300, name: "node" },
      { pid: 301, name: "sleep" },
    ]);
    expect(leftoversOf(PS, "other", 200)).toEqual([]);
  });

  test("SIGTERM first, SIGKILL after the grace only for what is still there", async () => {
    const sent: string[] = [];
    let calls = 0;
    const found = await sweepLeftovers(T, "t1", {
      ps: async () => (calls++ === 0 ? PS : PS.replace(/\n {2}301.*/, "")),
      kill: (pid, sig) => sent.push(`${sig} ${pid}`),
      graceMs: 0,
      self: 200,
    });
    expect(found.map((p) => p.pid)).toEqual([300, 301]);
    expect(sent).toEqual(["SIGTERM 300", "SIGTERM 301", "SIGKILL 300"]);
  });

  test("a failed ps signals nothing", async () => {
    const sent: string[] = [];
    const found = await sweepLeftovers(T, "t1", {
      ps: async () => {
        throw new Error("ps exited 1");
      },
      kill: (pid, sig) => sent.push(`${sig} ${pid}`),
    });
    expect(found).toEqual([]);
    expect(sent).toEqual([]);
  });
});

const alive = (pattern: RegExp) =>
  Bun.spawnSync(["ps", "-axo", "command="])
    .stdout.toString()
    .split("\n")
    .some((l) => pattern.test(l));

describe.skipIf(process.platform !== "darwin")("a real terminal", () => {
  test("a shell that leaves a nohup child and a detached one and exits on its own leaves nothing", async () => {
    const config = ConfigSchema.parse({ terminals: { shell: "/bin/sh" } });
    const manager = new TerminalManager(config, openDb(":memory:"), () =>
      Promise.resolve(cleanEnv({ PATH: "/usr/bin:/bin" }, {})),
    );
    const { id } = await manager.create({ harness: "shell", location: "app" });
    // A system binary left in the terminal's group, ignoring SIGHUP (`exec sh -c`: no job
    // control, so its background job keeps the group, as an agent's children do), and a bun in a
    // session of its own, like the Codex broker (a system binary would hide the token).
    manager.write(
      id,
      `exec sh -c "nohup sleep 4421 >/dev/null 2>&1 & perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec @ARGV' ${process.execPath} -e 'setTimeout(() => {}, 4423e3)'; sleep 0.5"\n`,
    );
    await until(() => alive(/^\S*bun -e .*4423e3/) && alive(/^sleep 4421/), 5000);
    await until(() => manager.get(id)?.state === "exited", 5000);
    // The detached one goes on SIGTERM at once; the one in the group on the group's SIGKILL.
    await until(() => !alive(/^\S*bun -e .*4423e3/), 3000);
    await until(() => !alive(/^sleep 4421/), 8000);
    await manager.stopAll(200);
  }, 25_000);
});
