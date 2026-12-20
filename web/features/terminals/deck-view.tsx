import type { PlanProgress } from "../../../server/features/terminals/contract.ts";
import { relativeTime } from "../../format.ts";
import { plural, t as tr } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { isOff } from "../../ui.tsx";
import { crewWaitText } from "../alerts/alerts.ts";
import { useCrews } from "../crews/queries.ts";
import { ProjectTag } from "../projects/project-tag.tsx";
import { branchAt, type Projects, places, useProjects } from "../projects/queries.ts";
import { useTickets } from "../tickets/queries.ts";
import { useWaiting } from "./attention.tsx";
import { deckStand, projectOf } from "./deck-blocks.ts";
import {
  type DeckState,
  deckTerminals,
  deckTopic,
  isAutoName,
  splitName,
  ticketBadge,
  ticketsIn,
  type Workspace,
} from "./decks.ts";
import { isPanel } from "./grid-state.ts";
import {
  asksPermission,
  leadOf,
  type Phase,
  PhaseIcon,
  phaseOf,
  rowText,
  shortPath,
  standingLabel,
  standingOf,
  standingRank,
  WAIT_KINDS,
  type WaitCount,
  type WaitKind,
  WaitPill,
  waitCount,
  waitPhase,
  waitPillText,
} from "./panel.tsx";
import { type TerminalInfo, useTerminals } from "./queries.ts";

// What every surface says about a Deck (its rail card, its canvas frame):
// its name, where it stands and the terminal it speaks for.
export type DeckSummary = {
  deck: DeckState;
  // In words, for notices and dialogs: the badge, then the text.
  label: string;
  // The card's name: its tickets as a badge, then what is being done.
  badge: string | null;
  text: string;
  icon: string | null;
  // Its lead's phase, so its colour and icon match the place its rank gives it; its words say
  // "idle" for a turn already looked at.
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
  // The lead's workboard plan, else the first of its terminals that has one.
  plan: PlanProgress | null;
  // The harness of the terminal that plan belongs to, which colours its bar.
  planBy: TerminalInfo["harness"] | null;
  // How many terminals it holds.
  size: number;
  // Its terminals (`deckTerminals`): the tiles, plus a crew's members.
  ids: string[];
  // Where its terminals work: in its tooltip and for screen readers.
  where: string;
  hover: string;
  // Why the phase is not shown: the terminals are not read yet, or their read failed.
  unknown: string | null;
};

export function summarize(
  deck: DeckState,
  ids: string[],
  all: TerminalInfo[],
  waiting: ReadonlySet<string>,
  unknown: string | null,
  placeOf: Map<string, { label: string }>,
  summaries: ReadonlyMap<string, string>,
  projects: Projects | undefined,
): DeckSummary {
  const own = ids.flatMap((id) => (isPanel(id) ? [] : all.filter((t) => t.id === id)));
  const { icon, base } = splitName(deck.name);
  const topic = deckTopic({ ids }, all);
  const goal = topic.goal;
  // With no ticket of its own, one its branch or worktree names.
  const tickets = topic.tickets.length
    ? topic.tickets
    : ticketsIn(
        own.flatMap((t) => [t.cwd, projects ? branchAt(projects, t.location) : null]),
        new Set([...summaries.keys()].map((k) => k.split("-")[0] ?? "")),
      );
  const badge = ticketBadge(tickets);
  // Beside the badge, what is being done: the name the user gave the Deck, else its ticket's
  // summary, its goal, what its terminals call themselves, or the last thing asked of them;
  // "Deck N" only with nothing else.
  const said =
    (tickets[0] && summaries.get(tickets[0])) ||
    goal ||
    own.find((t) => t.name)?.name ||
    own.find((t) => t.agent?.title)?.agent?.title ||
    own.find((t) => t.agent?.prompt)?.agent?.prompt ||
    null;
  const text = !isAutoName(deck.name) ? base : (said ?? (badge ? "" : base));
  const label = badge ? (text ? `${badge} · ${text}` : badge) : text;
  const top = leadOf(own, waiting);
  const lead = top?.t ?? null;
  const waits = waitCount(own, waiting);
  const project =
    (projects &&
      [lead, ...own].flatMap((t) => (t ? [projectOf(t, projects)] : [])).find(Boolean)) ||
    null;
  const leadFirst = lead ? [lead, ...own.filter((t) => t !== lead)] : own;
  const planned = leadFirst.find((t) => t.plan);
  return {
    deck,
    label,
    badge,
    text,
    icon,
    phase: lead && { ...phaseOf(lead), label: standingLabel(lead, waiting) },
    count: ids.filter((id) => waiting.has(id)).length,
    waits,
    rank: top?.rank ?? 6,
    lead,
    loud: WAIT_KINDS.find((k) => waits[k] > 0) ?? null,
    line: lead?.agent?.question ?? lead?.agent?.lastMessage ?? null,
    project,
    plan: planned?.plan ?? null,
    planBy: planned?.harness ?? null,
    size: own.length,
    ids,
    where: [...new Set(own.map((t) => placeOf.get(t.id)?.label ?? shortPath(t.cwd)))].join(" · "),
    // The name is the owner's, so one template carries it: the qps check reads it as wrapped.
    hover: tr("{name}{lines}", {
      name: label,
      lines: (unknown ? [unknown] : own.map((t) => `· ${rowText(t)}: ${standingLabel(t, waiting)}`))
        .map((l) => `\n${l}`)
        .join(""),
    }),
    unknown,
  };
}

// A crew's Deck (same id as the crew) with cards or @user posts waiting: they wait like a
// question (its rank and count too, so the rail files it under "Waiting on you"), and its line
// says how many unless its lead asks something itself.
export function withCrewWaits(
  v: DeckSummary,
  crew: { waiting: number; mentions?: number } | undefined,
): DeckSummary {
  const decisions = crew?.waiting ?? 0;
  if (!crew || !decisions) return v;
  const waits = { ...v.waits, asks: v.waits.asks + decisions };
  const said = crewWaitText(crew);
  return {
    ...v,
    waits,
    count: v.count + decisions,
    rank: Math.min(v.rank, standingRank({ group: "waits", kind: "asks", seen: false })),
    loud: WAIT_KINDS.find((k) => waits[k] > 0) ?? null,
    line: v.lead?.agent?.question ?? said,
    hover: `${v.hover}\n${said}`,
  };
}

// Where a Deck stands (`deckStand`), from every terminal of it, for the rail's fold.
export const deckStandOf = (
  v: DeckSummary,
  byId: ReadonlyMap<string, TerminalInfo>,
  waiting: ReadonlySet<string>,
) =>
  deckStand(
    !!v.loud,
    v.ids.flatMap((id) => {
      const t = byId.get(id);
      return t ? [standingRank(standingOf(t, waiting))] : [];
    }),
    !!v.lead && !v.unknown,
  );

// Every Deck's summary, with what they were read from (`byId`: the terminals by id).
export function useDeckSummaries(workspace: Workspace) {
  const waiting = useWaiting();
  const read = useTerminals();
  const terminals = read.data?.terminals ?? [];
  // Rule 3: unread terminals are not "no phase"; each card says its state is unknown.
  const unknown = read.data
    ? null
    : read.isError
      ? tr("Could not read the state of the terminals")
      : tr("Reading the state of the terminals…");
  const projects = useProjects().data;
  const placeOf = projects ? places(terminals, projects) : new Map<string, { label: string }>();
  const ticketList = useTickets().data;
  const summaries = new Map(
    ticketList && !isOff(ticketList) ? ticketList.tickets.map((t) => [t.key, t.summary]) : [],
  );
  const crewList = useCrews().data;
  const crews = new Map((crewList ?? []).map((c) => [c.id, c]));
  const views = workspace.decks.map((deck) =>
    withCrewWaits(
      summarize(
        deck,
        deckTerminals(deck, crewList),
        terminals,
        waiting,
        unknown,
        placeOf,
        summaries,
        projects,
      ),
      crews.get(deck.id),
    ),
  );
  const byId = new Map(terminals.map((t) => [t.id, t]));
  return { views, read, terminals, byId, waiting, projects, placeOf };
}

// A Deck's second line on the rail: its project and the lead's age (the terminal count sits by
// the state).
export function DeckMeta({ v, age }: { v: DeckSummary; age: string }) {
  return (
    <>
      {v.project && <ProjectTag name={v.project} className="min-w-0 shrink" />}
      {age && <span className="shrink-0">{age}</span>}
    </>
  );
}

// Whether the Deck's loud wait is its lead asking for a permission, not a question.
export const asksPermissionNow = (v: DeckSummary) =>
  v.loud === "asks" && !!v.lead && asksPermission(v.lead);

// When the lead last did something, for a card's second line.
export const deckAge = (v: DeckSummary) => {
  if (v.phase?.key === "working") return tr("working…");
  const at = v.lead?.lastOutputAt ?? v.lead?.endedAt ?? v.lead?.startedAt;
  return at ? relativeTime(at) : "";
};

// Where a Deck stands, at the end of its name: why it waits (and how many more), a spinner while
// it works, or how it ended. `wide`: the wait's words always show. What the marks cannot say
// goes to screen readers.
// `icons`: the rail's quiet form, the terminal count then the state as its icon alone, no pill.
export function DeckStatus({
  v,
  wide = false,
  icons = false,
}: {
  v: DeckSummary;
  wide?: boolean;
  icons?: boolean;
}) {
  const done = v.rank === 6 && !!v.lead;
  const extra = v.loud ? Object.values(v.waits).reduce((n, c) => n + c, 0) - 1 : 0;
  // What its lead asks is leave to run a tool: the chip says so.
  const permission = asksPermissionNow(v);
  const ended = done && v.lead ? phaseOf(v.lead) : null;
  return (
    <>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {icons && v.size > 0 && (
          <span
            aria-hidden
            title={plural(v.size, { one: "{n} terminal", other: "{n} terminals" })}
            className="text-xs text-ink-2 tabular-nums"
          >
            {v.size}
          </span>
        )}
        {v.loud && icons ? (
          <>
            <PhaseIcon phase={waitPhase(v.loud)} pulse={false} title={waitPhase(v.loud).label} />
            <span className="sr-only">{waitPillText(v.loud, permission)}</span>
          </>
        ) : v.loud ? (
          <>
            <WaitPill kind={v.loud} wide={wide} permission={permission} />
            {extra > 0 && (
              <span className="text-xs text-ink-2 tabular-nums">
                +{extra}
                <span className="sr-only">{tr(" more")}</span>
              </span>
            )}
          </>
        ) : v.phase?.key === "working" ? (
          <PhaseIcon phase={v.phase} pulse={false} title={v.phase.label} />
        ) : ended?.key === "failed" ? (
          <PhaseIcon phase={ended} pulse={false} title={ended.label} />
        ) : (
          ended && (
            <span aria-hidden title={tr("Closed", { ctx: "ended" })} className="grid text-ok">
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
