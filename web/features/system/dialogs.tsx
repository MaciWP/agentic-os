import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { t as tx } from "../../i18n.ts";
import { isSystemKey, systemKeyLabel } from "../../keys.ts";
import { currentMachine } from "../../machine.ts";
import { ErrorState, errorText, Modal, SkeletonRows } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import { useDeckCommands } from "../palette/palette.tsx";
import { useTerminals } from "../terminals/queries.ts";
import { MachinesView } from "./hosts.tsx";
import { closeSystem, openSystem, type SystemView, toggleSystem, useSystemDialog } from "./open.ts";
import { LivePc } from "./pc.tsx";
import { hubSystemOptions, systemOptions, useRestartInfo, useSystem } from "./queries.ts";
import { RestartDialog } from "./restart-dialog.tsx";
import { SubscriptionsView } from "./subscriptions.tsx";

// The system dialogs, mounted once in the shell: Subscriptions, this tab's machine (named as
// the status bar and the machine switch name it: "Mac", or the worker's label) and, when the
// hub drives other machines, a tab for them (named after the one, when one), with the
// restart dialog. Every door opens them through open.ts: the status bar, ⌘K's "System"
// commands and ⌥⌘S.

export function SystemDialogs() {
  const d = useSystemDialog();
  // ⌥⌘S anywhere, a terminal included (capture, before xterm takes the key).
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!isSystemKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      toggleSystem();
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, []);
  useDeckCommands("system", [
    {
      key: "system-subs",
      label: tx("Subscriptions"),
      hint: tx("Each harness's 5 h and weekly limits · {key}", { key: systemKeyLabel() }),
      icon: "usage",
      group: "System",
      run: () => openSystem("subs"),
    },
    {
      key: "system-pc",
      label: tx("Computer"),
      hint: tx("Memory, CPU, disk, processes and settings"),
      icon: "system",
      group: "System",
      run: () => openSystem("pc"),
    },
    {
      key: "system-orphans",
      label: tx("Close processes without a terminal"),
      icon: "trash",
      group: "System",
      run: () => openSystem("pc", "processes"),
    },
    {
      key: "system-restart",
      label: tx("Restart Agentic OS…"),
      hint: tx("The server alone, or everything"),
      icon: "refresh",
      group: "System",
      run: () => openSystem("restart"),
    },
  ]);
  if (d.open === null) return null;
  if (d.open === "restart") return <LiveRestartDialog />;
  return <SystemModal view={d.open} focus={d.focus} />;
}

function SystemModal({ view, focus }: { view: SystemView; focus: string | null }) {
  // The plans are the hub's, as the bar reads them; the machine view is this tab's machine.
  // The machines tab reads its own figures: it polls neither.
  const q = useQuery({
    ...(view === "subs" ? hubSystemOptions : systemOptions),
    enabled: view !== "machines",
  });
  const terminals = useTerminals();
  const machines = useMachines().data?.machines ?? [];
  const list = terminals.data?.terminals ?? [];
  const here =
    currentMachine === ""
      ? "Mac"
      : (machines.find((m) => m.id === currentMachine)?.label ?? tx("Computer"));
  const others = machines.filter((m) => m.id !== currentMachine);
  const views: { id: SystemView; label: string }[] = [
    { id: "subs", label: tx("Subscriptions") },
    { id: "pc", label: here },
    ...(others.length === 0
      ? []
      : [
          {
            id: "machines" as const,
            label: others.length === 1 ? (others[0]?.label ?? "") : tx("Other machines"),
          },
        ]),
  ];
  const tabs = (
    // The top bar's group.
    <fieldset className="bar-seg">
      <legend className="sr-only">{tx("System")}</legend>
      {views.map((v) => (
        <button
          key={v.id}
          type="button"
          aria-pressed={view === v.id}
          className="bar-item text-xs"
          onClick={() => openSystem(v.id)}
        >
          {v.label}
        </button>
      ))}
    </fieldset>
  );
  const body =
    view === "machines" ? (
      <MachinesView focus={focus} />
    ) : q.data ? (
      view === "subs" ? (
        <SubscriptionsView s={q.data} now={Date.now()} terminals={list} focus={focus} />
      ) : (
        <LivePc s={q.data} list={list} focus={focus} />
      )
    ) : q.isError ? (
      <ErrorState
        error={q.error}
        title={tx("Could not read the system")}
        onRetry={() => void q.refetch()}
      />
    ) : (
      <div className="p-4">
        <SkeletonRows count={6} />
      </div>
    );
  return (
    <Modal wide title={tx("System")} actions={tabs} onClose={closeSystem}>
      {view !== "machines" && q.isError && q.data && (
        <p className="px-4 pt-3 text-xs text-warn">
          {tx("Not updated: {error}", { error: errorText(q.error) })}
        </p>
      )}
      {body}
    </Modal>
  );
}

// The restart dialog with the host's staleness read now. A host already stale when the server
// started stays stale; one that could not be read leaves both restarts side by side.
function LiveRestartDialog() {
  const q = useSystem();
  const terminals = useTerminals();
  const info = useRestartInfo();
  return (
    <RestartDialog
      list={terminals.data?.terminals}
      listError={terminals.isError ? errorText(terminals.error) : undefined}
      hostStale={(q.data?.app.hostStale ?? false) || info.data?.hostStale}
      hostError={info.isError ? errorText(info.error) : undefined}
      onClose={closeSystem}
    />
  );
}
