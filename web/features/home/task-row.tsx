import { Link } from "@tanstack/react-router";
import { type CSSProperties, type KeyboardEvent, useState } from "react";
import type { Task } from "../../../shared/objectives.ts";
import { plural, t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { useObjectiveActions } from "../objectives/queries.ts";
import { type Day, daysLate, isDone, TASK_DRAG, type TaskRow } from "./today-model.ts";

// One task of "Today": a round done mark, its title, how late or how old it is, where it came
// from (a mail, a meeting, a recording, a ticket) and its priority flag. The flag of a task with
// no priority shows on hover or focus, and always on a touch screen.

// Where a task's mail is: openable, gone from the inbox, or not known yet.
export type MailLink = { open: () => void } | "moved" | null;

export type Run = (p: Promise<unknown>) => void;

// Shown on hover or keyboard focus of the row; always where there is no hover.
const REVEAL =
  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";

export function TaskItem({
  r,
  day,
  mail,
  run,
  at,
  style,
  onKeyDown,
  onDropTask,
  onTick,
}: {
  r: TaskRow;
  day: Day;
  mail: MailLink;
  run: Run;
  at?: string;
  // A point on the time line, placed by it.
  style?: CSSProperties;
  onKeyDown?: (e: KeyboardEvent) => void;
  onDropTask?: (id: number) => void;
  // Told when the user ticks it, so the list can keep it in place to be taken back.
  onTick?: (id: number) => void;
}) {
  const act = useObjectiveActions();
  const t = r.task;
  // A tick shows at once; it is dropped when the list is read again, or the write failed.
  const [ticking, setTicking] = useState<boolean | null>(null);
  const done = ticking ?? isDone(t, day);
  const toggle = () => {
    if (!done) onTick?.(t.id);
    setTicking(!done);
    run((done ? act.reopen(t.id) : act.close(t.id)).finally(() => setTicking(null)));
  };
  const [target, setTarget] = useState(false);
  const draggable = onDropTask !== undefined && !done;
  const late = r.note === "overdue" && t.dueOn ? daysLate(t.dueOn, day) : 0;
  return (
    <li
      draggable={draggable}
      style={style}
      onKeyDown={onKeyDown}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(TASK_DRAG, String(t.id));
      }}
      onDragOver={(e) => {
        if (!onDropTask || !e.dataTransfer.types.includes(TASK_DRAG)) return;
        e.preventDefault();
        setTarget(true);
      }}
      onDragLeave={() => setTarget(false)}
      onDrop={(e) => {
        setTarget(false);
        const id = Number(e.dataTransfer.getData(TASK_DRAG));
        if (!onDropTask || !id) return;
        e.preventDefault();
        e.stopPropagation();
        onDropTask(id);
      }}
      className={cn(
        "group flex gap-2 rounded-md px-2 text-sm",
        style
          ? "@container items-start overflow-hidden bg-bg py-px hover:bg-[var(--hover)]"
          : "min-h-8 items-center py-0.5 hover:bg-[var(--hover)]",
        target && "shadow-[inset_0_2px_0_var(--color-primary)]",
      )}
    >
      {at !== undefined && (
        <span
          className={cn(
            "flex h-6 shrink-0 items-center text-xs text-ink-2 tabular-nums",
            // In a lane too narrow for the whole row the clock already says when.
            style && "@max-[13rem]:sr-only",
          )}
        >
          {at}
        </span>
      )}
      {/* The title keeps a floor: chips and links around it give way first. In a lane narrower
          than the whole row (13rem: time, 12ch of title, a chip, the flag) the time and the chip
          go to screen readers and the title gives way, so the flag stays in the lane. */}
      <label
        className={cn(
          "flex h-6 min-w-[12ch] flex-1 cursor-pointer items-center gap-2.5",
          style && "@max-[13rem]:min-w-0",
        )}
      >
        <span className="relative grid size-4 shrink-0 place-items-center">
          <input
            type="checkbox"
            checked={done}
            onChange={toggle}
            className={cn(
              "peer size-4 cursor-pointer appearance-none rounded-full border-[1.5px] bg-transparent transition-colors duration-150 ease-out checked:border-primary checked:bg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
              t.priority && !done ? "border-warn" : "border-ink-2/70 hover:border-ink",
            )}
          />
          <Icon
            name="check"
            size={11}
            stroke={3}
            className="pointer-events-none absolute text-bg opacity-0 peer-checked:opacity-100"
          />
        </span>
        <span
          data-i18n="server"
          className={cn("min-w-0 flex-1 truncate", done && "text-ink-2 line-through")}
          title={t.title}
        >
          {t.title}
        </span>
      </label>
      {late > 0 ? (
        <Chip tone="bad" squeeze={!!style}>
          {plural(late, { one: "{n} day overdue", other: "{n} days overdue" })}
        </Chip>
      ) : !done && t.dueOn === day.day && !t.dueHm ? (
        <Chip squeeze={!!style}>{tx("Due today")}</Chip>
      ) : (
        r.note && r.note !== "overdue" && <Chip squeeze={!!style}>{r.note}</Chip>
      )}
      <Origin task={t} mail={mail} />
      {!done && (
        <button
          type="button"
          className={cn(
            "btn-ghost h-6 shrink-0 px-1",
            t.priority ? "text-warn hover:text-warn" : REVEAL,
          )}
          aria-pressed={t.priority === 1}
          aria-label={tx("Priority: {title}", { title: t.title })}
          title={t.priority ? tx("Remove priority") : tx("Mark as priority")}
          onClick={() => run(act.patch(t.id, { priority: t.priority ? 0 : 1 }))}
        >
          <Icon name="flag" size={14} filled={t.priority === 1} />
        </button>
      )}
    </li>
  );
}

// `squeeze`: in a lane of the day's line, the chip gives way first, and below 13rem it is read
// only by screen readers, so the row's own button stays in the lane.
function Chip({
  tone,
  squeeze = false,
  children,
}: {
  tone?: "bad";
  squeeze?: boolean;
  children: string;
}) {
  return (
    <span
      title={children}
      className={cn(
        "h-5 rounded-full px-1.5 text-2xs whitespace-nowrap",
        squeeze
          ? "mt-0.5 block min-w-0 truncate leading-5 @max-[13rem]:sr-only"
          : "block min-w-0 truncate leading-5",
        tone === "bad" ? "bg-bad/12 text-bad" : "bg-[var(--hover)] text-ink-2",
      )}
    >
      {children}
    </span>
  );
}

// What made the task, as an icon; the mail opens and the ticket links.
function Origin({ task: t, mail }: { task: Task; mail: MailLink }) {
  const source = t.source ?? "";
  return (
    <>
      {t.about && (
        <Link
          to="/tickets/$key"
          params={{ key: t.about }}
          data-i18n="server"
          title={t.about}
          className="btn-ghost h-6 max-w-[16ch] shrink-0 gap-1 px-1.5 font-mono text-2xs"
        >
          <Icon name="ticket" size={14} className="shrink-0" />
          <span className="min-w-0 truncate">{t.about}</span>
        </Link>
      )}
      {mail === "moved" ? (
        <span
          className="flex h-6 shrink-0 items-center px-1 text-ink-2/60"
          title={tx("Mail moved")}
        >
          <Icon name="mail" size={14} />
          <span className="sr-only">{tx("Mail moved")}</span>
        </span>
      ) : mail ? (
        <button
          type="button"
          className="btn-ghost h-6 shrink-0 px-1"
          aria-label={tx("Open the mail for {title}", { title: t.title })}
          title={tx("Open the mail")}
          onClick={mail.open}
        >
          <Icon name="mail" size={14} />
        </button>
      ) : source.startsWith("meeting:") ? (
        <span
          className="flex h-6 shrink-0 items-center px-1 text-ink-2"
          title={tx("From a meeting note")}
        >
          <Icon name="today" size={14} />
          <span className="sr-only">{tx("From a meeting note")}</span>
        </span>
      ) : source.startsWith("recording:") ? (
        <span
          className="flex h-6 shrink-0 items-center px-1 text-ink-2"
          title={tx("From a recording")}
        >
          <Icon name="mic" size={14} />
          <span className="sr-only">{tx("From a recording")}</span>
        </span>
      ) : null}
    </>
  );
}
