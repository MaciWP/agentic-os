import { useEffect, useState } from "react";
import type { LaunchStatus } from "../../../server/features/terminals/contract.ts";
import { unwrap } from "../../api.ts";
import { t as tr } from "../../i18n.ts";
import { machineUrl } from "../../machine.ts";
import { forgetLaunch, pendingLaunches } from "./queries.ts";

const read = () => pendingLaunches.ids().map((key) => ({ key, id: pendingLaunches.get(key) }));
export function LaunchRecovery() {
  const [items, setItems] = useState(read);
  const [checked, setChecked] = useState<Record<string, LaunchStatus | null>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    const update = () => setItems(read());
    window.addEventListener("aos:launch-pending", update);
    return () => window.removeEventListener("aos:launch-pending", update);
  }, []);
  if (!items.length) return null;
  return (
    <details className="shrink-0 border-b border-line bg-panel px-3 py-2 text-xs">
      <summary>{tr("Launches pending confirmation ({n})", { n: items.length })}</summary>
      <p>
        {tr(
          "Check whether the terminal exists before preparing another attempt. Repeating the original button keeps the same request.",
        )}
      </p>
      {items.map((item) => (
        <div key={item.id} className="flex flex-wrap items-center gap-2 py-1">
          <span className="font-mono">{item.id.slice(0, 8)}</span>
          <button
            className="btn"
            type="button"
            onClick={() => {
              void fetch(machineUrl(`/api/terminals/launches/${encodeURIComponent(item.id)}`))
                .then(unwrap)
                .then((result) =>
                  setChecked((s) => ({ ...s, [item.id]: result as LaunchStatus | null })),
                )
                .catch(() => setError(tr("Could not check the launch.")));
            }}
          >
            {tr("Check status")}
          </button>
          {item.id in checked && (
            <>
              <span>
                {checked[item.id]?.state === "pending"
                  ? tr("In progress")
                  : checked[item.id]?.state === "finished"
                    ? tr("Terminal registered")
                    : checked[item.id]?.state === "rejected"
                      ? tr("Rejected without starting anything: {error}", {
                          error: String(checked[item.id]?.error),
                        })
                      : tr("No confirmed result: check the terminals list")}
              </span>
              {checked[item.id]?.terminal && (
                <a
                  href={`/terminals?t=${encodeURIComponent(checked[item.id]?.terminal?.id ?? "")}`}
                  className="text-primary"
                >
                  {tr("Open terminal")}
                </a>
              )}
              {checked[item.id]?.state !== "pending" && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    forgetLaunch(item.key);
                    setItems(read());
                  }}
                >
                  {tr("Prepare a new attempt")}
                </button>
              )}
            </>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
