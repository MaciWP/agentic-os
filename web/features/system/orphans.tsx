import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type Orphan,
  OrphansResponse,
  StopOrphanResult,
  StopOrphansResult,
} from "../../../shared/orphans.ts";
import { ApiError, api, mutate, unwrap } from "../../api.ts";
import { msText } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { pollEvery } from "../../poll.ts";
import { errorText, InlineError } from "../../ui.tsx";
import { Row, Section } from "./panel-rows.tsx";
import { SYSTEM_POLL_MS } from "./queries.ts";

const KEY = ["system", "orphans"];
const UNSUPPORTED: OrphansResponse = { orphans: [] };

// A machine without the list (Windows answers 501 unsupported) has nothing to show: that is
// not a failed read, so the section stays away instead of a lasting error.
export async function orphansQueryFn(): Promise<OrphansResponse> {
  try {
    return OrphansResponse.parse(await unwrap(await api.api.system.orphans.$get()));
  } catch (err) {
    if (err instanceof ApiError && err.code === "unsupported") return UNSUPPORTED;
    throw err;
  }
}

// The status bar asks once a minute (a listing costs about a second of ps and lsof on the
// server); the PC dialog at the bar's own pace while it is open.
export const ORPHANS_BAR_MS = 60_000;
export const useOrphans = (every = SYSTEM_POLL_MS) =>
  useQuery({
    queryKey: KEY,
    queryFn: orphansQueryFn,
    // Asked once on such a machine: the answer will not change while the page lives.
    refetchInterval: (q) => (q.state.data === UNSUPPORTED ? false : pollEvery(every)(q)),
  });

// "Close all": the ones listed, each with its start, in one request (5 s at most).
export function useStopOrphans() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (list: Pick<Orphan, "pid" | "startedAt">[]) =>
      StopOrphansResult.parse(
        await mutate("/api/system/orphans/stop", "POST", {
          orphans: list.map(({ pid, startedAt }) => ({ pid, startedAt })),
        }),
      ),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  });
}

export function useStopOrphan() {
  const client = useQueryClient();
  return useMutation({
    // The start time goes back with the pid: the server refuses a pid reused by another process.
    mutationFn: async (o: Pick<Orphan, "pid" | "startedAt">) =>
      StopOrphanResult.parse(
        await mutate(`/api/system/orphans/${o.pid}/stop`, "POST", { startedAt: o.startedAt }),
      ),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  });
}

const mb = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const memory = (n: number | null) => (n === null ? "memory unknown" : `${mb.format(n)}\u00a0MB`);

// One process: its pid with its start time, so a reused pid is another row.
export const orphanId = (o: Pick<Orphan, "pid" | "startedAt">) => `${o.pid}@${o.startedAt}`;

const REASON: Record<Orphan["reason"], string> = {
  parentless: tx("No parent"),
  hostChildWithoutTerminal: tx("Left by the PTY host, no terminal"),
};

// The processes left behind with no terminal: shown only when there is one, or when the list
// could not be read (a failed read is said, never shown as none).
export function OrphanList({
  orphans,
  error,
  stopping,
  stopError,
  onStop,
  titled = true,
}: {
  // false inside a card that already names the list.
  titled?: boolean;
  orphans: Orphan[] | undefined;
  error: string | null;
  // The orphan being stopped now (its orphanId), and why the last stop failed. While one stops
  // (up to 5 s), no other can be: one stop at a time keeps each one's outcome on screen.
  stopping: string | null;
  stopError: { id: string; text: string } | null;
  onStop: (o: Orphan) => void;
}) {
  const [chosen, setAsking] = useState<string | null>(null);
  // A confirmation whose process left the list on a refetch closes with it.
  const asking = orphans?.some((o) => orphanId(o) === chosen) ? chosen : null;
  const keep = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  // The confirmation takes the focus on its safe answer: Enter alone never stops a process.
  useEffect(() => {
    if (asking !== null) keep.current?.focus();
  }, [asking]);
  // "Keep" gives the focus back to the row's own Close button; "Close it", to the list. The last
  // one gone takes the list with it: the PC dialog's card then takes the focus.
  const settle = (to: (list: HTMLUListElement) => HTMLElement | null) =>
    requestAnimationFrame(() => {
      if (rows.current) to(rows.current)?.focus();
    });
  const closing = orphans?.find((o) => orphanId(o) === stopping);
  if (error && !orphans)
    return (
      <Section title={titled ? tx("Orphan processes") : null}>
        <InlineError className="text-[12px]">
          {tx("Could not list them: {error}", { error })}
        </InlineError>
      </Section>
    );
  if (!orphans?.length) return null;
  return (
    <Section title={titled ? tx("Orphan processes ({n})", { n: orphans.length }) : null}>
      <p className="text-[12px] text-ink-2">
        {tx(
          "Still running with no terminal of the app. Closing one stops it; what it had not saved is lost.",
        )}
      </p>
      {error && (
        <InlineError className="text-[12px]">{tx("Not updated: {error}", { error })}</InlineError>
      )}
      <p role="status" className="sr-only">
        {closing
          ? tx("Closing {family} (pid {pid})…", { family: closing.family, pid: closing.pid })
          : ""}
      </p>
      <ul
        ref={rows}
        tabIndex={-1}
        aria-label={tx("Orphan processes")}
        className="flex flex-col gap-2"
      >
        {orphans.map((o) => (
          <li key={orphanId(o)} className="flex flex-col gap-1">
            <Row
              label={<span title={o.command}>{o.command}</span>}
              value={`${msText(o.ageS * 1000)} · ${memory(o.footprintMb)}`}
            />
            {asking === orphanId(o) ? (
              <fieldset className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px]">
                <legend className="sr-only">{tx("Close process {pid}", { pid: o.pid })}</legend>
                <span className="min-w-0 flex-1 text-ink">
                  {tx("Close {family} (pid {pid})?", { family: o.family, pid: o.pid })}
                </span>
                <button
                  type="button"
                  className="btn btn-danger h-7 px-2"
                  onClick={() => {
                    setAsking(null);
                    onStop(o);
                    settle((list) => list);
                  }}
                >
                  {tx("Close it")}
                </button>
                <button
                  ref={keep}
                  type="button"
                  className="btn h-7 px-2"
                  onClick={() => {
                    setAsking(null);
                    settle((list) =>
                      list.querySelector<HTMLElement>(`[data-close="${orphanId(o)}"]`),
                    );
                  }}
                >
                  {tx("Keep")}
                </button>
              </fieldset>
            ) : (
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="min-w-0 truncate text-ink-2">
                  {tx("{reason} · pid {pid}", { reason: REASON[o.reason], pid: o.pid })}
                </span>
                <button
                  type="button"
                  className="btn h-7 shrink-0 px-2"
                  data-close={orphanId(o)}
                  disabled={stopping !== null}
                  onClick={() => setAsking(orphanId(o))}
                >
                  {stopping === orphanId(o) ? tx("Closing…") : tx("Close…")}
                </button>
              </div>
            )}
            {stopError?.id === orphanId(o) && (
              <InlineError className="text-[12px]">
                {tx("Not closed: {error}", { error: stopError.text })}
              </InlineError>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// 409 not_orphan: between the list and the press, the process ended, found a parent, or its pid
// went to another process. The list is read again at once.
const stopText = (error: unknown) =>
  error instanceof ApiError && error.code === "not_orphan"
    ? tx("it is no longer an orphan, or its pid now belongs to another process")
    : errorText(error);

export function OrphansSection({ titled = true }: { titled?: boolean } = {}) {
  const q = useOrphans();
  const stop = useStopOrphan();
  return (
    <OrphanList
      titled={titled}
      orphans={q.data?.orphans}
      error={q.isError ? errorText(q.error) : null}
      stopping={stop.isPending && stop.variables ? orphanId(stop.variables) : null}
      stopError={
        stop.isError && stop.variables
          ? { id: orphanId(stop.variables), text: stopText(stop.error) }
          : null
      }
      onStop={(o) => stop.mutate(o)}
    />
  );
}
