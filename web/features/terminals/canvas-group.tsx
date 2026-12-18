import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { AskAnswer } from "../../../shared/agent-asks.ts";
import { stopRefusal } from "../../../shared/interrupt.ts";
import { ApiError } from "../../api.ts";
import { plural, t as tr } from "../../i18n.ts";
import { errorText } from "../../ui.tsx";
import { AskPanel, answerAsk } from "./ask-panel.tsx";
import type { SameAsk } from "./canvas-selection.ts";
import {
  type GroupResult,
  groupReport,
  interruptGroup,
  promptTargets,
  type Skipped,
  sendPrompt,
  stopGroup,
} from "./group-send.ts";
import type { TerminalInfo } from "./queries.ts";

// An action on several cards, waiting for the user's yes: what it does, who it reaches and who
// it skips, and the call that does it.
type Asked = {
  // The `data-opens` of the button that asked: the focus goes back to it once answered.
  opener: string;
  title: string;
  go: string[];
  skipped: Skipped[];
  yes: string;
  done: string;
  run: () => Promise<GroupResult>;
};

// The bar for the selected cards: a prompt to each agent free for it, an interrupt, a stop.
// Each asks first, naming who it skips and why; the server checks each terminal again.
export function GroupBar({
  selected,
  nameOf,
  prompt,
  fill,
  onSent,
  onClear,
}: {
  selected: TerminalInfo[];
  nameOf: (id: string) => string;
  // The prompt line, for the palette's "Prompt the selected cards".
  prompt: RefObject<HTMLInputElement | null>;
  // A text put in the prompt line from outside (a note's "Send to picked"); `n` tells a second
  // fill of the same text from the first. `onSent` hears what went, to let the note go.
  fill?: { text: string; n: number };
  onSent?: (text: string) => void;
  onClear: () => void;
}) {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<Asked | null>(null);
  const [report, setReport] = useState("");
  const [pending, setPending] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useFocusBack(root, asked?.opener ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fill is told apart by `n` alone.
  useEffect(() => {
    if (!fill) return;
    setText(fill.text);
    prompt.current?.focus();
  }, [fill?.n]);
  const ids = selected.map((t) => t.id);
  const ask = (a: Asked) => {
    setReport("");
    setAsked(a);
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    const prompt = text.trim();
    if (!prompt) return;
    const { ready, skipped } = promptTargets(selected);
    ask({
      opener: "send",
      title: plural(
        ready.length,
        { one: "Send “{prompt}” to {n} agent?", other: "Send “{prompt}” to {n} agents?" },
        { prompt: clip(prompt) },
      ),
      go: ready.map((t) => t.id),
      skipped,
      yes: tr("Send"),
      done: tr("Sent to"),
      run: async () => {
        const r = await sendPrompt(selected, prompt);
        if (r.sent.length) {
          setText("");
          onSent?.(prompt);
        }
        return r;
      },
    });
  };
  const interrupt = () => {
    const skipped = selected.flatMap((t) => {
      const reason = t.state === "running" ? stopRefusal(t) : tr("it is not running");
      return reason ? [{ id: t.id, reason }] : [];
    });
    const go = ids.filter((id) => !skipped.some((s) => s.id === id));
    ask({
      opener: "interrupt",
      title: plural(go.length, {
        one: "Interrupt {n} terminal? Each stops what it is doing now.",
        other: "Interrupt {n} terminals? Each stops what it is doing now.",
      }),
      go,
      skipped,
      yes: tr("Interrupt"),
      done: tr("Interrupted"),
      run: () => interruptGroup(ids),
    });
  };
  const stop = () => {
    const go = selected.filter((t) => t.state === "running").map((t) => t.id);
    ask({
      opener: "stop",
      title: plural(go.length, {
        one: "Stop {n} terminal? The program in each one ends.",
        other: "Stop {n} terminals? The program in each one ends.",
      }),
      go,
      skipped: selected
        .filter((t) => t.state !== "running")
        .map((t) => ({ id: t.id, reason: tr("it is not running") })),
      yes: tr("Stop"),
      done: tr("Stopped"),
      run: () => stopGroup(selected),
    });
  };
  const confirm = async () => {
    if (!asked || pending) return;
    setPending(true);
    const r = await asked.run();
    setPending(false);
    setAsked(null);
    setReport(groupReport(r, nameOf, asked.done));
  };
  return (
    <div
      ref={root}
      data-no-pan
      className="absolute bottom-14 left-1/2 z-20 flex w-[min(640px,calc(100%-32px))] -translate-x-1/2 flex-col gap-1.5 rounded-lg border border-[var(--accent)] bg-[var(--panel)] p-2 text-[12px] shadow-lg"
    >
      {asked ? (
        <Confirm
          asked={asked}
          nameOf={nameOf}
          pending={pending}
          onYes={confirm}
          onNo={() => setAsked(null)}
        />
      ) : (
        <form
          aria-label={tr("Selected cards")}
          onSubmit={send}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="shrink-0 font-medium">
            {plural(selected.length, { one: "{n} card selected", other: "{n} cards selected" })}
          </span>
          <input
            ref={prompt}
            className="h-8 min-w-40 flex-1 rounded border border-line bg-[var(--bg)] px-2"
            aria-label={tr("Prompt for the selected agents")}
            placeholder={tr("Prompt for the free agents…")}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="submit"
            data-opens="send"
            className="btn h-8 px-2"
            aria-disabled={!text.trim() || undefined}
          >
            {tr("Send")}
          </button>
          <button type="button" data-opens="interrupt" className="btn h-8 px-2" onClick={interrupt}>
            {tr("Interrupt")}
          </button>
          <button
            type="button"
            data-opens="stop"
            className="btn btn-danger h-8 px-2"
            onClick={stop}
          >
            {tr("Stop")}
          </button>
          <button type="button" className="btn-ghost h-8 px-2" onClick={onClear}>
            {tr("Clear")}
          </button>
        </form>
      )}
      {report && (
        <p role="status" className="flex items-center gap-2">
          <span className="min-w-0 flex-1">{report}</span>
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => setReport("")}>
            {tr("Dismiss")}
          </button>
        </p>
      )}
    </div>
  );
}

// The question before a group action, in the page (never window.confirm): the focus goes to
// its "no", Esc says no.
function Confirm({
  asked,
  nameOf,
  pending,
  onYes,
  onNo,
}: {
  asked: Asked;
  nameOf: (id: string) => string;
  pending: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const no = useRef<HTMLButtonElement>(null);
  useEffect(() => no.current?.focus({ preventScroll: true }), []);
  const esc = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onNo();
  };
  return (
    <div
      role="alertdialog"
      aria-label={asked.title}
      onKeyDown={esc}
      className="flex flex-col gap-1.5"
    >
      <p className="font-medium">{asked.title}</p>
      {asked.go.length > 0 && <p className="text-ink-2">{asked.go.map(nameOf).join(", ")}</p>}
      {asked.skipped.length > 0 && (
        <ul className="list-disc pl-4 text-ink-2">
          {asked.skipped.map((s) => (
            <li key={s.id}>
              {tr("Skips {name}: {reason}", { name: nameOf(s.id), reason: s.reason })}
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2">
        <button ref={no} type="button" className="btn-ghost h-7 px-2" onClick={onNo}>
          {tr("Cancel")}
        </button>
        <button
          type="button"
          className="btn h-7 px-2"
          aria-disabled={pending || !asked.go.length || undefined}
          onClick={() => {
            if (asked.go.length) onYes();
          }}
        >
          {pending ? tr("Sending…") : asked.yes}
        </button>
      </div>
    </div>
  );
}

// Agents asking the very same thing through their hook (the same questions and options, in the
// same order: the ask's key), answered once, as each would be on its own (ask-panel.tsx), from
// a decision card on the Canvas. One answer reaches several agents, so it asks first, naming each,
// as every group action does, and no digit answers here. `onDone`: after the answer went.
export function SameQuestions({
  groups,
  nameOf,
  onDone,
}: {
  groups: SameAsk[];
  nameOf: (id: string) => string;
  onDone?: () => void;
}) {
  const [asked, setAsked] = useState<(Asked & { group: string }) | null>(null);
  const [pending, setPending] = useState(false);
  const [report, setReport] = useState("");
  const root = useRef<HTMLElement>(null);
  useFocusBack(root, asked?.opener ?? null);
  if (!groups.length && !report) return null;
  // Each wait gets the answer; an agent answered in its terminal meanwhile is named. The report
  // outlives the group, which goes once its agents carry on.
  const answerAll = (g: SameAsk) => async (a: AskAnswer) => {
    setReport("");
    setAsked({
      group: g.key,
      opener: g.key,
      title: tr("{action} {agents}?", {
        action: answerTitle(a),
        agents: plural(g.members.length, { one: "{n} agent", other: "{n} agents" }),
      }),
      go: g.members.map((m) => m.id),
      skipped: [],
      yes: !("approve" in a) ? tr("Answer") : a.approve ? tr("Approve") : tr("Send back"),
      done: tr("Answered"),
      run: async () => {
        const results = await Promise.allSettled(g.members.map((m) => answerAsk(m.ask, a)));
        const r: GroupResult = { sent: [], skipped: [] };
        for (const [i, { id }] of g.members.entries()) {
          const res = results[i] as PromiseSettledResult<unknown>;
          if (res.status === "fulfilled") {
            r.sent.push(id);
            continue;
          }
          const gone = res.reason instanceof ApiError && res.reason.status === 409;
          r.skipped.push({
            id,
            reason: gone ? GONE : errorText(res.reason),
          });
        }
        return r;
      },
    });
    return null;
  };
  const confirm = async () => {
    if (!asked || pending) return;
    setPending(true);
    const r = await asked.run();
    setPending(false);
    setAsked(null);
    setReport(groupReport(r, nameOf, asked.done));
    // On only when nothing failed: a failure stays here, named, to be sent again.
    // Every agent answered, here or in its terminal first.
    if (r.skipped.every((s) => s.reason === GONE)) onDone?.();
  };
  return (
    <section ref={root} aria-label={tr("Same questions")} className="flex flex-col gap-2">
      {groups.map((g) => (
        <div key={g.key} className="flex flex-col gap-1">
          <p className="m-0 font-medium">
            {g.ask.kind === "plan"
              ? tr("{n} agents ask to approve the same plan:", { n: g.members.length })
              : tr("{n} agents ask the same:", { n: g.members.length })}{" "}
            <span className="font-normal text-ink-2">
              {names(g.members.map((m) => nameOf(m.id)))}
            </span>
          </p>
          {asked?.group === g.key && (
            <Confirm
              asked={asked}
              nameOf={nameOf}
              pending={pending}
              onYes={confirm}
              onNo={() => setAsked(null)}
            />
          )}
          {/* Hidden, not gone, while it asks: a "no" finds the answer as it was left. Keyed by
              the ask, so an agent answered in its terminal keeps a half-done answer here. */}
          <div hidden={asked?.group === g.key} data-opens={g.key} tabIndex={-1}>
            <AskPanel key={g.key} ask={g.ask} answer={answerAll(g)} digits={false} />
          </div>
        </div>
      ))}
      {report && (
        <p role="status" className="flex items-center gap-2">
          <span className="min-w-0 flex-1">{report}</span>
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => setReport("")}>
            {tr("Dismiss")}
          </button>
        </p>
      )}
    </section>
  );
}

const GONE = tr("already answered in the terminal");

// The question before one answer goes to several agents, in the dialog's own words.
// Three names, then how many more: a long group would bury its question.
const names = (all: string[]) =>
  all.length <= 3
    ? all.join(", ")
    : tr("{names} and {n} more", { names: all.slice(0, 3).join(", "), n: all.length - 3 });

function answerTitle(a: AskAnswer): string {
  if (!("approve" in a))
    return tr("Answer “{answer}” for", { answer: clip(Object.values(a.answers).join(" · ")) });
  if (a.approve)
    return a.approve === "bypass"
      ? tr("Approve the plan, with bypass permissions, for")
      : tr("Approve the plan, each edit asked, for");
  return tr("Send the plan back (“{message}”) to", { message: clip(a.message) });
}

// Once a question closes (no, or done), the focus goes back to the button that asked it, if
// it is still there: the question took its place, so the browser cannot.
function useFocusBack(root: RefObject<HTMLElement | null>, opener: string | null) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (opener) {
      last.current = opener;
      return;
    }
    const was = last.current;
    last.current = null;
    if (was)
      root.current
        ?.querySelector<HTMLElement>(`[data-opens="${CSS.escape(was)}"]`)
        ?.focus({ preventScroll: true });
  }, [root, opener]);
}

const clip = (s: string, max = 60) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
