import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import type { TerminalKind } from "../../../server/features/terminals/contract.ts";
import { ContextUsage } from "../../../shared/context-usage.ts";
import {
  Conversation,
  type ConversationImage,
  type ConversationMessage,
  type ConversationStep,
  FROM_INTERRUPT,
  type FromKind,
} from "../../../shared/terminals.ts";
import { ApiError, api, unwrap } from "../../api.ts";
import { clockTime, minSec } from "../../format.ts";
import { plural, t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { spinRef } from "../../motion.ts";
import { pollEvery } from "../../poll.ts";
import { errorText, KpiStat } from "../../ui.tsx";
import { AskPanel, answerOne } from "./ask-panel.tsx";
import { useDraft } from "./composer.tsx";
import {
  FromRow,
  ImagesOf,
  PeerPost,
  PostHeader,
  Said,
  Steps,
  UserPost,
} from "./conversation-parts.tsx";
import { type Instead, PermissionCard, PermitCard, SETTLED } from "./permission-card.tsx";
import { kindLabel, type TerminalInfo } from "./queries.ts";

export const READ_POLL_MS = 3000;
// How long the screen's permission card stays away after a hook card is answered.
const ANSWERED_MS = 1000;

// Claude and Codex keep a transcript the server can read; the others are read in the terminal.
// The key of a terminal's conversation as the reader reads it: read again at once when the
// agent's state changes. The reader's composer watches the same read (reader-controls.tsx).
const conversationKey = (t: TerminalInfo) =>
  ["conversation", t.id, t.agent?.state ?? null, t.agent?.asks ?? null] as const;
// The read itself, for every observer of the key: the query keeps the options of the last
// observer that mounted, so one without the read leaves a refetch with no queryFn.
// The reader's read also brings the last `/context` the session ran (shared/context-usage.ts).
// `contextPercent`, `approval` and `sandbox`: a Codex terminal's, from its rollout (server
// codexRunning).
const ReaderConversation = Conversation.extend({
  context: ContextUsage.optional(),
  contextPercent: z.number().min(0).max(100).optional(),
  approval: z.string().max(40).optional(),
  sandbox: z.string().max(40).optional(),
});
export const conversationQuery = (t: TerminalInfo) =>
  queryOptions({
    queryKey: conversationKey(t),
    queryFn: async () =>
      ReaderConversation.parse(
        await unwrap(
          await api.api.agents[":id"].conversation.$get({
            param: { id: t.id },
            query: { steps: "1" },
            // The route reads `steps` from the query without a validator, so its RPC type
            // knows only the param.
          } as { param: { id: string } }),
        ),
      ),
  });

export const canRead = (t: TerminalInfo | undefined) =>
  t?.harness === "claude" || t?.harness === "codex" || t?.harness === "agy";

// Whether the element is on screen: a tile scrolled out of the Deck or hidden stops reading.
export function useOnScreen(ref: React.RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setOn(Boolean(entry?.isIntersecting)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return on;
}

// The agent's conversation as posts: the user's words as typed, each answer with what it did
// (tool calls, thinking) between its words, in Markdown, with native scroll and selection.
// It reads the transcript, never the terminal, so the window that holds the terminal keeps it
// and its size. Read again every few seconds while it is on screen, and at once when the
// agent's state changes. `status` off leaves the agent's state and its question to whoever
// shows the reader (a phone's header and ask card, the crew room). `footer` is the composer.
export function ConversationReader({
  info,
  font,
  status = true,
  maximized = false,
  embedded = false,
  onTerminal,
  footer,
}: {
  info: TerminalInfo;
  font: number;
  status?: boolean;
  // Shown full-width (maximized tile or standalone window): expanded KPI strip + 78ch column.
  maximized?: boolean;
  // Side-by-side inside a split view instead of covering the terminal host.
  embedded?: boolean;
  onTerminal: () => void;
  footer?: ReactNode;
}) {
  const id = info.id;
  const box = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(box);
  const q = useQuery({
    ...conversationQuery(info),
    refetchInterval: onScreen ? pollEvery(READ_POLL_MS) : false,
    placeholderData: keepPreviousData,
  });
  const scroller = useRef<HTMLDivElement>(null);
  // Follows new messages while the reader is at the bottom; a scroll up to read stays put, and
  // a button takes it back (round 12): "Go to the end", "New activity" once more came in.
  const atBottom = useRef(true);
  const [behind, setBehind] = useState<"no" | "read" | "new">("no");
  const messages = q.data?.messages;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && messages && atBottom.current) el.scrollTop = el.scrollHeight;
    else if (messages) setBehind((b) => (b === "no" ? b : "new"));
  }, [messages]);
  // A keyboard or a composer that grows shrinks the reader: the last message stays in view.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const who = kindLabel(info);
  const asks = info.agent?.asks;
  const ask = info.agent?.ask;
  // A question is answered in its panel; a permission in a card at the end of the
  // conversation: what its hook brought (the agent's own and its subagents'), or, for a
  // terminal without it, Claude's dialog read from the screen.
  // A plan to approve comes through the same hook, whatever the state calls the wait: it is
  // read here whole and answered in its panel, never from the screen's dialog.
  const plan = status && ask?.kind === "plan" ? ask : null;
  const question =
    plan ?? (status && asks === "question" && ask && ask.kind === "question" ? ask : null);
  const dialog = status && asks === "permission" && !plan;
  const permits = status ? (info.agent?.permits ?? []) : [];
  // A hook card just answered: Claude's dialog stays on screen for a moment more, and the
  // screen's card must not show for it. Until the state leaves the dialog, a second at most.
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (!answered) return;
    if (!dialog) return setAnswered(false);
    const timer = setTimeout(() => setAnswered(false), ANSWERED_MS);
    return () => clearTimeout(timer);
  }, [answered, dialog]);
  const onAnswered = useCallback(() => setAnswered(true), []);
  // The words that went with a "No": said here, as their card goes once it is answered. Left
  // in the composer, the line stays until they are sent or cleared from it; kept nowhere, it
  // shows them until dismissed.
  // ponytail: the line is this reader's, so it goes when the tile is drawn anew (another Mesa
  // and back): words in the composer stay there, words the browser could not keep go with it.
  // A store by terminal when that is missed.
  const [instead, setInstead] = useState<Instead>(SETTLED);
  const draft = useDraft(id);
  useEffect(() => {
    if (instead.state === "kept" && !draft) setInstead(SETTLED);
  }, [instead, draft]);
  const permission = dialog && !answered && !permits.some((p) => p.sub === null);
  const toEnd = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setBehind("no");
  }, []);
  const keys = messageKeys(messages ?? []);
  const entries = groupMessages(messages ?? [], keys);
  const none = q.error instanceof ApiError && q.error.code === "no_conversation";
  // Yield vertical space to an open question/plan panel in short non-maximized tiles (620 px sentinel).
  const showKpi = Boolean(messages && messages.length > 0) && (maximized || !question);
  return (
    <div
      ref={box}
      data-conversation
      // Takes the focus on a click on its text, so the tile's keys (dictation) keep working.
      tabIndex={-1}
      // The composer's focus ring in the agent's colour (agent-tone.ts, set by an agent's tile);
      // elsewhere (a phone, the crew room) the usual ring. Important (`!`): the global
      // `:focus-visible` ring (tokens.css) is unlayered and beats any utility otherwise.
      className={`${embedded ? "relative min-h-0 flex-1" : "absolute inset-0 z-10"} enter-rise flex min-h-0 flex-col bg-term-bg outline-none [&_[data-composer]_textarea:focus-visible]:[outline-color:var(--agent,var(--block,var(--accent)))]!`}
      style={{ fontSize: `${font + 2}px` }}
    >
      {showKpi && q.data && <SessionKpiStrip data={q.data} expanded={maximized && !embedded} />}
      {status && asks && !question && !dialog && (
        <p
          role="status"
          className="flex shrink-0 items-center gap-2 bg-term-ask px-3 py-1.5 text-[0.9em]"
        >
          <span className="min-w-0 flex-1">
            {tx("{who} is waiting for your answer in the terminal.", { who })}
            {/* What it asks, when its harness records it with no hook (Codex's
                request_user_input): read here, answered there. */}
            {asks === "question" && info.agent?.question && (
              <span className="mt-0.5 block font-medium">{info.agent.question}</span>
            )}
          </span>
          <button type="button" className="btn shrink-0" onClick={onTerminal}>
            {tx("View terminal")}
          </button>
        </p>
      )}
      <div
        ref={scroller}
        data-log
        // One centred column: on a wide tile the posts keep a margin instead of running edge to
        // edge. The scroller itself stays full width, so its bar sits at the tile's edge.
        // While the agent asks, the question takes the room it needs and this keeps a few lines.
        className="min-h-[min(5rem,25%)] flex-1 overflow-y-auto overscroll-contain px-3 py-3"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          const now = atBottom.current;
          setBehind((b) => (now ? "no" : b === "no" ? "read" : b));
        }}
      >
        <div className={`mx-auto w-full space-y-4 ${maximized ? "max-w-[78ch]" : "max-w-[76em]"}`}>
          {q.error && !none && (
            <p role="alert" className="text-[0.9em] text-bad">
              {tx("Could not read the conversation: {error}.", { error: errorText(q.error) })}
            </p>
          )}
          {none ? (
            <div className="space-y-2 text-[0.9em] text-white/70">
              <p>{tx("This session has no conversation to read yet.")}</p>
              <button type="button" className="btn" onClick={onTerminal}>
                {tx("View terminal")}
              </button>
            </div>
          ) : q.isPending ? (
            <p className="text-[0.9em] text-ink-2">{tx("Loading the conversation…")}</p>
          ) : messages?.length === 0 ? (
            <p className="text-[0.9em] text-ink-2">{tx("No messages yet.")}</p>
          ) : (
            // The images in it come from this terminal's transcript.
            <ImagesOf.Provider value={id}>
              {entries.map((entry) =>
                entry.kind === "bg-group" ? (
                  <BackgroundGroup key={entry.key} items={entry.items} />
                ) : (
                  <Message
                    key={entry.key}
                    user={entry.message.role === "user"}
                    text={entry.message.text}
                    steps={entry.message.steps}
                    earlier={entry.message.earlier}
                    images={entry.message.images}
                    from={entry.message.from}
                    fromKind={entry.message.fromKind}
                    at={entry.message.at}
                    who={who}
                    harness={info.harness}
                  />
                ),
              )}
            </ImagesOf.Provider>
          )}
          {status &&
            info.agent?.state === "working" &&
            !asks &&
            messages &&
            messages.length > 0 && (
              <WorkingLine
                tool={info.agent.tool}
                // From his last words or a peer's: a task notice mid-turn does not restart the count.
                since={
                  messages.findLast(
                    (m) => m.role === "user" && m.at && (!m.from || m.fromKind !== "task"),
                  )?.at
                }
              />
            )}
          {permits.map((p) => (
            <PermitCard
              key={p.id}
              id={id}
              who={who}
              permit={p}
              onTerminal={onTerminal}
              onShown={toEnd}
              onAnswered={p.sub === null ? onAnswered : undefined}
              onInstead={setInstead}
            />
          ))}
          {permission && (
            <PermissionCard id={id} who={who} onTerminal={onTerminal} onShown={toEnd} />
          )}
        </div>
        {behind !== "no" && (
          // Sticky at the log's foot, over what scrolls under it; the log keeps its own keys.
          <div className="pointer-events-none sticky bottom-0 flex justify-center pt-2">
            <button
              type="button"
              data-to-end={behind}
              onClick={toEnd}
              className={`float-glass pointer-events-auto inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[0.8em] hover:text-ink ${behind === "new" ? "text-ink" : "text-ink-2"}`}
            >
              <Icon name="down" size={13} />
              {behind === "new" ? tx("New activity") : tx("Go to the end")}
            </button>
          </div>
        )}
      </div>
      {instead.state !== "settled" && (
        <div
          role="status"
          data-instead={instead.state}
          className="flex shrink-0 items-start gap-2 px-3 pb-1.5 text-[0.86em] text-warn"
        >
          <p className="max-h-[6em] min-w-0 flex-1 overflow-y-auto break-words">
            {instead.state === "waiting" ? (
              tx("Waiting for {who} to leave its dialog to send your words…", { who })
            ) : instead.state === "kept" ? (
              tx(
                "Not sent: {who} was not ready for a message. Your words are in the message box; send them from there.",
                { who },
              )
            ) : (
              <>
                {tx(
                  "Not sent: {who} was not ready for a message, and this browser could not keep your words:",
                  { who },
                )}{" "}
                <span className="text-ink select-text">{instead.text}</span>
              </>
            )}
          </p>
          {instead.state === "lost" && (
            <button
              type="button"
              className="btn-ghost shrink-0"
              onClick={() => setInstead(SETTLED)}
            >
              {tx("Dismiss")}
            </button>
          )}
        </div>
      )}
      {question && (
        <section
          aria-label={plan ? tx("{who}'s plan", { who }) : tx("{who} asks", { who })}
          data-ask={question.kind}
          // A wait must not be missed: the card takes all the height it needs, the conversation
          // above gives way down to a few lines, and only then the card scrolls. A plan wears the
          // strong dress.
          className={`mx-2 mb-2 min-h-0 overflow-y-auto rounded-lg bg-[var(--panel)] text-xs text-ink ${
            plan
              ? "tone-plan border border-[var(--tone)]"
              : // While the tile has the focus, the question's frame is the agent's colour.
                // A question glows (round 9, his pick "C · Halo"): a neutral frame, a warm light
                // along its top edge and around it, no amber border.
                "tone-warn border border-[rgb(255_255_255/0.1)] shadow-[inset_0_1px_0_color-mix(in_oklab,var(--warn)_35%,transparent),0_0_28px_color-mix(in_oklab,var(--warn)_10%,transparent)] group-focus-within/tile:[border-color:var(--agent,color-mix(in_oklab,var(--warn)_45%,transparent))]"
          }`}
        >
          {/* A question shows only its card in the tile's frame: no header, "View terminal" on the
              question's line (V1). A plan keeps its header, to be read before it is approved. */}
          {plan && (
            <header className="tone-head sticky top-0 z-10 flex items-center gap-2 bg-[color-mix(in_oklab,var(--tone)_16%,var(--panel))] px-2 py-1">
              <span className="pill border-[var(--tone)] text-[var(--tone)]">{tx("Plan")}</span>
              <span className="min-w-0 truncate text-ink-2">
                {tx("{who} waits for you to approve its plan", { who })}
              </span>
              <button
                type="button"
                className="btn-ghost ml-auto shrink-0 text-xs"
                onClick={onTerminal}
              >
                {tx("View terminal")}
              </button>
            </header>
          )}
          {/* Keyed and kept by what is asked, not by the ask's id: after a server restart the
              ask goes for a moment and the hook asks again under a new id. */}
          <AskPanel
            key={question.key}
            ask={question}
            answer={answerOne(question.id)}
            draft={`${id}:${question.key}`}
            terminal={id}
            whole
            onTerminal={plan ? undefined : onTerminal}
          />
        </section>
      )}
      {maximized && footer ? (
        <div className="mx-auto w-full max-w-[78ch] shrink-0">{footer}</div>
      ) : (
        footer
      )}
    </div>
  );
}

type ReaderEntry =
  | { kind: "message"; key: string; message: ConversationMessage }
  | { kind: "bg-group"; key: string; items: { key: string; from: string; text: string }[] };

// Consecutive background-task notices (`fromKind === "task"`) collapse into one expandable row
// (`thread=limpio`, 12-18) so monitor-event bursts never flood the conversation log.
function groupMessages(messages: ConversationMessage[], keys: string[]): ReaderEntry[] {
  const out: ReaderEntry[] = [];
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (!m) break;
    if (m.from && m.from !== FROM_INTERRUPT && m.fromKind === "task") {
      const items: { key: string; from: string; text: string }[] = [];
      let j = i;
      while (j < messages.length) {
        const next = messages[j];
        if (!next?.from || next.from === FROM_INTERRUPT || next.fromKind !== "task") break;
        items.push({ key: keys[j] ?? String(j), from: next.from, text: next.text });
        j++;
      }
      if (items.length >= 2) {
        out.push({ kind: "bg-group", key: `bg:${items[0]?.key}`, items });
        i = j;
        continue;
      }
    }
    out.push({ kind: "message", key: keys[i] ?? String(i), message: m });
    i++;
  }
  return out;
}

function BackgroundGroup({ items }: { items: { key: string; from: string; text: string }[] }) {
  return (
    <details
      data-bg-group
      className="group min-w-0 rounded-lg border border-dashed border-white/12 bg-white/[0.02] px-2.5 py-1.5 text-[0.84em]"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="grid shrink-0 transition-transform group-open:rotate-90">
          <Icon name="chevron" size={11} />
        </span>
        <span>{tx("{n} background task notices", { n: items.length })}</span>
      </summary>
      <div className="mt-2 space-y-1 border-t border-white/8 pt-2">
        {items.map((item) => (
          <FromRow key={item.key} from={item.from} text={item.text} />
        ))}
      </div>
    </details>
  );
}

// Live session telemetry strip: always shown in Read once messages arrive;
// compact single strip in tiled/split mode, centered 78ch strip with last turn when maximized.
// Never carries `data-hud`, which stays uniquely inside `[data-composer-frame]`.
function SessionKpiStrip({
  data,
  expanded,
}: {
  data: z.infer<typeof ReaderConversation>;
  expanded: boolean;
}) {
  const turns = data.messages.filter((m) => m.role === "assistant").length;
  let tools = 0;
  let failed = 0;
  for (const m of data.messages) {
    for (const s of m.steps ?? []) {
      if (s.type === "tool") {
        tools++;
        if (s.state === "error") failed++;
      }
    }
  }
  const lastAt = data.messages.findLast((m) => m.at)?.at ?? null;
  const ctx = data.context;
  const ctxPct = ctx?.percent ?? data.contextPercent;
  const ctxTone =
    ctxPct === undefined ? undefined : ctxPct >= 85 ? "bad" : ctxPct >= 70 ? "warn" : "ok";
  const modelText = data.model
    ? `${data.model}${data.effort ? ` · ${data.effort}` : ""}`
    : (ctx?.model ?? null);
  return (
    <section
      aria-label={tx("Session telemetry")}
      data-session-kpi
      className={`shrink-0 border-b border-white/[0.08] bg-white/[0.025] ${expanded ? "px-4 py-2" : "px-3 py-1.5"}`}
    >
      <div
        className={`flex w-full flex-wrap items-start gap-y-1.5 ${
          expanded ? "mx-auto max-w-[78ch] gap-x-7" : "gap-x-5"
        }`}
      >
        {ctxPct !== undefined && (
          <KpiStat
            compact
            label={tx("Context")}
            value={ctx ? `${ctx.used} / ${ctx.total}` : `${Math.round(ctxPct)} %`}
            progress={ctxPct}
            tone={ctxTone}
          />
        )}
        {modelText && <KpiStat compact label={tx("Model")} value={modelText} />}
        <KpiStat compact label={tx("Turns")} value={turns} />
        <KpiStat
          compact
          label={tx("Tools")}
          value={tools}
          tone={failed > 0 ? "bad" : undefined}
          sub={failed > 0 ? plural(failed, { one: "1 failed", other: "{n} failed" }) : undefined}
        />
        {expanded && lastAt && (
          <KpiStat compact label={tx("Last turn")} value={clockTime(lastAt)} />
        )}
      </div>
    </section>
  );
}

// While the agent works, the conversation's last line says so: the header's spinner, small, how
// long the turn has taken, then the tool it runs now. The time is the user's reference for how
// long the agent has been thinking (12-07), so it never truncates; the tool does. The spinner
// takes the agent's hue (`--agent`, set by its tile), else the block's colour. The count is not
// announced: it changes every second.
function WorkingLine({
  tool,
  since,
}: {
  tool: string | undefined;
  since: string | null | undefined;
}) {
  const start = since ? Date.parse(since) : Number.NaN;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - start) / 1000);
  return (
    <p
      data-working-line
      className="enter-rise tone-run flex min-w-0 items-center gap-2 text-[0.86em]"
    >
      <span
        aria-hidden
        className="grid shrink-0 text-[color:var(--agent,var(--tone))]"
        data-spin=""
        ref={spinRef}
      >
        <Icon name="spinner" size={12} />
      </span>
      {seconds >= 1 && (
        <span aria-hidden className="shrink-0 text-ink-2 tabular-nums">
          {seconds < 60 ? `${seconds} s` : minSec(seconds)}
        </span>
      )}
      {tool && (
        <span className="min-w-0 truncate font-mono text-[0.92em] text-white/70">{tool}</span>
      )}
    </p>
  );
}

// A post's key: its time, who wrote it and for whom, and a count where two share those. An
// index would not do: the window of messages moves, and a post keeps state (a box left open,
// a long post shown whole) that must stay on it.
export function messageKeys(messages: ConversationMessage[]): string[] {
  const seen = new Map<string, number>();
  return messages.map((m) => {
    const base = `${m.at ?? ""}|${m.role}|${m.from ?? ""}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}|${n}` : base;
  });
}

// One post; the poll hands back equal values, so an unchanged one is not drawn again.
const Message = memo(function Message({
  user,
  text,
  steps,
  earlier,
  images,
  from,
  fromKind,
  at,
  who,
  harness,
}: {
  user: boolean;
  text: string;
  steps: ConversationStep[] | undefined;
  earlier: number | undefined;
  images: ConversationImage[] | undefined;
  from: string | undefined;
  fromKind: FromKind | undefined;
  at: string | null | undefined;
  who: string;
  harness: TerminalKind;
}) {
  // Where the user stopped the agent: a line, not a message.
  if (from === FROM_INTERRUPT)
    return (
      <p className="flex items-center gap-2 text-[0.8em] text-white/40">
        <span className="h-px flex-1 bg-white/10" />
        {tx("You interrupted")}
        {at ? ` · ${clockTime(at)}` : ""}
        <span className="h-px flex-1 bg-white/10" />
      </p>
    );
  // Another session's or a crew room's words: a bubble with who sent it, as in a chat.
  if (from && (fromKind === "session" || fromKind === "room"))
    return (
      <article aria-label={tx("From {from}", { from })} className="min-w-0">
        <PeerPost from={from} text={text} at={at} />
      </article>
    );
  // Sent by a plugin or a task, not typed: one line that opens, never a post of the user's.
  if (from)
    return (
      <article aria-label={tx("From {from}", { from })} className="min-w-0">
        <FromRow from={from} text={text} />
      </article>
    );
  if (user)
    return (
      <article aria-label={tx("You")} className="flex min-w-0 flex-col items-end">
        {/* Named over the bubble, as each answer is (direction A, 12-13). */}
        <div className="mb-1 flex items-baseline gap-1.5 text-[0.8em] text-white/45">
          <span aria-hidden className="font-medium text-white/70">
            {tx("You")}
          </span>
          {at && <time dateTime={at}>{clockTime(at)}</time>}
        </div>
        <UserPost text={text} images={images} />
      </article>
    );
  return (
    <article aria-label={who} className="min-w-0">
      <PostHeader harness={harness} who={who} at={at} />
      <div className="min-w-0 pl-[18px]">
        {steps ? <Steps steps={steps} earlier={earlier} /> : <Said text={text} />}
      </div>
    </article>
  );
});
