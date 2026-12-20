import type { ReactNode } from "react";
import type { Hit } from "../../../server/features/memory/store.ts";
import { t as tx } from "../../i18n.ts";
import { ErrorState, errorText, GroupHead, InlineError, SkeletonRows } from "../../ui.tsx";
import { Entry } from "./desk-entry.tsx";
import { ago } from "./desk-model.ts";
import { TicketMark } from "./desk-rail.tsx";
import type { Tk } from "./desk-tickets.ts";
import { dayLabel, NONE, shortDate, shortDay } from "./journal.ts";
import { Snippet } from "./panel.tsx";
import { type Doc, useMemorySearch } from "./queries.ts";

// A list group's head, kept on top while its notes scroll. `text` is the whole head as a title,
// for when the column cuts it.
function ListHead({
  title,
  text,
  mark,
  count,
}: {
  title: ReactNode;
  text?: string;
  mark?: ReactNode;
  count: number;
}) {
  return (
    <div
      title={text}
      className="sticky top-0 z-[var(--z-sticky)] border-b border-[var(--border-subtle)] bg-[var(--glass-sticky)] px-2"
    >
      <GroupHead as="h2" title={title} mark={mark} count={count} />
    </div>
  );
}

export function DayHead({ day, now, count }: { day: string; now: number; count: number }) {
  const label = dayLabel(day, now);
  return (
    <ListHead
      count={count}
      title={
        <>
          <span className="first-letter:uppercase">{label}</span>
          {label.length < 10 && <span className="font-normal"> {shortDate(day)}</span>}
        </>
      }
    />
  );
}

// The ticket's key, its Jira status and summary as Jira returns them: said once, here.
export function TicketHead({ k, tk, count }: { k: string; tk: Tk; count: number }) {
  const t = tk.of(k);
  return (
    <ListHead
      count={count}
      text={
        t
          ? tx("{key} · {status} · {summary}", {
              key: k,
              status: t.status.name,
              summary: t.summary,
            })
          : k === NONE
            ? undefined
            : tx("{key} · {absent}", { key: k, absent: tk.absent })
      }
      mark={<TicketMark k={k} t={t} />}
      title={
        <>
          <span
            data-i18n={k === NONE ? undefined : "server"}
            className={k === NONE ? undefined : "font-mono text-ink"}
          >
            {k}
          </span>
          {t && (
            <span data-i18n="server" className="font-normal">
              {" "}
              {t.status.name} · {t.summary}
            </span>
          )}
        </>
      }
    />
  );
}

export function Hits({
  q,
  open,
  onOpen,
  now,
  tk,
}: {
  q: string;
  open: string | undefined;
  onOpen: (id: string) => void;
  now: number;
  tk: Tk;
}) {
  const search = useMemorySearch(q);
  if (search.isPending) return <SkeletonRows count={3} />;
  if (search.isError) return <ErrorState error={search.error} onRetry={() => search.refetch()} />;
  const hits = search.data.hits;
  if (hits.length === 0)
    return (
      <p className="px-2 py-2 text-xs text-ink-2">
        {tx("Nothing matches “{q}”.", { q: q.trim() })}
      </p>
    );
  return (
    <section aria-label={tx("Results")}>
      <ListHead title={tx("Results")} count={hits.length} />
      <ul aria-label={tx("Results")} className="flex flex-col pt-1">
        {hits.map((x: Hit) => (
          <Entry
            key={x.id}
            open={open}
            onOpen={onOpen}
            d={x}
            when={shortDay(x.mtime, now)}
            detail={<Snippet text={x.snippet} />}
            tk={tk}
          />
        ))}
      </ul>
    </section>
  );
}

// Below the note: the other notes of its first ticket, and the notes that mention it.
export function Related({
  doc,
  keys,
  tk,
  now,
  onOpen,
}: {
  doc: Doc;
  keys: string[];
  tk: Tk;
  now: number;
  onOpen: (id: string) => void;
}) {
  const key = keys[0];
  const search = useMemorySearch(key ?? doc.title);
  const body = (list: Hit[], empty: string) =>
    list.length === 0 ? (
      <p className="px-2 text-xs text-ink-2">{empty}</p>
    ) : (
      <ul className="flex flex-col">
        {list.slice(0, 6).map((x) => (
          <li key={x.id}>
            <button
              type="button"
              onClick={() => onOpen(x.id)}
              className="flex w-full min-w-0 items-baseline gap-3 rounded-md px-2 py-1.5 text-left text-ui hover:bg-[var(--glass-hover)]"
            >
              <span data-i18n="server" className="truncate">
                {x.title}
              </span>
              <span className="ml-auto shrink-0 text-2xs text-ink-2">{ago(x, now)}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  let content: ReactNode;
  if (search.isPending) content = <SkeletonRows count={2} />;
  else if (search.isError)
    content = (
      <InlineError className="text-xs">
        {tx("Could not search related notes:")} {errorText(search.error)}{" "}
        <button type="button" className="btn-ghost" onClick={() => search.refetch()}>
          {tx("Retry")}
        </button>
      </InlineError>
    );
  else {
    const others = search.data.hits.filter((h) => h.id !== doc.id);
    const same = key ? others.filter((x) => tk.in(x).includes(key)) : [];
    const mention = others.filter((x) => !same.includes(x));
    content = (
      <div className="grid grid-cols-2 gap-6">
        {key && (
          <section aria-label={tx("Same ticket")} className="flex flex-col gap-1">
            <div className="px-2" title={tx("Same ticket · {key}", { key })}>
              <GroupHead
                title={
                  <>
                    {tx("Same ticket")} · <span className="font-mono">{key}</span>
                  </>
                }
              />
            </div>
            {body(same, tx("No other note is from this ticket."))}
          </section>
        )}
        <section aria-label={tx("Mentioned in")} className="flex flex-col gap-1">
          <div className="px-2">
            <GroupHead title={tx("Mentioned in")} />
          </div>
          {body(mention, tx("No other note mentions it."))}
        </section>
      </div>
    );
  }
  return <footer className="mt-10 border-t border-glass-line pt-5">{content}</footer>;
}
