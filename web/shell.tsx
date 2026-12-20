import { Link, Outlet } from "@tanstack/react-router";
import { useState } from "react";
import { TooltipProvider } from "./components/ui/tooltip.tsx";
import { useServerEvents } from "./events.ts";
import { useAlerts } from "./features/alerts/alerts.ts";
import { Alerts, pending, Signals } from "./features/alerts/signals.tsx";
import { useReveal } from "./features/code/reveal.ts";
import { MachineSwitch } from "./features/machines/switch.tsx";
import { useCountPages } from "./features/observe/ui-count.ts";
import { PAGES } from "./features/palette/items.ts";
import { PaletteButton, PaletteProvider } from "./features/palette/palette.tsx";
import { SystemDialogs } from "./features/system/dialogs.tsx";
import { Attention } from "./features/terminals/attention.tsx";
import { useBlockAccent } from "./features/terminals/block-accent.ts";
import { AppImages } from "./features/terminals/images.tsx";
import { LaunchRecovery } from "./features/terminals/launch-recovery.tsx";
import {
  useWorkspaceSync,
  WorkspaceNotice,
  WorkspaceReady,
} from "./features/terminals/workspace-sync.tsx";
import { useTickets } from "./features/tickets/queries.ts";
import { plural, t as tx } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { PageBarSlot } from "./page-bar.tsx";
import { StatusBar } from "./status-bar.tsx";
import { isOff } from "./ui.tsx";

export function Shell() {
  const offline = useServerEvents();
  useReveal();
  useBlockAccent();
  // Pain C5b: each main-menu page opened counts one use.
  useCountPages();
  const workspaceReady = useWorkspaceSync();
  const tickets = useTickets();
  // The same count as the tab's title and "Next".
  const waiting = pending(useAlerts());
  // Set from a callback ref, so a page's bar moves into it before the first paint.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <TooltipProvider>
      <PaletteProvider>
        {/* One bar across the top: the main menu, the page's own controls in the room left, then
            the signals. From lg it never wraps; below, the page's controls drop to a row of their own. */}
        <Attention />
        <Alerts />
        {/* The page never scrolls: each page and rail scrolls inside itself. `clip`, not
            `hidden`, so nothing (a focus, a scrollIntoView) can scroll this box either. */}
        <div className="flex h-dvh flex-col overflow-clip">
          <header className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-glass-line bg-glass pr-2 shadow-[var(--border-specular)] backdrop-blur-md lg:flex-nowrap">
            <Link
              to="/"
              className="flex h-11 shrink-0 items-center gap-2 pl-3 text-ink no-underline"
            >
              <span aria-hidden className="brand-mark">
                <svg aria-hidden viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <circle
                    cx="12"
                    cy="12.6"
                    r="6.6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    opacity="0.6"
                  />
                  <circle cx="12" cy="6" r="2.9" />
                  <circle cx="6.3" cy="15.9" r="2.9" />
                  <circle cx="17.7" cy="15.9" r="2.9" />
                </svg>
              </span>
              <span className="sr-only font-semibold xl:not-sr-only">Agentic OS</span>
            </Link>
            {/* From md the machine goes in the status bar; a phone keeps it here. */}
            <span className="contents md:hidden">
              <MachineSwitch />
            </span>
            {/* Words from xl, like a document's tabs; below, icons, each named by its tooltip, and only
                the open page's word, so the page's controls keep their room. */}
            <nav
              aria-label={tx("Main")}
              className="bar-seg flex min-w-0 flex-1 overflow-x-auto border-transparent bg-transparent md:flex-none [&>a]:shrink-0"
            >
              {PAGES.map((p) => (
                <Link
                  key={p.to}
                  to={p.to}
                  title={
                    p.to === "/terminals" && waiting
                      ? `${p.label} · ${plural(waiting, { one: "{n} needs you", other: "{n} need you" })}`
                      : p.label
                  }
                  className="nav-item group/nav relative text-sm [&>svg]:mr-0 aria-[current=page]:[&>svg]:mr-1.5 xl:[&>svg]:hidden"
                  activeOptions={{ exact: p.to === "/" }}
                  activeProps={{ "aria-current": "page" }}
                >
                  <Icon name={p.icon} />
                  <span className="sr-only group-aria-[current=page]/nav:not-sr-only xl:not-sr-only">
                    {p.label}
                  </span>
                  {p.to === "/tickets" && tickets.data && !isOff(tickets.data) && (
                    <span className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white/[0.1] px-1 text-2xs leading-none text-ink-2 tabular-nums">
                      {tickets.data.tickets.length}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
            {/* ponytail: one row from lg clips a bar wider than the room (shell.e2e `noClippedControls`
              guards each page at 1024-1440); wrap it again when a page's bar outgrows 1024. */}
            <div
              ref={setSlot}
              className="order-last flex min-h-10 w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-glass-line px-3 py-1 empty:hidden md:order-none md:w-auto md:flex-1 md:self-stretch md:border-t-0 lg:flex-nowrap lg:overflow-hidden"
            />
            <Signals>
              <AppImages>
                <PaletteButton />
              </AppImages>
            </Signals>
          </header>
          {offline && (
            <p
              role="alert"
              className="shrink-0 border-b border-glass-line bg-warn/10 px-3 py-2 text-xs text-ink"
            >
              {tx(
                "No connection to the server: what you see may be out of date. It reconnects on its own.",
              )}
            </p>
          )}
          <WorkspaceNotice />
          <LaunchRecovery />
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PageBarSlot.Provider value={slot}>
              <WorkspaceReady.Provider value={workspaceReady}>
                <Outlet />
              </WorkspaceReady.Provider>
            </PageBarSlot.Provider>
          </main>
          <StatusBar />
          <SystemDialogs />
        </div>
      </PaletteProvider>
    </TooltipProvider>
  );
}
