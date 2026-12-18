import type { ReactNode } from "react";
import { clockTime } from "../../format.ts";
import { plural, t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { InlineError } from "../../ui.tsx";
import type { DesktopPermission } from "../alerts/desktop.ts";
import { usageText } from "../monitor/parts.tsx";
import { memText } from "../monitor/queries.ts";
import { type RendererChoice, type RendererState, softwareGl } from "../terminals/renderer.ts";
import type { Usage } from "./plan-text.ts";
import type { ScreenChoice, SystemSnapshot } from "./queries.ts";

// `title` null: inside a card that already names it.
export function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      {title !== null && (
        <h3 className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">{title}</h3>
      )}
      {children}
    </section>
  );
}

export function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-[12px]">
      <span className="min-w-0 truncate text-ink">{label}</span>
      <span className="shrink-0 text-ink-2 tabular-nums">{value}</span>
    </div>
  );
}

// What the memory guard holds stopped while the Mac is short of memory (the server's
// machine/guard.ts). It runs again by itself; the button is for the owner who would rather not wait.
export function PausedSection({
  paused,
  pending,
  error,
  onResume,
}: {
  // A server from before the guard sends none.
  paused: SystemSnapshot["paused"] | undefined;
  pending: boolean;
  error: string | null;
  onResume: () => void;
}) {
  if (!paused?.length) return null;
  return (
    <Section title={tx("Paused: memory is short ({n})", { n: paused.length })}>
      <p className="text-[12px] text-ink-2">
        {tx(
          "Stopped, not closed, so they stop growing. They run again by themselves when memory eases; a test that was mid-run may then fail on its timeout.",
        )}
      </p>
      <ul aria-label={tx("Paused processes")} className="flex flex-col gap-1">
        {paused.map((p) => (
          // The name wraps, never cut: its end says which command was stopped.
          <li key={p.key} className="flex items-baseline justify-between gap-3 text-[12px]">
            <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{p.label}</span>
            <span className="shrink-0 text-ink-2 tabular-nums">
              {tx("{memory} · since {time}", {
                memory: memText(p.mb * 1024),
                time: clockTime(p.pausedAt),
              })}
            </span>
          </li>
        ))}
      </ul>
      {error && (
        <InlineError className="text-[12px]">{tx("Not resumed: {error}", { error })}</InlineError>
      )}
      <button type="button" className="btn self-start" disabled={pending} onClick={onResume}>
        {pending ? tx("Resuming…") : tx("Resume now")}
      </button>
    </Section>
  );
}

export const usageOr = (u: Usage | null | { cpu: number | null; rssKb: number | null }) =>
  (u && usageText(u.cpu, u.rssKb)) ?? tx("not found");

// What the line opens: the app, each running terminal, the subscription and the sleep guard.
const SCREEN_CHOICES: { choice: ScreenChoice; label: string }[] = [
  { choice: 60, label: "1 h" },
  { choice: 120, label: "2 h" },
  { choice: 240, label: "4 h" },
  { choice: null, label: tx("No limit") },
];

// The screen lock a managed Mac puts after some idle minutes: held off for a time, or while
// agents work when the config says so.
export function ScreenRow({
  screen,
  pending,
  error,
  onScreen,
}: {
  screen: SystemSnapshot["awake"]["screen"];
  pending: boolean;
  error: string | null;
  onScreen: (choice: ScreenChoice) => void;
}) {
  const state = !screen
    ? tx("The screen locks by itself after a few idle minutes on the Mac.")
    : screen.auto
      ? tx("Active while an agent is working.")
      : screen.until
        ? tx("Active until {time}.", { time: clockTime(screen.until) })
        : tx("Active until you remove it.");
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex items-center gap-1.5 font-medium text-[12px] text-ink">
        <Icon name="screen" size={14} />
        {tx("Do not lock the screen")}
      </p>
      <p className={`text-[12px] ${screen ? "text-ok" : "text-ink-2"}`}>{state}</p>
      <div className="flex flex-wrap gap-1.5">
        {SCREEN_CHOICES.map(({ choice, label }) => (
          <button
            key={label}
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => onScreen(choice)}
          >
            {label}
          </button>
        ))}
        {screen && !screen.auto && (
          <button type="button" className="btn" disabled={pending} onClick={() => onScreen(false)}>
            {tx("Remove")}
          </button>
        )}
      </div>
      {error && <p className="text-[12px] text-bad">{tx("Not changed: {error}.", { error })}</p>}
      <p className="text-[11px] text-ink-2">
        {tx("Keeps the screen on. Lock it by hand with ⌃⌘Q when you leave.")}
      </p>
    </div>
  );
}

const RENDERER_CHOICES: { choice: RendererChoice; label: string }[] = [
  { choice: "auto", label: tx("Automatic") },
  { choice: "gpu", label: tx("Forced GPU") },
  { choice: "dom", label: "CPU" },
];

// Who draws this page's terminals, switched live to compare what each costs.
const terminals = (n: number) => plural(n, { one: "{n} terminal", other: "{n} terminals" });

export function RendererRow({
  state,
  onChoose,
}: {
  state: RendererState;
  onChoose: (choice: RendererChoice) => void;
}) {
  const { choice, gpuName, onGpu, total } = state;
  const emulated = gpuName !== null && softwareGl(gpuName);
  const now =
    total === 0
      ? tx("No terminal open in this tab.")
      : onGpu === 0
        ? tx("Now: CPU on {terminals}.", { terminals: terminals(total) })
        : tx("Now: GPU on {n} of {terminals}.", { n: onGpu, terminals: terminals(total) });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        {RENDERER_CHOICES.map((c) => (
          <button
            key={c.choice}
            type="button"
            aria-pressed={choice === c.choice}
            className={`btn ${choice === c.choice ? "bg-[var(--selected)] text-ink" : ""}`}
            onClick={() => onChoose(c.choice)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <p className="text-[12px] text-ink">{now}</p>
      <p className="truncate text-[11px] text-ink-2" title={gpuName ?? undefined}>
        {gpuName === null
          ? tx("This browser has no WebGL2: it always draws on the CPU.")
          : `GPU: ${gpuName}`}
      </p>
      {emulated && choice === "auto" && (
        <p className="text-[12px] text-ink-2">
          {tx("This browser's GPU is emulated by the CPU: Automatic draws on the CPU.")}
        </p>
      )}
      {emulated && choice === "gpu" && (
        <p className="text-[12px] text-warn">
          {tx("With an emulated GPU, “Forced GPU” can use several cores.")}
        </p>
      )}
      <p className="text-[11px] text-ink-2">
        {tx(
          "Saved in this browser. To compare, check the tab's CPU in the browser's task manager (⇧Esc).",
        )}
      </p>
    </div>
  );
}

const DESKTOP_STATE: Record<Exclude<DesktopPermission, "default">, string> = {
  granted: tx("On: macOS notifies you when the app is not in front."),
  denied: tx(
    "Chrome has them blocked. Turn them on in the icon left of the address bar (Notifications) and in System Settings → Notifications → Google Chrome.",
  ),
  unsupported: tx("This browser does not allow system notifications."),
};

export function DesktopRow({
  permission,
  onAsk,
}: {
  permission: DesktopPermission;
  onAsk: () => void;
}) {
  return permission === "default" ? (
    <div className="flex flex-col items-start gap-1.5">
      <p className="text-[12px] text-ink-2">
        {tx(
          "To find out while another app is in front: macOS notifies you when an agent needs you or something finishes.",
        )}
      </p>
      <button type="button" className="btn" onClick={onAsk}>
        {tx("Turn on system notifications")}
      </button>
    </div>
  ) : (
    <p className={`text-[12px] ${permission === "granted" ? "text-ok" : "text-ink-2"}`}>
      {DESKTOP_STATE[permission]}
    </p>
  );
}
