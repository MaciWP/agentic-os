import { cn } from "cn";
import { type CSSProperties, useState } from "react";
import { type Attempt, Consultation, type Participant } from "../../../shared/coordination.ts";
import { HARNESS_CAPABILITIES } from "../../../shared/harness-capabilities.ts";
import { relativeTime } from "../../format.ts";
import { LOCALE } from "../../locale.ts";
import { ErrorState, GroupHead, InfoTip, InlineError, SkeletonRows } from "../../ui.tsx";
import { duration } from "../monitor/queries.ts";
import { HarnessLogo } from "../terminals/logos.tsx";
import { HARNESS_LABEL, useTerminals } from "../terminals/queries.ts";
import {
  field,
  STATE,
  type Summary,
  usageFacts,
  useCapabilities,
  useConsultation,
  useCoordAction,
} from "./queries.ts";

type Listed = Summary["consultations"][number];

// A consultation's state as a dot: amber while it waits on the user, green while it runs, red
// when it failed, grey once over. The word sits beside it.
const DOT: Record<Listed["state"], string> = {
  preparing: "bg-ink-2",
  pending: "bg-warn",
  approved: "bg-warn",
  running: "bg-ok",
  finished: "bg-ink-2",
  cancelled: "bg-ink-2",
  failed: "bg-bad",
};

export function Consultations({ data }: { data: Summary }) {
  const [selected, select] = useState("");
  const [creating, create] = useState(false);
  const active = selected || data.consultations[0]?.id || "";
  const now = Date.now();
  return (
    <div className="grid min-h-0 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <section aria-label="Consultations" className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center gap-1">
          <GroupHead as="h2" title="Consultations" count={data.consultations.length} />
          <InfoTip>
            Independent opinions on the same snapshot of the code. Each batch needs your approval.
          </InfoTip>
          <button
            type="button"
            className="btn btn-primary ml-auto"
            onClick={() => create(!creating)}
            aria-expanded={creating}
          >
            New consultation
          </button>
        </div>
        {data.consultations.length === 0 && (
          <p className="text-[12px] text-ink-2">No consultations yet.</p>
        )}
        <ul className="flex flex-col gap-0.5">
          {data.consultations.map((q) => (
            <li key={q.id}>
              <button
                type="button"
                className={cn(
                  "flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-[var(--hover)]",
                  q.id === active && "bg-[var(--selected)]",
                )}
                aria-pressed={q.id === active}
                onClick={() => {
                  select(q.id);
                  create(false);
                }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[q.state])} />
                  <span className="min-w-0 flex-1 truncate text-[13px]" title={q.prompt}>
                    {q.prompt}
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5 pl-4 text-[11px] text-ink-2">
                  {[...new Set(q.attempts.map((a) => a.participant.harness))].map((h) => (
                    <span key={h} className="inline-flex">
                      <HarnessLogo kind={h} size={12} />
                      <span className="sr-only">{HARNESS_LABEL[h]}</span>
                    </span>
                  ))}
                  <span className="truncate">{STATE[q.state]}</span>
                  <time
                    dateTime={q.createdAt}
                    title={new Date(q.createdAt).toLocaleString(LOCALE)}
                    className="ml-auto shrink-0 tabular-nums"
                  >
                    {relativeTime(q.createdAt, now)}
                  </time>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section
        aria-label={creating ? "Prepare consultation" : "Consultation detail"}
        className="min-w-0"
      >
        {creating ? (
          <NewConsultation
            onPrepared={(id) => {
              select(id);
              create(false);
            }}
          />
        ) : active ? (
          <ConsultationDetail key={active} id={active} onDeleted={() => select("")} />
        ) : null}
      </section>
    </div>
  );
}
function NewConsultation({ onPrepared }: { onPrepared: (id: string) => void }) {
  const caps = useCapabilities(),
    terminals = useTerminals(),
    action = useCoordAction();
  const [models, setModels] = useState<Record<string, string>>({});
  const [efforts, setEfforts] = useState<Record<string, string>>({});
  const locations = terminals.data?.locations ?? [];
  return (
    <form
      className="space-y-4 rounded-md border border-line p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const participants = (caps.data?.adapters ?? [])
          .filter((a) => a.available && models[a.harness]?.trim())
          .map((a) => ({
            harness: a.harness,
            model: models[a.harness]?.trim(),
            ...(efforts[a.harness] && { effort: efforts[a.harness] }),
          }));
        action.mutate(
          {
            path: "/consultations",
            body: {
              requestId: crypto.randomUUID(),
              location: form.get("location"),
              prompt: form.get("prompt"),
              context: form.get("context"),
              participants,
              timeoutMs: Number(form.get("minutes")) * 60_000,
            },
          },
          { onSuccess: (value) => onPrepared(Consultation.parse(value).id) },
        );
      }}
    >
      <h2 className="text-[15px] font-semibold">Prepare consultation</h2>
      <label className="block">
        Project
        <select name="location" required className={`${field} mt-1`}>
          <option value="">Select a project</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Question
        <textarea name="prompt" required rows={4} maxLength={12000} className={`${field} mt-1`} />
      </label>
      <label className="block">
        Additional context
        <textarea name="context" rows={2} maxLength={32000} className={`${field} mt-1`} />
      </label>
      {caps.isPending && <SkeletonRows count={2} />}
      {caps.isError && <ErrorState error={caps.error} onRetry={() => caps.refetch()} />}
      <fieldset className="space-y-3">
        <legend className="mb-2 font-medium">Models · pick at least two harnesses</legend>
        {caps.data?.adapters.map((a) => (
          <div key={a.harness} className="grid gap-2 sm:grid-cols-2">
            <label>
              {HARNESS_LABEL[a.harness]}
              <input
                aria-label={`Model for ${HARNESS_LABEL[a.harness]}`}
                className={`${field} mt-1`}
                disabled={!a.available}
                value={models[a.harness] ?? ""}
                onChange={(e) => setModels({ ...models, [a.harness]: e.target.value })}
                placeholder="Model identifier"
              />
            </label>
            <label>
              Effort
              <select
                className={`${field} mt-1`}
                aria-label={`Effort for ${HARNESS_LABEL[a.harness]}`}
                disabled={!a.available}
                value={efforts[a.harness] ?? ""}
                onChange={(e) => setEfforts({ ...efforts, [a.harness]: e.target.value })}
              >
                <option value="">Model default</option>
                {HARNESS_CAPABILITIES[a.harness].consultation.map((e) => (
                  <option key={e} value={e}>
                    {e}
                  </option>
                ))}
              </select>
            </label>
            {!a.available && (
              <p className="text-[12px] text-warn sm:col-span-2">
                {a.harness === "grok"
                  ? "Grok is not available for consultations: its output and read-only isolation are not verified yet."
                  : a.reason}
              </p>
            )}
          </div>
        ))}
      </fieldset>
      <label className="block">
        Minutes per answer
        <input
          name="minutes"
          type="number"
          min={1}
          max={60}
          defaultValue={10}
          required
          className={`${field} mt-1`}
        />
      </label>
      {action.isError && <ErrorState error={action.error} />}
      <div className="flex items-center gap-2">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={action.isPending || Object.values(models).filter((m) => m.trim()).length < 2}
        >
          {action.isPending ? "Capturing code…" : "Prepare batch"}
        </button>
        <InfoTip>
          Local changes and non-ignored files will be saved. You can review the batch before
          launching it. There are no automatic retries.
        </InfoTip>
      </div>
    </form>
  );
}
function ConsultationDetail({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const query = useConsultation(id),
    action = useCoordAction();
  const [synthesis, setSynthesis] = useState(false);
  if (query.isPending) return <SkeletonRows />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const q = query.data,
    queued = q.attempts.filter((a) => a.state === "queued");
  const closed = ["finished", "cancelled", "failed"].includes(q.state);
  const opinions = q.attempts.filter((a) => a.kind === "opinion");
  const syntheses = q.attempts.filter((a) => a.kind === "synthesis");
  return (
    <div className="space-y-4">
      <div className="rounded-md border border-line p-4">
        <h2 className="whitespace-pre-wrap break-words text-[15px] font-semibold">
          {q.input.prompt}
        </h2>
        <p className="mt-2 text-[12px] text-ink-2">
          {STATE[q.state]} · {q.input.location} · {q.input.timeoutMs / 60_000} min per answer
        </p>
        {q.fingerprint && (
          <p className="mt-1 break-all font-mono text-[11px] text-ink-2" title={q.fingerprint}>
            Snapshot: {q.fingerprint}
          </p>
        )}
        {q.contextText && (
          <details className="mt-3">
            <summary className="cursor-pointer">Batch context</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words text-[12px]">{q.contextText}</pre>
          </details>
        )}
        {q.error && <InlineError className="mt-2">{q.error}</InlineError>}
        {queued.length > 0 && (
          <ul className="my-3 space-y-1">
            {queued.map((a) => (
              <li key={a.id}>
                {HARNESS_LABEL[a.participant.harness]} · <strong>{a.participant.model}</strong> ·{" "}
                {a.participant.effort ?? "default effort"}
                {a.kind === "synthesis" ? " · synthesis" : ""}
              </li>
            ))}
          </ul>
        )}
        {q.state === "approved" && (
          <p role="status" className="mt-2 text-warn">
            Approved; the start is not confirmed yet. Check the state before creating another
            consultation.
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {q.state === "approved" && (
            <button
              type="button"
              className="btn"
              disabled={action.isPending}
              onClick={() => action.mutate({ path: `/consultations/${id}/start` })}
            >
              Retry approved start
            </button>
          )}
          {q.state === "pending" && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={action.isPending}
              onClick={() =>
                action.mutate({
                  path: `/consultations/${id}/approve`,
                  body: { fingerprint: q.fingerprint, attempts: queued.map((a) => a.id) },
                })
              }
            >
              Approve and launch {queued.length} {queued.length === 1 ? "answer" : "answers"}
            </button>
          )}
          {!closed && (
            <button
              type="button"
              className="btn"
              disabled={action.isPending}
              onClick={() => action.mutate({ path: `/consultations/${id}/cancel` })}
            >
              Cancel consultation
            </button>
          )}
          {closed && q.attempts.some((a) => a.kind === "opinion" && a.state === "succeeded") && (
            <button
              type="button"
              className="btn"
              onClick={() => setSynthesis(!synthesis)}
              aria-expanded={synthesis}
            >
              Prepare synthesis
            </button>
          )}
          {closed && (
            <button
              type="button"
              className="btn"
              disabled={action.isPending}
              onClick={() => {
                if (window.confirm("Delete this consultation, its answers and the local snapshot?"))
                  action.mutate(
                    { path: `/consultations/${id}`, method: "DELETE", body: { confirm: id } },
                    { onSuccess: onDeleted },
                  );
              }}
            >
              Delete consultation
            </button>
          )}
        </div>
      </div>
      {synthesis && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const participant = { harness: f.get("harness"), model: f.get("model") } as Participant;
            action.mutate(
              { path: `/consultations/${id}/followup`, body: { kind: "synthesis", participant } },
              { onSuccess: () => setSynthesis(false) },
            );
          }}
        >
          <label>
            Harness
            <select name="harness" className={field}>
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
            </select>
          </label>
          <label>
            Model
            <input name="model" required className={field} />
          </label>
          <button type="submit" className="btn" disabled={action.isPending}>
            Prepare synthesis for approval
          </button>
        </form>
      )}
      {q.snapshotInfo && (
        <p className="mt-2 text-[12px] text-ink-2">
          {q.snapshotInfo.files} files · {Math.ceil(q.snapshotInfo.bytes / 1024)} KiB · revision{" "}
          {q.snapshotInfo.head}
        </p>
      )}
      {Boolean(q.snapshotInfo?.excluded.length) && (
        <details className="mt-2 text-warn">
          <summary>Links excluded from the snapshot ({q.snapshotInfo?.excluded.length})</summary>
          <ul>
            {q.snapshotInfo?.excluded.map((path) => (
              <li key={path} className="break-all">
                {path}
              </li>
            ))}
          </ul>
        </details>
      )}
      {action.isError && <ErrorState error={action.error} />}
      {syntheses.map((a) => (
        <Answer key={a.id} a={a} closed={closed} id={id} />
      ))}
      <div
        className="grid gap-3 lg:grid-cols-[repeat(var(--n),minmax(0,1fr))]"
        style={{ "--n": Math.max(1, opinions.length) } as CSSProperties}
      >
        {opinions.map((a) => (
          <Answer key={a.id} a={a} closed={closed} id={id} />
        ))}
      </div>
    </div>
  );
}

// One answer as a column: a head in its harness's colour, as a Deck tile's, then the answer, its
// error, and what it cost and took when the harness said so.
function Answer({ a, closed, id }: { a: Attempt; closed: boolean; id: string }) {
  const action = useCoordAction();
  const facts = [
    ...usageFacts(a.usage),
    ...(a.startedAt && a.endedAt
      ? [duration(Date.parse(a.endedAt) - Date.parse(a.startedAt))]
      : []),
  ];
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-md border border-line bg-panel">
      <header
        data-harness={a.participant.harness}
        className="flex h-9 shrink-0 items-center gap-1.5 border-b border-white/10 bg-[color-mix(in_oklab,var(--h,var(--term-header))_24%,var(--term-header))] px-2 text-[12px] text-term-ink"
      >
        <HarnessLogo kind={a.participant.harness} size={13} />
        <h3 className="min-w-0 truncate font-semibold" title={a.participant.model}>
          {HARNESS_LABEL[a.participant.harness]} · {a.participant.model}
          {a.kind === "synthesis" ? " · Synthesis" : ""}
        </h3>
        {a.participant.effort && <span className="shrink-0">{a.participant.effort}</span>}
        <span className="ml-auto shrink-0">{STATE[a.state]}</span>
      </header>
      <div className="flex min-w-0 flex-col gap-2 p-3">
        {a.result && (
          <pre className="whitespace-pre-wrap break-words font-sans text-[13px]">{a.result}</pre>
        )}
        {a.error && <InlineError className="break-words text-[12px]">{a.error}</InlineError>}
        {facts.length > 0 && (
          <p className="text-[12px] text-ink-2 tabular-nums">{facts.join(" · ")}</p>
        )}
        {a.usage && (
          <details className="text-[12px] text-ink-2">
            <summary className="cursor-pointer">Recorded usage</summary>
            <pre className="whitespace-pre-wrap">{JSON.stringify(a.usage, null, 2)}</pre>
          </details>
        )}
        {closed && ["failed", "timed_out", "interrupted", "cancelled"].includes(a.state) && (
          <button
            type="button"
            className="btn self-start"
            disabled={action.isPending}
            onClick={() =>
              action.mutate({
                path: `/consultations/${id}/followup`,
                body: { kind: "retry", attempt: a.id },
              })
            }
          >
            Prepare retry
          </button>
        )}
        {action.isError && <ErrorState error={action.error} />}
      </div>
    </article>
  );
}
