import { failedCode } from "../../../shared/terminals.ts";
import { plural, t as tr } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { spinRef, useRise } from "../../motion.ts";
import { HarnessLogo } from "./logos.tsx";
import { kindLabel, type TerminalInfo } from "./queries.ts";

export const STATE: Record<TerminalInfo["state"], { label: string; dot: string }> = {
  running: { label: tr("running"), dot: "bg-ok" },
  exited: { label: tr("closed"), dot: "bg-bad" },
  failed: { label: tr("failed"), dot: "bg-bad" },
  lost: { label: tr("lost"), dot: "bg-warn" },
  hibernated: { label: tr("hibernated"), dot: "bg-ink-2" },
};

// What a running agent is doing, as its harness records it (ADR 0008).
export const AGENT_STATE: Record<
  NonNullable<TerminalInfo["agent"]>["state"] & string,
  { label: string; dot: string }
> = {
  // The accent and a pulse, like a busy env: apart from a plain running terminal's steady green.
  working: { label: tr("working"), dot: "bg-primary motion-safe:animate-attention" },
  needs_you: { label: tr("needs you"), dot: "bg-warn" },
};

// What a terminal's colour and icon say, one phase for every surface (tile, header, rail,
// picker): working, a question for the user, done with its turn, plainly running, closed, or an
// error. A turn already looked at reads "idle" where the waits are at hand (`standingLabel`).
// `color` feeds the tile's band and header (`--phase`), `text` the icon.
// "hibernated": an agent at rest, stopped to free its memory; it wakes when typed to.
export type PhaseKey = "working" | "asks" | "turn" | "running" | "hibernated" | "exited" | "failed";
export type Phase = {
  key: PhaseKey;
  label: string;
  icon: IconName | null;
  color: string;
  text: string;
};
const PHASE: Record<PhaseKey, Omit<Phase, "key">> = {
  working: { label: tr("working"), icon: "spinner", color: "var(--accent)", text: "text-primary" },
  asks: { label: tr("question"), icon: "question", color: "var(--warn)", text: "text-warn" },
  turn: { label: tr("done"), icon: "done", color: "var(--ok)", text: "text-ok" },
  running: { label: tr("running"), icon: null, color: "var(--ink-2)", text: "text-ink-2" },
  hibernated: { label: tr("hibernated"), icon: null, color: "var(--line)", text: "text-ink-2" },
  // Red like an error, at the owner's choice: a closed terminal is never mistaken for a live one.
  exited: { label: tr("closed"), icon: null, color: "var(--bad)", text: "text-bad" },
  failed: { label: tr("error"), icon: "warning", color: "var(--bad)", text: "text-bad" },
};

// A running agent asks leave to run a tool: in its dialog, or through its hook, which also
// brings a subagent's while the agent itself works on.
const permitWaits = (t: TerminalInfo) =>
  t.state === "running" && (t.agent?.asks === "permission" || Boolean(t.agent?.permits?.length));
// What its pill says: "Permission", unless its own question waits too; the question leads then,
// as its phase's label does.
export const asksPermission = (t: TerminalInfo) => permitWaits(t) && t.agent?.asks !== "question";

// Only a subagent asks: the agent itself works on and no dialog is on its screen, so it is
// answered on its card in the tile (permission-card.tsx), never with keys.
export const subagentAsks = (t: TerminalInfo) =>
  t.state === "running" &&
  !t.agent?.asks &&
  Boolean(t.agent?.permits?.length) &&
  Boolean(t.agent?.permits?.every((p) => p.sub !== null));

export function phaseOf(t: TerminalInfo): Phase {
  const at = (key: PhaseKey, label?: string): Phase => ({
    key,
    ...PHASE[key],
    ...(label && { label }),
  });
  if (t.state === "running") {
    // A permission waits on the user whatever the agent does meanwhile: a subagent's holds
    // that subagent only, and the agent reads as working.
    if (permitWaits(t))
      return at(
        "asks",
        subagentAsks(t)
          ? tr("subagent asks permission")
          : t.agent?.asks === "question"
            ? undefined
            : tr("asks permission"),
      );
    if (t.agent?.state === "working") return at("working");
    if (t.agent?.state === "needs_you") return t.agent.asks ? at("asks") : at("turn");
    return at("running");
  }
  if (t.state === "hibernated") return at("hibernated");
  if (t.state === "exited" && !failedCode(t.exitCode)) return at("exited");
  if (t.state === "exited")
    return at("failed", tr("exited with code {code}", { code: String(t.exitCode) }));
  return at("failed", t.state === "lost" ? STATE.lost.label : undefined);
}

// Why a terminal waits for the user, from the most urgent: it broke, it asks, or it is done (its
// turn, or a plain exit). Its icon and colour are its phase's.
export const WAIT_KINDS = ["failed", "asks", "turn"] as const;
export type WaitKind = (typeof WAIT_KINDS)[number];
export function waitKindOf(t: TerminalInfo): WaitKind {
  const key = phaseOf(t).key;
  return key === "asks" || key === "failed" ? key : "turn";
}
export type WaitCount = Record<WaitKind, number>;
// Restart and hibernate ask first only when they would cut a turn in progress; `question` is
// the whole sentence, translated by the caller; `ask` is the browser's confirm, a parameter so a
// test can answer it.
export function goesAhead(
  working: boolean,
  question: string,
  ask: (message: string) => boolean = (m) => window.confirm(m),
): boolean {
  return !working || ask(question);
}
// A wait count in the words every surface uses ("2 questions · 1 error · 6 done"), so a
// glance compares the same things everywhere. Kinds at zero go; "" when nothing waits.
const WAIT_WORD: Record<WaitKind, (n: number) => string> = {
  failed: (n) => plural(n, { one: "{n} error", other: "{n} errors" }),
  asks: (n) => plural(n, { one: "{n} question", other: "{n} questions" }),
  // One English word for both: the ctx lets Spanish tell one from many.
  turn: (n) =>
    n === 1 ? tr("{n} done", { n, ctx: "wait one" }) : tr("{n} done", { n, ctx: "wait" }),
};
export function waitWords(count: WaitCount): string {
  return (["asks", "failed", "turn"] as const)
    .filter((k) => count[k] > 0)
    .map((k) => WAIT_WORD[k](count[k]))
    .join(" · ");
}
export const countKinds = (kinds: readonly WaitKind[]): WaitCount => {
  const count: WaitCount = { asks: 0, failed: 0, turn: 0 };
  for (const k of kinds) count[k] += 1;
  return count;
};
export function waitCount(terminals: TerminalInfo[], waiting: ReadonlySet<string>): WaitCount {
  const count: WaitCount = { asks: 0, failed: 0, turn: 0 };
  for (const t of terminals) if (waiting.has(t.id)) count[waitKindOf(t)] += 1;
  return count;
}

// Where a terminal stands, for the rail's groups. It waits on the user: it broke or ended and
// nobody looked, it asks (looked at or not), or its turn is over (`seen` once looked at: it
// still waits for a prompt, quietly). It runs: an agent at work or a plain process. Or it is
// done: ended and looked at.
export type Standing =
  | { group: "waits"; kind: WaitKind; seen: boolean }
  | { group: "runs"; working: boolean }
  | { group: "done" };
// `waiting` is the waiting list, or whether this one is in it.
export function standingOf(t: TerminalInfo, waiting: ReadonlySet<string> | boolean): Standing {
  const key = phaseOf(t).key;
  const waits = typeof waiting === "boolean" ? waiting : waiting.has(t.id);
  if (key === "asks") return { group: "waits", kind: "asks", seen: false };
  // Asleep, it stands where it stood: its turn is over and it waits for a prompt.
  if (key === "turn" || key === "hibernated") return { group: "waits", kind: "turn", seen: !waits };
  if (waits) return { group: "waits", kind: waitKindOf(t), seen: false };
  if (t.state === "running") return { group: "runs", working: key === "working" };
  return { group: "done" };
}
// Most pressing first: broke, asks, a turn nobody looked at, a turn looked at, at work, running,
// done.
export function standingRank(s: Standing): number {
  if (s.group === "waits") return s.kind === "failed" ? 0 : s.kind === "asks" ? 1 : s.seen ? 3 : 2;
  return s.group === "runs" ? (s.working ? 4 : 5) : 6;
}
// Where a terminal stands, in words: its phase's, except a turn already looked at (or a session
// never prompted), which is "idle" rather than "done".
export function standingLabel(t: TerminalInfo, waiting: ReadonlySet<string>): string {
  const s = standingOf(t, waiting);
  const phase = phaseOf(t);
  return s.group === "waits" && s.seen && phase.key === "turn" ? tr("idle") : phase.label;
}
// A group's lead: its most pressing terminal (`standingRank`), the first on ties; null when empty.
// A Deck's card takes its phase, so the colour matches the place the rank gives it.
export function leadOf(
  terminals: TerminalInfo[],
  waiting: ReadonlySet<string>,
): { t: TerminalInfo; rank: number } | null {
  let lead: { t: TerminalInfo; rank: number } | null = null;
  for (const t of terminals) {
    const rank = standingRank(standingOf(t, waiting));
    if (!lead || rank < lead.rank) lead = { t, rank };
  }
  return lead;
}

// In a waiting terminal's dark header, why it waits, as a solid chip in its phase's colour; on
// a narrow header the icon alone. Static: the tile's ring already pulses.
const WAIT_PILL: Record<WaitKind, string> = {
  asks: tr("Question"),
  failed: tr("Error"),
  turn: tr("Done"),
};
// `wide`: the words always show (a rail card, which is no container). `permission`: what is
// asked is leave to run a tool, not a question.
export function WaitPill({
  kind,
  wide = false,
  permission = false,
}: {
  kind: WaitKind;
  wide?: boolean;
  permission?: boolean;
}) {
  const words = waitPillText(kind, permission);
  return (
    <span
      data-part="wait"
      data-wait={kind}
      style={{ background: PHASE[kind].color }}
      className="inline-flex min-h-5 shrink-0 items-center gap-1 rounded px-1.5 font-semibold text-xs text-[#16161c]"
    >
      {PHASE[kind].icon && <Icon name={PHASE[kind].icon} size={12} />}
      {wide ? (
        words
      ) : (
        <>
          <span className="hidden @[22rem]:inline">{words}</span>
          <span className="sr-only @[22rem]:hidden">{words}</span>
        </>
      )}
    </span>
  );
}
// A terminal's phase at the right of its header (the mock's "Asking"): its words on a tint of
// its colour, ink text so every phase reads; while it waits for the user, the solid WaitPill
// instead (the tile's ring pulses). `data-phase` always, for what counts phases.
export function PhasePill({ t, needsYou }: { t: TerminalInfo; needsYou: boolean }) {
  const phase = phaseOf(t);
  if (needsYou)
    return (
      <span data-phase={phase.key} className="contents">
        <WaitPill kind={waitKindOf(t)} permission={asksPermission(t)} />
      </span>
    );
  return (
    <span
      aria-hidden
      data-phase={phase.key}
      // Framed in its colour (direction A, 12-13): a chip that reads as a state, not a tag.
      style={{
        background: `color-mix(in oklab, ${phase.color} 16%, transparent)`,
        borderColor: `color-mix(in oklab, ${phase.color} 45%, transparent)`,
      }}
      className="inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-[9px] border px-2 font-medium text-xs text-term-ink"
    >
      {phase.icon ? (
        // Working turns on the shared spinner timer (web/motion.ts), not a CSS loop.
        <span
          className={`grid ${phase.text}`}
          {...(phase.key === "working" && { "data-spin": "", ref: spinRef })}
        >
          <Icon name={phase.icon} size={12} />
        </span>
      ) : (
        <span className="size-1.5 rounded-full" style={{ background: phase.color }} />
      )}
      {/* The words only where the header has room for them and every icon (34rem); "working"
          always, so the busy tiles read at a glance. */}
      <span className={phase.key === "working" ? undefined : "hidden @[34rem]:inline"}>
        {phase.label}
      </span>
    </span>
  );
}
// A wait's pill words, for a mark that shows only its icon.
export function waitPillText(kind: WaitKind, permission = false) {
  return kind === "asks" && permission ? tr("Permission") : WAIT_PILL[kind];
}
// A wait as its phase (icon, colour, words), for a mark with no pill.
export const waitPhase = (kind: WaitKind): Phase => ({ key: kind, ...PHASE[kind] });
// A wait's colour, for what a card tints with it.
export const waitColor = (kind: WaitKind) => PHASE[kind].color;

// An icon button in a terminal's dark header: its name goes in aria-label and title.
export const TERM_ICON =
  "inline-flex size-6 shrink-0 items-center justify-center rounded text-white/80 hover:bg-[var(--hover)] hover:text-white";

// The last two segments tell worktrees apart: two "backend" dirs differ by their env.
export { shortPath } from "./queries.ts";

// What a row says a terminal is: the user's name for it, else what its agent works on (the
// session title, or the last prompt where its harness keeps no title), else what runs in it.
export const rowText = (t: TerminalInfo) =>
  t.name ?? t.agent?.title ?? t.agent?.prompt ?? kindLabel(t);

// The state in words: how it runs, plus what the dot cannot say alone. `needsYou`: it is among
// the waits, so a turn reads "done", else "idle".
export const terminalState = (t: TerminalInfo, needsYou: boolean) =>
  `${standingLabel(t, needsYou ? new Set([t.id]) : new Set())}${needsYou && t.state !== "running" ? tr(" · needs you") : ""}${t.overflowed ? tr(" · overflowed") : ""}`;

// The hover of a terminal's text: what runs when the text is something else, the state, and
// the last prompt.
export const terminalHover = (t: TerminalInfo, state: string) =>
  [
    rowText(t) !== kindLabel(t) ? kindLabel(t) : null,
    state,
    t.agent?.prompt ? tr("Last prompt: {prompt}", { prompt: t.agent.prompt }) : null,
  ]
    .filter(Boolean)
    .join("\n");

// A phase as its coloured icon, or a dot when it has none; it pulses a few times while the user
// has not looked, and again when `count` (how many wait) grows or the page is shown again. The
// words live in `title`; callers add them for screen readers.
export function PhaseIcon({
  phase,
  pulse,
  title,
  count = 1,
}: {
  phase: Phase;
  pulse: boolean;
  title: string;
  count?: number;
}) {
  const rise = useRise(pulse ? count : 0);
  return (
    <span
      key={rise}
      aria-hidden
      title={title}
      data-phase={phase.key}
      className={`grid size-3.5 shrink-0 place-items-center ${phase.text} ${
        pulse ? "motion-safe:animate-attention" : ""
      }`}
    >
      {phase.icon ? (
        // Working turns on the shared spinner timer (web/motion.ts), not a CSS loop.
        <span className="grid" {...(phase.key === "working" && { "data-spin": "", ref: spinRef })}>
          <Icon name={phase.icon} size={14} />
        </span>
      ) : (
        <span className="size-2 rounded-full bg-current" />
      )}
    </span>
  );
}

// A terminal's two marks: its phase as a coloured icon (pulsing until the user looks when it
// waits for them) first, then its harness as a logo. The words live in `title`; callers add
// them for screen readers.
export function TerminalMarks({
  t,
  needsYou,
  state,
}: {
  t: TerminalInfo;
  needsYou: boolean;
  state: string;
}) {
  return (
    <>
      <PhaseIcon phase={phaseOf(t)} pulse={needsYou} title={state} />
      <span title={kindLabel(t)} className="grid shrink-0">
        <HarnessLogo kind={t.harness} />
      </span>
    </>
  );
}
