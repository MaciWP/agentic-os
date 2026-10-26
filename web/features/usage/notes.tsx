import type { ReactNode } from "react";
import { ISSUE_KEY } from "../../../shared/envs.ts";
import { ApiError } from "../../api.ts";
import { relativeTime } from "../../format.ts";
import { LOCALE } from "../../locale.ts";
import { Reconnect } from "../../ui.tsx";
import { pct } from "./charts.tsx";
import { Note } from "./kit.tsx";
import type { Ledger } from "./ledger-view.ts";
import {
  type JiraBrief,
  money,
  tokenText,
  tokenTitle,
  totalTokens,
  type UsageReport,
  useJiraBriefs,
} from "./queries.ts";

// Titles and states come from Jira; without it, or while it fails, the ledger shows keys only
// and says why.
export function useBriefs(r: UsageReport) {
  const keys = r.byTicket.map((l) => l.key).filter((k) => ISSUE_KEY.test(k));
  const q = useJiraBriefs(keys);
  const reconnect = q.error instanceof ApiError && q.error.code === "reconnect_required";
  const briefs: Record<string, JiraBrief | null> | null =
    q.data && "briefs" in q.data ? q.data.briefs : null;
  const note: ReactNode = q.isError ? (
    <Note
      tone="bad"
      title={reconnect ? "Jira needs to reconnect" : "Jira is not responding"}
      action={
        <>
          {reconnect && (
            <Reconnect provider="atlassian" className="btn">
              Reconnect Jira
            </Reconnect>
          )}
          <button type="button" className="btn" onClick={() => q.refetch()}>
            Retry
          </button>
        </>
      }
    >
      Tickets show only their key, with no title or status.
    </Note>
  ) : q.data && "disabled" in q.data ? (
    <Note title="Jira is not configured">Tickets show only their key.</Note>
  ) : null;
  return { briefs, note };
}

// One line on what the figures are made of, where the page used to open and close with it.
export function Meta({ r, now }: { r: UsageReport; now: number }) {
  return (
    <p className="max-w-[90ch] text-[12px] text-ink-2 tabular-nums">
      {r.total.cost !== null && <span>{money(r.total.cost)} API equivalent · </span>}
      <span title={tokenTitle(r.total)}>{tokenText(totalTokens(r.total))} tokens</span> ·{" "}
      <span>{r.total.calls.toLocaleString(LOCALE)} calls</span>
      {r.ingest.lastRunAt &&
        ` · transcripts read ${relativeTime(r.ingest.lastRunAt, now)}, ${r.ingest.files.toLocaleString(LOCALE)} Claude, Codex and Grok files`}
    </p>
  );
}

// What the figures mean: tokens with no prices, or a cost that is the API's price, not a bill,
// with the models it leaves out.
export function PriceNote({ L, r }: { L: Ledger; r: UsageReport }) {
  if (L.o.unit === "tokens")
    return (
      <Note title="No prices">
        No model in this period has a price in data/config.json, so the figures are in tokens, and
        {pct(L.o.cacheShare)} of them are cache reads. With prices, everything switches to cost.
      </Note>
    );
  return (
    <Note title="Equivalent API cost">
      Using the prices under pricing in data/config.json; a subscription is not billed per token.
      Tokens include the cache.
      {r.unpriced.length > 0 && (
        <>
          {" "}
          No price, left out of the cost: <span className="font-mono">{r.unpriced.join(", ")}</span>
          {". Rows with * carry some of their tokens."}
        </>
      )}
    </Note>
  );
}

export function IngestNote({ errors }: { errors: string[] }) {
  if (errors.length === 0) return null;
  return (
    <Note tone="bad" title={`Could not read ${errors.length} files`}>
      What they contain is missing from the figures.
      <span className="mt-1 flex flex-col font-mono text-[11px]">
        {errors.slice(0, 5).map((e) => (
          <span key={e} className="truncate" title={e}>
            {e}
          </span>
        ))}
      </span>
    </Note>
  );
}
