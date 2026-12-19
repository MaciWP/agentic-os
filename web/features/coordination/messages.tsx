import { useState } from "react";
import { MessageRecord } from "../../../shared/coordination.ts";
import { relativeTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LOCALE } from "../../locale.ts";
import { ErrorState, GroupHead, InfoTip, InlineError, SkeletonRows } from "../../ui.tsx";
import { HARNESS_LABEL } from "../terminals/queries.ts";
import { Party, partyHarness, partyName } from "./parts.tsx";
import {
  field,
  groupThreads,
  replyTarget,
  type Summary,
  useCoordAction,
  useMessage,
} from "./queries.ts";

// Messages between the user and the agents, by thread: the threads on the left, the open one as
// bubbles in the sender's colour, and the send form at its foot.

type Message = Summary["messages"][number];
type Status = Message["status"];

// A delivery state as a shape and a colour; its word is in `title` and for screen readers.
const STATUS: Record<Status, { label: string; icon: IconName; tone: string }> = {
  pending: { label: tx("Pending"), icon: "minus", tone: "text-ink-2" },
  delivering: { label: tx("Delivering"), icon: "spinner", tone: "text-ink-2" },
  delivered: { label: tx("Delivered"), icon: "check", tone: "text-ok" },
  answered: { label: tx("Answered", { ctx: "status" }), icon: "done", tone: "text-ok" },
  failed: { label: tx("Failed"), icon: "bad", tone: "text-bad" },
  uncertain: { label: tx("Delivery uncertain"), icon: "warning", tone: "text-warn" },
};

export function StatusMark({ status }: { status: Status }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex shrink-0", s.tone)} title={s.label}>
      <Icon name={s.icon} size={13} />
      <span className="sr-only">{s.label}</span>
    </span>
  );
}

// The server lists the first 160 characters; a preview that long may have more.
const PREVIEW = 160;

export function Messages({ data, agent }: { data: Summary; agent?: string }) {
  const [selected, select] = useState("");
  const [composing, compose] = useState(false);
  const list = data.messages.filter((m) => !agent || m.from === agent || m.to === agent);
  const threads = groupThreads(list);
  const open = composing ? undefined : (threads.find((t) => t.id === selected) ?? threads[0]);
  const now = Date.now();
  return (
    <div className="grid min-h-0 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <section aria-label={tx("Threads")} className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center gap-1">
          <GroupHead
            as="h2"
            title={
              agent
                ? tx("Messages · {name}", { name: partyName(data.agents, agent) })
                : tx("Messages")
            }
            count={threads.length}
          />
          <InfoTip>
            {tx(
              "Delivered means written to the terminal. Answered means an answer is recorded. An uncertain delivery needs a manual check. A message is pasted into the harness without interrupting it.",
            )}
          </InfoTip>
          <button
            type="button"
            className="btn ml-auto"
            aria-pressed={composing || threads.length === 0}
            onClick={() => compose(true)}
          >
            {tx("New message")}
          </button>
        </div>
        {threads.length === 0 && <p className="text-[12px] text-ink-2">{tx("No messages yet.")}</p>}
        <ul className="flex flex-col gap-0.5">
          {threads.map((t) => {
            const parties = [...new Set(t.messages.flatMap((m) => [m.from, m.to]))].filter(
              (id) => id !== "user",
            );
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className={cn(
                    "flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-[var(--hover)]",
                    t.id === open?.id && "bg-[var(--selected)]",
                  )}
                  aria-pressed={t.id === open?.id}
                  onClick={() => {
                    select(t.id);
                    compose(false);
                  }}
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-[12px]">
                    {parties.slice(0, 2).map((id) => (
                      <Party key={id} agents={data.agents} id={id} />
                    ))}
                    {parties.length > 2 && (
                      <span className="text-ink-2">+{parties.length - 2}</span>
                    )}
                    <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px] text-ink-2 tabular-nums">
                      {t.messages.length > 1 && t.messages.length}
                      <StatusMark status={t.last.status} />
                      {relativeTime(t.last.createdAt, now)}
                    </span>
                  </span>
                  <span className="truncate text-[12px] text-ink-2">{t.last.preview}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <section
        aria-label={open ? tx("Thread") : tx("Send message")}
        className="flex min-w-0 flex-col gap-3"
      >
        {open && (
          <ol aria-label={tx("Messages in the thread")} className="flex flex-col gap-3">
            {open.messages.map((m) => (
              <Bubble key={m.id} m={m} data={data} now={now} />
            ))}
          </ol>
        )}
        <Compose
          key={open?.id ?? `new:${agent ?? ""}`}
          data={data}
          thread={open?.messages}
          initial={agent}
          onSent={(threadId) => {
            select(threadId);
            compose(false);
          }}
        />
      </section>
    </div>
  );
}

function Bubble({ m, data, now }: { m: Message; data: Summary; now: number }) {
  const [full, setFull] = useState(false);
  const mine = m.from === "user";
  return (
    <li
      className={cn("flex max-w-[80%] flex-col gap-1", mine ? "self-end items-end" : "self-start")}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink-2">
        <Party agents={data.agents} id={m.from} />
        <span aria-hidden>→</span>
        <span className="sr-only">{tx("to")}</span>
        <Party agents={data.agents} id={m.to} />
        <time
          dateTime={m.createdAt}
          title={new Date(m.createdAt).toLocaleString(LOCALE)}
          className="shrink-0 tabular-nums"
        >
          {relativeTime(m.createdAt, now)}
        </time>
        <StatusMark status={m.status} />
      </span>
      <div
        data-harness={partyHarness(data.agents, m.from)}
        className="min-w-0 rounded-lg border border-[color-mix(in_oklab,var(--h,var(--ink-2))_35%,var(--line))] bg-[color-mix(in_oklab,var(--h,var(--ink-2))_12%,var(--panel))] px-3 py-2 text-[13px] break-words whitespace-pre-wrap"
      >
        {full ? <FullText id={m.id} /> : m.preview}
        {!full && m.preview.length >= PREVIEW && (
          <button
            type="button"
            className="btn-ghost ml-1 text-[12px]"
            onClick={() => setFull(true)}
          >
            {tx("Show all")}
          </button>
        )}
      </div>
      {/* A pending message's note says why it waits, not that it failed. */}
      {m.error &&
        (m.status === "pending" ? (
          <p className="text-[12px] text-ink-2">{m.error}</p>
        ) : (
          <InlineError className="text-[12px]">{m.error}</InlineError>
        ))}
    </li>
  );
}

function FullText({ id }: { id: string }) {
  const q = useMessage(id);
  if (q.isPending) return <SkeletonRows count={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <>{q.data.text}</>;
}

// The send form. In a thread it writes to whoever the user would answer there, and the send is
// a reply when the store takes one; otherwise, or with no thread, it starts a new thread.
function Compose({
  data,
  thread,
  initial,
  onSent,
}: {
  data: Summary;
  thread: Message[] | undefined;
  initial: string | undefined;
  onSent: (threadId: string) => void;
}) {
  const action = useCoordAction();
  const target = thread ? replyTarget(thread) : undefined;
  const [recipient, setRecipient] = useState(target?.to ?? initial ?? "");
  const replyTo = target?.replyTo && recipient === target.to ? target.replyTo : undefined;
  const running = data.agents.filter((a) => a.state === "running");
  return (
    <form
      aria-label={tx("Send message")}
      className="flex flex-col gap-3 rounded-md border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const text = String(new FormData(form).get("text") ?? "");
        action.mutate(
          {
            path: "/messages",
            body: { requestId: crypto.randomUUID(), to: recipient, text, replyTo },
          },
          {
            onSuccess: (value) => {
              form.reset();
              onSent(MessageRecord.parse(value).threadId);
            },
          },
        );
      }}
    >
      {!thread && <h3 className="text-[13px] font-semibold">{tx("Send message")}</h3>}
      <label className="block text-[12px] text-ink-2">
        {tx("Recipient")}
        <select
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          required
          className={`${field} mt-1 text-ink`}
        >
          <option value="">{tx("Select a harness")}</option>
          {recipient && !running.some((a) => a.id === recipient) && (
            <option value={recipient}>
              {tx("{name} · not running", { name: partyName(data.agents, recipient) })}
            </option>
          )}
          {running.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name ?? HARNESS_LABEL[a.harness as keyof typeof HARNESS_LABEL]} · {a.location} ·{" "}
              {a.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-[12px] text-ink-2">
        {tx("Message")}
        <textarea
          name="text"
          required
          maxLength={12000}
          rows={thread ? 3 : 5}
          className={`${field} mt-1 text-ink`}
        />
      </label>
      {thread && (
        <p className="text-[12px] text-ink-2">
          {replyTo
            ? tx("Replies in this thread.")
            : tx("Starts a new thread; only messages to you take replies.")}
        </p>
      )}
      {action.isError && <ErrorState error={action.error} />}
      <button
        type="submit"
        className="btn btn-primary self-start"
        disabled={action.isPending || !recipient}
      >
        {replyTo ? tx("Reply") : tx("Send")}
      </button>
    </form>
  );
}
