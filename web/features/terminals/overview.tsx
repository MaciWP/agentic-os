import { z } from "zod";
import { t as tr } from "../../i18n.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { storageKey } from "../../storage.ts";
import { ErrorState, useOpen } from "../../ui.tsx";
import { RailSources } from "../projects/rail-sources.tsx";
import { Canvas } from "./canvas.tsx";
import { decisionList } from "./decisions.ts";
import { useDeckSummaries } from "./deck-view.tsx";
import type { Workspace } from "./decks.ts";
import { useTerminals } from "./queries.ts";

// How the Deck page shows the Decks: the open one's terminals, or every terminal of every Deck
// on a canvas. The URL carries the canvas (`?view=`), so the browser's Back returns to it; the
// last view seen is kept here for a plain visit (grid.tsx). A stored "mosaic", a view retired on
// 2026-12-07, fails the schema and reads as Terminals; a linked one opens Terminals.
export const DECK_VIEWS = [
  { key: "terminals", label: tr("Terminals") },
  { key: "canvas", label: "Canvas" },
] as const;
export type DeckView = (typeof DECK_VIEWS)[number]["key"];
export type Overview = Exclude<DeckView, "terminals">;
export const OVERVIEWS = ["canvas"] as const satisfies readonly Overview[];
export const deckView = storageKey("aos.mesa.view", {
  schema: z.enum(["terminals", ...OVERVIEWS]),
  fallback: "terminals",
});
export const viewName = (v: DeckView) => DECK_VIEWS.find((x) => x.key === v)?.label ?? v;

// The views as one segmented control, beside the page's title, the Canvas with how many wait on
// the user's decision (the cards it grows to answer). Not on a narrow screen, which shows one tile at a time.
export function ViewSwitch({ view, onView }: { view: DeckView; onView: (v: DeckView) => void }) {
  const terminals = useTerminals().data?.terminals;
  const waits = terminals ? decisionList(terminals).length : 0;
  return (
    <fieldset aria-label={tr("Deck view")} className="bar-seg hidden md:flex">
      {DECK_VIEWS.map((v) => (
        <button
          key={v.key}
          type="button"
          aria-pressed={view === v.key}
          className="bar-item text-sm"
          onClick={() => onView(v.key)}
        >
          {v.label}
          {v.key === "canvas" && waits > 0 && (
            <span className="ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warn px-1 font-semibold text-2xs text-[var(--on-accent)] tabular-nums">
              {waits}
              <span className="sr-only">{tr(" waiting")}</span>
            </span>
          )}
        </button>
      ))}
    </fieldset>
  );
}

// The Canvas: every Deck at once. Enter or a double click opens a Deck (or one of its
// terminals) in Terminals.
export function DeckOverview({
  view,
  workspace,
  onView,
  onOpen,
}: {
  view: Overview;
  workspace: Workspace;
  onView: (v: DeckView) => void;
  onOpen: (deck: string, tile?: string) => void;
}) {
  const s = useDeckSummaries(workspace);
  // On the Canvas, the rail's sources (projects, tickets, PRs) beside it, to drag in and launch.
  const [sources, toggleSources] = useOpen("canvas:sources", false);
  const withSources = view === "canvas" && sources;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar>
        <PageTitle>Deck</PageTitle>
        <ViewSwitch view={view} onView={onView} />
        {view === "canvas" && (
          <button
            type="button"
            className="btn-ghost shrink-0"
            aria-pressed={sources}
            aria-controls={sources ? "canvas-sources" : undefined}
            title={tr("Projects, tickets and PRs to drag onto the Canvas")}
            onClick={toggleSources}
          >
            {tr("Sources")}
          </button>
        )}
      </PageBar>
      {/* Rule 3: a failed read is an error, never an empty view. */}
      {s.read.isError && !s.read.data ? (
        <div className="p-3">
          <ErrorState
            title={tr("Could not read the terminals")}
            error={s.read.error}
            onRetry={() => void s.read.refetch()}
          />
        </div>
      ) : !s.read.data ? (
        <p role="status" className="p-3 text-ink-2">
          {tr("Reading the terminals…")}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1">
          {withSources && (
            <aside
              id="canvas-sources"
              aria-label={tr("Sources")}
              className="flex w-[min(300px,82vw)] shrink-0 flex-col border-r border-glass-line bg-glass backdrop-blur-md"
            >
              <RailSources />
            </aside>
          )}
          <Canvas
            summaries={s.views}
            workspace={workspace}
            terminals={s.terminals}
            waiting={s.waiting}
            placeOf={s.placeOf}
            onOpen={onOpen}
          />
        </div>
      )}
    </div>
  );
}
