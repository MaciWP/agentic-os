import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { AiSection } from "../ai/ai-section.tsx";
import { HarnessMark } from "../terminals/harness.tsx";
import type { TerminalInfo } from "../terminals/queries.ts";
import { closeSystem } from "./open.ts";
import {
  type Agent,
  LEVEL_FILL,
  LEVEL_TEXT,
  levelOf,
  levelText,
  paceText,
  planStale,
  quietPlan,
  renewed,
  type Sub,
  subscriptions,
  whenText,
  windowName,
} from "./plan-text.ts";
import type { LimitWindow, PlanUsage, SystemSnapshot } from "./queries.ts";

// The Subscriptions dialog: a card per subscription (each harness, each of agy's groups) and the
// local model, every window with its percent, its reset and its pace. The reading's age is on
// each card, amber once it is old; a missing reading says why, never a zero.

const NO_SOURCE: Record<Agent, string> = {
  claude: tx("No reading yet: Claude writes it during a session."),
  codex: tx("No reading: Codex is not installed or not signed in."),
  grok: tx("Grok shows its usage only inside a session (/usage), so it cannot be read here."),
  agy: tx("No reading: sign in to Antigravity by running agy."),
};
const BAD_DATA: Record<Agent, string> = {
  claude: tx("Claude's saved usage cannot be read."),
  codex: tx("Codex reported its limits in another format."),
  grok: tx("Grok reported its limits in another format."),
  agy: tx("Antigravity reported its limits in another format."),
};

export function planError(agent: Agent, plan: PlanUsage & { error: string }): string {
  if (plan.error === "reading") return tx("Reading its limits…");
  if (plan.error === "failed")
    return tx("The last reading failed; it is tried again within a minute.");
  return (plan.error === "no_source" ? NO_SOURCE : BAD_DATA)[agent];
}

// A bar filled to the percent, coloured by how near the limit it is; the figure beside it says
// the same in words.
export function Meter({ w, now, label }: { w: LimitWindow; now: number; label: string }) {
  const level = levelOf(w, now);
  const value = level === "off" || level === "renewed" ? 0 : Math.min(100, w.percent ?? 0);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native <meter> takes its colours from the engine (WebKit's optimum/suboptimum), not the level tokens.
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      aria-valuetext={levelText(w, now)}
      className="h-1.5 overflow-hidden rounded-full bg-line"
    >
      <div className={`h-full rounded-full ${LEVEL_FILL[level]}`} style={{ width: `${value}%` }} />
    </div>
  );
}

function WindowRow({ w, now, sub }: { w: LimitWindow; now: number; sub: string }) {
  const level = levelOf(w, now);
  const name = windowName(w.minutes);
  const reset =
    level === "off"
      ? tx("Off while the week is used up")
      : level === "renewed"
        ? tx("Renewed: no reading since")
        : w.resetAt
          ? tx("Renews {when}", { when: whenText(w.resetAt, now) })
          : tx("Not started");
  const pace = paceText(w, now);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-ink-2">{name}</span>
        <span className={`font-semibold tabular-nums ${LEVEL_TEXT[level]}`}>
          {levelText(w, now)}
        </span>
      </div>
      <Meter w={w} now={now} label={`${sub} · ${name}`} />
      <p className="text-2xs text-ink-2 tabular-nums">
        {reset}
        {pace && ` · ${pace}`}
      </p>
    </div>
  );
}

// A card of the dialogs' grid: an `h3` head and what follows; `id` lets a door scroll to it.
export function Card({
  title,
  aside,
  children,
  id,
  lit = false,
  label,
}: {
  title: ReactNode;
  // The card's name for a title that is not plain text.
  label?: string;
  aside?: ReactNode;
  children: ReactNode;
  id?: string;
  lit?: boolean;
}) {
  return (
    <section
      id={id}
      aria-label={label ?? (typeof title === "string" ? title : undefined)}
      className={`flex min-w-0 flex-col gap-3 rounded-lg border bg-bg p-3 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)] ${lit ? "border-ink-2" : "border-line"}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="flex min-w-0 items-center gap-1.5 font-semibold text-ui text-ink">
          {title}
        </h3>
        {aside && <span className="ml-auto shrink-0 text-2xs text-ink-2">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

const sessionsText = (n: number) =>
  n === 0 ? tx("No session open") : n === 1 ? tx("1 session open") : tx("{n} sessions open", { n });

function SubCard({
  sub,
  now,
  sessions,
  lit,
}: {
  sub: Sub;
  now: number;
  sessions: number;
  lit: boolean;
}) {
  const { plan } = sub;
  const stale = planStale(plan, now);
  const quiet = "error" in plan && quietPlan(sub.agent, plan);
  const aside =
    "error" in plan ? null : (
      <span className={stale ? "text-warn" : undefined}>
        {sub.group ? "Antigravity · " : ""}
        {plan.plan ? `${plan.plan} · ` : ""}
        {stale
          ? tx("old reading, {when}", { when: relativeTime(plan.updatedAt, now) })
          : relativeTime(plan.updatedAt, now)}
      </span>
    );
  const title = (
    <>
      <HarnessMark kind={sub.agent} />
      <span className="truncate" title={sub.group ?? sub.name}>
        {sub.name}
      </span>
    </>
  );
  // A row of one list: who and how fresh on the left, its windows in two columns that line up
  // from row to row (round 10, 12-14: read at a glance, no tall empty cards).
  return (
    <section
      id={`sub-${sub.key}`}
      aria-label={sub.group ? `${sub.name} (Antigravity)` : sub.name}
      className={`grid min-w-0 gap-x-6 gap-y-2 px-3 py-3 md:grid-cols-[12rem_minmax(0,1fr)] ${lit ? "bg-white/[0.05]" : ""}`}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="flex min-w-0 items-center gap-1.5 font-semibold text-ui text-ink">
          {title}
        </h3>
        {aside && <p className="truncate text-2xs text-ink-2">{aside}</p>}
        <p className="text-2xs text-ink-2">{sessionsText(sessions)}</p>
      </div>
      {"error" in plan ? (
        <p className={`self-center text-xs ${quiet ? "text-ink-2" : "text-warn"}`}>
          {planError(sub.agent, plan)}
        </p>
      ) : (
        <div className="grid min-w-0 gap-x-6 gap-y-3 sm:grid-cols-2">
          {plan.windows.map((w) => (
            <WindowRow key={`${w.group ?? ""}${w.minutes}`} w={w} now={now} sub={sub.name} />
          ))}
        </div>
      )}
    </section>
  );
}

// What needs the user before the cards: a window used up or past 90 %, in words.
export function limitAlerts(subs: Sub[], now: number): string[] {
  return subs.flatMap((sub) =>
    "error" in sub.plan
      ? []
      : sub.plan.windows.flatMap((w) => {
          const level = levelOf(w, now);
          if (level !== "full" && level !== "bad") return [];
          const window = windowName(w.minutes);
          const when = w.resetAt && !renewed(w.resetAt, now) ? whenText(w.resetAt, now) : null;
          if (level === "full")
            return [
              when
                ? tx("{sub}: {window} used up. It renews {when}.", {
                    sub: sub.name,
                    window,
                    when,
                  })
                : tx("{sub}: {window} used up.", { sub: sub.name, window }),
            ];
          return [
            tx("{sub}: {window} at {n} %.", {
              sub: sub.name,
              window,
              n: Math.round(w.percent ?? 0),
            }),
          ];
        }),
  );
}

export function SubscriptionsView({
  s,
  now,
  terminals,
  focus,
  ai = <AiSection frame={Card} />,
}: {
  s: SystemSnapshot;
  now: number;
  terminals: TerminalInfo[];
  focus: string | null;
  // The local model's card, which reads its own data; tests leave it out.
  ai?: ReactNode;
}) {
  const subs = subscriptions(s);
  const running = terminals.filter((t) => t.state === "running");
  const alerts = limitAlerts(subs, now);
  const grid = useRef<HTMLDivElement>(null);
  // A door that named a card (a bar button) brings it into view.
  useEffect(() => {
    if (!focus) return;
    const card = grid.current?.querySelector(`[id="sub-${CSS.escape(focus)}"]`);
    card?.scrollIntoView({ block: "nearest" });
  }, [focus]);
  return (
    <div className="flex flex-col gap-3 p-4">
      {alerts.length > 0 && (
        <ul
          aria-label={tx("Limits")}
          className="flex flex-col gap-1 rounded-lg border border-bad/40 bg-bad/5 px-3 py-2 text-xs text-ink"
        >
          {alerts.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      <div
        ref={grid}
        className="flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-bg shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]"
      >
        {subs.map((sub) => (
          <SubCard
            key={sub.key}
            sub={sub}
            now={now}
            sessions={running.filter((t) => t.harness === sub.agent).length}
            lit={focus === sub.key || (focus === sub.agent && sub.group === null)}
          />
        ))}
      </div>
      {ai}
      <p className="text-2xs text-ink-2">
        {tx(
          "Each harness reports its own use; the app reads it, never your account. The pace is what the window added over the last hour (the last day for the week).",
        )}{" "}
        <Link to="/usage" onClick={closeSystem} className="text-primary hover:underline">
          {tx("Usage page")}
        </Link>
      </p>
    </div>
  );
}
