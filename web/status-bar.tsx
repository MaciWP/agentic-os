import { MAX_CREW_RUNNING, MAX_RUNNING } from "../shared/terminals.ts";
import { Tip } from "./components/ui/tooltip.tsx";
import { useCrews } from "./features/crews/queries.ts";
import { MachineSwitch } from "./features/machines/switch.tsx";
import { usePalette } from "./features/palette/palette.tsx";
import { SystemBar } from "./features/system/bar.tsx";
import { useNarrow } from "./features/terminals/mobile.tsx";
import { phaseOf } from "./features/terminals/panel.tsx";
import { useTerminals } from "./features/terminals/queries.ts";
import { useConnections } from "./features/tickets/queries.ts";
import { t as tx } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { shortcut } from "./keys.ts";
import { Reconnect } from "./ui.tsx";

const DOT: Record<string, string> = {
  connected: "bg-ok",
  not_connected: "bg-warn",
  missing_credentials: "bg-warn",
  error: "bg-bad",
};
const LABEL: Record<string, string> = { atlassian: "Jira", github: "GitHub", google: "Google" };
const STATUS: Record<string, string> = {
  connected: tx("connected"),
  not_connected: tx("not connected"),
  missing_credentials: tx("missing credentials"),
  error: tx("error"),
};

// A dot and the provider's name each, the state in words only when it asks for something, and
// the detail on hover.
function Connections() {
  const q = useConnections();
  if (q.isError) return <p className="text-bad">{tx("Status unavailable")}</p>;
  return (
    <ul aria-label={tx("Connections")} className="flex items-center gap-3">
      {q.data?.connections.map((c) => {
        const status = STATUS[c.status] ?? c.status;
        const more = c.detail ?? c.account;
        return (
          <li
            key={c.provider}
            className="flex items-center gap-1.5"
            title={more ? tx("{status} · {detail}", { status, detail: more }) : status}
          >
            <span className={`size-1.5 rounded-full ${DOT[c.status] ?? "bg-ink-2"}`} />
            <span className="text-ink">{LABEL[c.provider] ?? c.provider}</span>
            {/* Below 1700 px the dot and "Connect" say it; the words stay for a screen reader. */}
            <span
              className={
                c.status === "connected"
                  ? "sr-only"
                  : "sr-only min-[1700px]:not-sr-only whitespace-nowrap"
              }
            >
              {status}
            </span>
            {(c.provider === "atlassian" || c.provider === "google") &&
              c.status !== "connected" && (
                <Reconnect provider={c.provider} className="text-primary">
                  {tx("Connect")}
                </Reconnect>
              )}
          </li>
        );
      })}
    </ul>
  );
}

// How many terminals run against each cap (the user's own and the crews'), and how many agents
// work now. Nothing while the terminals have not loaded: a count of zero would be a guess. With
// no crew list, the split is unknown: the bar says so and shows every running terminal.
function TerminalLoad() {
  const q = useTerminals();
  const crews = useCrews();
  if (!q.data || (!crews.data && !crews.isError)) return null;
  const running = q.data.terminals.filter((t) => t.state === "running");
  const working = running.filter((t) => phaseOf(t).key === "working").length;
  if (!crews.data)
    return (
      <>
        <span className="tabular-nums">{tx("{n} working", { n: working })}</span>
        <span className="tabular-nums text-warn" title={tx("The crews could not be read")}>
          {tx("{n} running · crews unknown", { n: running.length })}
        </span>
      </>
    );
  const inCrews = new Set(crews.data.flatMap((c) => c.terminals ?? []));
  const crew = running.filter((t) => inCrews.has(t.id)).length;
  return (
    <>
      <span className="tabular-nums">{tx("{n} working", { n: working })}</span>
      <Count n={running.length - crew} max={MAX_RUNNING} what={tx("terminals")} />
      <Count n={crew} max={MAX_CREW_RUNNING} what={tx("in crews")} />
    </>
  );
}

function Count({ n, max, what }: { n: number; max: number; what: string }) {
  const full = n >= max;
  return (
    <span
      className={`tabular-nums ${full ? "text-warn" : ""}`}
      title={full ? tx("Limit reached: close one to open another") : undefined}
    >
      {n}/{max} {what}
    </span>
  );
}

// The strip along the foot of every page from md: the machine, the integrations, the load, the
// system's use (out of the top bar, which keeps to navigation and what waits) and the two
// shortcuts worth remembering. One glass frame whose controls are the top bar's 32px groups
//; the keys go first when room runs short, then the tracks, then the plans' figures.
// A min height and wrapping between controls, so larger text grows it, never clips it. Not
// mounted below md, so a phone page reads nothing for a strip it never shows.
export function StatusBar() {
  const palette = usePalette();
  if (useNarrow()) return null;
  return (
    <footer className="flex min-h-9 min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 whitespace-nowrap border-t border-glass-line bg-glass px-2 py-0.5 text-xs text-ink-2 backdrop-blur-md">
      <MachineSwitch />
      <Connections />
      <TerminalLoad />
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
        <SystemBar />
        <span className="hidden items-center gap-3 pe-1 min-[1920px]:flex">
          <span>
            <kbd className="font-sans text-ink">{shortcut("K")}</kbd> {tx("Search")}
          </span>
          <span>
            <kbd className="font-sans text-ink">{shortcut(".", { shift: true })}</kbd> {tx("Next")}
          </span>
        </span>
        {palette && (
          <Tip label={tx("Keyboard shortcuts")}>
            <button
              type="button"
              className="btn-ghost hidden size-6 justify-center p-0 lg:inline-flex"
              aria-label={tx("Keyboard shortcuts")}
              onClick={palette.shortcuts}
            >
              <Icon name="question" size={13} />
            </button>
          </Tip>
        )}
      </span>
    </footer>
  );
}
