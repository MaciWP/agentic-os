import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { projectColor } from "../../../shared/project-colors.ts";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { TileHeader } from "../../ui/panel-tile.tsx";
import { errorText, InlineError } from "../../ui.tsx";
import { attachPicked } from "../terminals/attachments.tsx";
import { useWaiting } from "../terminals/attention.tsx";
import { bringBlocked } from "../terminals/bring.ts";
import {
  CARD_OPEN,
  CARD_REST,
  CARD_WAITS,
  CARD_WAITS_BAR,
  PlanBar,
} from "../terminals/card-parts.tsx";
import { draftTranscriptions } from "../terminals/drafts.ts";
import {
  CLOSED,
  ImagePicker,
  PasteStatus,
  type Picker,
  useImagePaste,
} from "../terminals/images.tsx";
import { HarnessLogo } from "../terminals/logos.tsx";
import { phaseOf, standingOf, waitColor } from "../terminals/panel.tsx";
import {
  HARNESS_LABEL,
  openTerminalWindow,
  shortPath,
  type TerminalInfo,
  useTerminals,
} from "../terminals/queries.ts";
import { ConversationReader, canRead } from "../terminals/reader.tsx";
import { ReaderComposer } from "../terminals/reader-controls.tsx";
import { money, tokenText, totalTokens, type UsageLine } from "../usage/queries.ts";
import { DictationOverlay } from "../voice/dictation-button.tsx";
import { useDictation, useVoice } from "../voice/use-dictation.ts";
import { type CrewView, type MemberView, useCrewActions, useCrewUsage } from "./queries.ts";
import { twoPress } from "./selection.ts";

// The crew's members beside the room, as the Deck rail's cards: what each does and whether it
// waits on the user. A member has no tile (ADR 0017): picking its card opens its agent pane,
// which reads its conversation and opens its terminal in a window on demand.

const SLOT_LABEL: Record<MemberView["state"], string> = {
  pending: tx("starting"),
  launched: tx("started"),
  failed: tx("did not start"),
  uncertain: tx("may have started"),
};

export const profile = (m: Pick<MemberView, "harness" | "model" | "effort">) =>
  [HARNESS_LABEL[m.harness], m.model, m.effort].filter(Boolean).join(" · ");

// Tokens always, and the cost when some model in it has a price.
type Spend = { tokens: number; cost: number | null };
export const sum = (lines: UsageLine[]): Spend => ({
  tokens: lines.reduce((n, l) => n + totalTokens(l), 0),
  cost: lines.some((l) => l.cost !== null) ? lines.reduce((n, l) => n + (l.cost ?? 0), 0) : null,
});
export const spendText = (s: Spend) =>
  s.cost === null
    ? tx("{tokens} tok.", { tokens: tokenText(s.tokens) })
    : tx("{tokens} tok. · {cost}", { tokens: tokenText(s.tokens), cost: money(s.cost) });

// A member's spend: every session it ran, and its subagents by type.
function useSpends(crew: CrewView) {
  const usage = useCrewUsage(crew).data;
  return new Map(
    crew.members.map((m) => {
      const lines = usage?.sessions.filter((l) => m.sessions.includes(l.key)) ?? [];
      const byAgent = new Map<string, UsageLine[]>();
      for (const l of lines)
        for (const a of l.agents) if (a.key) byAgent.set(a.key, [...(byAgent.get(a.key) ?? []), a]);
      return [
        m.role,
        {
          total: lines.length ? sum(lines) : null,
          agents: [...byAgent].map(([k, ls]) => `${k} ${spendText(sum(ls))}`).join(", "),
        },
      ] as const;
    }),
  );
}

export function Members({
  crew,
  picked,
  onPick,
  compact = false,
}: {
  crew: CrewView;
  picked: string | null;
  onPick: (terminal: string | null) => void;
  // A narrow room: one row of members above the chat, always in reach, so the pane that covers
  // the chat never hides the way to the next member.
  compact?: boolean;
}) {
  const act = useCrewActions(crew.id);
  const read = useTerminals();
  // Unread or failed, a member's terminal is unknown: it shows its slot's state, never "closed".
  const known = read.data !== undefined;
  const terminals = read.data?.terminals ?? [];
  const waiting = useWaiting();
  const spends = useSpends(crew);
  const withSubagents = crew.members.filter((m) => spends.get(m.role)?.agents);
  const live = crew.status !== "stopped";
  const stuck = live && crew.members.some((m) => m.state === "failed" || m.state === "uncertain");
  const notes = crew.members.filter((m) => m.error);
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col gap-2 p-1.5 text-ui",
        compact ? "shrink-0 border-b border-glass-line" : "overflow-y-auto",
      )}
    >
      {read.isError && (
        <InlineError className="px-1 text-xs">
          {tx("Could not read the terminals: {error}.", { error: errorText(read.error) })}
        </InlineError>
      )}
      <ul
        aria-label={tx("Members")}
        className={cn("flex gap-0.5", compact ? "gap-1 overflow-x-auto" : "flex-col")}
      >
        {crew.members.map((m, i) => {
          const t = terminals.find((x) => x.id === m.terminalId);
          const s = t ? standingOf(t, waiting) : null;
          // The lead waiting on cards reads as such, not as done.
          const leadWaits = i === 0 && crew.waiting > 0 && live && crew.status !== "ended";
          const phase = t ? phaseOf(t) : null;
          const kind =
            leadWaits || (t && isBlocked(t))
              ? "asks"
              : s?.group === "waits" && !s.seen
                ? s.kind
                : null;
          // A question or a permission holds its work until the user answers (a crew's agents
          // run without prompts, so it is rare): it reads as blocked, in the asks colour.
          const blocked = !!t && isBlocked(t);
          const label = blocked
            ? tx("blocked")
            : leadWaits
              ? tx("waits for you")
              : (phase?.label ?? (m.terminalId && known ? tx("closed") : SLOT_LABEL[m.state]));
          const line = t?.agent?.question ?? t?.agent?.lastMessage ?? null;
          const spent = spends.get(m.role)?.total;
          const open = !!m.terminalId && picked === m.terminalId;
          if (compact)
            return (
              <li key={m.role} className="shrink-0">
                <button
                  type="button"
                  aria-pressed={open}
                  disabled={!m.terminalId}
                  title={label}
                  onClick={() => onPick(open ? null : (m.terminalId ?? null))}
                  className={cn(
                    "flex h-7 items-center gap-1.5 rounded-md border border-glass-line px-1.5 hover:bg-[var(--glass-hover)] disabled:opacity-60 aria-pressed:bg-[var(--glass-selected)]",
                    kind && "border-[var(--kc)]",
                  )}
                  style={kind ? ({ "--kc": waitColor(kind) } as CSSProperties) : undefined}
                >
                  <span aria-hidden className="grid w-3 shrink-0">
                    <HarnessLogo kind={m.harness} size={12} />
                  </span>
                  <RoleChip role={m.role} />
                  {i === 0 && <span className="text-xs text-ink-2">{tx("lead")}</span>}
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full"
                    style={{ background: kind ? "var(--kc)" : (phase?.color ?? "var(--ink-2)") }}
                  />
                  <span className="sr-only">{label}</span>
                </button>
              </li>
            );
          return (
            <li key={m.role}>
              <button
                type="button"
                aria-pressed={open}
                disabled={!m.terminalId}
                data-active={open || undefined}
                data-wait={kind ?? undefined}
                style={kind ? ({ "--kc": waitColor(kind) } as CSSProperties) : undefined}
                onClick={() => onPick(open ? null : (m.terminalId ?? null))}
                className={cn(
                  "flex w-full min-w-0 flex-col items-stretch gap-1 rounded-md border px-2 pt-1.5 pb-2 text-left text-ink hover:bg-[var(--glass-hover)] focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:hover:bg-transparent",
                  kind ? CARD_WAITS : CARD_REST,
                  CARD_OPEN,
                  kind && CARD_WAITS_BAR,
                )}
              >
                <span className="flex min-h-5 w-full min-w-0 items-center gap-1.5">
                  <span aria-hidden className="grid w-3 shrink-0">
                    <HarnessLogo kind={m.harness} size={12} />
                  </span>
                  <RoleChip role={m.role} />
                  {i === 0 && <span className="shrink-0 text-xs text-ink-2">{tx("lead")}</span>}
                  <span
                    className="ml-auto shrink-0 whitespace-nowrap text-xs"
                    style={{
                      color: kind
                        ? "var(--kc)"
                        : (phase?.color ??
                          (m.state === "pending" ? "var(--ink-2)" : "var(--warn)")),
                    }}
                  >
                    {label}
                  </span>
                </span>
                <span className="flex w-full min-w-0 flex-col gap-0.5 pl-[18px] text-xs text-ink-2 leading-snug">
                  {line && (
                    <span className="truncate font-mono text-ink/80">
                      <span aria-hidden="true">❯</span> {line}
                    </span>
                  )}
                  {/* The rail is narrow: the profile gets its own line, so it never shrinks to
                      nothing beside the time and the spend. */}
                  <span className="truncate">{profile(m)}</span>
                  {(t || spent) && (
                    <span className="flex min-w-0 items-center gap-1.5">
                      {t && (
                        <time
                          className="shrink-0 whitespace-nowrap"
                          dateTime={t.lastOutputAt ?? t.endedAt ?? t.startedAt}
                        >
                          {relativeTime(t.lastOutputAt ?? t.endedAt ?? t.startedAt)}
                        </time>
                      )}
                      {spent && (
                        <span className="truncate tabular-nums">
                          {t && "· "}
                          {spendText(spent)}
                        </span>
                      )}
                    </span>
                  )}
                </span>
                <PlanBar
                  plan={t?.plan}
                  harness={t?.harness ?? null}
                  className="mt-0.5 ml-[18px] w-[calc(100%-18px)]"
                />
              </button>
              {/* Closed, lost or gone: the way back, or out, without opening it. A slot that
                  may have started keeps its own check below. */}
              {live &&
                known &&
                m.state !== "pending" &&
                m.state !== "uncertain" &&
                t?.state !== "running" && (
                  <div className="ps-[22px] pt-0.5">
                    <MemberControls crew={crew} role={m.role} running={false} />
                  </div>
                )}
            </li>
          );
        })}
      </ul>
      {stuck && (
        <button
          type="button"
          className="btn-ghost self-start text-ui"
          disabled={act.retry.isPending}
          onClick={() => act.retry.mutate()}
          title={tx("Starts the members that did not start, and adopts any the host finished.")}
        >
          {tx("Retry")}
        </button>
      )}
      {notes.length > 0 && (
        <ul
          aria-label={tx("Launch problems")}
          className="flex flex-col gap-1 px-1 text-ui text-ink-2"
        >
          {notes.map((m) => (
            <li key={m.role} className="flex flex-col gap-0.5">
              <span className="min-w-0 break-words">
                <span className="font-semibold text-warn">@{m.role}</span> {m.error}
              </span>
              {live && m.state === "uncertain" && !m.terminalId && (
                <StartAgain role={m.role} act={act} />
              )}
            </li>
          ))}
        </ul>
      )}
      {!compact && withSubagents.length > 0 && (
        <details className="px-1 text-ui text-ink-2">
          <summary className="w-fit cursor-pointer">{tx("Subagents")}</summary>
          <ul aria-label={tx("Subagents by member")} className="mt-0.5 flex flex-col gap-0.5">
            {withSubagents.map((m) => (
              <li key={m.role} className="break-words tabular-nums">
                <span className="font-semibold text-ink">@{m.role}</span>{" "}
                {spends.get(m.role)?.agents}
              </li>
            ))}
          </ul>
        </details>
      )}
      {act.retry.isError && <InlineError>{act.retry.error.message}</InlineError>}
      {act.restart.isError && <InlineError>{act.restart.error.message}</InlineError>}
    </div>
  );
}

// The picked member as a tile: its conversation on the terminal's ground, and the ways to act
// on it. Its terminal opens in a window of its own, never as a tile. Esc closes it.
export function AgentPane({
  crew,
  terminal,
  onClose,
  onMessage,
}: {
  crew: CrewView;
  terminal: string;
  onClose: () => void;
  onMessage: (role: string) => void;
}) {
  const act = useCrewActions(crew.id);
  const self = useRef<HTMLElement>(null);
  // Picked from a card, an alert or a link: the focus comes here, so Esc closes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per picked terminal
  useEffect(() => {
    self.current?.focus({ preventScroll: true });
  }, [terminal]);
  const m = crew.members.find((x) => x.terminalId === terminal);
  const t: TerminalInfo | undefined = useTerminals().data?.terminals.find((x) => x.id === terminal);
  // The direct box: what is typed here reaches this agent's terminal alone, never the
  // room. Dictated text lands in its draft and images wait in its box until Send, as in the
  // reader's window; both are the terminal's own, so what is left here is in the reader's box too.
  const [notice, setNotice] = useState<string | null>(null);
  const voice = useVoice().data;
  const dictation = useDictation(
    terminal,
    () => {},
    (message) => setNotice(tx("Could not transcribe: {message}.", { message })),
    draftTranscriptions,
  );
  const images = useImagePaste(terminal, setNotice);
  const [picker, setPicker] = useState<Picker>(CLOSED);
  if (!m) return null;
  const phase = t ? phaseOf(t) : null;
  // Grok keeps no transcript and takes no room message: its terminal is the way in.
  const talks = !!t && canRead(t);
  const running = t?.state === "running" && talks;
  const direct = running && crew.status !== "stopped";
  // Claude's box has its own Interrupt; another harness keeps the header's.
  const ownStop = direct && t.harness === "claude";
  return (
    <section
      ref={self}
      tabIndex={-1}
      aria-label={`@${m.role}`}
      // The tile the box's ⌃⌘ listens on (composer.tsx), and whose terminal it is.
      data-terminal-id={terminal}
      className="flex min-h-0 min-w-0 flex-1 flex-col border-s border-glass-line bg-term-bg"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      <TileHeader
        harness={m.harness}
        chip={HARNESS_LABEL[m.harness]}
        label={`@${m.role}`}
        title={t?.cwd}
      >
        {t && (
          <span className="hidden min-w-0 truncate font-mono text-2xs text-ink-2 sm:inline">
            {shortPath(t.cwd)}
          </span>
        )}
        {phase && (
          <span className="shrink-0 text-ui" style={{ color: phase.color }}>
            {phase.label}
          </span>
        )}
        {t && (
          <button
            type="button"
            className="btn-ghost text-ui text-term-ink"
            onClick={() => openTerminalWindow(t.id)}
          >
            {tx("Open terminal")}
          </button>
        )}
        {direct && (
          <ImagePicker
            id={t.id}
            blocked={bringBlocked(t)}
            picker={picker}
            onChange={setPicker}
            onClosed={() => {}}
            onCapture={images.capture}
            onPick={(ids) => attachPicked(t.id, ids)}
          />
        )}
        {running && !ownStop && (
          <button
            type="button"
            className="btn-ghost text-ui text-term-ink"
            disabled={act.interrupt.isPending}
            onClick={() => act.interrupt.mutate([terminal])}
          >
            {tx("Interrupt")}
          </button>
        )}
        <button
          type="button"
          aria-label={tx("Close @{role}", { role: m.role })}
          title={tx("Close (Esc)")}
          className="btn-ghost text-term-ink"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </TileHeader>
      <div className="border-b border-glass-line bg-[var(--glass-surface-subtle)] px-2 py-1">
        <MemberControls crew={crew} role={m.role} running={t?.state === "running"} tone="pane" />
      </div>
      {/* The reader fills its nearest positioned box (absolute inset-0): this one, so it never
          spreads over the chat or the members. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {t && canRead(t) ? (
          <ConversationReader
            info={t}
            font={12}
            status={false}
            onTerminal={() => openTerminalWindow(t.id)}
            footer={
              direct && (
                // The box keeps pasted and dropped images until Send (attachments.tsx).
                <div>
                  <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 border-t border-glass-line bg-[var(--glass-surface-subtle)] px-2 pt-1.5 text-2xs text-ink-2">
                    <span className="text-term-ink">
                      {tx("Direct to @{role}", { role: m.role })}
                    </span>
                    <span className="min-w-0 flex-1">
                      {tx("only @{role} reads it; it answers in its terminal, not in the room", {
                        role: m.role,
                      })}
                    </span>
                    <button
                      type="button"
                      className="btn-ghost h-auto min-h-6 py-0 text-2xs text-term-ink/80"
                      onClick={() => onMessage(m.role)}
                    >
                      {tx("Mention in the room")}
                    </button>
                  </p>
                  <ReaderComposer
                    info={t}
                    member
                    onTerminal={() => openTerminalWindow(t.id)}
                    id={t.id}
                    enabled
                    dictation={dictation}
                    voice={bringBlocked(t) ? false : voice?.configured}
                    dense
                    held={t.agent?.asks === "permission"}
                    label={tx("Message to @{role}", { role: m.role })}
                  />
                  {notice && (
                    <p role="status" className="bg-term-header px-2 pb-1.5 text-xs text-warn">
                      {notice}
                    </p>
                  )}
                </div>
              )
            }
          />
        ) : (
          <p className="px-3 py-3 text-ui text-term-ink/70">
            {t
              ? tx("{harness} keeps no transcript to read here: open its terminal.", {
                  harness: HARNESS_LABEL[t.harness],
                })
              : tx("Its terminal is closed.")}
          </p>
        )}
        <DictationOverlay dictation={dictation} />
        <PasteStatus
          pasting={images.pasting}
          onHistory={(marks) => setPicker({ open: true, marks, uploading: false })}
        />
      </div>
      {act.interrupt.isError && <InlineError>{act.interrupt.error.message}</InlineError>}
    </section>
  );
}

// A member held on a question or a permission: its work stops until the user answers it.
export const isBlocked = (t: TerminalInfo) => phaseOf(t).key === "asks";

type MemberAction = "stop" | "relaunch" | "remove";
const ACTION_ASK: Record<MemberAction, (role: string) => string> = {
  stop: (role) => tx("Stop @{role}? Its terminal closes; Start again resumes it.", { role }),
  relaunch: (role) =>
    tx("Restart @{role}? Its turn stops and it comes back on the same session.", { role }),
  remove: (role) =>
    tx("Remove @{role} from the crew? Its terminal closes and the role is free.", { role }),
};
const ACTION_LABEL: Record<MemberAction, string> = {
  stop: tx("Stop"),
  relaunch: tx("Restart"),
  remove: tx("Remove"),
};

// The user's controls on one member. A running member: Stop, Restart, Remove; one that does not
// run: Start again (its session when it can, else a new terminal with its mission) and Remove.
// What stops work asks first; the lead is never removed (the crew is its).
function MemberControls({
  crew,
  role,
  running,
  tone = "room",
}: {
  crew: CrewView;
  role: string;
  running: boolean;
  tone?: "room" | "pane";
}) {
  const act = useCrewActions(crew.id);
  const [ask, setAsk] = useState<MemberAction | null>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const self = useRef<HTMLFieldSetElement>(null);
  // The button that asked: Cancel or Esc gives the focus back to it.
  const from = useRef<MemberAction | null>(null);
  const question = useId();
  // The second press is one key away: the focus moves to it when the question shows.
  useEffect(() => {
    if (ask) return confirm.current?.focus();
    const back = from.current;
    from.current = null;
    if (back) self.current?.querySelector<HTMLElement>(`[data-action="${back}"]`)?.focus();
  }, [ask]);
  if (crew.status === "stopped") return null;
  const isLead = crew.members[0]?.role === role;
  const run = (action: MemberAction) => {
    from.current = null;
    setAsk(null);
    act.member.mutate({ role, action });
  };
  const actions: MemberAction[] = running
    ? ["stop", "relaunch", ...(isLead ? [] : (["remove"] as const))]
    : ["relaunch", ...(isLead ? [] : (["remove"] as const))];
  const btn = cn("btn-ghost h-auto min-h-6 py-0.5 text-xs", tone === "pane" && "text-term-ink");
  return (
    <fieldset
      ref={self}
      aria-label={tx("@{role} controls", { role })}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-1 text-xs",
        tone === "pane" ? "text-term-ink/70" : "text-ink-2",
      )}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !ask) return;
        e.stopPropagation();
        setAsk(null);
      }}
    >
      {ask ? (
        <>
          <span id={question} className="min-w-0 break-words">
            {ACTION_ASK[ask](role)}
          </span>
          <button
            type="button"
            className={cn(
              "btn h-auto min-h-6 py-0.5 text-xs",
              ask === "relaunch" ? "btn-primary" : "btn-danger",
            )}
            disabled={act.member.isPending}
            aria-describedby={question}
            ref={confirm}
            onClick={() => run(ask)}
          >
            {ACTION_LABEL[ask]}
          </button>
          <button type="button" className={btn} onClick={() => setAsk(null)}>
            {tx("Cancel")}
          </button>
        </>
      ) : (
        actions.map((a) => (
          <button
            key={a}
            type="button"
            data-action={a}
            className={btn}
            disabled={act.member.isPending}
            // Starting a member that does not run stops nothing: it goes at once.
            onClick={() => {
              if (a === "relaunch" && !running) return run(a);
              from.current = a;
              setAsk(a);
            }}
          >
            {a === "relaunch" && !running ? tx("Start again") : ACTION_LABEL[a]}
          </button>
        ))
      )}
      {act.member.isPending && <span role="status">{tx("Working…")}</span>}
      {act.member.isError && <InlineError>{act.member.error.message}</InlineError>}
    </fieldset>
  );
}

// A slot that may have started: the user checks the terminals, then starts a second one.
function StartAgain({ role, act }: { role: string; act: ReturnType<typeof useCrewActions> }) {
  const [sure, setSure] = useState(false);
  return (
    <button
      type="button"
      className={cn("btn-ghost text-ui", sure && "text-bad")}
      disabled={act.restart.isPending}
      {...twoPress(sure, setSure, () => act.restart.mutate(role))}
    >
      {sure ? tx("Not in the terminals? Start @{role} again", { role }) : tx("Start again…")}
    </button>
  );
}

// A role as a chip in its colour, the same in the roster, the posts, the panel and the
// composer: the user neutral, each agent in the colour its name picks (shared/project-colors.ts,
// contrast in web/tokens.css). The accent stays ink (web/tokens.css), so the lead is no exception.
export function RoleChip({ role }: { role: string }) {
  const user = role === "user";
  return (
    <span
      title={user ? tx("You") : `@${role}`}
      className={cn(
        "inline-block max-w-[16ch] shrink-0 truncate rounded-sm px-1.5 align-middle text-2xs leading-[18px] font-semibold",
        user ? "bg-[var(--glass-hover)] text-ink" : "project-tag",
      )}
      data-project-color={user ? undefined : projectColor(role)}
    >
      {user ? tx("you", { ctx: "recipient" }) : `@${role}`}
    </span>
  );
}
