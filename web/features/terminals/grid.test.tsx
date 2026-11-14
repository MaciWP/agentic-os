import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CrashBoundary } from "../../crash.tsx";
import { failQuery, renderWith } from "../../test-render.tsx";
import { projects } from "../projects/test-fixtures.ts";
import { RAIL_MIN, railWidth } from "./deck-rail.tsx";
import type { Workspace } from "./decks.ts";
import { GridPage } from "./grid.tsx";
import { type GridSearch, gitTile, jobTile } from "./grid-state.ts";
import { DeckOverview } from "./overview.tsx";
import type { TerminalInfo } from "./queries.ts";
import { terminal } from "./test-fixtures.ts";
import { tileBoundary } from "./tile.tsx";

const render = (search: GridSearch, terminals: TerminalInfo[] = []) =>
  renderWith(<GridPage search={search} />, [
    [["projects"], projects()],
    [
      ["terminals"],
      {
        terminals,
        locations: [
          { id: "app", label: "Agentic OS", cwd: "/work/app" },
          { id: "repo:alpha", label: "alpha", cwd: "/src/alpha" },
        ],
      },
    ],
  ]);

const six = ["a", "b", "c", "d", "e", "f"].map((id) =>
  terminal({ id, location: "repo:alpha", cwd: "/src/alpha" }),
);

describe("railWidth", () => {
  test("a rail keeps its floor, and never takes more than 45% of the window", () => {
    expect(railWidth(100, 1440)).toBe(RAIL_MIN);
    expect(railWidth(380.4, 1440)).toBe(380);
    // No fixed cap: a wide screen gives the rail what is asked, up to its 45 %.
    expect(railWidth(900, 2960)).toBe(900);
    expect(railWidth(900, 1440)).toBe(648);
    expect(railWidth(560, 1000)).toBe(450);
    // On a window too narrow for both, the floor wins: the rail stays usable.
    expect(railWidth(300, 400)).toBe(RAIL_MIN);
  });
});

describe("tile crash", () => {
  // String renders cannot throw into a boundary (crash.test.tsx covers the catch); this pins
  // that every tile view sits inside its own boundary, named after what the tile shows.
  test("each tile view has its own boundary that shows only that tile's Crash", () => {
    for (const [view, what] of [
      ["terminal", "The terminal"],
      ["git", "Git"],
      ["job", "The output"],
    ] as const) {
      const element = tileBoundary(view, <i>body</i>);
      expect(element.type).toBe(CrashBoundary);
      const boundary = new CrashBoundary(element.props);
      expect(renderToStaticMarkup(boundary.render())).toBe("<i>body</i>");
      boundary.state = CrashBoundary.getDerivedStateFromError(new Error("boom"));
      expect(renderToStaticMarkup(boundary.render())).toContain(`${what} failed`);
    }
  });
});

describe("GridPage", () => {
  test("an empty grid opens the rail on the Decks and says what to do", async () => {
    const html = await render({ ids: "" }, [terminal({ id: "a", location: "repo:alpha" })]);
    expect(html).toContain('aria-label="Decks and projects"');
    // Its inner edge sets its width; with none kept, the default for the screen.
    expect(html).toMatch(/role="separator"[^>]*aria-controls="grid-picker"/);
    expect(html).toMatch(/aria-label="Decks and projects" class="[^"]*w-\[340px\]/);
    // The Decks on top, at their own height; under them the sources, the projects tree first.
    expect(html).toMatch(/<h2[^>]*>Decks<span[^>]*>1<\/span><\/h2>/);
    expect(html).toContain("grid-cols-1 grid-rows-[fit-content(70%)_minmax(160px,1fr)]");
    const sources = html.slice(html.indexOf('aria-label="Rail sources"'));
    expect(sources).toMatch(/aria-pressed="true"[^>]*>Projects<\/button>/);
    expect(sources).toMatch(/aria-pressed="false"[^>]*>Tickets/);
    expect(sources).toMatch(/aria-pressed="false"[^>]*>PRs/);
    expect(html.indexOf('aria-label="Outside the decks"')).toBeLessThan(
      html.indexOf('aria-label="Rail sources"'),
    );
    // Each Deck is a card in its state's group; nothing waits yet.
    expect(html).toContain("Nobody is waiting on you.");
    expect(html).toContain("&quot;+ Claude&quot;");
    // A running terminal in no Deck stays reachable from the list.
    expect(html).toContain('aria-label="Outside the decks"');
    expect(html).toContain('data-loose="a"');
    expect(html).not.toMatch(/aria-label="Close [^"]*" title="Close the terminal/);
    // What to do with a Deck is in its card's menu, opened by the right click, F2 or Delete:
    // the card shows no "⋯" button.
    expect(html).not.toContain('aria-label="Options for Deck 1"');
    // The bar says only the page and what last happened: no count, no layout, no focus mode.
    expect(html).not.toContain("in the grid");
    expect(html).not.toContain("Focus");
  });

  test("an ended terminal in no Deck waits under “Outside the decks” to be closed", async () => {
    const html = await render({ ids: "" }, [
      terminal({ id: "a", location: "repo:alpha" }),
      terminal({ id: "z", location: "repo:alpha", state: "exited" }),
      terminal({ id: "y", location: "repo:alpha", state: "lost" }),
    ]);
    const loose = html.slice(html.indexOf('aria-label="Outside the decks"'));
    expect(loose).toContain('data-loose="z"');
    expect(loose).toContain('data-loose="y"');
    expect(loose.match(/title="Close the terminal: it is no longer running"/g)).toHaveLength(2);
    expect(loose).toContain("Close finished (2)");
  });

  test("a grid with tiles keeps the rail open with the layouts in its header, and no right rail", async () => {
    const html = await render({ ids: "a,b,c,d,e,f" }, six);
    expect(html.match(/<section aria-label="Claude in src\/alpha"/g)).toHaveLength(6);
    expect(html).toMatch(
      /aria-expanded="true" aria-controls="grid-picker" aria-label="Hide the rail"/,
    );
    expect(html).not.toContain("grid-bring");
    expect(html).not.toContain("Show tickets and PRs");
    // The layouts sit in the rail's header, not in the bar.
    const rail = html.slice(html.indexOf('id="grid-picker"'), html.indexOf("data-new-deck"));
    for (const label of ["Columns", "Grid", "Main"])
      expect(rail).toContain(`aria-label="Layout: ${label}"`);
  });

  test("a git tile sits among the terminals, numbered, by its checkout's name", async () => {
    const html = await render({ ids: `a,${gitTile("repo:alpha")}` }, six);
    expect(html).toContain('<section aria-label="Claude in src/alpha"');
    expect(html).toMatch(
      /<section aria-label="Git of alpha\/main" data-harness="git" data-git-tile="repo:alpha"/,
    );
    // Its header loads with the git view, as a terminal's loads with xterm.
    expect(html.match(/aria-label="Loading"/g)).toHaveLength(2);
  });

  test("an env's output is a tile too: numbered, named by the env, no window of its own", async () => {
    const html = await render({ ids: `a,${jobTile("env-a")}` }, six);
    const tile = html.slice(html.indexOf('<section aria-label="Output of env-a"'));
    expect(tile).toMatch(
      /^<section aria-label="Output of env-a" data-harness="env" data-job-tile="env-a"/,
    );
    expect(tile).not.toContain("data-terminal-id");
    expect(tile).toContain('aria-label="Move output 2"');
    expect(tile).toContain('aria-label="Remove Output of env-a from the grid"');
    expect(tile.slice(0, tile.indexOf("</section>"))).not.toContain("Separate window");
  });

  test("a maximized tile is the only one mounted", async () => {
    const html = await render({ ids: "a,b,c", max: "b" }, six);
    expect(html.match(/<section aria-label="Claude in src\/alpha"/g)).toHaveLength(1);
    // A tile alone has no layout to choose.
    expect(html).not.toContain('aria-label="Layout"');
  });

  test("the bar opens Claude in the free folder; the rail has no tabs to choose", async () => {
    const html = await render({ ids: "" }, six);
    expect(html).toContain(">Deck</h1>");
    expect(html).toMatch(/title="[^"]*free folder[^"]*"[^>]*>.*?Claude<\/button>/s);
    expect(html).not.toContain("What to show in the rail");
    const rail = html.slice(html.indexOf('id="grid-picker"'));
    expect(rail).not.toMatch(/>Terminals<\/button>/);
  });

  test("the page bar switches the view; Terminals is the one shown", async () => {
    const html = await render({ ids: "" }, six);
    const views = html.slice(html.indexOf('aria-label="Deck view"'));
    expect(views).toMatch(/aria-pressed="true"[^>]*>Terminals<\/button>/);
    expect(views).toMatch(/aria-pressed="false"[^>]*>Mosaic<\/button>/);
    expect(views).toMatch(/aria-pressed="false"[^>]*>Canvas<\/button>/);
    // Nothing to return to before a Deck is opened from an overview.
    expect(html).not.toContain("Back to the");
  });

  test("?view= shows every Deck instead of the open one's tiles", async () => {
    const mosaic = await render({ ids: "a,b", view: "mosaic" }, six);
    // A link that names tiles opens Terminals, whatever view it carries.
    expect(mosaic).toContain('<section aria-label="Claude in src/alpha"');
    const cells = await render({ view: "mosaic" }, six);
    expect(cells).toMatch(/aria-pressed="true"[^>]*>Mosaic<\/button>/);
    expect(cells).toContain("data-deck-cell=");
    expect(cells).not.toContain('<section aria-label="Claude in src/alpha"');
    const canvas = await render({ view: "canvas" }, six);
    expect(canvas).toContain('aria-label="Deck canvas"');
    expect(canvas).toContain('aria-label="Zoom in"');
  });

  test("a Mosaic cell shows the lead's plan as a bar, its branch and how many terminals", async () => {
    const two = [
      terminal({ id: "a", location: "repo:alpha", cwd: "/src/alpha", plan: { done: 3, total: 5 } }),
      terminal({ id: "b", location: "repo:alpha", cwd: "/src/alpha" }),
    ];
    const workspace = (ids: string[]): Workspace => ({
      version: 1,
      activeId: "d",
      decks: [{ id: "d", name: "Deck 1", ids, layout: null }],
      blocks: [],
    });
    const mosaic = (ts: TerminalInfo[]) =>
      renderWith(
        <DeckOverview
          view="mosaic"
          workspace={workspace(ts.map((t) => t.id))}
          onView={() => {}}
          onOpen={() => {}}
        />,
        [
          [["projects"], projects()],
          [["terminals"], { terminals: ts, locations: [] }],
        ],
      );
    const html = await mosaic(two);
    // The bar takes the colour of the AI whose plan it is, not the open Deck's accent.
    expect(html).toContain('data-plan="3/5" data-harness="claude"');
    expect(html).toContain("Plan 3 of 5");
    expect(html).toContain('style="width:60%"');
    // repo:alpha's main checkout is on "main"; no ticket names the Deck, so the branch shows.
    expect(html).toContain('title="main"');
    expect(html).toContain("2 terminals");
    // No plan published: no bar.
    const none = await mosaic([two[1] as TerminalInfo]);
    expect(none).not.toContain("data-plan=");
    expect(none).not.toContain("terminals</span>");
  });

  test("a failed terminals read is an error in both overviews, never an empty one", async () => {
    for (const [view, label] of [
      ["mosaic", "Mosaic"],
      ["canvas", "Canvas"],
    ] as const) {
      const html = await renderWith(
        <GridPage search={{ view }} />,
        [[["projects"], projects()]],
        failQuery(["terminals"]),
      );
      expect(html).toMatch(new RegExp(`aria-pressed="true"[^>]*>${label}</button>`));
      expect(html).toContain("Could not read the terminals");
      expect(html).not.toContain("data-deck-cell=");
      expect(html).not.toContain('aria-label="Deck canvas"');
    }
  });

  test("a node link opens no drawer: the rail shows the projects tree, with the node marked", async () => {
    const html = await render({ ids: "a,b", node: "repo:alpha" }, six);
    expect(html).not.toContain('aria-label="Project alpha"');
    expect(html.match(/<section aria-label="Claude in src\/alpha"/g)).toHaveLength(2);
    expect(html).not.toContain("hidden md:grid");
    expect(html).toMatch(/<div data-node="repo:alpha" data-marked="true" aria-current="true"/);
  });

  test("an unknown maximized id is ignored", async () => {
    const html = await render({ ids: "a,b", max: "z" }, six);
    expect(html.match(/<section aria-label="Claude in src\/alpha"/g)).toHaveLength(2);
  });

  test("a known terminal outside a full grid shows alone", async () => {
    const html = await render({ ids: "a,b,c,d,e", max: "f" }, six);
    expect(html.match(/<section aria-label="Claude in src\/alpha"/g)).toHaveLength(1);
  });

  // Rule 3: terminals not read yet are not "no terminals".
  test("while terminals are unread the maximized tile stays and tabs say their state is unknown", async () => {
    const html = await renderWith(<GridPage search={{ ids: "a,b", max: "f" }} />, [
      [["projects"], projects()],
    ]);
    expect(html).toContain('data-terminal-id="f"');
    expect(html).not.toContain('data-terminal-id="a"');
    expect(html).toContain("Reading the state of the terminals");
  });

  test("a failed terminals read marks the tabs' state as unavailable", async () => {
    const html = await renderWith(
      <GridPage search={{ ids: "a" }} />,
      [[["projects"], projects()]],
      failQuery(["terminals"]),
    );
    expect(html).toContain("Could not read the state of the terminals");
  });
});
