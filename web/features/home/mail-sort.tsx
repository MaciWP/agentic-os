import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import {
  type ItemResult,
  type MailAccount,
  type Proposal,
  type ProposalItem,
  sortPromptId,
} from "../../../shared/mail-sort.ts";
import { useAccess } from "../../access.ts";
import { ApiError } from "../../api.ts";
import { relativeTime } from "../../format.ts";
import { plural, t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { LOCALE } from "../../locale.ts";
import { storageFamily } from "../../storage.ts";
import { errorText, InlineError, Reconnect } from "../../ui.tsx";
import {
  createTerminal,
  openTerminalWindow,
  type TerminalInfo,
  useLaunch,
  useTerminalAction,
  useTerminals,
} from "../terminals/queries.ts";
import { useProposal, useSortActions } from "../today/queries.ts";
import { useEscape } from "../today/thread.tsx";

// The mail categorizer in Home: "Categorize" starts an agent on the column's saved prompt, out
// of sight, and removes it once its proposal lands;
// what it proposes is reviewed here, in the center, and applied only after the user's click in
// AgenticMac's dialog on the Mac (server/features/mail). Nothing is ever sent or deleted for good.

export const ACCOUNT_LABEL: Record<MailAccount, string> = {
  work: tx("Work"),
  personal: tx("Personal"),
};
const TRASH: Record<MailAccount, string> = {
  work: tx("Deleted items"),
  personal: tx("Trash"),
};

export type ProposalGroup = {
  key: string;
  title: string;
  // The folder does not exist yet: applying creates it.
  isNew: boolean;
  items: ProposalItem[];
};

// Folders sort by name; the archive and the trash go last, in that order.
const LAST: Record<string, number> = { archive: 1, trash: 2 };

// One group per folder, by name, then the archive and the trash.
export function proposalGroups(account: MailAccount, items: ProposalItem[]): ProposalGroup[] {
  const groups = new Map<string, ProposalItem[]>();
  for (const item of items) {
    const key = item.op === "move" ? `move:${item.folder ?? ""}` : item.op;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups]
    .sort(([a], [b]) => (LAST[a] ?? 0) - (LAST[b] ?? 0) || a.localeCompare(b))
    .map(([key, items]) => ({
      key,
      title:
        key === "trash"
          ? TRASH[account]
          : key === "archive"
            ? tx("Archive (no label)")
            : key.slice("move:".length),
      isNew: items.some((i) => i.newFolder),
      items,
    }));
}

const RESULT: Record<ItemResult, [string, string]> = {
  ok: [tx("sorted"), tx("sorted")],
  skipped: [tx("not marked"), tx("not marked")],
  gone: [tx("no longer in the inbox"), tx("no longer in the inbox")],
  not_found: [tx("not found"), tx("not found")],
  no_folder: [tx("no folder"), tx("no folder")],
  error: [tx("failed"), tx("failed")],
  unknown: [tx("left the inbox unconfirmed"), tx("left the inbox unconfirmed")],
};

// "12 sorted · 1 failed", in the order RESULT names them.
export function resultLine(items: ProposalItem[]): string {
  const counts = new Map<ItemResult, number>();
  for (const i of items) if (i.result) counts.set(i.result, (counts.get(i.result) ?? 0) + 1);
  return (Object.keys(RESULT) as ItemResult[])
    .flatMap((r) => {
      const n = counts.get(r);
      return n ? [`${n} ${RESULT[r][n === 1 ? 0 : 1]}`] : [];
    })
    .join(" · ");
}

// What a failed apply means; a cancel or a timeout moved nothing.
export function applyError(error: unknown): string {
  if (error instanceof ApiError && error.code === "cancelled")
    return tx("Cancelled on the Mac: nothing was moved.");
  if (error instanceof ApiError && error.code === "timeout")
    return tx("Nobody confirmed on the Mac in time: nothing was moved.");
  if (error instanceof ApiError && error.code === "busy")
    return tx("This proposal is already being applied. Wait until it ends.");
  return tx("Could not apply: {error}", { error: errorText(error) });
}

// After an apply cut short, what moved ("ok") is never ticked nor sent again, and what the
// user unticked ("skipped") stays unticked; the rest starts ticked.
export const firstTicked = (items: ProposalItem[]) =>
  new Set(items.flatMap((i) => (i.result === "ok" || i.result === "skipped" ? [] : [i.id])));
export const toSend = (items: ProposalItem[], kept: ReadonlySet<string>) =>
  items.flatMap((i) => (kept.has(i.id) && i.result !== "ok" ? [i.id] : []));

// The apply button: the count left, then the dialog until a batch lands, then the progress
// against what was sorted plus what was sent at the click.
export type Started = { sorted: number; total: number };
export function applyLabel(left: number, sorted: number, started: Started | null): string {
  if (!started) return tx("Apply all {n}", { n: left });
  return sorted > started.sorted
    ? tx("Sorting… {sorted} of {total}", { sorted, total: started.total })
    : tx("Confirm on the Mac…");
}

// The agent "Categorize" started, per account, so a reload still knows it is running.
const sortAgent = storageFamily("aos.sort-agent:", { schema: z.string(), fallback: "" });

// That agent, read from the terminals: running until a proposal newer than its start lands
// ("done": it is removed). "stopped" when it waits on the user with none (nothing to sort, a
// refused proposal, a question): kept, so the user can open it. "gone" when it ended or
// vanished first.
export type AgentState = "running" | "stopped" | "done" | "gone";
export function agentState(
  agent: Pick<TerminalInfo, "startedAt" | "endedAt" | "agent"> | undefined,
  proposal: Pick<Proposal, "createdAt"> | null,
): AgentState {
  if (!agent) return "gone";
  if (proposal && Date.parse(proposal.createdAt) >= Date.parse(agent.startedAt)) return "done";
  if (agent.endedAt) return "gone";
  return agent.agent?.state === "needs_you" ? "stopped" : "running";
}

// When the inbox was last handed to the agent on its own, per account: a reload or a second
// tab sees it too, so mail already sorted never starts another.
const sortAuto = storageFamily("aos.sort-auto:", { schema: z.string(), fallback: "" });

// Mail newer than the last start, and nothing waiting on the user or the agent: start it.
export function shouldAutoSort(o: {
  newest: string | null;
  last: string;
  pending: boolean;
  agent: AgentState | null;
  launching: boolean;
}): boolean {
  if (!o.newest || o.pending || o.launching) return false;
  if (o.agent !== null && o.agent !== "gone") return false;
  return !o.last || Date.parse(o.newest) > Date.parse(o.last);
}

// The column's footer: start the agent out of sight, on its own when new mail lands, and
// review what it proposed.
export function SortActions({
  account,
  newest = null,
  onReview,
}: {
  account: MailAccount;
  newest?: string | null;
  onReview: () => void;
}) {
  const q = useProposal(account);
  const terminals = useTerminals();
  const { mutate: act } = useTerminalAction();
  const [agentId, setAgentId] = useState(() => sortAgent.get(account));
  const run = useLaunch((t) => {
    sortAgent.set(account, t.id);
    setAgentId(t.id);
  });
  const pending = q.data?.proposal;
  const state =
    agentId && terminals.data
      ? agentState(
          terminals.data.terminals.find((t) => t.id === agentId),
          pending ?? null,
        )
      : null;
  useEffect(() => {
    // A stopped agent stays known: its proposal may still land after its turn ends.
    if (!agentId || !state || state === "running" || state === "stopped") return;
    if (state === "done") act({ id: agentId, action: "remove" });
    sortAgent.remove(account);
    setAgentId("");
  }, [state, agentId, account, act]);
  const busy = run.pending || state === "running";
  const start = () =>
    run.launch(() =>
      createTerminal("claude", "scratch", {
        savedPrompt: sortPromptId(account),
        model: "sonnet",
        effort: "medium",
      }),
    );
  // Only once the proposal and the terminals are read: an unknown state never starts one.
  const auto =
    q.isSuccess &&
    terminals.isSuccess &&
    shouldAutoSort({
      newest,
      last: sortAuto.get(account),
      pending: Boolean(pending),
      agent: agentId ? state : null,
      launching: run.pending,
    });
  useEffect(() => {
    if (!auto || !newest) return;
    sortAuto.set(account, newest);
    start();
  });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn text-xs"
          disabled={busy}
          title={tx(
            "Starts an agent in the background that proposes where each mail goes; the review shows here when it is ready. It moves nothing.",
          )}
          onClick={start}
        >
          {busy ? tx("Categorizing…") : tx("Categorize")}
        </button>
        {pending && (
          <button type="button" className="btn text-xs" onClick={onReview}>
            {tx("Review proposal · {n}", { n: pending.items.length })}
          </button>
        )}
      </div>
      {q.isError && (
        <InlineError className="text-xs">
          {tx("Could not read the proposal: {error}", { error: errorText(q.error) })}
        </InlineError>
      )}
      {state === "stopped" && (
        <p className="text-xs text-ink-2">
          {tx("The agent stopped without a proposal.")}{" "}
          <button type="button" className="underline" onClick={() => openTerminalWindow(agentId)}>
            {tx("Open it")}
          </button>
        </p>
      )}
      {run.error && <InlineError className="text-xs">{run.error}</InlineError>}
    </div>
  );
}

// The review: every mail ticked at first; the user unticks what stays and applies the rest.
// After an apply cut short, what moved shows as sorted and what was unticked stays unticked.
export function ProposalView({ account, onClose }: { account: MailAccount; onClose: () => void }) {
  useEscape(onClose);
  const q = useProposal(account);
  const [done, setDone] = useState<Proposal | null>(null);
  const proposal = done ?? q.data?.proposal ?? null;
  return (
    <article
      aria-labelledby="sort-title"
      className="mx-auto w-full max-w-[760px] px-5 py-5 md:px-8"
    >
      <button type="button" className="btn-ghost -ml-2 text-xs" onClick={onClose} title="Esc">
        <Icon name="close" size={12} /> {tx("Close")}
      </button>
      <h1 id="sort-title" className="mt-3 text-[20px] leading-7 font-semibold">
        {tx("Sort {account}", { account: ACCOUNT_LABEL[account] })}
      </h1>
      {q.isPending && !done ? (
        <p className="mt-2 text-ui text-ink-2">{tx("Reading the proposal…")}</p>
      ) : q.isError && !done ? (
        <InlineError className="mt-2 text-ui">
          {tx("Could not read the proposal: {error}", { error: errorText(q.error) })}
        </InlineError>
      ) : !proposal ? (
        <p className="mt-2 text-ui text-ink-2">
          {tx(
            "No pending proposal. Press “Categorize” in the {account} column so an agent prepares one.",
            { account: ACCOUNT_LABEL[account] },
          )}
        </p>
      ) : done ? (
        <Applied proposal={done} />
      ) : (
        <Review key={proposal.id} proposal={proposal} onApplied={setDone} onDiscarded={onClose} />
      )}
    </article>
  );
}

function Review({
  proposal,
  onApplied,
  onDiscarded,
}: {
  proposal: Proposal;
  onApplied: (p: Proposal) => void;
  onDiscarded: () => void;
}) {
  const act = useSortActions();
  const access = useAccess();
  // What moved already, saved after each batch of a long apply: never sent again.
  const sorted = new Set(proposal.items.flatMap((i) => (i.result === "ok" ? [i.id] : [])));
  const [kept, setKept] = useState(() => firstTicked(proposal.items));
  const left = toSend(proposal.items, kept);
  // "apply" for all of it, a group's key for that group alone.
  const [busy, setBusy] = useState<string | null>(null);
  const [started, setStarted] = useState<Started | null>(null);
  const [error, setError] = useState<unknown>(null);
  const groups = useMemo(
    () => proposalGroups(proposal.account, proposal.items),
    [proposal.account, proposal.items],
  );
  const remote = access.data?.desktop === false;
  const toggle = (ids: string[], on: boolean) =>
    setKept((k) => {
      const next = new Set(k);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  // `group`: that group's ticked mail alone; the rest stays pending, and the review stays open.
  const run = (what: "apply" | "discard", group?: { key: string; ids: string[] }) => {
    setBusy(group?.key ?? what);
    setError(null);
    const send = group?.ids ?? left;
    if (what === "apply") setStarted({ sorted: sorted.size, total: sorted.size + send.length });
    (what === "discard"
      ? act.discard(proposal.id).then(onDiscarded)
      : act
          .apply(proposal.id, send, group !== undefined)
          .then(({ proposal: p }) => (p.status === "pending" ? undefined : onApplied(p)))
    )
      .catch(setError)
      .finally(() => {
        setBusy(null);
        setStarted(null);
      });
  };
  const reconnect = error instanceof ApiError && error.code === "reconnect_required";

  return (
    <>
      <p className="mt-1 text-ui text-ink-2">
        {tx(
          "{mails} · proposal {when}. Untick what should stay where it is; nothing moves until you confirm on the Mac.",
          {
            mails: plural(
              proposal.items.length,
              { one: "{n} mail", other: "{n} mails" },
              { n: proposal.items.length.toLocaleString(LOCALE) },
            ),
            when: relativeTime(proposal.createdAt, Date.now()),
          },
        )}
      </p>
      {sorted.size > 0 && busy === null && (
        <p className="mt-1 text-ui">
          {plural(
            sorted.size,
            {
              one: "{n} mail is already sorted; applying moves only the rest.",
              other: "{n} mails are already sorted; applying moves only the rest.",
            },
            { n: sorted.size.toLocaleString(LOCALE) },
          )}
        </p>
      )}
      <div className="mt-4 flex flex-col gap-4">
        {groups.map((g) => {
          const ids = g.items.flatMap((i) => (sorted.has(i.id) ? [] : [i.id]));
          const ticked = ids.filter((id) => kept.has(id));
          const on = ticked.length;
          return (
            <fieldset key={g.key} className="flex flex-col gap-1">
              <legend className="flex w-full items-center gap-2 px-1 pb-1">
                <input
                  type="checkbox"
                  aria-label={tx("All in {folder}", { folder: g.title })}
                  checked={ids.length > 0 && on === ids.length}
                  disabled={ids.length === 0}
                  ref={(el) => {
                    if (el) el.indeterminate = on > 0 && on < ids.length;
                  }}
                  onChange={(e) => toggle(ids, e.target.checked)}
                />
                <span className="text-ui font-semibold">→ {g.title}</span>
                {g.isNew && <span className="pill">{tx("new folder")}</span>}
                <span className="text-xs text-ink-2 tabular-nums">
                  {tx("{on} of {total}", { on, total: ids.length })}
                  {ids.length < g.items.length &&
                    ` · ${tx("{n} sorted", { n: g.items.length - ids.length })}`}
                </span>
                {ids.length > 0 && (
                  <button
                    type="button"
                    className="btn ml-auto text-xs"
                    disabled={busy !== null || on === 0 || remote}
                    onClick={() => run("apply", { key: g.key, ids: ticked })}
                  >
                    {busy === g.key ? tx("Confirm on the Mac…") : tx("Apply {n}", { n: on })}
                  </button>
                )}
              </legend>
              {g.items.map((i) =>
                sorted.has(i.id) ? (
                  <div key={i.id} className="flex items-start gap-2 px-2 py-1.5">
                    <span className="mt-0.5 shrink-0 text-2xs text-ink-2">{tx("Sorted")}</span>
                    <MailLine i={i} />
                  </div>
                ) : (
                  <div key={i.id} className="flex items-start gap-2">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-[var(--selected)]">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={kept.has(i.id)}
                        onChange={(e) => toggle([i.id], e.target.checked)}
                      />
                      <MailLine i={i} />
                    </label>
                    {/* This mail alone, ticked or not: the button says what moves. */}
                    <button
                      type="button"
                      className="btn-ghost mt-1 shrink-0 text-xs"
                      aria-label={tx("Apply: {subject}", {
                        subject: i.subject ?? tx("(no subject)"),
                      })}
                      disabled={busy !== null || remote}
                      onClick={() => run("apply", { key: i.id, ids: [i.id] })}
                    >
                      {busy === i.id ? tx("Confirm on the Mac…") : tx("Apply")}
                    </button>
                  </div>
                ),
              )}
            </fieldset>
          );
        })}
      </div>
      <div className="sticky bottom-0 mt-4 flex flex-wrap items-center gap-2 border-t border-line bg-bg py-3">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy !== null || left.length === 0 || remote}
          onClick={() => run("apply")}
        >
          {applyLabel(left.length, sorted.size, busy === "apply" ? started : null)}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy !== null}
          onClick={() => run("discard")}
        >
          {tx("Discard")}
        </button>
        <span className="text-xs text-ink-2">
          {remote
            ? tx("Applied from the Mac: the confirmation dialog appears on its screen.")
            : busy === "apply"
              ? tx(
                  "Confirm on the Mac; then the mail moves in batches of 500, and thousands take minutes. Keep this page open.",
                )
              : tx(
                  "A dialog will appear on the Mac to confirm. Nothing is sent or deleted for good.",
                )}
        </span>
      </div>
      {error !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <InlineError className="text-ui">
            {reconnect
              ? tx("Google needs permission to sort Gmail: reconnect it and apply again.")
              : applyError(error)}
          </InlineError>
          {reconnect && (
            <Reconnect provider="google" className="btn text-xs">
              {tx("Reconnect Google")}
            </Reconnect>
          )}
        </div>
      )}
    </>
  );
}

function MailLine({ i }: { i: ProposalItem }) {
  const subject = i.subject ?? tx("(no subject)");
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex gap-2 text-ui">
        <span className="shrink-0 font-medium">{i.from || tx("(no sender)")}</span>
        <span className="min-w-0 truncate" title={subject}>
          {subject}
        </span>
      </span>
      <span className="text-xs text-ink-2">{i.reason}</span>
    </span>
  );
}

function Applied({ proposal }: { proposal: Proposal }) {
  const failed = proposal.items.filter((i) => i.result && !["ok", "skipped"].includes(i.result));
  return (
    <div className="mt-2 flex flex-col gap-3">
      <p role="status" className="text-ui">
        {tx("Applied: {results}.", { results: resultLine(proposal.items) })}
      </p>
      {failed.length > 0 && (
        <ul className="flex flex-col gap-1">
          {failed.map((i) => (
            <li key={i.id} className="text-ui">
              <span className="font-medium">{i.from || tx("(no sender)")}</span>{" "}
              {i.subject ?? tx("(no subject)")}{" "}
              <span className="text-ink-2">· {RESULT[i.result as ItemResult][0]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
