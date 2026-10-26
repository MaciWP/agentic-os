import type { PlanProgress } from "../../../server/features/terminals/contract.ts";
import { relativeTime } from "../../format.ts";
import { Icon } from "../../icons.tsx";
import { isOff } from "../../ui.tsx";
import { ProjectTag } from "../projects/project-tag.tsx";
import { branchAt, type Projects, places, useProjects } from "../projects/queries.ts";
import { useTickets } from "../tickets/queries.ts";
import { useWaiting } from "./attention.tsx";
import { projectOf } from "./deck-blocks.ts";
import {
  type DeckState,
  deckTopic,
  isAutoName,
  splitName,
  ticketBadge,
  type Workspace,
} from "./decks.ts";
import { isPanel } from "./grid-state.ts";
import {
  deckPhase,
  type Phase,
  PhaseIcon,
  phaseOf,
  rowText,
  shortPath,
  standingOf,
  standingRank,
  WAIT_KINDS,
  type WaitCount,
  type WaitKind,
  WaitPill,
  waitCount,
} from "./panel.tsx";
import { type TerminalInfo, useTerminals } from "./queries.ts";

// What every surface says about a Deck (its rail card, its mosaic cell, its canvas frame):
// its name, where it stands and the terminal it speaks for.
export type DeckSummary = {
  deck: DeckState;
  // In words, for notices and dialogs: the badge, then the text.
  label: string;
  // The card's name: its tickets as a badge, then what is being done.
  badge: string | null;
  text: string;
  icon: string | null;
  phase: Phase | null;
  count: number;
  // What of it waits for the user, by kind.
  waits: WaitCount;
  // Where it stands (panel.tsx `standingRank`): its most pressing terminal's, done when empty.
  rank: number;
  // The terminal the card speaks for: its most pressing one.
  lead: TerminalInfo | null;
  // The loudest wait, for the chip and the tint; null when nothing waits but a turn looked at.
  loud: WaitKind | null;
  // What the lead asks, else the start of the last thing it said.
  line: string | null;
  project: string | null;
  // The lead's checked-out branch, or the first one found; null when the Deck has a ticket,
  // which its badge already says.
  branch: string | null;
  // The lead's workboard plan, else the first of its terminals that has one.
  plan: PlanProgress | null;
  // How many terminals it holds.
  size: number;
  // Where its terminals work: in its tooltip and for screen readers.
  where: string;
  hover: string;
  // Why the phase is not shown: the terminals are not read yet, or their read failed.
  unknown: string | null;
};

function summarize(
  deck: DeckState,
  all: TerminalInfo[],
  waiting: ReadonlySet<string>,
  unknown: string | null,
  placeOf: Map<string, { label: string }>,
  summaries: ReadonlyMap<string, string>,
  projects: Projects | undefined,
): DeckSummary {
  const own = deck.ids.flatMap((id) => (isPanel(id) ? [] : all.filter((t) => t.id === id)));
  const { icon, base } = splitName(deck.name);
  const { tickets, goal } = deckTopic(deck, all);
  const badge = ticketBadge(tickets);
  // Beside the badge, what is being done: the name the user gave the Deck, else its ticket's
  // summary, its goal, or what its terminals call themselves; "Deck N" only with nothing else.
  const said =
    (tickets[0] && summaries.get(tickets[0])) ||
    goal ||
    own.find((t) => t.name)?.name ||
    own.find((t) => t.agent?.title)?.agent?.title ||
    null;
  const text = !isAutoName(deck.name) ? base : (said ?? (badge ? "" : base));
  const label = badge ? (text ? `${badge} · ${text}` : badge) : text;
  const ranked = own
    .map((t) => ({ t, rank: standingRank(standingOf(t, waiting)) }))
    .sort((a, b) => a.rank - b.rank);
  const lead = ranked[0]?.t ?? null;
  const waits = waitCount(own, waiting);
  const project =
    (projects &&
      [lead, ...own].flatMap((t) => (t ? [projectOf(t, projects)] : [])).find(Boolean)) ||
    null;
  const leadFirst = lead ? [lead, ...own.filter((t) => t !== lead)] : own;
  const branch =
    (!badge && projects && leadFirst.map((t) => branchAt(projects, t.location)).find(Boolean)) ||
    null;
  return {
    deck,
    label,
    badge,
    text,
    icon,
    phase: deckPhase(own),
    count: deck.ids.filter((id) => waiting.has(id)).length,
    waits,
    rank: ranked[0]?.rank ?? 6,
    lead,
    loud: WAIT_KINDS.find((k) => waits[k] > 0) ?? null,
    line: lead?.agent?.question ?? lead?.agent?.lastMessage ?? null,
    project,
    branch,
    plan: leadFirst.find((t) => t.plan)?.plan ?? null,
    size: own.length,
    where: [...new Set(own.map((t) => placeOf.get(t.id)?.label ?? shortPath(t.cwd)))].join(" · "),
    hover: unknown
      ? `${label}\n${unknown}`
      : [label, ...own.map((t) => `· ${rowText(t)}: ${phaseOf(t).label}`)].join("\n"),
    unknown,
  };
}

// Every Deck's summary, with what they were read from.
export function useDeckSummaries(workspace: Workspace) {
  const waiting = useWaiting();
  const read = useTerminals();
  const terminals = read.data?.terminals ?? [];
  // Rule 3: unread terminals are not "no phase"; each card says its state is unknown.
  const unknown = read.data
    ? null
    : read.isError
      ? "Could not read the state of the terminals"
      : "Reading the state of the terminals…";
  const projects = useProjects().data;
  const placeOf = projects ? places(terminals, projects) : new Map<string, { label: string }>();
  const ticketList = useTickets().data;
  const summaries = new Map(
    ticketList && !isOff(ticketList) ? ticketList.tickets.map((t) => [t.key, t.summary]) : [],
  );
  const views = workspace.decks.map((deck) =>
    summarize(deck, terminals, waiting, unknown, placeOf, summaries, projects),
  );
  return { views, read, terminals, waiting, projects, placeOf };
}

// A Deck that waits on the user is tinted with its wait's colour (`--kc`): strong for a question
// or a failure, faint for a finished turn. With `data-wait` on the same element.
export const WAIT_TINT =
  "border-[color-mix(in_oklab,var(--kc)_55%,transparent)] bg-[color-mix(in_oklab,var(--kc)_13%,var(--panel))] data-[wait=turn]:border-[color-mix(in_oklab,var(--kc)_35%,transparent)] data-[wait=turn]:bg-[color-mix(in_oklab,var(--kc)_6%,var(--panel))]";

// The plan in words, for a tooltip or a screen reader.
export const planText = (plan: PlanProgress | null | undefined) =>
  plan ? `Plan ${plan.done} of ${plan.total}` : "";

// A workboard plan as a 2 px bar: done over total, in the accent. Nothing without a plan. Its
// words go to the caller's tooltip or description. `className` sets its width and place.
export function PlanBar({
  plan,
  className = "w-full",
}: {
  plan: PlanProgress | null | undefined;
  className?: string;
}) {
  if (!plan) return null;
  return (
    <span
      aria-hidden
      data-plan={`${plan.done}/${plan.total}`}
      className={`block h-0.5 overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--line)_90%,transparent)] ${className}`}
    >
      <span
        className="block h-full rounded-full bg-[var(--accent)]"
        style={{ width: `${(plan.done / plan.total) * 100}%` }}
      />
    </span>
  );
}

// A Deck's second line: its project, the branch (when no ticket names it), how many terminals
// when more than one, and the lead's age.
export function DeckMeta({ v, age }: { v: DeckSummary; age: string }) {
  return (
    <>
      {v.project && <ProjectTag name={v.project} className="max-w-[45%] shrink-0" />}
      {v.branch && (
        <span className="flex min-w-0 items-center gap-0.5" title={v.branch}>
          <Icon name="git" size={10} />
          <span className="truncate">{v.branch}</span>
        </span>
      )}
      {v.size > 1 && <span className="shrink-0">{v.size} terminals</span>}
      {age && <span className="shrink-0">{age}</span>}
    </>
  );
}

// When the lead last did something, for a card's second line.
export const deckAge = (v: DeckSummary) => {
  if (v.phase?.key === "working") return "working…";
  const at = v.lead?.lastOutputAt ?? v.lead?.endedAt ?? v.lead?.startedAt;
  return at ? relativeTime(at) : "";
};

// Where a Deck stands, at the end of its name: why it waits (and how many more), a spinner while
// it works, or how it ended. `wide`: the wait's words always show. What the marks cannot say
// goes to screen readers.
export function DeckStatus({ v, wide = false }: { v: DeckSummary; wide?: boolean }) {
  const done = v.rank === 6 && !!v.lead;
  const extra = v.loud ? Object.values(v.waits).reduce((n, c) => n + c, 0) - 1 : 0;
  const ended = done && v.lead ? phaseOf(v.lead) : null;
  return (
    <>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {v.loud ? (
          <>
            <WaitPill kind={v.loud} wide={wide} />
            {extra > 0 && (
              <span className="text-[11px] text-ink-2 tabular-nums">
                +{extra}
                <span className="sr-only"> more</span>
              </span>
            )}
          </>
        ) : v.phase?.key === "working" ? (
          <PhaseIcon phase={v.phase} pulse={false} title={v.phase.label} />
        ) : ended?.key === "failed" ? (
          <PhaseIcon phase={ended} pulse={false} title={ended.label} />
        ) : (
          ended && (
            <span aria-hidden title="Finished" className="grid text-ok">
              <Icon name="done" size={12} />
            </span>
          )
        )}
      </span>
      {!v.loud && (v.phase?.icon || ended) && (
        <span className="sr-only">({ended ? ended.label : v.phase?.label})</span>
      )}
      {v.unknown && (
        <span className="text-ink-2" title={v.unknown}>
          …<span className="sr-only"> ({v.unknown})</span>
        </span>
      )}
    </>
  );
}
