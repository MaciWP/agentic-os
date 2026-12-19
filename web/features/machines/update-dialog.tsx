import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, mutate } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { errorText, Modal } from "../../ui.tsx";
import { field } from "../coordination/queries.ts";
import { newServerUp, RESTART_WAIT_MS } from "../system/queries.ts";

// "Update": the hub sends its code to a worker, which restarts on it. A worker never paired
// asks for its token first (`bun scripts/pair.ts` on it), pasted here from any browser.
export function UpdateDialog({
  machine,
  onClose,
}: {
  machine: { id: string; label: string };
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [token, setToken] = useState("");
  const base = `/api/machines/${encodeURIComponent(machine.id)}`;
  const update = useMutation({
    mutationFn: async () => {
      const { pid } = await mutate<{ pid: number }>(`${base}/update`, "POST");
      if (!(await newServerUp(pid, { url: `${base}/health` })))
        throw new Error(
          tx("{machine} did not come back within {seconds} s; check its worker window", {
            machine: machine.label,
            seconds: RESTART_WAIT_MS / 1000,
          }),
        );
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["machines"] });
      onClose();
    },
  });
  // One sentence for the translation, split around the command the line shows as code.
  const [pairBefore, pairAfter] = tx("{machine} token: on it, run {command} and paste it here.", {
    machine: machine.label,
  }).split("{command}");
  const pair = useMutation({
    mutationFn: () => mutate(`${base}/token`, "PUT", { token: token.trim() }),
    onSuccess: () => update.mutate(),
  });
  const unpaired = update.error instanceof ApiError && update.error.code === "unpaired";
  const busy = update.isPending || pair.isPending;
  return (
    <Modal title={tx("Update {machine}", { machine: machine.label })} onClose={onClose}>
      <div className="space-y-3 px-4 py-3 text-[12px]">
        <p>
          {tx(
            "Sends this Mac’s code to {machine} and restarts its server. Its terminals keep running.",
            { machine: machine.label },
          )}
        </p>
        {update.isPending && (
          <p className="text-ink-2" role="status">
            {tx("Updating {machine}… wait for it to come back.", { machine: machine.label })}
          </p>
        )}
        {unpaired && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              pair.mutate();
            }}
          >
            <label className="block space-y-1">
              <span>
                {pairBefore}
                <code>bun scripts/pair.ts</code>
                {pairAfter}
              </span>
              <input
                className={`${field} font-mono`}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                data-autofocus
              />
            </label>
            <div className="flex justify-end">
              <button type="submit" className="btn" disabled={busy || token.trim() === ""}>
                {tx("Pair and update")}
              </button>
            </div>
          </form>
        )}
        {update.error && !unpaired && <p className="text-bad">{errorText(update.error)}</p>}
        {pair.error && <p className="text-bad">{errorText(pair.error)}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {tx("Close")}
          </button>
          {!unpaired && (
            <button
              type="button"
              className="btn"
              data-autofocus
              disabled={busy}
              onClick={() => update.mutate()}
            >
              {tx("Update")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
