import { cn } from "cn";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { budgetUse, rolesOf, waitingItems } from "../../../shared/crews.ts";
import { ApiError } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { ErrorState, InlineError, SkeletonRows } from "../../ui.tsx";
import { SizeEdge, useKeptSize } from "../terminals/deck-rail.tsx";
import { phaseOf } from "../terminals/panel.tsx";
import { useTerminals } from "../terminals/queries.ts";
import { type HeaderDrag, TileHeader } from "../terminals/tile-header.tsx";
import { money } from "../usage/queries.ts";
import { Composer, type Mention } from "./composer.tsx";
import { Waiting } from "./decisions.tsx";
import { Feed, FeedToggle } from "./feed.tsx";
import { AgentPane, isBlocked, Members, RoleChip, spendText, sum } from "./members.tsx";
import {
  type CrewView,
  type RoomPostView,
  useCrew,
  useCrewActions,
  useCrewUsage,
} from "./queries.ts";
import { arm, armedButton, pickMember, roomSizes, useArmed, useMember } from "./selection.ts";

// A crew's shared room as a Deck tile (docs/adr/0017-crews.md): who is in it and what each is
// doing, what was said with a mark per recipient, the lead's proposals for the user to decide,
// and a box to post with @role mentions.

const STATUS: Record<CrewView["status"], string> = {
  launching: tx("Starting"),
  running: tx("Running"),
  partial: tx("Some ended"),
  ended: tx("Ended"),
  stopped: tx("Stopped", { ctx: "crew" }),
};

export function RoomView({
  crew,
  lead,
  actions,
  drag,
}: {
  crew: string | null;
  lead?: ReactNode;
  actions?: ReactNode;
  drag?: HeaderDrag;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel text-ink">
      {crew ? (
        <Room id={crew} lead={lead} actions={actions} drag={drag} />
      ) : (
        <>
          <TileHeader lead={lead} harness="room" chip="Crew" label="?" drag={drag}>
            {actions}
          </TileHeader>
          <p className="px-4 py-3 text-xs text-ink-2">
            {tx("This tile does not say which crew it is for: remove it from the Deck.")}
          </p>
        </>
      )}
    </div>
  );
}

function Room({
  id,
  lead,
  actions,
  drag,
}: {
  id: string;
  lead?: ReactNode;
  actions?: ReactNode;
  drag?: HeaderDrag;
}) {
  const q = useCrew(id);
  const act = useCrewActions(id);
  const crew = q.data;
  const confirmStop = useArmed(id) === "stop";
  const setConfirmStop = (on: boolean) => arm(id, on ? "stop" : null);
  const usage = useCrewUsage(crew ?? { id, createdAt: "", members: [] });
  const total = usage.data?.total;
  const running = crew?.members.filter((m) => m.terminalState === "running") ?? [];
  const live = crew && crew.status !== "stopped";
  const header = (
    <TileHeader
      lead={lead}
      harness="room"
      chip="Crew"
      label={crew?.name ?? "Crew"}
      title={crew?.purpose}
      drag={drag}
    >
      {crew && crew.waiting > 0 && crew.status !== "stopped" && (
        <span
          className="pill h-5 shrink-0 border-[color-mix(in_oklab,var(--warn)_55%,transparent)] px-1.5 text-2xs text-warn"
          title={tx("Cards and posts to you that wait for your answer")}
        >
          {tx("? {n} wait", { n: crew.waiting })}
        </span>
      )}
      {crew && <FeedToggle crew={crew.id} />}
      {crew && <span className="shrink-0 text-ink-2">{STATUS[crew.status]}</span>}
      {total && total.calls > 0 && (
        <span
          className="shrink-0 text-ink-2 tabular-nums"
          title={tx("What the crew’s sessions spent, subagents included")}
        >
          {spendText(sum([total]))}
        </span>
      )}
      {crew?.budget && (
        <BudgetSpent
          crew={crew}
          // No call yet spent nothing; a failed read is unknown, never zero.
          cost={usage.isError ? null : total?.calls ? total.cost : 0}
        />
      )}
      {live && running.length > 0 && (
        <button
          type="button"
          className="btn-ghost text-xs text-term-ink"
          disabled={act.interrupt.isPending}
          onClick={() => act.interrupt.mutate(running.flatMap((m) => m.terminalId ?? []))}
        >
          {tx("Interrupt all")}
        </button>
      )}
      {live && (
        // One button that asks on the first press, so focus stays on it; leaving it or Esc
        // puts the question away.
        <button
          id={armedButton(id, "stop")}
          type="button"
          className={cn("btn-ghost text-xs", confirmStop ? "text-bad" : "text-term-ink")}
          disabled={act.stop.isPending}
          onClick={(e) => {
            if (confirmStop) return act.stop.mutate();
            // Safari does not focus a clicked button; without focus, blur never disarms it.
            e.currentTarget.focus();
            setConfirmStop(true);
          }}
          onBlur={() => setConfirmStop(false)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !confirmStop) return;
            e.stopPropagation();
            setConfirmStop(false);
          }}
        >
          {confirmStop ? tx("Stop every agent?") : tx("Stop crew")}
        </button>
      )}
      {actions}
    </TileHeader>
  );
  if (q.isPending)
    return (
      <>
        {header}
        <SkeletonRows count={3} />
      </>
    );
  if (q.error instanceof ApiError && q.error.code === "crew_not_found")
    return (
      <>
        {header}
        <p className="px-4 py-3 text-xs text-ink-2">
          {tx("This crew was removed after it ended. Remove this tile from the Deck.")}
        </p>
      </>
    );
  if (q.isError || !crew)
    return (
      <>
        {header}
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  const waits = waitingItems(crew.posts, rolesOf(crew.members), crew.contract);
  return (
    <>
      {header}
      {[act.interrupt, act.stop].map(
        (m, i) =>
          m.isError && (
            // biome-ignore lint/suspicious/noArrayIndexKey: two fixed mutations, in order
            <InlineError key={i}>{m.error.message}</InlineError>
          ),
      )}
      {/* Mounted with the room, so the first item to wait is announced too. */}
      <p role="status" className="sr-only">
        {crew.status !== "stopped" && waits.length > 0
          ? tx("{n} waiting for you", { n: waits.length })
          : ""}
      </p>
      <Columns crew={crew} waits={waits} />
    </>
  );
}

// Members, the room and the picked member's pane side by side; in a narrow tile the members
// fold into a list above the room and the pane covers it.
function Columns({ crew, waits }: { crew: CrewView; waits: RoomPostView[] }) {
  const picked = useMember(crew.id);
  const pick = (t: string | null) => pickMember(crew.id, t);
  const [mention, setMention] = useState<Mention | null>(null);
  const message = (role: string, replyTo?: string) =>
    setMention((m) => ({ role, replyTo, n: (m?.n ?? 0) + 1 }));
  // A pick whose terminal left the crew (started again, removed) shows nothing.
  const member = crew.members.find((m) => m.terminalId && m.terminalId === picked);
  const box = useRef<HTMLDivElement>(null);
  const wide = useWide(box);
  const terminals = useTerminals().data?.terminals ?? [];
  const leadT = terminals.find((t) => t.id === crew.members[0]?.terminalId);
  // A member held on a question or a permission: its work stops until the user answers it in
  // its pane. Rare, as a crew's agents run without prompts and their questions are refused.
  const blocked =
    crew.status === "stopped"
      ? []
      : crew.members.flatMap((m) => {
          const t = terminals.find((x) => x.id === m.terminalId);
          return t && isBlocked(t)
            ? [{ role: m.role, terminal: t.id, what: t.agent?.question ?? phaseOf(t).label }]
            : [];
        });
  const leadWorks = !!leadT && phaseOf(leadT).key === "working" && crew.status !== "stopped";
  const reply = (p: RoomPostView) => message(p.fromRole, p.id);
  // Both side columns can be dragged wider or narrower; the chat keeps at least 30 %.
  const [membersW, setMembersW, keepMembersW] = useKeptSize(roomSizes, "members");
  const [paneW, setPaneW, keepPaneW] = useKeptSize(roomSizes, "pane");
  const aside = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const room = () => box.current?.getBoundingClientRect().width ?? 1200;
  const membersId = `crew-members-${crew.id}`;
  const paneId = `crew-pane-${crew.id}`;
  return (
    <div ref={box} className={cn("flex min-h-0 flex-1", !wide && "flex-col")}>
      <aside
        ref={aside}
        id={membersId}
        aria-label={tx("Crew members")}
        className={cn(
          "flex shrink-0 flex-col",
          wide && "relative border-line border-e",
          wide && membersW === null && "w-60",
        )}
        // The cap holds when the room shrinks under a width kept on a bigger one.
        style={wide && membersW !== null ? { width: membersW, maxWidth: "30%" } : undefined}
      >
        <Members crew={crew} picked={member ? picked : null} onPick={pick} compact={!wide} />
        {wide && (
          <SizeEdge
            controls={membersId}
            name={tx("Width of the crew members")}
            place="inset-y-0 -right-1.5"
            size={() => aside.current?.getBoundingClientRect().width ?? 240}
            clamp={(w) => Math.round(Math.max(180, Math.min(w, room() * 0.3)))}
            onMove={setMembersW}
            onKeep={keepMembersW}
          />
        )}
      </aside>
      {/* Narrow, the pane covers the chat only: the members above stay in reach. */}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {/* The room's chat: the box's ⌃⌘ listens here, never over the member's pane. */}
        <div data-room-chat className="relative flex min-w-0 flex-1 flex-col">
          {blocked.length > 0 && (
            <ul
              aria-label={tx("Blocked members")}
              className="flex flex-col gap-1 border-warn/50 border-b bg-warn/10 px-3 py-1.5 text-xs"
            >
              {blocked.map((b) => (
                <li key={b.role} className="flex min-w-0 items-center gap-1.5">
                  <span className="pill h-5 shrink-0 border-warn/60 px-1.5 text-2xs text-warn">
                    {tx("Blocked")}
                  </span>
                  <RoleChip role={b.role} />
                  <span className="min-w-0 flex-1 truncate text-ink-2" title={b.what}>
                    {b.what}
                  </span>
                  <button
                    type="button"
                    className="btn-ghost h-auto min-h-6 shrink-0 py-0.5 text-xs text-warn"
                    aria-label={tx("Answer @{role}", { role: b.role })}
                    onClick={() => pick(b.terminal)}
                  >
                    {tx("Answer")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Waiting crew={crew} items={waits} onReply={reply} />
          <Feed crew={crew} waits={new Set(waits.map((p) => p.id))} onReply={reply} />
          {leadWorks && (
            <p className="flex items-center gap-1.5 px-3 pb-1 text-xs text-ink-2">
              <RoleChip role={crew.members[0]?.role ?? "lead"} /> {tx("is working…")}
            </p>
          )}
          {crew.status === "stopped" ? (
            <p className="border-t border-line px-3 py-2 text-ui text-ink-2">
              {tx("This crew was stopped. Its room stays to read.")}
            </p>
          ) : (
            <Composer crew={crew} mention={mention} onOpen={pick} />
          )}
        </div>
        {picked && member && (
          <div
            ref={pane}
            id={paneId}
            className={cn(
              "flex",
              wide ? "relative shrink-0" : "absolute inset-0 z-10",
              wide && paneW === null && "w-[min(36rem,42%)]",
            )}
            style={wide && paneW !== null ? { width: paneW, maxWidth: "40%" } : undefined}
          >
            {wide && (
              <SizeEdge
                controls={paneId}
                name={tx("Width of the member's pane")}
                grow={-1}
                place="inset-y-0 -left-1.5"
                size={() => pane.current?.getBoundingClientRect().width ?? 576}
                clamp={(w) => Math.round(Math.max(280, Math.min(w, room() * 0.4)))}
                onMove={setPaneW}
                onKeep={keepPaneW}
              />
            )}
            <AgentPane
              crew={crew}
              terminal={picked}
              onClose={() => pick(null)}
              onMessage={(role) => {
                message(role);
                pick(null);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// Wide enough for the members beside the room (56rem): one tree, never two hidden copies.
function useWide(box: RefObject<HTMLDivElement | null>) {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([e]) => setWide((e?.contentRect.width ?? 0) >= 896));
    observer.observe(el);
    return () => observer.disconnect();
  }, [box]);
  return wide;
}

// The crew's budget beside its spend, in percent of each cap: amber from 80 %, red from 100 %.
// A challenge only: nothing stops the crew (docs/adr/0017-crews.md, "Budget").
function BudgetSpent({
  crew,
  cost,
}: {
  crew: Pick<CrewView, "budget" | "createdAt" | "stoppedAt">;
  cost: number | null;
}) {
  if (!crew.budget) return null;
  const use = budgetUse(crew.budget, cost, crew, Date.now());
  const top = Math.max(use.usd?.percent ?? 0, use.minutes?.percent ?? 0);
  const parts = [
    use.usd &&
      tx("{percent} % of {cap}", {
        percent: use.usd.percent ?? "—",
        cap: money(use.usd.cap),
      }),
    use.minutes && tx("{spent} / {cap} min", { spent: use.minutes.spent, cap: use.minutes.cap }),
  ].filter(Boolean);
  return (
    <span
      className={cn(
        "shrink-0 tabular-nums",
        top >= 100 ? "text-bad" : top >= 80 ? "text-warn" : "text-ink-2",
      )}
      title={tx(
        "The crew’s budget, a challenge: the lead is told at 80 % and 100 %. Nothing stops the crew.",
      )}
    >
      {parts.join(" · ")}
    </span>
  );
}
