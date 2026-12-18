import { useState } from "react";
import { t as tx } from "../../i18n.ts";
import { currentMachine, switchMachine } from "../../machine.ts";
import { InlineError } from "../../ui.tsx";
import { useMachines } from "./queries.ts";
import { UpdateDialog } from "./update-dialog.tsx";

// Which machine this tab works on, beside the app's name. Hidden while the hub drives no other
// machine. A worker that does not answer stays listed, marked, so the tab can still go back; the
// one this tab works on says why on screen, since a phone never shows a `title`.
export function MachineSwitch() {
  const q = useMachines();
  const [updating, setUpdating] = useState<{ id: string; label: string } | null>(null);
  const machines = q.data?.machines ?? [];
  // A worker that answers with code other than this hub's: never updated, or behind.
  const behind = machines.filter((m) => m.online && m.version !== q.data?.version);
  if (machines.length === 0 && !currentMachine) return null;
  const here = machines.find((m) => m.id === currentMachine && !m.online);
  const options = [
    { id: "", label: "Mac", online: true, title: tx("This Mac") },
    ...machines.map((m) => ({
      id: m.id,
      label: m.label,
      online: m.online,
      title: m.online
        ? `${m.label} · ${m.ms} ms`
        : tx("{machine} is not responding: {error}", { machine: m.label, error: m.error ?? "" }),
    })),
  ];
  return (
    // The top bar's group (round 10).
    <fieldset className="bar-seg">
      <legend className="sr-only">{tx("Machine")}</legend>
      {options.map((o) => (
        <button
          key={o.id || "hub"}
          type="button"
          title={o.title}
          aria-pressed={o.id === currentMachine}
          onClick={() => switchMachine(o.id)}
          className="bar-item gap-1.5 px-2 text-xs"
        >
          <span aria-hidden className={`size-1.5 rounded-full ${o.online ? "bg-ok" : "bg-bad"}`} />
          {o.label}
        </button>
      ))}
      {here?.error && (
        <span
          title={here.error}
          className="min-w-0 max-w-[40vw] truncate px-1 text-[12px] md:max-w-[18rem]"
        >
          <InlineError as="span">{here.error}</InlineError>
        </span>
      )}
      {behind.map((m) => (
        <button
          key={`update-${m.id}`}
          type="button"
          title={tx("{machine} does not have this Mac’s code", { machine: m.label })}
          onClick={() => setUpdating(m)}
          className="bar-item px-2 text-xs"
        >
          {tx("Update {machine}", { machine: m.label })}
        </button>
      ))}
      {updating && <UpdateDialog machine={updating} onClose={() => setUpdating(null)} />}
    </fieldset>
  );
}
