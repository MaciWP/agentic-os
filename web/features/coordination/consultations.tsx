import { useState } from "react";
import { Consultation, type Participant } from "../../../shared/coordination.ts";
import { HARNESS_CAPABILITIES } from "../../../shared/harness-capabilities.ts";
import { ErrorState, InlineError, SkeletonRows } from "../../ui.tsx";
import { HARNESS_LABEL, useTerminals } from "../terminals/queries.ts";
import {
  field,
  STATE,
  type Summary,
  useCapabilities,
  useConsultation,
  useCoordAction,
} from "./queries.ts";

export function Consultations({ data }: { data: Summary }) {
  const [selected, select] = useState("");
  const [creating, create] = useState(false);
  const active = selected || data.consultations[0]?.id || "";
  return (
    <div className="grid min-h-0 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <section aria-label="Consultations" className="min-w-0">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-semibold">Consultations</h2>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => create(!creating)}
            aria-expanded={creating}
          >
            New consultation
          </button>
        </div>
        <p className="mb-3 text-[12px] text-ink-2">
          Independent opinions on the same snapshot of the code. Each batch needs your approval.
        </p>
        {data.consultations.length === 0 && <p className="text-ink-2">No consultations yet.</p>}
        <ul className="space-y-1">
          {data.consultations.map((q) => (
            <li key={q.id}>
              <button
                type="button"
                className={`w-full rounded-md border border-line px-3 py-2 text-left hover:bg-hover ${q.id === active ? "bg-selected" : ""}`}
                aria-pressed={q.id === active}
                onClick={() => {
                  select(q.id);
                  create(false);
                }}
              >
                <span className="block break-words font-medium">{q.prompt}</span>
                <span className="text-[12px] text-ink-2">
                  {STATE[q.state]} · {q.attempts.length} answers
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
      <h2 className="font-semibold">Prepare consultation</h2>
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
      <p className="text-[12px] text-ink-2">
        Local changes and non-ignored files will be saved. You can review the batch before launching
        it. There are no automatic retries.
      </p>
      {action.isError && <ErrorState error={action.error} />}
      <button
        type="submit"
        className="btn btn-primary"
        disabled={action.isPending || Object.values(models).filter((m) => m.trim()).length < 2}
      >
        {action.isPending ? "Capturing code…" : "Prepare batch"}
      </button>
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
  return (
    <div className="space-y-4">
      <div className="rounded-md border border-line p-4">
        <h2 className="whitespace-pre-wrap break-words font-semibold">{q.input.prompt}</h2>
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
      <div className="grid gap-3 xl:grid-cols-2">
        {q.attempts.map((a) => (
          <article key={a.id} className="min-w-0 rounded-md border border-line p-4">
            <h3 className="font-semibold">
              {HARNESS_LABEL[a.participant.harness]} · {a.participant.model}
              {a.kind === "synthesis" ? " · Synthesis" : ""}
            </h3>
            <p className="mt-1 text-[12px] text-ink-2">{STATE[a.state]}</p>
            {a.result && (
              <pre className="mt-3 whitespace-pre-wrap break-words font-sans text-[13px]">
                {a.result}
              </pre>
            )}
            {a.error && <p className="mt-2 break-words text-bad">{a.error}</p>}
            {a.usage && (
              <details className="mt-2 text-[12px] text-ink-2">
                <summary>Recorded usage</summary>
                <pre className="whitespace-pre-wrap">{JSON.stringify(a.usage, null, 2)}</pre>
              </details>
            )}
            {closed && ["failed", "timed_out", "interrupted", "cancelled"].includes(a.state) && (
              <button
                type="button"
                className="btn mt-3"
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
          </article>
        ))}
      </div>
    </div>
  );
}
