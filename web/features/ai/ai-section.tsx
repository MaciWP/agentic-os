import type { ReactNode } from "react";
import type { Speed } from "../../../server/features/ai/speed.ts";
import { t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { errorText } from "../../ui.tsx";
import { Row, Section } from "../system/panel-rows.tsx";
import { type Ai, type AiAction, type AiState, useAi, useAiAction } from "./queries.ts";

const STATE_LABEL: Record<AiState["state"], string> = {
  off: tx("Off"),
  starting: tx("Starting…"),
  ready: tx("Ready", { ctx: "engine" }),
  failed: tx("Failed"),
};

const whole = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

// The last answer's speed in the row; how it read the prompt, its drafts and the session under it.
export function speedRow(speed: AiState["speed"]): { value: string; note: string } | null {
  const last = speed?.last;
  if (!last?.genTps) return null;
  const notes: string[] = [];
  if (last.promptTps !== null)
    notes.push(tx("Read the prompt at {n} tok/s.", { n: whole.format(last.promptTps) }));
  if (last.acceptance !== null)
    notes.push(tx("Kept {n} % of the drafted tokens.", { n: Math.round(last.acceptance * 100) }));
  const session: Speed | null | undefined = speed?.session;
  if (session?.genTps)
    notes.push(
      tx("Session: {n} tok/s over {tokens} tokens.", {
        n: whole.format(session.genTps),
        tokens: whole.format(session.genTokens),
      }),
    );
  return { value: tx("{n} tok/s", { n: whole.format(last.genTps) }), note: notes.join(" ") };
}

export function engineText(s: AiState): string {
  if (s.gameMode) return tx("Game mode: will not start");
  if (s.state === "ready" && s.inFlight > 0)
    return tx("Working ({n} in progress)", { n: s.inFlight });
  return STATE_LABEL[s.state];
}

// The engine's state and its controls. Starting takes about ten seconds; any Local Claude
// terminal starts it too, so the buttons are a shortcut, never a requirement.
export function AiRows({
  ai,
  pending,
  error,
  onAction,
}: {
  ai: Ai;
  pending: boolean;
  error: string | null;
  onAction: (a: AiAction) => void;
}) {
  const s = ai.state;
  const on = s.state === "starting" || s.state === "ready";
  const speed = speedRow(s.speed);
  return (
    <>
      <Row label={tx("Engine")} value={engineText(s)} />
      {speed && (
        <>
          <Row label={tx("Last answer")} value={speed.value} />
          {speed.note && <p className="text-[12px] text-ink-2">{speed.note}</p>}
        </>
      )}
      {s.state === "failed" && s.detail && <p className="text-[12px] text-bad">{s.detail}</p>}
      <p className="text-[12px] text-ink-2">
        {ai.machine ? tx("Runs on {machine}. ", { machine: ai.machine }) : ""}
        {tx("Shuts down after {n} min idle.", { n: s.idleMinutes })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {on ? (
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => onAction({ stop: true })}
          >
            {tx("Turn off")}
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={pending || s.gameMode}
            onClick={() => onAction({ start: true })}
          >
            {tx("Turn on")}
          </button>
        )}
        <label className="flex items-center gap-1.5 text-[12px] text-ink">
          <input
            type="checkbox"
            checked={s.gameMode}
            disabled={pending}
            onChange={(e) => onAction({ gameMode: e.currentTarget.checked })}
          />
          {tx("Game mode")}
        </label>
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-bad">
          {error}
        </p>
      )}
    </>
  );
}

// `frame`: where it sits, a panel's Section by default or a dialog's card.
export function AiSection({
  frame: Frame = Section,
}: {
  frame?: (p: { title: string; children: ReactNode }) => ReactNode;
} = {}) {
  const ai = useAi();
  if (ai.isPending || ai.data === null) return null;
  return (
    <Frame title={tx("Local AI")}>
      {ai.isError && (
        <p className="text-[12px] text-bad">
          {ai.data ? tx("Not refreshed: ") : tx("Unavailable: ")}
          {errorText(ai.error)}
        </p>
      )}
      {ai.data && <AiControls ai={ai.data} />}
    </Frame>
  );
}

function AiControls({ ai }: { ai: Ai }) {
  const action = useAiAction(ai.base);
  return (
    <AiRows
      ai={ai}
      pending={action.isPending}
      error={action.isError ? errorText(action.error) : null}
      onAction={(a) => action.mutate(a)}
    />
  );
}
