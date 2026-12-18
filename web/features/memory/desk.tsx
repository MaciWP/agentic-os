import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { clockTime } from "../../format.ts";
import { plural, t } from "../../i18n.ts";
import { typingIn } from "../../keys.ts";
import { LOCALE } from "../../locale.ts";
import { PageBar, PageTitle } from "../../page-bar.tsx";
import { ErrorState, SkeletonRows, StaleNotice } from "../../ui.tsx";
import { useNarrow } from "../terminals/mobile.tsx";
import { Capture, SearchBox } from "./desk-capture.tsx";
import { Entry } from "./desk-entry.tsx";
import { DayHead, Hits, TicketHead } from "./desk-lists.tsx";
import { type DeskDocs, type DocsSearch, NOTES_EMPTY, WRITABLE } from "./desk-model.ts";
import { Rail } from "./desk-rail.tsx";
import { isEmptyNote, Reader } from "./desk-reader.tsx";
import { type Filter, matches, useTk } from "./desk-tickets.ts";
import { hasDraft } from "./editor.tsx";
import { dayLabel, type Group, groupByDay, groupByTicket, shortDay } from "./journal.ts";
import { NewDoc, SOURCE_LABEL } from "./panel.tsx";
import {
  HARNESS_SOURCES,
  type SourceId,
  useMemoryDoc,
  useMemorySearch,
  useMemorySources,
  useSourcesDocs,
} from "./queries.ts";
import { inRange, type Range } from "./river.ts";
import { River } from "./river.tsx";

// Notes: a desk in three panes under the page bar (search, new note). The left rail filters
// (today, thirteen weeks of activity, the tickets the notes name with their Jira status, the
// sources); the middle has a quick note, the river of last changes by source and the notes,
// grouped by ticket or by day; the right pane reads the open note as Markdown, with the notes of
// its ticket below. Keys: j/k move, / searches, e edits.

export function NotesDesk({ search }: { search: DocsSearch }) {
  const notes = useSourcesDocs(["notes", "memory"]);
  const prompts = useSourcesDocs(["prompts"]);
  const harness = useSourcesDocs(HARNESS_SOURCES);
  const sources = useMemorySources();
  const lists = [notes, prompts, harness];
  const bar = (
    <PageBar>
      <PageTitle>{t("Notes")}</PageTitle>
    </PageBar>
  );
  if (lists.some((l) => l.isPending) || sources.isPending)
    return (
      <>
        {bar}
        <SkeletonRows count={6} />
      </>
    );
  const failed = lists.find((l) => l.error)?.error ?? (sources.isError ? sources.error : null);
  const retry = () => {
    for (const l of lists) l.refetch();
    void sources.refetch();
  };
  // Only a list never read replaces the desk: a failed refetch must not unmount an open editor.
  if (failed && (lists.some((l) => !l.hasData) || !sources.data))
    return (
      <div className="p-4">
        {bar}
        <ErrorState error={failed} onRetry={retry} />
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {failed && <StaleNotice error={failed} onRetry={retry} className="m-3 mb-0" />}
      <Desk
        search={search}
        d={{
          notes: notes.docs,
          prompts: prompts.docs,
          harness: harness.docs,
          sources: sources.data?.sources ?? [],
        }}
      />
    </div>
  );
}

function Desk({ search, d }: { search: DocsSearch; d: DeskDocs }) {
  const navigate = useNavigate();
  const tk = useTk();
  const now = Date.now();
  const [filter, setFilter] = useState<Filter>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const q = search.q ?? "";
  const go = (next: Partial<DocsSearch>) =>
    navigate({ to: "/docs", search: { ...search, ...next }, replace: true });
  const openDoc = (id: string | null) => go({ id: id ?? undefined });

  // By ticket needs the user's tickets to read the keys; without them the list goes by day.
  const byTicket = search.v !== "day" && tk.jira.state === "ok";
  // The switch shows the grouping on screen; only while the tickets load does it keep the pick.
  const grouping =
    byTicket || (search.v !== "day" && tk.jira.state === "loading") ? undefined : "day";
  const all = [...d.notes, ...d.prompts, ...d.harness].sort((a, b) => b.mtime - a.mtime);
  const shown = all.filter((x) => matches(x, filter, tk) && inRange(x, range));
  // The river lights the search's hits, else what the rail's filter keeps.
  const hits = useMemorySearch(q).data?.hits;
  const hitIds = q && hits ? new Set(hits.map((h) => h.id)) : null;
  const lit = hitIds
    ? (x: { id: string }) => hitIds.has(x.id)
    : filter
      ? (x: (typeof all)[number]) => matches(x, filter, tk)
      : null;
  const groups: Group[] = byTicket ? groupByTicket(shown, (x) => tk.in(x)) : groupByDay(shown);
  const order = [...new Set(groups.flatMap((g) => g.docs.map((x) => x.id)))];
  const open = useMemoryDoc(search.id ?? "").data?.doc;

  // The newest note opens on arrival, so the reading pane is never blank when there is one.
  // Below md the list and the note take turns, so the list stays until one is picked.
  const first = order[0];
  const narrow = useNarrow();
  // biome-ignore lint/correctness/useExhaustiveDependencies: open only when nothing is open
  useEffect(() => {
    if (!search.id && first && !narrow) openDoc(first);
  }, [search.id, first, narrow]);

  // A different note opens in reading view, unless it is still empty or has unsaved text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on the opened note only
  useEffect(() => setEditing(open ? isEmptyNote(open) || hasDraft(open.id) : false), [open?.id]);

  // The listener reads the latest list through a ref, so it is attached once.
  const keys = useRef({ order, id: search.id, openDoc, writable: !!open?.writable });
  keys.current = { order, id: search.id, openDoc, writable: !!open?.writable };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingIn(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const { order, id, openDoc, writable } = keys.current;
      if (e.key === "/") {
        e.preventDefault();
        searchBox.current?.focus();
      } else if (e.key === "j" || e.key === "k") {
        const i = id ? order.indexOf(id) : -1;
        const next = order[Math.min(order.length - 1, Math.max(0, e.key === "j" ? i + 1 : i - 1))];
        if (!next || next === id) return;
        openDoc(next);
        list.current
          ?.querySelector(`[data-doc="${CSS.escape(next)}"]`)
          ?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "e" && writable) setEditing((x) => !x);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const filterText =
    filter?.kind === "day"
      ? dayLabel(filter.value, now)
      : filter?.kind === "source"
        ? (SOURCE_LABEL[filter.value as SourceId] ?? filter.value)
        : filter?.value;
  return (
    <div className="flex min-h-0 flex-1">
      <Rail d={d} all={all} now={now} filter={filter} setFilter={setFilter} tk={tk} />
      {/* Below md one column at a time, as in Tickets: the list, or the open note. */}
      <section
        aria-label={t("Note list")}
        className={`${search.id ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-line md:w-[280px] md:border-r lg:w-[360px]`}
      >
        <PageBar>
          <PageTitle>{t("Notes")}</PageTitle>
          {/* Below md an open note hides the list, where results and the form show: close it. */}
          <SearchBox
            q={q}
            onSearch={(text) => go({ q: text || undefined, id: narrow ? undefined : search.id })}
            ref={searchBox}
          />
          <button
            type="button"
            className="btn ml-auto"
            aria-expanded={creating}
            onClick={() => {
              if (narrow && !creating) openDoc(null);
              setCreating(!creating);
            }}
          >
            {t("New note")}
          </button>
        </PageBar>
        <div className="flex flex-col gap-2 px-3 pt-3 pb-2">
          <Capture tk={tk} onOpen={openDoc} />
          {creating && (
            <div className="-mx-4">
              <NewDoc sources={WRITABLE} onDone={() => setCreating(false)} onCreated={openDoc} />
            </div>
          )}
          <River
            docs={all}
            now={now}
            sources={d.sources}
            lit={lit}
            hits={hitIds ? hitIds.size : null}
            range={range}
            setRange={setRange}
          />
          <div className="flex items-center gap-2">
            <fieldset aria-label={t("Group")} className="flex gap-0.5">
              {(
                [
                  [undefined, t("By ticket")],
                  ["day", t("By day")],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={label}
                  type="button"
                  className="nav-item text-xs"
                  aria-pressed={grouping === v}
                  onClick={() => go({ v })}
                >
                  {label}
                </button>
              ))}
            </fieldset>
          </div>
          {search.v !== "day" && tk.jira.state !== "ok" && tk.jira.state !== "loading" && (
            <p className="px-1 text-2xs text-ink-2">
              {t("Jira tickets not loaded, so notes are grouped by day.")}
            </p>
          )}
          {filter && !q && (
            <p className="flex items-center gap-2 px-1 text-xs text-ink-2">
              <span className="truncate">
                {t("Only")} <span className="text-ink first-letter:uppercase">{filterText}</span> ·{" "}
                {plural(
                  shown.length,
                  { one: "{n} note", other: "{n} notes" },
                  { n: shown.length.toLocaleString(LOCALE) },
                )}
              </span>
              <button
                type="button"
                className="btn-ghost ml-auto shrink-0"
                onClick={() => setFilter(null)}
              >
                {t("Clear filter")}
              </button>
            </p>
          )}
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pb-16">
          {q ? (
            <Hits q={q} open={search.id} onOpen={openDoc} now={now} tk={tk} />
          ) : all.length === 0 ? (
            <p className="px-2 py-2 text-xs text-ink-2">{NOTES_EMPTY}</p>
          ) : shown.length === 0 ? (
            <p className="px-2 py-2 text-xs text-ink-2">{t("No note with this filter.")}</p>
          ) : (
            groups.map((g) => (
              <section key={g.id} aria-label={g.id}>
                {byTicket ? (
                  <TicketHead k={g.id} tk={tk} count={g.docs.length} />
                ) : (
                  <DayHead day={g.id} now={now} count={g.docs.length} />
                )}
                <ul className="flex flex-col pb-1">
                  {g.docs.map((x) => (
                    <Entry
                      key={x.id}
                      open={search.id}
                      onOpen={openDoc}
                      d={x}
                      when={byTicket ? shortDay(x.mtime, now) : clockTime(x.mtime)}
                      tk={tk}
                      group={byTicket ? g.id : undefined}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </section>
      <article
        aria-label={t("Note")}
        className={`${search.id ? "flex" : "hidden md:flex"} min-w-0 flex-1 overflow-y-auto`}
      >
        <div className="flex w-full max-w-[820px] flex-col px-4 pt-4 pb-16 md:px-6 md:pt-8 lg:px-10">
          <div className="md:hidden">
            <button type="button" className="btn-ghost -ml-2" onClick={() => openDoc(null)}>
              ← {t("Notes")}
            </button>
          </div>
          <Reader
            id={search.id}
            tk={tk}
            now={now}
            editing={editing}
            setEditing={setEditing}
            onTicket={(k) => {
              go({ q: undefined });
              setFilter({ kind: "ticket", value: k });
            }}
            onOpen={openDoc}
            hasDocs={all.length > 0}
          />
        </div>
      </article>
    </div>
  );
}
