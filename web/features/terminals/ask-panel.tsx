import { type FormEvent, type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import {
  type AgentAskData,
  type AskAnswer,
  type AskQuestion,
  joinLabels,
} from "../../../shared/agent-asks.ts";
import { ApiError, mutate } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { createStore, useStore } from "../../store.ts";
import { errorText } from "../../ui.tsx";
import { Prose } from "../memory/prose.tsx";
import { joinDictated, useDictationField } from "../voice/field-target.ts";

type Ask = Exclude<AgentAskData, { kind: "decision" }>;
// `gone`: answered in the terminal first (409), so nothing is left to answer here.
type Outcome = { ok: boolean; text: string; gone?: boolean } | null;

// The page's answer to what the agent asks through its hook (server/features/agents/asks.ts):
// Claude takes it as its own dialog's answer. Its dialog shows meanwhile in the terminal, and
// whichever answers first wins: a page answer that comes second is told so (409).
export const answerAsk = (id: string, answer: AskAnswer) =>
  mutate<{ ok: true }>(`/api/agent-asks/${encodeURIComponent(id)}/answer`, "POST", answer);

const outcomeOf = (err: unknown): Outcome =>
  err instanceof ApiError && err.status === 409
    ? { ok: false, gone: true, text: tx("Already answered in the terminal.") }
    : { ok: false, text: tx("Not sent: {error}.", { error: errorText(err) }) };

// An answer half given, by `draft` (`<terminal>:<ask key>`): it outlives the panel, which
// unmounts when the card goes far, the Mesa changes or the hook reopens the same ask under a
// new id. This tab only, lost on reload.
type Draft = {
  step: number;
  answers: Record<string, string>;
  picked: string[];
  other: string | null;
  change: string | null;
};
// Exported for the unit tests only.
export const askDrafts = createStore<Readonly<Record<string, Partial<Draft>>>>({});
// A kept part is read from the store, so a dictation written there (`dictateInto`) shows at once.
// Once the store drops it (the answer went), the panel keeps showing what it last had.
function useKept<K extends keyof Draft>(draft: string | undefined, part: K, init: Draft[K]) {
  const kept = useStore(askDrafts)[draft ?? ""]?.[part] as Draft[K] | undefined;
  const [own, setOwn] = useState<Draft[K]>(() => kept ?? init);
  // What the store last had (a dictation too) is what stays once it drops the key.
  if (kept !== undefined && kept !== own) setOwn(kept);
  const value = kept !== undefined ? kept : own;
  const now = useRef(value);
  now.current = value;
  // Called from handlers only: the value is worked out here, kept, then shown.
  const set = (next: Draft[K] | ((was: Draft[K]) => Draft[K])) => {
    now.current = typeof next === "function" ? next(now.current) : next;
    const v = now.current;
    if (draft) askDrafts.update((d) => ({ ...d, [draft]: { ...d[draft], [part]: v } }));
    setOwn(v);
  };
  return [value, set] as const;
}
// A dictation into an open field of a kept answer, added after what it holds. False once the
// field is closed or the draft dropped (the ask answered or gone): the text goes elsewhere then.
// A field taken off the page is turned away before this (field-target.ts fieldAtFocus).
export const dictateInto = (draft: string, part: "other" | "change") => (text: string) => {
  const was = askDrafts.get()[draft]?.[part];
  if (was === null || was === undefined) return false;
  askDrafts.update((d) => ({ ...d, [draft]: { ...d[draft], [part]: joinDictated(was, text) } }));
  return true;
};
const forget = (draft: string) => askDrafts.update(({ [draft]: _, ...rest }) => rest);

// Drops the drafts no longer of use: their terminal is gone, it asks something else now, or it
// went back to work with nothing asked (the ask was answered elsewhere). A terminal waiting with
// no ask keeps its draft: the hook reopens the same ask after a server restart.
export function pruneDrafts(
  terminals: readonly {
    id: string;
    agent?: { state?: string | null; ask?: AgentAskData } | null;
  }[],
) {
  const d = askDrafts.get();
  const byId = new Map(terminals.map((t) => [t.id, t]));
  const stale = Object.keys(d).filter((draft) => {
    const [id = "", ...rest] = draft.split(":");
    const key = rest.join(":");
    const t = byId.get(id);
    const ask = t?.agent?.ask;
    if (!t) return true;
    if (ask) return !("key" in ask) || ask.key !== key;
    return t.agent?.state === "working";
  });
  if (stale.length)
    askDrafts.set(Object.fromEntries(Object.entries(d).filter(([k]) => !stale.includes(k))));
}

// What the agent asks, as options to click, its plan to approve: one answer for one agent, or
// `answer` for several asking the same (canvas-group.tsx). Keyed by the ask's content by its
// parent, so a new ask starts clean.
// `sent`: after an answer went, or the terminal had answered first (the focus back to the card).
// `digits` off: a digit picks nothing, where one key would answer several agents.
// `draft`: where the answer half given is kept until sent (the terminal and the ask's `key`:
// two agents asking the same keep their own).
export function AskPanel({
  ask,
  answer,
  sent,
  digits = true,
  draft,
  terminal,
  whole,
  onTerminal,
}: {
  ask: Ask;
  answer: (a: AskAnswer) => Promise<Outcome>;
  sent?: () => void;
  digits?: boolean;
  draft?: string;
  // The agent that asks: its dictation fills the panel's own field while that has the focus.
  // None (a panel answering several agents): dictation goes to the message box.
  terminal?: string;
  // The plan at its full height: where the panel itself scrolls (the reader).
  whole?: boolean;
  // "View terminal" as a text button on the question's line (the reader).
  onTerminal?: () => void;
}) {
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [pending, setPending] = useState(false);
  const send = async (a: AskAnswer) => {
    if (pending) return;
    setPending(true);
    const result = await answer(a);
    setOutcome(result);
    setPending(false);
    if (result?.ok || result?.gone) {
      if (draft) forget(draft);
      sent?.();
    }
  };
  return (
    <div className="flex flex-col gap-2 p-2">
      {ask.kind === "question" ? (
        <Questions
          questions={ask.questions}
          pending={pending}
          digits={digits}
          send={send}
          draft={draft}
          terminal={terminal}
          onTerminal={onTerminal}
        />
      ) : (
        <Plan
          plan={ask.plan}
          pending={pending}
          digits={digits}
          send={send}
          draft={draft}
          terminal={terminal}
          whole={whole}
        />
      )}
      {outcome && (
        <p
          role={outcome.ok ? "status" : "alert"}
          className={outcome.ok ? "text-ink-2" : "text-bad"}
        >
          {outcome.text}
        </p>
      )}
    </div>
  );
}

// What an agent wrote (its plan, the message it ended on) as the Markdown it is, at a panel's
// size: headings one step down from the reader's. Memoised: parsing a long plan is not free,
// and a decision card on the Canvas re-renders with the camera.
export const AgentText = memo(function AgentText({ text }: { text: string }) {
  return (
    <Prose
      text={text}
      frontMatter={false}
      className="max-w-none break-words text-xs leading-snug text-ink [&>*+*]:mt-2 [&_h2]:text-ui [&_h3]:text-xs"
    />
  );
});

// One agent's answer, sent: "Sent", a 409, or the failure.
export const answerOne = (id: string) => async (a: AskAnswer) => {
  try {
    await answerAsk(id, a);
    return { ok: true, text: tx("Sent. The agent carries on.") };
  } catch (err) {
    return outcomeOf(err);
  }
};

// Digits pick an option while the focus is in the panel and not in a field; the Canvas's own
// digits (groups) never see them. `n`: the options a digit can pick; 0 lets every digit by.
export const digitKeys =
  (n: number, pick: (i: number) => void) => (e: KeyboardEvent<HTMLElement>) => {
    const t = e.target as HTMLElement;
    if (n === 0) return;
    if (e.altKey || e.metaKey || e.ctrlKey || t.closest("input, textarea")) return;
    const i = Number(e.key) - 1;
    if (!/^[1-9]$/.test(e.key) || i >= n) return;
    e.preventDefault();
    e.stopPropagation();
    pick(i);
  };

// Off while an answer goes, but never `disabled`: that would drop the focus, and the panel with
// it. The handlers refuse meanwhile.
export const OPTION =
  "flex w-full items-start gap-2 rounded px-1.5 py-1 text-left hover:bg-[var(--hover)] aria-pressed:bg-[var(--selected)] aria-disabled:opacity-60";

// The questions, one step each, as Claude's dialog asks them: a pick answers a single-choice
// question and goes on; a multiple choice takes its picks with "Next"; "Other…" takes the user's
// own words. The last step sends every answer at once.
function Questions({
  questions,
  pending,
  digits,
  send,
  draft,
  terminal,
  onTerminal,
}: {
  questions: AskQuestion[];
  pending: boolean;
  digits: boolean;
  send: (a: AskAnswer) => void;
  draft?: string;
  terminal?: string;
  onTerminal?: () => void;
}) {
  const [step, setStep] = useKept(draft, "step", 0);
  // A new step takes the focus to its first option, so digits and Enter go on working: the
  // button pressed for "Next" or "Back" is gone with the step it belonged to.
  const form = useRef<HTMLFormElement>(null);
  const stepped = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new step is what moves the focus.
  useEffect(() => {
    if (!stepped.current) return;
    stepped.current = false;
    form.current?.querySelector<HTMLElement>("ol button")?.focus({ preventScroll: true });
  }, [step]);
  const [answers, setAnswers] = useKept(draft, "answers", {});
  const [picked, setPicked] = useKept(draft, "picked", []);
  const [other, setOther] = useKept(draft, "other", null);
  // An answer on its way takes no more words: they would be dropped with it.
  const otherField = useDictationField(
    draft && terminal,
    (text) => !pending && dictateInto(draft ?? "", "other")(text),
  );
  // The field takes the focus only when the user opened it, never when a kept draft comes back.
  const opened = useRef(false);
  const q = questions[step];
  if (!q) return null;
  const last = step === questions.length - 1;
  // The last step keeps its picks and words: a failed send leaves them there to send again.
  const done = (value: string) => {
    const all = { ...answers, [q.question]: value };
    setAnswers(all);
    if (last) return send({ answers: all });
    setPicked([]);
    setOther(null);
    stepped.current = true;
    setStep(step + 1);
  };
  const choose = (label: string) =>
    pending
      ? undefined
      : q.multiSelect
        ? setPicked((p) => (p.includes(label) ? p.filter((l) => l !== label) : [...p, label]))
        : done(label);
  const typed = other?.trim() ?? "";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = joinLabels([...picked, ...(typed ? [typed] : [])]);
    if (value) done(value);
  };
  const back = () => {
    stepped.current = true;
    setStep(step - 1);
    setPicked([]);
    setOther(null);
  };
  const id = `ask-q-${step}`;
  return (
    <form
      ref={form}
      aria-labelledby={id}
      onSubmit={submit}
      onKeyDown={digitKeys(digits ? q.options.length : 0, (i) => choose(q.options[i]?.label ?? ""))}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-start gap-2">
        <p id={id} className="min-w-0 flex-1 text-sm font-medium text-ink">
          {q.header && <span className="pill mr-1.5 align-[1px]">{q.header}</span>}
          {q.question}
        </p>
        {(questions.length > 1 || onTerminal) && (
          <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-2">
            {questions.length > 1 && (
              <span className="tabular-nums">
                {tx("{n} of {total}", { n: step + 1, total: questions.length })}
              </span>
            )}
            {questions.length > 1 && onTerminal && <span aria-hidden>·</span>}
            {onTerminal && (
              <button
                type="button"
                className="-my-1.5 rounded px-0.5 py-1.5 hover:text-ink"
                onClick={onTerminal}
              >
                {tx("View terminal")}
              </button>
            )}
          </span>
        )}
      </div>
      <ol className="flex flex-col">
        {q.options.map((o, i) => (
          // By place: the button under the focus stays when the next step comes.
          // biome-ignore lint/suspicious/noArrayIndexKey: the place is the option's identity here.
          <li key={i}>
            <button
              type="button"
              className={OPTION}
              aria-disabled={pending || undefined}
              aria-pressed={q.multiSelect ? picked.includes(o.label) : undefined}
              onClick={() => choose(o.label)}
            >
              <span className="tile-num shrink-0" aria-hidden>
                {i + 1}
              </span>
              <span className="min-w-0 break-words">
                <span className="block text-ink">{o.label}</span>
                {o.description && (
                  <span className="block text-2xs text-ink-2">{o.description}</span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {other === null ? (
        <button
          type="button"
          className="btn-ghost self-start px-1.5 py-0.5 text-xs"
          onClick={() => {
            opened.current = true;
            setOther("");
          }}
        >
          {tx("Other…")}
        </button>
      ) : (
        <input
          className="h-8 rounded border border-line bg-[var(--bg)] px-2 text-xs"
          aria-label={tx("Your own answer to: {question}", { question: q.question })}
          ref={otherField}
          name="other"
          autoComplete="off"
          placeholder={tx("Your answer…")}
          // biome-ignore lint/a11y/noAutofocus: opened by the user's own click on "Other…".
          autoFocus={opened.current}
          value={other}
          onChange={(e) => setOther(e.target.value)}
        />
      )}
      {(q.multiSelect || other !== null || step > 0) && (
        <div className="flex items-center justify-end gap-1.5">
          {step > 0 && (
            <button type="button" className="btn-ghost px-1.5 py-0.5" onClick={back}>
              {tx("Back")}
            </button>
          )}
          {(q.multiSelect || other !== null) && (
            <button
              type="submit"
              className="btn btn-primary h-8 px-2.5 aria-disabled:opacity-50"
              // Never `disabled`: the handlers refuse an empty answer, and the focus stays.
              aria-disabled={pending || (picked.length === 0 && !typed) || undefined}
            >
              {last ? (pending ? tx("Sending…") : tx("Send")) : tx("Next")}
            </button>
          )}
        </div>
      )}
    </form>
  );
}

// The dialog's own three answers, in its words: approve and run with bypass, approve with each
// edit asked, or keep planning with what to change. Never another mode (shared/agent-asks.ts).
const PLAN_OPTIONS = [
  { label: tx("Yes, and bypass permissions"), answer: { approve: "bypass" } },
  { label: tx("Yes, manually approve edits"), answer: { approve: "manual" } },
] as const;

function Plan({
  plan,
  pending,
  digits,
  send,
  draft,
  terminal,
  whole,
}: {
  plan: string;
  pending: boolean;
  digits: boolean;
  send: (a: AskAnswer) => void;
  draft?: string;
  terminal?: string;
  whole?: boolean;
}) {
  const [change, setChange] = useKept(draft, "change", null);
  const changeField = useDictationField(
    draft && terminal,
    (text) => !pending && dictateInto(draft ?? "", "change")(text),
  );
  // As in Questions: focus only after the user's own pick.
  const opened = useRef(false);
  const text = change?.trim() ?? "";
  const pick = (i: number) => {
    if (pending) return;
    const o = PLAN_OPTIONS[i];
    if (o) send(o.answer);
    else {
      opened.current = true;
      setChange("");
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: digits reach the option buttons inside.
    <div
      className="flex flex-col gap-1.5"
      onKeyDown={digitKeys(digits ? PLAN_OPTIONS.length + 1 : 0, pick)}
    >
      <p className="text-sm font-medium text-ink">{tx("Approve the plan?")}</p>
      <div
        className={`rounded border border-line bg-[var(--bg)] px-2 py-1.5 ${whole ? "" : "max-h-48 overflow-auto"}`}
      >
        <AgentText text={plan} />
      </div>
      {/* A long plan read whole: its answers stay in reach at the panel's foot. */}
      <ol className={`flex flex-col ${whole ? "sticky bottom-0 bg-[var(--panel)] pt-1" : ""}`}>
        {[...PLAN_OPTIONS.map((o) => o.label), tx("No, keep planning…")].map((label, i) => (
          <li key={label}>
            <button
              type="button"
              className={OPTION}
              aria-disabled={pending || undefined}
              aria-pressed={i === PLAN_OPTIONS.length && change !== null ? true : undefined}
              onClick={() => pick(i)}
            >
              <span className="tile-num shrink-0" aria-hidden>
                {i + 1}
              </span>
              <span className="text-ink">{label}</span>
            </button>
          </li>
        ))}
      </ol>
      {change !== null && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (text) send({ approve: false, message: text });
          }}
        >
          <textarea
            className="min-h-16 rounded border border-line bg-[var(--bg)] px-2 py-1 text-xs"
            aria-label={tx("What to change in the plan")}
            ref={changeField}
            name="change"
            autoComplete="off"
            placeholder={tx("What to change…")}
            // biome-ignore lint/a11y/noAutofocus: opened by the user's own pick.
            autoFocus={opened.current}
            value={change}
            onChange={(e) => setChange(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary h-8 self-end px-2.5 aria-disabled:opacity-50"
            aria-disabled={pending || !text || undefined}
          >
            {pending ? tx("Sending…") : tx("Send back")}
          </button>
        </form>
      )}
    </div>
  );
}
