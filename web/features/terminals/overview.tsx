import { z } from "zod";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { storageKey } from "../../storage.ts";
import { ErrorState, useOpen } from "../../ui.tsx";
import { RailSources } from "../projects/rail-sources.tsx";
import { Canvas } from "./canvas.tsx";
import { SEGMENT } from "./deck-rail.tsx";
import { useDeckSummaries } from "./deck-view.tsx";
import type { Workspace } from "./decks.ts";
import { Mosaic } from "./mosaic.tsx";

// How the Deck page shows the Decks: the open one's terminals, every Deck as a cell, or every
// terminal of every Deck on a canvas. The URL carries the last two (`?view=`), so the
// browser's Back returns to them; the last one seen is kept here for a plain visit.
export const DECK_VIEWS = [
  { key: "terminals", label: "Terminals" },
  { key: "mosaic", label: "Mosaic" },
  { key: "canvas", label: "Canvas" },
] as const;
export type DeckView = (typeof DECK_VIEWS)[number]["key"];
export type Overview = Exclude<DeckView, "terminals">;
export const OVERVIEWS = ["mosaic", "canvas"] as const satisfies readonly Overview[];
export const deckView = storageKey("aos.mesa.view", {
  schema: z.enum(["terminals", ...OVERVIEWS]),
  fallback: "terminals",
});
export const viewName = (v: DeckView) => DECK_VIEWS.find((x) => x.key === v)?.label ?? v;

// The three views as one segmented control, beside the page's title. Not on a narrow screen,
// which shows one tile at a time.
export function ViewSwitch({ view, onView }: { view: DeckView; onView: (v: DeckView) => void }) {
  return (
    <fieldset
      aria-label="Deck view"
      className="hidden items-center gap-0.5 rounded-md border border-line p-0.5 md:flex"
    >
      {DECK_VIEWS.map((v) => (
        <button
          key={v.key}
          type="button"
          aria-pressed={view === v.key}
          className={SEGMENT}
          onClick={() => onView(v.key)}
        >
          {v.label}
        </button>
      ))}
    </fieldset>
  );
}

// Mosaic or Canvas: every Deck at once. A click opens a Deck (or one of its terminals) in
// Terminals.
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
            title="Projects, tickets and PRs to drag onto the Canvas"
            onClick={toggleSources}
          >
            Sources
          </button>
        )}
      </PageBar>
      {/* Rule 3: a failed read is an error, never an empty view. */}
      {s.read.isError && !s.read.data ? (
        <div className="p-3">
          <ErrorState
            title="Could not read the terminals"
            error={s.read.error}
            onRetry={() => void s.read.refetch()}
          />
        </div>
      ) : !s.read.data ? (
        <p role="status" className="p-3 text-ink-2">
          Reading the terminals…
        </p>
      ) : view === "mosaic" ? (
        <Mosaic summaries={s.views} workspace={workspace} onOpen={onOpen} />
      ) : (
        <div className="flex min-h-0 flex-1">
          {withSources && (
            <aside
              id="canvas-sources"
              aria-label="Sources"
              className="flex w-[300px] shrink-0 flex-col border-line border-r"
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
