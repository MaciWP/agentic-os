import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect } from "react";
import { clockTime } from "../../format.ts";
import { t } from "../../i18n.ts";
import { createStore } from "../../store.ts";
import { renewed } from "../system/plan-text.ts";
import { hubSystemOptions } from "../system/queries.ts";
import { useScreenText } from "./ask-card.tsx";
import {
  cacheTone,
  contextTone,
  HUD_LIMITS,
  type Hud,
  hudOf,
  type Tone,
  windowTone,
} from "./hud.ts";
import { useOnScreen } from "./reader.tsx";

// The hud's figures move by the minute: one screen read every 10 s while the strip is on screen.
export const HUD_POLL_MS = 10_000;

// The hud's sections, in the terminal's order. A figure belongs to one.
type Section = "session" | "work" | "context" | "limits";
const SECTION_NAME: Record<Section, string> = {
  session: t("Session"),
  work: t("Work"),
  context: t("Context"),
  limits: t("Limits"),
};
// Below which width of the box a figure leaves the bar; "More" lists them all at any width.
const LEAVES = {
  40: "@max-[40rem]:hidden",
  34: "@max-[34rem]:hidden",
  24: "@max-[24rem]:hidden",
} as const;

export type Figure = {
  key: string;
  section: Section;
  // None: the value names itself (the work in hand).
  label?: string;
  value: string;
  tone: Tone;
  // 0-100: drawn as a small bar before the value.
  gauge?: number;
  // What must not be missed (a full context, a cold cache, a window about to fill): bold.
  loud?: boolean;
  trail?: string;
  title?: string;
  // Not in the bar at all: read in "More" and in the context card.
  aside?: boolean;
  leaves?: keyof typeof LEAVES;
  // The trail goes first as the box narrows.
  trailLeaves?: keyof typeof LEAVES;
};

// The subscription's windows are the account's, the same in every tile and in the status bar:
// they read in "More", and in the bar only when one is about to fill (round 12). A reading
// taken before its window renewed says nothing of the new one, as in the status bar.
export function figures(
  hud: Hud | null,
  windows: { minutes: number; percent: number | null; resetAt: string | null }[],
  now = Date.now(),
): Figure[] {
  const all: Figure[] = [];
  if (hud?.cache)
    all.push({
      key: "cache",
      section: "session",
      label: t("Cache"),
      value: hud.cache.cold ? t("cold") : hud.cache.text,
      tone: cacheTone(hud.cache),
      loud: hud.cache.cold,
      // In the bar only when it must be seen: cold, or about to be.
      aside: !hud.cache.cold && !hud.cache.soon,
      title: hud.cache.cold
        ? t("The prompt cache has expired: the next message pays for the whole context")
        : t("Time left before the prompt cache expires"),
    });
  if (hud?.cost)
    all.push({
      key: "cost",
      section: "session",
      label: t("Spent"),
      value: hud.cost,
      tone: "quiet",
      aside: true,
    });
  if (hud?.work)
    // Cut to the room it has: the whole of it on hover ("More" is hidden where it shows).
    all.push({
      key: "work",
      section: "work",
      value: hud.work,
      tone: "quiet",
      leaves: 40,
      title: hud.work,
    });
  if (hud?.context !== undefined)
    all.push({
      key: "context",
      section: "context",
      label: t("Context"),
      value: `${hud.context} %`,
      tone: contextTone(hud.context),
      gauge: hud.context,
      loud: hud.context >= HUD_LIMITS.contextWarn,
    });
  for (const w of windows) {
    if (w.percent === null || renewed(w.resetAt, now)) continue;
    const five = w.minutes === 300;
    const percent = Math.round(w.percent);
    const loud = percent >= HUD_LIMITS.high || Boolean(five && hud?.fullAt);
    all.push({
      key: five ? "five" : `w${w.minutes}`,
      section: "limits",
      label: five ? "5 h" : w.minutes === 10_080 ? t("Week") : `${Math.round(w.minutes / 60)} h`,
      value: `${percent} %`,
      tone: five && hud?.fullAt ? "bad" : windowTone(percent),
      gauge: percent,
      loud,
      aside: !loud,
      trail:
        five && hud?.fullAt
          ? t("full at {time}", { time: hud.fullAt })
          : w.resetAt && Date.parse(w.resetAt) > now
            ? t("resets {time}", { time: clockTime(w.resetAt) })
            : undefined,
      leaves: five ? 24 : 34,
      trailLeaves: 40,
    });
  }
  return all;
}

// A figure as four cells of a grid (label, gauge, value, trail), so a list of them lines up:
// the composer's "More" menu. The row carries the `tone-*` class.
export function FigureCells({ f }: { f: Figure }) {
  return (
    <>
      <span className="text-ink-2">{f.label}</span>
      <span
        aria-hidden
        className={f.gauge !== undefined ? "h-1 overflow-hidden rounded-full bg-white/12" : ""}
      >
        {f.gauge !== undefined && (
          <span
            className="block h-full rounded-full bg-[var(--tone)]"
            style={{ width: `${Math.max(4, Math.min(100, f.gauge))}%` }}
          />
        )}
      </span>
      <span className={`tone-ink text-right tabular-nums ${f.loud ? "font-semibold" : ""}`}>
        {f.value}
      </span>
      <span className="min-w-0 truncate text-ink-2">{f.trail}</span>
    </>
  );
}

export function FigureItem({
  f,
  bar = false,
  compact = false,
}: {
  f: Figure;
  bar?: boolean;
  // In the strip over the box (round 13): one row, the label small in capitals, a thin gauge,
  // the value in tabular figures. Same words in the same order, so the text reads as the row's.
  compact?: boolean;
}) {
  if (compact && f.label)
    return (
      <span
        className={`tone-${f.tone} inline-flex min-w-0 items-center gap-1.5 ${bar && f.leaves ? LEAVES[f.leaves] : ""}`}
        title={f.title}
      >
        <span className="shrink-0 text-[10px] text-ink-2 uppercase tracking-[0.07em]">
          {f.label}
        </span>
        {f.gauge !== undefined && (
          <span
            aria-hidden
            className="h-0.5 w-10 shrink-0 overflow-hidden rounded-full bg-white/10"
          >
            <span
              className="block h-full rounded-full bg-[var(--tone)]"
              style={{ width: `${Math.max(4, Math.min(100, f.gauge))}%` }}
            />
          </span>
        )}
        <span
          // Sans with tabular figures: mono spread "88 %" apart (round 10).
          className={`tone-ink shrink-0 text-[13px] tabular-nums ${f.loud ? "font-semibold" : "font-medium"}`}
        >
          {f.value}
        </span>
        {f.trail && (
          <span
            className={`min-w-0 truncate text-ink-2 ${bar && f.trailLeaves ? LEAVES[f.trailLeaves] : ""}`}
          >
            {f.trail}
          </span>
        )}
      </span>
    );
  return (
    <span
      className={`tone-${f.tone} inline-flex min-w-0 items-center gap-1.5 ${bar && f.leaves ? LEAVES[f.leaves] : ""}`}
      title={f.title}
    >
      {f.label && <span className="shrink-0 text-ink-2">{f.label}</span>}
      {f.gauge !== undefined && (
        <span aria-hidden className="h-1 w-7 shrink-0 overflow-hidden rounded-full bg-white/12">
          <span
            className="block h-full rounded-full bg-[var(--tone)]"
            style={{ width: `${Math.max(4, Math.min(100, f.gauge))}%` }}
          />
        </span>
      )}
      <span
        className={`tone-ink tabular-nums ${f.label ? "shrink-0" : "min-w-0 truncate"} ${f.loud ? "font-semibold" : ""}`}
      >
        {f.value}
      </span>
      {f.trail && (
        <span
          className={`min-w-0 truncate text-ink-2 ${bar && f.trailLeaves ? LEAVES[f.trailLeaves] : ""}`}
        >
          {f.trail}
        </span>
      )}
    </span>
  );
}

// The last figures read for each terminal, kept outside the strip: the xterm view unmounts the
// reader, and while an ask is open the strip that mounts on the way back reads no screen.
// A terminal with no figures has no entry: a read without the bar drops it, as `publishDrafts`
// drops an empty draft.
// ponytail: only terminals with figures stay, a few bytes each, cleared on reload; one closed
// while its bar showed stays too. Prune by the terminal list once the map passes a hundred entries.
export const lastHuds = createStore<ReadonlyMap<string, Hud>>(new Map());
export function keepHud(id: string, hud: Hud | null) {
  lastHuds.update((m) => {
    if (hud === null) {
      if (!m.has(id)) return m;
      const next = new Map(m);
      next.delete(id);
      return next;
    }
    return m.get(id) === hud ? m : new Map(m).set(id, hud);
  });
}
// A screen read while no ask is open. No read yet is no answer: it keeps the last good figures.
export function keepRead(id: string, paused: boolean, text: string | undefined) {
  if (!paused && text !== undefined) keepHud(id, hudOf(text));
}

// The hud's figures of a Claude terminal (cache, cost, work in hand, context, plan limits), read
// from its screen while `box` is on screen.
// `paused`: the agent asks something, or the terminal is being restarted. Its screen is not the
// hud's then and is not read (the reader's rule, reader-controls.tsx useMode); the last figures
// stay. A screen without the bar (another Claude view) gives no figures rather than old ones.
export function useHudFigures(
  id: string,
  paused: boolean,
  box: RefObject<HTMLElement | null>,
): Figure[] {
  const onScreen = useOnScreen(box);
  const text = useScreenText(id, onScreen && !paused, !paused, HUD_POLL_MS).data?.text;
  const read = hudOf(text);
  useEffect(() => keepRead(id, paused, text), [id, paused, text]);
  const hud = paused ? (lastHuds.get().get(id) ?? null) : read;
  // The plans from the hub: a tab on a worker never polls the worker's /api/system for them.
  const plan = useQuery(hubSystemOptions).data?.plans.claude;
  return figures(hud, hud && plan && "windows" in plan ? plan.windows : []);
}

// A Codex terminal's figures: the context its rollout gives (server codexRunning) and the Codex
// plan's 5-hour and week windows. Its screen has no hud to read.
export function useCodexFigures(context: number | undefined): Figure[] {
  const plan = useQuery(hubSystemOptions).data?.plans.codex;
  return figures(
    context === undefined ? null : { context },
    plan && "windows" in plan ? plan.windows : [],
  );
}

// The session's strip, the first row inside the composer's frame, right over what is typed
// (round 13): the model (`model`), the work in hand, and at the right what is only read:
// context and plan limits. Figures leave as the frame narrows (LEAVES, read from the frame's
// container); the box's "More" lists them all.
// `context`: wraps the context figure in the control that opens its breakdown.
export function HudBar({
  box,
  all,
  model,
  context,
}: {
  box: RefObject<HTMLDivElement | null>;
  all: Figure[];
  model?: ReactNode;
  context: (figure: ReactNode) => ReactNode;
}) {
  const shown = all.filter((f) => !f.aside);
  const of = (section: Section) => shown.filter((f) => f.section === section);
  const group = (section: Section, className: string, children: ReactNode) => (
    // biome-ignore lint/a11y/useSemanticElements: readings named by their section, not a form group
    <span
      role="group"
      aria-label={SECTION_NAME[section]}
      data-hud-section={section}
      className={className}
    >
      {children}
    </span>
  );
  const session = of("session");
  const work = of("work");
  const limits = of("limits");
  const inContext = of("context")[0];
  return (
    <div
      ref={box}
      data-hud
      data-reader-controls
      // What does not fit beside the model goes to a second row, never over it. No fill of its
      // own: it shares the frame's.
      className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-term-line/60 border-b px-3 py-1 text-2xs leading-5"
    >
      {model && group("session", "flex max-w-full min-w-0 items-center", model)}
      {work.length > 0 &&
        group(
          "work",
          `flex min-w-0 flex-[1_1_0] items-center ${LEAVES[40]}`,
          work.map((f) => <FigureItem key={f.key} f={f} />),
        )}
      <span className="ml-auto flex min-w-0 items-center gap-x-4 pl-2">
        {session.map((f) => (
          <FigureItem key={f.key} f={f} bar compact />
        ))}
        {inContext &&
          group("context", "flex items-center", context(<FigureItem f={inContext} compact />))}
        {limits.length > 0 &&
          group(
            "limits",
            `flex items-center gap-x-4 ${limits.every((f) => f.leaves === 24) ? LEAVES[24] : ""}`,
            limits.map((f) => <FigureItem key={f.key} f={f} bar compact />),
          )}
      </span>
    </div>
  );
}
