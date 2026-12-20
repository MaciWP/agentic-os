import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { currentMachine } from "../../machine.ts";
import { errorText } from "../../ui.tsx";
import { useMachines } from "../machines/queries.ts";
import { HarnessMark } from "../terminals/harness.tsx";
import { HostBlock, Meter, macFigures, workerFigures, workerState } from "./hosts.tsx";
import { openSystem } from "./open.ts";
import { ORPHANS_BAR_MS, useOrphans } from "./orphans.tsx";
import { barFigures, MEMORY_SHORT, memoryShort, TONE_TEXT, worstFigure } from "./pc-text.ts";
import {
  LEVEL_FILL,
  LEVEL_TEXT,
  type Level,
  levelOf,
  levelText,
  pct,
  planStale,
  quietPlan,
  type Sub,
  subscriptions,
  windowName,
} from "./plan-text.ts";
import { hubSystemOptions, type SystemSnapshot } from "./queries.ts";

// The status bar's system groups, each a door to its dialog, in one glass frame: the
// subscriptions (a button per subscription with a bar and a percent per window), the Mac (CPU and RAM in percent from 1700 px, the worst figure
// below it, swap or disk only when they worry), each worker from the hub's probe (whether it
// answers, CPU and RAM), the processes left without a terminal (only when there are some) and
// the awake mark. A machine's figure is a percent; a quota window, its bar and its percent.
// The bar reads the hub whatever machine the tab works on.

// What a subscription shows: a bar and its percent for each window, the
// session's first, then the week's; "used up" when a window is, "—" with no reading. A window
// off or renewed since its reading keeps its place, empty and "—". Each window's level gives
// its bar's fill and its figure's colour; `tone` is the whole button's.
type SubWindow = { minutes: number; share: number; text: string; level: Level };
export function subFigure(
  sub: Sub,
  now: number,
): { windows: SubWindow[]; text: string; tone: "ok" | "warn" | "bad" | "quiet" } {
  const { plan } = sub;
  if ("error" in plan)
    return { windows: [], text: "—", tone: quietPlan(sub.agent, plan) ? "quiet" : "warn" };
  const ws = plan.windows.toSorted((a, b) => a.minutes - b.minutes);
  if (ws.some((w) => levelOf(w, now) === "full"))
    return { windows: [], text: tx("used up"), tone: "bad" };
  const windows = ws.slice(0, 2).map((w) => {
    const level = levelOf(w, now);
    const valid = level !== "off" && level !== "renewed" && w.percent !== null;
    return {
      minutes: w.minutes,
      share: valid ? Math.min(100, w.percent ?? 0) : 0,
      text: valid ? pct(w.percent) : "—",
      level,
    };
  });
  const top = Math.max(...ws.map((w) => w.percent ?? 0));
  const tone = top >= 90 ? "bad" : top >= 70 || planStale(plan, now) ? "warn" : "ok";
  return { windows, text: windows.map((w) => w.text).join(" · ") || "—", tone };
}

// One window's upright bar, as full as its percent; a sliver shows even at 0 so it reads as a
// bar. Hidden from a screen reader: the button's name says every window in words.
function WindowBar({ w }: { w: SubWindow }) {
  return (
    <span aria-hidden className="flex h-3 w-1 items-end rounded-[1px] bg-line">
      <span
        className={`w-full rounded-[1px] ${LEVEL_FILL[w.level]}`}
        style={{ height: `${Math.max(w.share, 8)}%` }}
      />
    </span>
  );
}

// What a screen reader hears for one subscription: every window in words.
function subLabel(sub: Sub, now: number): string {
  const { plan } = sub;
  const name = sub.group ? `Antigravity ${sub.name}` : sub.name;
  if ("error" in plan) return tx("{name}: no reading", { name });
  const parts = plan.windows.map((w) => `${windowName(w.minutes)} ${levelText(w, now)}`);
  if (planStale(plan, now)) parts.push(tx("old reading"));
  // The pool's name comes from the harness (agy's "Claude and GPT models"): only the sentence
  // around it is the app's.
  return tx("{name}: {windows}", { name, windows: parts.join(", ") });
}

const FIGURE_TONE = { ok: "", warn: "text-warn", bad: "text-bad", quiet: "" } as const;

function Subscriptions({ s, now }: { s: SystemSnapshot; now: number }) {
  return (
    <ul aria-label={tx("Subscriptions")} className="bar-seg">
      {subscriptions(s).map((sub) => {
        const f = subFigure(sub, now);
        const label = subLabel(sub, now);
        return (
          <li key={sub.key}>
            <button
              type="button"
              aria-label={label}
              title={label}
              onClick={() => openSystem("subs", sub.key)}
              className={`bar-item gap-1.5 px-1.5 text-xs tabular-nums ${f.tone === "quiet" ? "opacity-50" : ""}`}
            >
              <HarnessMark kind={sub.agent} />
              {/* Antigravity's two pools share its mark: their names show where there is room,
                  the hover names them below it. */}
              {sub.group && (
                <span data-i18n="server" className="hidden text-ink-2 min-[1700px]:inline">
                  {sub.name.split(" ")[0]}
                </span>
              )}
              {f.windows.length === 0 ? (
                <span className={FIGURE_TONE[f.tone]}>{f.text}</span>
              ) : (
                f.windows.map((w) => (
                  <span key={w.minutes} className="inline-flex items-center gap-1">
                    <WindowBar w={w} />
                    <span className={LEVEL_TEXT[w.level]}>{w.text}</span>
                  </span>
                ))
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Mac({ s }: { s: SystemSnapshot }) {
  const m = s.machine;
  const short = memoryShort(s);
  const paused = s.paused?.length ?? 0;
  const notes = [
    ...(short ? [MEMORY_SHORT[short]] : []),
    ...(paused ? [tx("{n} paused until memory eases", { n: paused })] : []),
    ...(s.app.hostStale ? [tx("PTY host on old code")] : []),
  ];
  const all = m ? barFigures(m) : [];
  const worst = m ? worstFigure(m) : null;
  // Swap and disk only when they worry; the dialog keeps them otherwise.
  const extra = all.filter((f) => (f.key === "swap" || f.key === "disk") && f.tone !== "ok");
  // From a tab on a worker, the dialog's Computer view shows that worker, not the Mac.
  const away = currentMachine !== "";
  const label = [
    "Mac",
    ...all.map((f) => `${f.label} ${f.value}${f.sub ? ` (${f.sub})` : ""}`),
    ...notes,
    ...(away ? [tx("Switch this tab to the Mac to see its detail")] : []),
  ].join(" · ");
  return (
    <HostBlock
      name="Mac"
      dot="bg-ok"
      label={label}
      onOpen={away ? undefined : () => openSystem("pc")}
    >
      {m && macFigures(m).map((f) => <Meter key={f.key} f={f} className={WIDE_ONLY} />)}
      {extra.map((f) => (
        <span key={f.key} className={`hidden min-[1700px]:inline ${TONE_TEXT[f.tone]}`}>
          {f.label} {f.value}
        </span>
      ))}
      {worst && (
        <span className={`min-[1700px]:hidden ${TONE_TEXT[worst.tone]}`}>
          {worst.label} {worst.value}
        </span>
      )}
      {(short || paused > 0) && (
        <span className={short === "critical" ? "text-bad" : "text-warn"}>
          {paused > 0 ? tx("{n} paused", { n: paused }) : tx("short of memory")}
        </span>
      )}
    </HostBlock>
  );
}

// Each worker the hub drives, from its probe: whether it answers, then its CPU and RAM. Opens
// the dialog's tab for it; the machine switch is what moves the tab there.
function Workers() {
  const q = useMachines();
  if (q.isError && !q.data)
    return <span className="text-bad text-xs">{tx("Machines unavailable")}</span>;
  return q.data?.machines.map((m) => {
    const state = workerState(m);
    const figures = workerFigures(m.load);
    const label = [
      m.label,
      state.words ?? "",
      ...(figures ?? []).map((f) => `${f.label} ${f.value}`),
      m.online ? "" : (m.error ?? ""),
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <HostBlock
        key={m.id}
        name={m.label}
        dot={state.dot}
        label={label}
        onOpen={() => openSystem("machines", m.id)}
      >
        {state.words && <span className={state.tone}>{state.words}</span>}
        {figures?.map((f) => (
          <Meter key={f.key} f={f} className={f.key === "cpu" ? "" : WIDE_ONLY} />
        ))}
      </HostBlock>
    );
  });
}

const WIDE_ONLY = "hidden min-[1700px]:inline";

function Orphans({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <button
      type="button"
      onClick={() => openSystem("pc", "processes")}
      className="bar-btn gap-1 border-warn/40 text-xs text-warn tabular-nums"
    >
      <Icon name="warning" size={13} />
      {n === 1 ? tx("1 without a terminal") : tx("{n} without a terminal", { n })}
    </button>
  );
}

export function SystemBar() {
  const q = useQuery(hubSystemOptions);
  const orphans = useOrphans(ORPHANS_BAR_MS);
  if (q.isError && !q.data) return <p className="text-bad">{tx("System unavailable")}</p>;
  if (!q.data) return null;
  return (
    <BarView
      s={q.data}
      now={Date.now()}
      orphans={orphans.data?.orphans?.length ?? 0}
      error={q.isError ? errorText(q.error) : null}
      workers={<Workers />}
    />
  );
}

// `error`: the last poll failed; the reading shown is the one before, dimmed. `workers`: the
// workers' blocks, which read their own query.
export function BarView({
  s,
  now,
  orphans,
  error = null,
  workers = null,
}: {
  s: SystemSnapshot;
  now: number;
  orphans: number;
  error?: string | null;
  workers?: ReactNode;
}) {
  return (
    <div
      title={error ? tx("Not updated: {error}", { error }) : undefined}
      className={`flex min-w-0 flex-wrap items-center justify-end gap-2 ${error ? "opacity-50" : ""}`}
    >
      <Subscriptions s={s} now={now} />
      <Mac s={s} />
      {workers}
      <Orphans n={orphans} />
      {s.awake.screen ? (
        <span className="text-ok" title={tx("The screen does not lock")}>
          <Icon name="screen" size={14} />
        </span>
      ) : (
        s.awake.held && (
          <span className="text-ok" title={tx("The Mac stays awake")}>
            <Icon name="awake" size={14} />
          </span>
        )
      )}
    </div>
  );
}
