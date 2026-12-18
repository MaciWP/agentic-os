import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../../api.ts";
import { plural, t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { currentMachine } from "../../machine.ts";
import { errorText, Modal } from "../../ui.tsx";
import type { TerminalInfo } from "../terminals/queries.ts";
import { askRestart, newServerUp, RESTART_WAIT_MS, type RestartScope } from "./queries.ts";

// What a full restart does to the running terminals: on its stop the host marks them lost,
// and the next one resumes every agent (ADR 0008); a shell or an env command has nothing to
// resume.
export function restartLosses(list: TerminalInfo[]) {
  const running = list.filter((t) => t.state === "running");
  const closed = running.filter((t) => t.harness === "shell" || t.harness === "env").length;
  return { closed, resumed: running.length - closed };
}

type RestartPhase = { kind: "idle" } | { kind: "waiting"; scope: RestartScope };

export function RestartDialog({
  list,
  listError,
  hostStale,
  hostError,
  onClose,
  restart = askRestart,
  waitFor = newServerUp,
  reload = () => window.location.reload(),
}: {
  // Undefined until the terminals are read: unread is never "no terminals".
  list: TerminalInfo[] | undefined;
  listError?: string;
  // Whether the PTY host runs older code than the disk's, read when the dialog opens;
  // undefined while reading or when it could not be read.
  hostStale: boolean | undefined;
  hostError?: string;
  onClose: () => void;
  restart?: typeof askRestart;
  waitFor?: (pid: number) => Promise<boolean>;
  reload?: () => void;
}) {
  const [phase, setPhase] = useState<RestartPhase>({ kind: "idle" });
  const run = useMutation({
    mutationFn: async (scope: RestartScope) => {
      const { pid } = await restart(scope);
      setPhase({ kind: "waiting", scope });
      if (!(await waitFor(pid)))
        throw new Error(
          tx("the server did not come back in {seconds} s; {hint}", {
            seconds: RESTART_WAIT_MS / 1000,
            hint: currentMachine
              ? tx("check the worker's pwsh window")
              : tx("check data/server.log on the Mac"),
          }),
        );
    },
    onSuccess: reload,
    onError: () => setPhase({ kind: "idle" }),
  });
  const losses = list ? restartLosses(list) : null;
  const busy = run.isPending;
  const refusal =
    run.error instanceof ApiError && run.error.code === "restart_refused"
      ? tx("Not restarting: {detail}", { detail: run.error.detail })
      : run.error
        ? errorText(run.error)
        : null;
  return (
    <Modal title={tx("Restart Agentic OS")} onClose={onClose}>
      <div className="space-y-3 px-4 py-3 text-[12px]">
        <p>
          <strong>{tx("Restart the server")}</strong>{" "}
          {tx(
            "loads its new code and rebuilds the web app if it changed. Terminals keep running; the page reloads by itself.",
          )}
        </p>
        <p>
          <strong>{tx("Restart everything")}</strong>{" "}
          {tx("also restarts the PTY host, which launches the terminals.")}
          {!losses
            ? listError
              ? tx(" Could not read which terminals are running: {error}.", { error: listError })
              : tx(" Reading which terminals are running…")
            : losses.closed + losses.resumed === 0
              ? tx(" No terminals are running.")
              : ` ${
                  losses.closed > 0
                    ? `${plural(
                        losses.closed,
                        {
                          one: "{count} shell or environment command closes",
                          other: "{count} shells or environment commands close",
                        },
                        { count: losses.closed.toLocaleString(LOCALE) },
                      )}. `
                    : ""
                }${
                  losses.resumed > 0
                    ? plural(
                        losses.resumed,
                        {
                          one: "{count} agent resumes with its session (Claude, Codex, Grok).",
                          other: "{count} agents resume with its session (Claude, Codex, Grok).",
                        },
                        { count: losses.resumed.toLocaleString(LOCALE) },
                      )
                    : ""
                }`}
        </p>
        {hostStale === true && (
          <p className="text-warn">
            {tx("The PTY host is running old code: only “Restart everything” updates it.")}
          </p>
        )}
        {hostStale === false && (
          <p className="text-ink-2">
            {tx("The PTY host is current, so terminals need no restart.")}
          </p>
        )}
        {hostStale === undefined && hostError && (
          <p className="text-warn">
            {tx("Could not check the PTY host: {error}.", { error: hostError })}
          </p>
        )}
        {phase.kind === "waiting" && (
          <p className="text-ink-2" role="status">
            {phase.scope === "all"
              ? tx("Restarting everything… wait for it to come back.")
              : tx("Restarting the server… wait for it to come back.")}
          </p>
        )}
        {refusal && <p className="text-bad">{refusal}</p>}
        <div className="flex justify-end gap-2">
          {hostStale === false && (
            <button
              type="button"
              className="btn-ghost mr-auto px-2"
              disabled={busy}
              onClick={() => run.mutate("all")}
            >
              {tx("Restart everything")}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {tx("Cancel")}
          </button>
          <button
            type="button"
            className="btn"
            data-autofocus
            disabled={busy}
            onClick={() => run.mutate("server")}
          >
            {tx("Restart the server")}
          </button>
          {hostStale !== false && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => run.mutate("all")}
            >
              {tx("Restart everything")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
