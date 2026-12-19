import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { type ControlId, MAX_UI_BATCH } from "../../../shared/observe/controls.ts";
import { api } from "../../api.ts";

// Pain C5, source (b): the web side of the control counter. A use joins a batch that leaves a few
// seconds later, at MAX_UI_BATCH uses, or when the page is hidden, so a burst of clicks costs one
// request. Control ids only (shared/observe/controls.ts), never a label, a path or a name. A
// failed send drops that batch: a lost count reads as "not used" for a week, a retry loop would
// cost every visit.

const DELAY_MS = 5_000;

type Send = (ids: ControlId[]) => Promise<unknown>;

export function counter(send: Send, delayMs = DELAY_MS) {
  let ids: ControlId[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!ids.length) return;
    const batch = ids;
    ids = [];
    send(batch).catch((err: unknown) => console.warn("control counts not sent", err));
  };
  const count = (id: ControlId) => {
    ids.push(id);
    if (ids.length >= MAX_UI_BATCH) flush();
    else timer ??= setTimeout(flush, delayMs);
  };
  return { count, flush };
}

const shared = counter(async (ids) => {
  // keepalive: a batch sent as the page hides still arrives.
  const res = await api.api.observe.ui.$post({ json: { ids } }, { init: { keepalive: true } });
  if (!res.ok) throw new Error(`POST /api/observe/ui answered ${res.status}`);
});
if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") shared.flush();
  });

export const countUse = shared.count;

// Each page of the main menu, by the first segment of its path (web/app.tsx).
const PAGES: Record<string, ControlId> = {
  "": "page.home",
  terminals: "page.deck",
  agents: "page.agents",
  usage: "page.usage",
  health: "page.health",
  tickets: "page.tickets",
  docs: "page.notes",
  observe: "page.observe",
};
export const pageControl = (pathname: string): ControlId | undefined =>
  PAGES[pathname.split("/")[1] ?? ""];

// One use each time a page of the main menu opens, by any route: the menu, the palette, a link.
// A move inside one page (/tickets to /tickets/$key) is not a new opening, and the remembered page
// (a ref, which StrictMode keeps across its second effect in dev) absorbs that effect.
export function useCountPages() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const last = useRef<ControlId>(undefined);
  useEffect(() => {
    const id = pageControl(pathname);
    if (id === last.current) return;
    last.current = id;
    if (id) countUse(id);
  }, [pathname]);
}
