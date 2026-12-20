import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Navigate,
  Outlet,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { lazy } from "react";
import { RouteCrash } from "./crash.tsx";
import { HomePage } from "./features/home/page.tsx";
import type { DocsSearch } from "./features/memory/desk-model.ts";
import type { AgentsSearch } from "./features/monitor/page.tsx";
import { deckSearch } from "./features/terminals/decks.ts";
import type { GridSearch } from "./features/terminals/grid.tsx";
import { usePhone } from "./features/terminals/mobile.tsx";
import type { TicketsSearch } from "./features/tickets/board.tsx";
import { type UsageSearch, usageSearchOf } from "./features/usage/queries.ts";
import { Shell } from "./shell.tsx";

// Home is the landing page and ships in the first chunk; every other page loads on its first
// visit, so the dashboard opens without the Deck, Usage or the docs editor. A page passed
// through `lazy` suspends inside its own route (`wrapInSuspense`), so the Shell never blinks.
const GridPage = lazy(() =>
  import("./features/terminals/grid.tsx").then((m) => ({ default: m.GridPage })),
);
const PhoneTerminals = lazy(() =>
  import("./features/terminals/phone-list.tsx").then((m) => ({ default: m.PhoneTerminals })),
);
const AgentsPage = lazy(() =>
  import("./features/monitor/page.tsx").then((m) => ({ default: m.AgentsPage })),
);
const UsagePage = lazy(() =>
  import("./features/usage/page.tsx").then((m) => ({ default: m.UsagePage })),
);
const HealthPage = lazy(() =>
  import("./features/health/page.tsx").then((m) => ({ default: m.HealthPage })),
);
const ObservePage = lazy(() =>
  import("./features/observe/page.tsx").then((m) => ({ default: m.ObservePage })),
);
const NotesDesk = lazy(() =>
  import("./features/memory/desk.tsx").then((m) => ({ default: m.NotesDesk })),
);

const TicketsPage = lazyRouteComponent(() => import("./features/tickets/page.tsx"), "TicketsPage");

const rootRoute = createRootRoute({ component: Outlet });
// Terminal windows stand alone; every other page lives inside the Shell.
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: "app", component: Shell });
const terminalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/terminal/$id",
  // xterm is loaded only by a terminal window, never by the dashboard.
  component: lazyRouteComponent(
    () => import("./features/terminals/terminal-page.tsx"),
    "TerminalWindow",
  ),
});
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: HomePage,
});
// The paths the app had in Spanish, and "Hoy" (Today, merged into Home on 2026-10-14): bookmarks and
// phones still land, with their search string.
const LEGACY = {
  "/hoy": "/",
  "/proyectos": "/projects",
  "/terminales": "/terminals",
  "/agentes": "/agents",
  "/consumo": "/usage",
} as const;
const legacyRoutes = Object.entries(LEGACY).map(([path, to]) =>
  createRoute({
    getParentRoute: () => appRoute,
    path,
    beforeLoad: ({ search }) => {
      throw redirect({ to, search: search as never, replace: true });
    },
  }),
);
// `w`, whose tickets the board shows, and `b`, which Jira board, on the board and on an open
// ticket alike, so opening a teammate's ticket keeps their board.
const ticketsSearch = (search: Record<string, unknown>): TicketsSearch => ({
  ...(typeof search.w === "string" && search.w ? { w: search.w } : {}),
  ...(typeof search.b === "string" && search.b ? { b: search.b } : {}),
});
const ticketsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets",
  component: TicketsPage,
  validateSearch: ticketsSearch,
});
const ticketRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets/$key",
  component: TicketsPage,
  validateSearch: ticketsSearch,
});
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
// The projects page lives in the Deck now; old links and bookmarks land there with their node
// marked in the tree and their terminal as a tile. Its tabs are gone, so `tab` goes.
const projectsRedirect = createRoute({
  getParentRoute: () => appRoute,
  path: "/projects",
  beforeLoad: ({ search }: { search: Record<string, unknown> }) => {
    throw redirect({
      to: "/terminals",
      search: deckSearch({ node: text(search.node), t: text(search.t) }),
      replace: true,
    });
  },
});
// Which terminals, and the one shown alone; ids are UUIDs, so a comma joins them.
const gridRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/terminals",
  validateSearch: (search: Record<string, unknown>): GridSearch => ({
    deck: text(search.deck),
    t: text(search.t),
    ids: typeof search.ids === "string" ? search.ids : undefined,
    max: text(search.max),
    node: text(search.node),
    // "decisions" was a view of its own on 2026-11-18; its decisions are on the Canvas now.
    // "mosaic" (retired 2026-12-07) and anything else open Terminals: kept as "terminals", so
    // grid.tsx reads a link, never a plain visit, from the same search it renders.
    view:
      search.view === "canvas" || search.view === "decisions"
        ? "canvas"
        : search.view !== undefined
          ? "terminals"
          : undefined,
  }),
  wrapInSuspense: true,
  // A phone gets the list and each terminal's own page; a Deck it asks for by name stays.
  component: function Grid() {
    const search = gridRoute.useSearch();
    const phone = usePhone();
    if (phone && search.t) return <Navigate to="/terminal/$id" params={{ id: search.t }} replace />;
    if (phone && !search.deck && !search.ids && !search.node) return <PhoneTerminals />;
    return <GridPage search={search} />;
  },
});
// The filters and the view ride in the search string, so a reload keeps them.
const agentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/agents",
  validateSearch: (search: Record<string, unknown>): AgentsSearch => {
    const h = text(search.h);
    const p = text(search.p);
    return {
      ...(h && { h }),
      ...(p && { p }),
      ...(search.v === "lanes" && { v: "lanes" as const }),
      ...(["machines", "consultations", "messages", "reservations"].includes(String(search.s)) && {
        s: search.s as AgentsSearch["s"],
      }),
      ...(text(search.a) && { a: text(search.a) }),
    };
  },
  wrapInSuspense: true,
  component: function Agents() {
    return <AgentsPage search={agentsRoute.useSearch()} />;
  },
});
// The period, the tab and the bar's filters ride in the search string, so a reload or a shared
// link keeps them; an old link's dates are dropped and it opens on the current week.
const usageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/usage",
  validateSearch: (search: Record<string, unknown>): UsageSearch => usageSearchOf(search),
  wrapInSuspense: true,
  component: function Usage() {
    return <UsagePage search={usageRoute.useSearch()} />;
  },
});
// The server's and the providers' health; the window rides in `?w=1h|24h|7d`.
const healthRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/health",
  validateSearch: (search: Record<string, unknown>): { w?: "1h" | "24h" | "7d" } =>
    search.w === "1h" || search.w === "24h" || search.w === "7d" ? { w: search.w } : {},
  wrapInSuspense: true,
  component: function Health() {
    return <HealthPage search={healthRoute.useSearch()} />;
  },
});
// The pains that passed the entry rule, one cut, read only.
const observeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/observe",
  wrapInSuspense: true,
  component: ObservePage,
});
// The open note, the search and the grouping ride in the search string: harness ids hold
// slashes, and a reload must reopen the same view.
const docsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/docs",
  validateSearch: (search: Record<string, unknown>): DocsSearch => ({
    ...(text(search.id) && { id: text(search.id) }),
    ...(text(search.q) && { q: text(search.q) }),
    ...(search.v === "day" && { v: "day" as const }),
  }),
  wrapInSuspense: true,
  component: function Docs() {
    return <NotesDesk search={docsRoute.useSearch()} />;
  },
});
// A page whose code throws shows RouteCrash in its place; the Shell and the other pages stay.
export const router = createRouter({
  defaultErrorComponent: RouteCrash,
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      homeRoute,
      ...legacyRoutes,
      projectsRedirect,
      gridRoute,
      agentsRoute,
      usageRoute,
      healthRoute,
      observeRoute,
      ticketsRoute,
      ticketRoute,
      docsRoute,
    ]),
    terminalRoute,
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

export function App() {
  return <RouterProvider router={router} />;
}
