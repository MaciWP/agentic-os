import type { ReactNode } from "react";
import { ISSUE_KEY } from "../../../shared/envs.ts";
import { ApiError } from "../../api.ts";
import { relativeTime } from "../../format.ts";
import { t } from "../../i18n.ts";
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
      title={reconnect ? t("Jira needs to reconnect") : t("Jira is not responding")}
      action={
        <>
          {reconnect && (
            <Reconnect provider="atlassian" className="btn">
              {t("Reconnect Jira")}
            </Reconnect>
          )}
          <button type="button" className="btn" onClick={() => q.refetch()}>
            {t("Retry")}
          </button>
        </>
      }
    >
      {t("Tickets show only their key, with no title or status.")}
    </Note>
  ) : q.data && "disabled" in q.data ? (
    <Note title={t("Jira is not configured")}>{t("Tickets show only their key.")}</Note>
  ) : null;
  return { briefs, note };
}

// One line on what the figures are made of, where the page used to open and close with it.
export function Meta({ r, now }: { r: UsageReport; now: number }) {
  return (
    <p className="max-w-[90ch] text-xs text-ink-2 tabular-nums">
      {r.total.cost !== null && (
        <span>{t("{amount} API equivalent · ", { amount: money(r.total.cost) })}</span>
      )}
      <span title={tokenTitle(r.total)}>
        {t("{tokens} tokens", { tokens: tokenText(totalTokens(r.total)) })}
      </span>{" "}
      · <span>{t("{count} calls", { count: r.total.calls.toLocaleString(LOCALE) })}</span>
      {r.ingest.lastRunAt &&
        t(" · transcripts read {when}, {files} Claude, Codex and Grok files", {
          when: relativeTime(r.ingest.lastRunAt, now),
          files: r.ingest.files.toLocaleString(LOCALE),
        })}
    </p>
  );
}

// What the figures mean: tokens with no prices, or a cost that is the API's price, not a bill,
// with the models it leaves out.
export function PriceNote({ L, r }: { L: Ledger; r: UsageReport }) {
  if (L.o.unit === "tokens")
    return (
      <Note title={t("No prices")}>
        {t(
          "No model in this period has a price in data/config.json, so the figures are in tokens, and{share} of them are cache reads. With prices, everything switches to cost.",
          { share: pct(L.o.cacheShare) },
        )}
      </Note>
    );
  return (
    <Note title={t("Equivalent API cost")}>
      {t(
        "Using the prices under pricing in data/config.json; a subscription is not billed per token. Tokens include the cache.",
      )}
      {r.unpriced.length > 0 && (
        <>
          {" "}
          {t("No price, left out of the cost:")}{" "}
          <span data-i18n="server" className="font-mono">
            {r.unpriced.join(", ")}
          </span>
          {t(". Rows with * carry some of their tokens.")}
        </>
      )}
    </Note>
  );
}

export function IngestNote({ errors }: { errors: string[] }) {
  if (errors.length === 0) return null;
  return (
    <Note tone="bad" title={t("Could not read {n} files", { n: errors.length })}>
      {t("What they contain is missing from the figures.")}
      <span data-i18n="server" className="mt-1 flex flex-col font-mono text-2xs">
        {errors.slice(0, 5).map((e) => (
          <span key={e} className="truncate" title={e}>
            {e}
          </span>
        ))}
      </span>
    </Note>
  );
}
