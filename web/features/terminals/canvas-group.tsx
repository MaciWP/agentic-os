import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { stopRefusal } from "../../../shared/interrupt.ts";
import type { ASK_KEY_NAMES } from "../../../shared/terminals.ts";
import { ASK_KEYS, useScreenText } from "./ask-card.tsx";
import { type SameAsk, selectOnly } from "./canvas-selection.ts";
import {
  answerGroup,
  type GroupResult,
  groupReport,
  interruptGroup,
  promptTargets,
  type Skipped,
  sendPrompt,
  stopGroup,
} from "./group-send.ts";
import type { TerminalInfo } from "./queries.ts";

type AskKey = (typeof ASK_KEY_NAMES)[number];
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
      title: `Send “${clip(prompt)}” to ${count(ready.length, "agent")}?`,
      go: ready.map((t) => t.id),
      skipped,
      yes: "Send",
      done: "Sent to",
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
      const reason = t.state === "running" ? stopRefusal(t) : "it is not running";
      return reason ? [{ id: t.id, reason }] : [];
    });
    const go = ids.filter((id) => !skipped.some((s) => s.id === id));
    ask({
      opener: "interrupt",
      title: `Interrupt ${count(go.length, "terminal")}? Each stops what it is doing now.`,
      go,
      skipped,
      yes: "Interrupt",
      done: "Interrupted",
      run: () => interruptGroup(ids),
    });
  };
  const stop = () => {
    const go = selected.filter((t) => t.state === "running").map((t) => t.id);
    ask({
      opener: "stop",
      title: `Stop ${count(go.length, "terminal")}? The program in each one ends.`,
      go,
      skipped: selected
        .filter((t) => t.state !== "running")
        .map((t) => ({ id: t.id, reason: "it is not running" })),
      yes: "Stop",
      done: "Stopped",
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
          aria-label="Selected cards"
          onSubmit={send}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="shrink-0 font-medium">{count(selected.length, "card")} selected</span>
          <input
            ref={prompt}
            className="h-8 min-w-40 flex-1 rounded border border-line bg-[var(--bg)] px-2"
            aria-label="Prompt for the selected agents"
            placeholder="Prompt for the free agents…"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="submit"
            data-opens="send"
            className="btn h-8 px-2"
            aria-disabled={!text.trim() || undefined}
          >
            Send
          </button>
          <button type="button" data-opens="interrupt" className="btn h-8 px-2" onClick={interrupt}>
            Interrupt
          </button>
          <button
            type="button"
            data-opens="stop"
            className="btn btn-danger h-8 px-2"
            onClick={stop}
          >
            Stop
          </button>
          <button type="button" className="btn-ghost h-8 px-2" onClick={onClear}>
            Clear
          </button>
        </form>
      )}
      {report && (
        <p role="status" className="flex items-center gap-2">
          <span className="min-w-0 flex-1">{report}</span>
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => setReport("")}>
            Dismiss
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
              Skips {nameOf(s.id)}: {s.reason}
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2">
        <button ref={no} type="button" className="btn-ghost h-7 px-2" onClick={onNo}>
          Cancel
        </button>
        <button
          type="button"
          className="btn h-7 px-2"
          aria-disabled={pending || !asked.go.length || undefined}
          onClick={() => {
            if (asked.go.length) onYes();
          }}
        >
          {pending ? "Sending…" : asked.yes}
        </button>
      </div>
    </div>
  );
}

// Agents asking the very same thing: picked together, and answered with the same keys.
export function SameQuestions({
  groups,
  nameOf,
}: {
  groups: SameAsk[];
  nameOf: (id: string) => string;
}) {
  const [asked, setAsked] = useState<(Asked & { askKey: string }) | null>(null);
  const [report, setReport] = useState("");
  const [pending, setPending] = useState(false);
  // The keys built for each ask, kept while its question shows (Cancel keeps them).
  const [keysOf, setKeysOf] = useState<Record<string, AskKey[]>>({});
  const root = useRef<HTMLElement>(null);
  // The ask answered elsewhere while it waited for the yes is gone: so is the question about
  // it. While its own answer goes, it stays.
  const open = asked && (pending || groups.some((g) => g.askKey === asked.askKey)) ? asked : null;
  useFocusBack(root, open?.opener ?? null);
  useEffect(() => {
    if (asked && !open && !pending) setAsked(null);
  }, [asked, open, pending]);
  if (!groups.length && !report) return null;
  const confirm = async () => {
    if (!open || pending) return;
    setPending(true);
    const r = await open.run();
    setPending(false);
    setAsked(null);
    setReport(groupReport(r, nameOf, "Answered"));
  };
  return (
    <section
      ref={root}
      data-no-pan
      aria-label="Same questions"
      className="absolute top-12 right-3 z-20 flex max-h-[calc(100%-120px)] w-80 flex-col gap-2 overflow-auto rounded-lg border border-line bg-[var(--panel)] p-2 text-[12px] shadow-lg"
    >
      {open ? (
        <Confirm
          asked={open}
          nameOf={nameOf}
          pending={pending}
          onYes={confirm}
          onNo={() => setAsked(null)}
        />
      ) : (
        groups.map((g) => (
          <SameAskRow
            key={g.askKey}
            group={g}
            keys={keysOf[g.askKey] ?? []}
            setKeys={(next) => setKeysOf((all) => ({ ...all, [g.askKey]: next }))}
            onAnswer={(label, keys) => {
              setReport("");
              setAsked({
                askKey: g.askKey,
                opener: `answer:${g.askKey}`,
                title: `Press ${label} in ${count(g.ids.length, "agent")} asking this?`,
                go: g.ids,
                skipped: [],
                yes: "Answer all",
                done: "Answered",
                run: async () => {
                  const r = await answerGroup(g.ids, g.askKey, keys);
                  setKeysOf(({ [g.askKey]: _, ...rest }) => rest);
                  return r;
                },
              });
            }}
          />
        ))
      )}
      {report && (
        <p role="status" className="flex items-center gap-2">
          <span className="min-w-0 flex-1">{report}</span>
          <button type="button" className="btn-ghost h-6 px-2" onClick={() => setReport("")}>
            Dismiss
          </button>
        </p>
      )}
    </section>
  );
}

// One ask: the menu as the first agent's terminal draws it (the keys move through it), and the
// keys to press in each.
function SameAskRow({
  group,
  keys,
  setKeys,
  onAnswer,
}: {
  group: SameAsk;
  keys: AskKey[];
  setKeys: (keys: AskKey[]) => void;
  onAnswer: (label: string, keys: AskKey[]) => void;
}) {
  const screen = useScreenText(group.ids[0] ?? "");
  const menu = screen.data?.text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-MENU_LINES)
    .join("\n");
  const label = keys.map((k) => ASK_KEYS.find(([, key]) => key === k)?.[0] ?? k).join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <p>
        <b className="font-medium">{group.ids.length} agents ask</b>{" "}
        <q className="text-ink-2">{clip(group.question, 120)}</q>
      </p>
      <figure>
        <figcaption className="sr-only">What the first of them shows</figcaption>
        <pre className="max-h-40 overflow-auto rounded bg-term-ask/60 px-2 py-1 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words">
          {screen.error ? "Could not read the terminal." : (menu ?? "Reading the terminal…")}
        </pre>
      </figure>
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className="btn-ghost h-7 px-2" onClick={() => selectOnly(group.ids)}>
          Select them
        </button>
        {ASK_KEYS.map(([text, key]) => (
          <button
            key={key}
            type="button"
            className="btn h-7 min-w-8 justify-center px-1.5"
            aria-label={`Add ${text}`}
            aria-disabled={keys.length >= MAX_KEYS || undefined}
            onClick={() => keys.length < MAX_KEYS && setKeys([...keys, key])}
          >
            {text}
          </button>
        ))}
      </div>
      {keys.length > 0 && (
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 font-mono">{label}</span>
          <button type="button" className="btn-ghost h-7 px-2" onClick={() => setKeys([])}>
            Clear keys
          </button>
          <button
            type="button"
            className="btn h-7 px-2"
            data-opens={`answer:${group.askKey}`}
            onClick={() => onAnswer(label, keys)}
          >
            Answer all
          </button>
        </div>
      )}
    </div>
  );
}
// The menu's last lines, and the keys one answer may press (the server's limit).
const MENU_LINES = 12;
const MAX_KEYS = 8;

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

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const clip = (s: string, max = 60) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
