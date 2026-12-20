import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Tip } from "@/components/ui/tooltip";
import { ticketBranch } from "../../../shared/envs.ts";
import type { Harness } from "../../../shared/harness-capabilities.ts";
import { AGENT_HARNESSES } from "../../../shared/harness-capabilities.ts";
import { isOpen } from "../../../shared/host-contract.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import {
  DisabledState,
  ErrorState,
  errorText,
  InlineError,
  isOff,
  SkeletonRows,
  StaleNotice,
} from "../../ui.tsx";
import { keyIn } from "../home/join.ts";
import { KickoffButton, useKickoffs } from "../kickoff/kickoff.tsx";
import { ticketEnv, useProjects } from "../projects/queries.ts";
import { TicketEnv } from "../projects/ticket-env.tsx";
import { usePullRequests } from "../prs/panel.tsx";
import { useTerminals } from "../terminals/queries.ts";
import { type ColumnAge, readAges } from "./age.ts";
import { AgeMap } from "./age-map.tsx";
import {
  Board,
  type BoardFacts,
  BoardSwitch,
  columnsOf,
  shownBy,
  type TeamRead,
  type TicketsSearch,
  WhoFilter,
} from "./board.tsx";
import { TicketDetail } from "./detail.tsx";
import type { TicketRow } from "./groups.ts";
import { useBoard, useBoardAges, useTickets } from "./queries.ts";
import { Review } from "./review.tsx";

const SECTION = "section-title";
// The harnesses whose terminal on a ticket rings its dot in the age map.
const AI = new Set<string>(AGENT_HARNESSES);

// Flow: one Jira board as Jira shows it (data/config.json copies its columns), the first
// board by default. The user's own tickets on it by default, the whole team's or one person's
// on demand. A ticket opens in a panel beside the board: a teammate's can be taken for review
// there, and any can get its env and an agent.
export function TicketsPage() {
  const { key } = useParams({ strict: false });
  const search = useSearch({ strict: false }) as TicketsSearch;
  const { w: who, b } = search;
  const mine = useTickets();
  const board = useBoard(b);
  const prs = usePullRequests();
  const projects = useProjects();
  const kickoffs = useKickoffs();
  const terminals = useTerminals();

  const mineList = mine.data && !isOff(mine.data) ? mine.data.tickets : undefined;
  const boardData = board.data && !isOff(board.data) ? board.data : undefined;
  const me = boardData?.me ?? null;
  const agesRead = useBoardAges(b, boardData?.tickets);
  // The boards to switch between, kept while another board loads.
  const [boards, setBoards] = useState<{ id: string; name: string }[]>([]);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (boardData) setBoards(boardData.boards);
  }, [boardData]);
  const mineKeys = new Set(mineList?.map((t) => t.key));
  const isMine = (t: Pick<TicketRow, "key" | "assignee">) =>
    mineKeys.has(t.key) || (me !== null && t.assignee?.accountId === me);
  const prList = prs.data && !isOff(prs.data) ? prs.data.prs : [];
  // The ages come apart from the board: loading, failed (an error, never zero days), or read.
  const ages: Record<string, ColumnAge> | Error | "loading" = agesRead.isError
    ? new Error(errorText(agesRead.error))
    : !agesRead.data
      ? "loading"
      : isOff(agesRead.data)
        ? new Error(tx("Jira is not connected"))
        : readAges(agesRead.data.ages);
  const now = Date.now();
  const canStart = (t: TicketRow) =>
    Boolean(projects.data?.envs.configured) && (isMine(t) || !t.assignee);
  const agentsOf = (k: string): Harness[] => [
    ...new Set(
      (terminals.data?.terminals ?? [])
        .filter((t) => isOpen(t.state) && t.ticket === k && AI.has(t.harness))
        .map((t) => t.harness as Harness),
    ),
  ];
  const facts: BoardFacts = {
    isMine,
    prsOf: (k) => prList.filter((p) => keyIn(p.title, [k]) !== null),
    envOf: (k) => {
      const env = projects.data ? ticketEnv(projects.data, k) : undefined;
      return typeof env === "object" ? env.name : null;
    },
    kickoffOf: (k) => kickoffs.data?.kickoffs.find((x) => x.key === k),
    ageOf: (k) => (ages instanceof Error || ages === "loading" ? undefined : ages[k]),
    canStart,
    now,
  };
  const teamRead: TeamRead = board.isPending
    ? { state: "loading" }
    : boardData
      ? { state: "ok", tickets: boardData.tickets, isMine }
      : { state: "off" };
  // The board's tickets through the filter: the user's own, or whoever's the filter names,
  // narrowed by the quick search box when typed.
  const needle = query.trim().toLowerCase();
  const byWho = boardData?.tickets.filter((t) => (who === undefined ? isMine(t) : shownBy(who, t)));
  const shown = needle
    ? byWho?.filter(
        (t) =>
          t.key.toLowerCase().includes(needle) ||
          t.summary.toLowerCase().includes(needle) ||
          t.status.name.toLowerCase().includes(needle) ||
          (t.assignee?.displayName.toLowerCase().includes(needle) ?? false),
      )
    : byWho;
  const boardName = boardData?.board.name;
  const prProblems = prs.isError
    ? [errorText(prs.error)]
    : prs.data && !isOff(prs.data)
      ? prs.data.errors
      : [];
  // Why the PR list may be short ("loading", "off" or GitHub's error); "Review it myself" must not read a gap as "no PRs".
  const prGap = prs.isPending
    ? "loading"
    : prProblems.length > 0
      ? prProblems.join(" · ")
      : prs.data && isOff(prs.data)
        ? "off"
        : null;

  const boardList = boardData?.boards ?? boards;
  return (
    <div className="flex min-h-0 flex-1">
      <div className={`min-h-0 min-w-0 flex-1 flex-col ${key ? "hidden md:flex" : "flex"}`}>
        <PageBar>
          <PageTitle>{tx("Tickets")}</PageTitle>
          {boardList.length < 2 && boardName && (
            <span className="min-w-0 truncate text-xs text-ink-2" title={boardName}>
              {boardName}
            </span>
          )}
          <Tip label={tx("Reload from Jira")} side="bottom">
            <button
              type="button"
              aria-label={tx("Reload")}
              className="btn-ghost ml-auto px-1.5"
              onClick={() => {
                void mine.refresh();
                void board.refresh();
                void agesRead.refetch();
              }}
              disabled={mine.isFetching || board.isFetching}
              aria-busy={mine.isFetching || board.isFetching}
              // A disabled button shows no tooltip, so it says why in its title.
              title={mine.isFetching || board.isFetching ? tx("Loading from Jira…") : undefined}
            >
              <Icon name="refresh" size={14} />
            </button>
          </Tip>
        </PageBar>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
          <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
            <BoardSwitch
              boards={boardList}
              shown={boardData?.board.id ?? b ?? boards[0]?.id}
              who={who}
              ticketKey={key}
            />
            {boardList.length > 1 && (
              <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
            )}
            <WhoFilter
              who={who}
              board={b}
              mine={boardData ? boardData.tickets.filter(isMine).length : null}
              team={teamRead}
              ticketKey={key}
            />
            <div className="relative ml-auto flex min-w-44 max-w-64 flex-1 items-center sm:flex-initial">
              <span aria-hidden className="pointer-events-none absolute left-2.5 text-ink-2">
                <Icon name="search" size={13} />
              </span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={tx("Filter tickets…")}
                placeholder={tx("Filter tickets…")}
                className="glass-input h-7 w-full pr-7 pl-8 text-xs placeholder:text-ink-2 [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  aria-label={tx("Clear filter")}
                  onClick={() => setQuery("")}
                  className="btn-ghost absolute right-0.5 size-6 justify-center p-0"
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
          </div>
          {mine.isError && (
            <StaleNotice error={mine.error} onRetry={() => void mine.refresh()}>
              {tx("Could not read your Jira list; “Mine” is marked only by the board assignee")}
            </StaleNotice>
          )}
          {prProblems.length > 0 && (
            <InlineError className="text-xs">
              {tx("No GitHub PRs on the rows:")} {prProblems.join(" · ")}
            </InlineError>
          )}
          {board.isPending ? (
            <SkeletonRows />
          ) : board.isError ? (
            <ErrorState error={board.error} onRetry={() => board.refresh()} />
          ) : isOff(board.data) || !boardData ? (
            <DisabledState provider="Jira" />
          ) : (
            <>
              {boardData.tickets.length > 0 && (
                <AgeMap
                  columns={columnsOf(boardData.tickets, boardData.board.columns)}
                  shown={new Set(shown?.map((t) => t.key))}
                  ages={ages}
                  coming={agesRead.isPlaceholderData}
                  isMine={isMine}
                  agentsOf={agentsOf}
                  picked={key}
                  search={search}
                  now={now}
                  onRetry={() => void agesRead.refetch()}
                />
              )}
              {!shown || shown.length === 0 ? (
                <p className="flex flex-wrap items-center gap-2 px-2 text-ink-2">
                  {needle ? (
                    <>
                      {tx("No tickets match “{q}”.", { q: query.trim() })}
                      <button
                        type="button"
                        className="btn-ghost text-xs text-ink"
                        onClick={() => setQuery("")}
                      >
                        {tx("Clear filter")}
                      </button>
                    </>
                  ) : who === undefined ? (
                    tx("You have no open tickets in “{board}”.", { board: boardData.board.name })
                  ) : (
                    tx("Nobody has open tickets in “{board}” with this filter.", {
                      board: boardData.board.name,
                    })
                  )}
                </p>
              ) : (
                <Board
                  tickets={shown}
                  columns={boardData.board.columns}
                  picked={key}
                  search={search}
                  facts={facts}
                />
              )}
            </>
          )}
        </div>
      </div>
      {key && (
        <aside
          aria-label={tx("Ticket")}
          className="enter-side flex min-h-0 w-full flex-col overflow-y-auto bg-glass backdrop-blur-md md:w-[480px] md:shrink-0 md:border-l md:border-glass-line"
        >
          <div className="hidden justify-end px-3 pt-3 md:flex">
            <Link to="/tickets" search={search} className="btn-ghost">
              {tx("Close")}
            </Link>
          </div>
          <TicketDetail
            key={key}
            ticketKey={key}
            extra={(t) => (
              <div className="mt-6 flex flex-col gap-6">
                {(isMine(t) || !t.assignee) && projects.data?.envs.configured && (
                  <section aria-labelledby="kickoff-title" className="flex flex-col gap-2.5">
                    <h2 id="kickoff-title" className={SECTION}>
                      {tx("Start")}
                    </h2>
                    <KickoffButton ticketKey={t.key} mode="start" />
                  </section>
                )}
                {!isMine(t) && (
                  <section aria-labelledby="review-title" className="flex flex-col gap-2.5">
                    <h2 id="review-title" className={SECTION}>
                      {tx("Review", { ctx: "noun" })}
                    </h2>
                    <Review key={t.key} t={t} me={me} prs={facts.prsOf(t.key)} prGap={prGap} />
                    {projects.data?.envs.configured &&
                      facts.prsOf(t.key).some((p) => p.kind !== "mine") && (
                        <KickoffButton
                          key={t.key}
                          ticketKey={t.key}
                          mode="review"
                          pulls={facts.prsOf(t.key).filter((p) => p.kind !== "mine")}
                        />
                      )}
                  </section>
                )}
                {projects.data?.envs.configured && (
                  <section aria-labelledby="env-title" className="flex flex-col gap-1.5">
                    <h2 id="env-title" className={SECTION}>
                      {tx("Environment")}
                    </h2>
                    {ticketEnv(projects.data, t.key) === undefined && (
                      <p className="text-xs text-ink-2">
                        {tx("No one works on this ticket. “Create environment” creates")}{" "}
                        <span className="font-mono text-ink">{t.key.toLowerCase()}</span>{" "}
                        {tx("on the branch")}{" "}
                        <span className="font-mono text-ink">{ticketBranch(t.key)}</span>{" "}
                        {tx("and opens it in the Deck.")}
                      </p>
                    )}
                    <TicketEnv ticket={t.key} />
                  </section>
                )}
              </div>
            )}
          />
        </aside>
      )}
    </div>
  );
}
