import type { ReactNode } from "react";
import { clockTime, plural, relativeTime } from "../../format.ts";
import { Icon } from "../../icons.tsx";
import type { DesktopPermission } from "../alerts/desktop.ts";
import { usageText } from "../monitor/parts.tsx";
import { type RendererChoice, type RendererState, softwareGl } from "../terminals/renderer.ts";
import {
  type Agent,
  dayTime,
  pct,
  planStale,
  renewed,
  resetAt,
  type Usage,
  windowName,
} from "./plan-text.ts";
import type { LimitWindow, PlanUsage, ScreenChoice, SystemSnapshot } from "./queries.ts";

export function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">{title}</h3>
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

export const usageOr = (u: Usage | null | { cpu: number | null; rssKb: number | null }) =>
  (u && usageText(u.cpu, u.rssKb)) ?? "not found";

const NO_SOURCE: Record<Agent, string> = {
  claude: "No data: open a Claude session",
  codex: "No data: open a Codex session",
  grok: "No data: Grok does not store its limits locally",
};
const BAD_DATA: Record<Agent, string> = {
  claude: "No data: Claude's saved usage cannot be read",
  codex: "No data: Codex stores its limits in another format",
  grok: "No data: Grok does not store its limits locally",
};

export function PlanRows({ agent, plan, now }: { agent: Agent; plan: PlanUsage; now: number }) {
  if ("error" in plan)
    return (
      <p className={`text-[12px] ${agent === "grok" ? "text-ink-2" : "text-warn"}`}>
        {(plan.error === "no_source" ? NO_SOURCE : BAD_DATA)[agent]}
      </p>
    );
  const row = (w: LimitWindow) => {
    if (renewed(w.resetAt, now)) return "renewed · no new data yet";
    const at = resetAt(
      w.resetAt,
      w.minutes <= 1440 ? clockTime : (iso) => dayTime.format(new Date(iso)),
    );
    const when = at && (w.minutes <= 1440 ? `at ${at}` : `on ${at}`);
    return `${pct(w.percent)}${when ? ` · renews ${when}` : ""}`;
  };
  return (
    <>
      {plan.windows.map((w) => (
        <Row key={w.minutes} label={windowName(w.minutes)} value={row(w)} />
      ))}
      <p className={`text-[11px] ${planStale(plan, now) ? "text-warn" : "text-ink-2"}`}>
        Updated {relativeTime(plan.updatedAt, now)}
      </p>
    </>
  );
}

// What the line opens: the app, each running terminal, the subscription and the sleep guard.
const SCREEN_CHOICES: { choice: ScreenChoice; label: string }[] = [
  { choice: 60, label: "1 h" },
  { choice: 120, label: "2 h" },
  { choice: 240, label: "4 h" },
  { choice: null, label: "No limit" },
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
    ? "The screen locks by itself after a few idle minutes on the Mac."
    : screen.auto
      ? "Active while an agent is working."
      : screen.until
        ? `Active until ${clockTime(screen.until)}.`
        : "Active until you remove it.";
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex items-center gap-1.5 font-medium text-[12px] text-ink">
        <Icon name="screen" size={14} />
        Do not lock the screen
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
            Remove
          </button>
        )}
      </div>
      {error && <p className="text-[12px] text-bad">Not changed: {error}.</p>}
      <p className="text-[11px] text-ink-2">
        Keeps the screen on. Lock it by hand with ⌃⌘Q when you leave.
      </p>
    </div>
  );
}

const RENDERER_CHOICES: { choice: RendererChoice; label: string }[] = [
  { choice: "auto", label: "Automatic" },
  { choice: "gpu", label: "Forced GPU" },
  { choice: "dom", label: "CPU" },
];

// Who draws this page's terminals, switched live to compare what each costs.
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
      ? "No terminal open in this tab."
      : onGpu === 0
        ? `Now: CPU on ${plural(total, "terminal", "terminals")}.`
        : `Now: GPU on ${onGpu} of ${plural(total, "terminal", "terminals")}.`;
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
          ? "This browser has no WebGL2: it always draws on the CPU."
          : `GPU: ${gpuName}`}
      </p>
      {emulated && choice === "auto" && (
        <p className="text-[12px] text-ink-2">
          This browser's GPU is emulated by the CPU: Automatic draws on the CPU.
        </p>
      )}
      {emulated && choice === "gpu" && (
        <p className="text-[12px] text-warn">
          With an emulated GPU, “Forced GPU” can use several cores.
        </p>
      )}
      <p className="text-[11px] text-ink-2">
        Saved in this browser. To compare, check the tab's CPU in the browser's task manager (⇧Esc).
      </p>
    </div>
  );
}

const DESKTOP_STATE: Record<Exclude<DesktopPermission, "default">, string> = {
  granted: "On: macOS notifies you when the app is not in front.",
  denied:
    "Chrome has them blocked. Turn them on in the icon left of the address bar (Notifications) and in System Settings → Notifications → Google Chrome.",
  unsupported: "This browser does not allow system notifications.",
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
        To find out while another app is in front: macOS notifies you when an agent needs you or
        something finishes.
      </p>
      <button type="button" className="btn" onClick={onAsk}>
        Turn on system notifications
      </button>
    </div>
  ) : (
    <p className={`text-[12px] ${permission === "granted" ? "text-ok" : "text-ink-2"}`}>
      {DESKTOP_STATE[permission]}
    </p>
  );
}
