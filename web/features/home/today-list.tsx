import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import type { Meeting } from "../../../shared/meetings.ts";
import { GoalTitle, type Task } from "../../../shared/objectives.ts";
import { type ChipKind, parseTask } from "../../../shared/task-parse.ts";
import { useAccess } from "../../access.ts";
import { ApiError } from "../../api.ts";
import { clockTime } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { cn } from "../../lib/utils.ts";
import { LANGUAGE, LOCALE } from "../../locale.ts";
import { ErrorState, errorText, GroupHead, InlineError, SkeletonRows } from "../../ui.tsx";
import { useObjectiveActions, useTasks } from "../objectives/queries.ts";
import { Quiet } from "../today/parts.tsx";
import { grantCalendar, useAgenda, useMeetingSync, useOutlookAgenda } from "../today/queries.ts";
import { CarriedOver } from "./carried-over.tsx";
import { dayPlan, hmMinutes, type Span, wallMinutes } from "./day-plan.ts";
import { macTitle } from "./mail-column.tsx";
import { type Join, MeetingActions, SOURCE_NAME } from "./meeting-note.tsx";
import { type MailLink, type Run, TaskItem } from "./task-row.tsx";
import {
  calendarsOf,
  type Day,
  isDone,
  MAIL_DRAG,
  type MeetingRow,
  moved,
  placedBefore,
  syncBody,
  type TaskRow,
  type TimedRow,
  taskFromMail,
  timedRows,
  untimedRows,
} from "./today-model.ts";

// "Today", Home's main column: the day as a compact time line from its first thing (or now) to
// 20:00 (meetings as blocks, timed tasks at their time, long empty stretches folded to one row
// and labelled when free, a "now" line), then the tasks with no time, what earlier days left
// ("Carried over") and the done ones folded. Nothing leaves on its own: a task stays until it
// is ticked, a meeting until it is closed.

export type { MailLink };

export function TodayList({
  day,
  mailOf,
  onNote,
  agenda = true,
}: {
  day: Day;
  mailOf: (task: Task) => MailLink;
  // Opens a meeting's note in the column, made the first time with these attendees.
  onNote: (meeting: Meeting, attendees: string[], join?: Join | null) => void;
  // From 2400px the agenda has a column of its own: false leaves it out of "Today".
  agenda?: boolean;
}) {
  const tasks = useTasks(day);
  const act = useObjectiveActions();
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  // Ticked here since the page opened: kept in place, struck through, to be taken back.
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const tick = (id: number) => setTicked((s) => new Set([...s, id]));
  const run = (p: Promise<unknown>) => {
    setError(null);
    p.catch((err) => setError(errorText(err)));
  };

  const untimed = untimedRows(day, tasks.data?.tasks ?? []);
  const overdue = untimed.filter((r) => r.note === "overdue");
  const current = untimed.filter(
    (r) => r.note !== "overdue" && (!isDone(r.task, day) || ticked.has(r.task.id)),
  );
  const done = untimed.filter((r) => isDone(r.task, day) && !ticked.has(r.task.id));

  return (
    <section
      aria-label={tx("Today")}
      className={cn(
        "flex flex-col gap-1 rounded-lg px-4 pt-4 pb-6 outline-2 -outline-offset-4 outline-transparent",
        // With the agenda in it, "Today" takes the column's height for the day by the clock;
        // without it, only its tasks' height, so nothing gapes under them.
        agenda && "lg:flex-1",
        over && "outline-dashed outline-primary",
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(MAIL_DRAG)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData(MAIL_DRAG);
        if (!raw) return;
        e.preventDefault();
        run(act.create(taskFromMail(JSON.parse(raw))));
      }}
    >
      {error && <InlineError className="px-1 text-xs">{error}</InlineError>}

      {agenda && <Agenda day={day} mailOf={mailOf} onNote={onNote} />}

      <section aria-label={tx("Tasks")} className="flex flex-col gap-1">
        <GroupHead
          as="h2"
          title={tx("Tasks")}
          count={current.filter((r) => !isDone(r.task, day)).length}
        />
        {/* relative: what is drawn out of flow (sr-only) stays inside the list, not the page. */}
        <div className="relative flex flex-col">
          {tasks.isPending ? (
            <SkeletonRows count={2} />
          ) : tasks.isError ? (
            <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} />
          ) : current.length === 0 ? (
            <Quiet>{tx("Nothing for today.")}</Quiet>
          ) : (
            <TaskOrder rows={current} day={day} mailOf={mailOf} run={run} onTick={tick} />
          )}
          <CarriedOver
            day={day}
            overdue={overdue}
            mailOf={mailOf}
            run={run}
            onNote={(m) => onNote(m, [])}
          />
          {done.length > 0 && (
            <details className="group/done mt-2">
              <summary className="flex h-7 cursor-pointer list-none items-center gap-2 rounded-md text-xs font-semibold text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
                <Icon
                  name="chevron"
                  size={14}
                  className="transition-transform duration-150 ease-out group-open/done:rotate-90"
                />
                {tx("Done", { ctx: "tasks" })}
                <span className="font-normal text-2xs tabular-nums">{done.length}</span>
              </summary>
              <ol className="flex flex-col">
                {done.map((r) => (
                  <TaskItem key={r.key} r={r} day={day} mail={mailOf(r.task)} run={run} />
                ))}
              </ol>
            </details>
          )}
        </div>
      </section>
      {/* A child of "Today", which starts at the column's top, so from lg it sticks to the
          column's bottom whatever height the agenda takes, until "Today" is scrolled past. */}
      <AddTask onAdd={(p) => act.create(p)} />
    </section>
  );
}

// The agenda: what the calendars say about themselves, the all-day rows and the day by the
// clock. Inside "Today" below 2400px; from there, Home's middle column.
export function Agenda({
  day,
  mailOf,
  onNote,
  fill = false,
}: {
  day: Day;
  mailOf: (task: Task) => MailLink;
  onNote: (meeting: Meeting, attendees: string[], join?: Join | null) => void;
  // Alone in its column: the hours grow past `HOUR_PX.max` to fill its height.
  fill?: boolean;
}) {
  const google = useAgenda();
  const outlook = useOutlookAgenda();
  const calendars = calendarsOf(google, outlook);
  // One sync once every calendar answered or failed, not one per calendar as each arrives.
  const sync = useMeetingSync(syncBody(day, calendars), !google.isPending && !outlook.isPending);
  const tasks = useTasks(day);
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) => {
    setError(null);
    p.catch((err) => setError(errorText(err)));
  };

  const events = [...(calendars.google ?? []), ...(calendars.outlook ?? [])];
  const timed = timedRows(day, events, sync.data?.meetings ?? [], tasks.data?.tasks ?? []);
  // A timed meeting that began before today or ends after it sits with the all-day ones, as a
  // calendar puts it: on the line it would start the day at midnight and push the rest aside.
  const inBand = (r: TimedRow): r is MeetingRow =>
    r.kind === "meeting" &&
    (r.allDay ||
      Date.parse(r.start) < Date.parse(day.from) ||
      Date.parse(r.end) > Date.parse(day.to));
  const allDay = timed.filter(inBand);
  // The meetings are counted, and now is brought into view, once every calendar that is on
  // has answered.
  const known = !google.isPending && !outlook.isPending && !google.isError && !outlook.isError;

  // Takes the height its column has left; the line fits its hours into it.
  return (
    <section aria-label={tx("Agenda")} className="mb-3 flex flex-1 flex-col gap-1">
      {/* Counted once every calendar answered: a calendar reading or failing is not 0. */}
      <GroupHead
        as="h2"
        title={tx("Agenda")}
        count={known ? timed.filter((r) => r.kind === "meeting").length : undefined}
      />
      {error && <InlineError className="px-1 text-xs">{error}</InlineError>}
      <CalendarState name="Google" q={google} />
      <CalendarState name="Outlook" q={outlook} grantable />
      {sync.isError && (
        <InlineError className="px-1 text-xs">
          {tx("Could not save the meetings: {error}", { error: errorText(sync.error) })}
        </InlineError>
      )}
      {allDay.length > 0 && (
        <ol aria-label={tx("All day")} className="flex flex-col">
          {allDay.map((r) => (
            <MeetingItem
              key={r.key}
              r={r}
              day={day}
              run={run}
              onNote={(m) => onNote(m, r.event?.attendees ?? [])}
            />
          ))}
        </ol>
      )}
      <Timeline
        day={day}
        rows={timed.filter((r) => !inBand(r))}
        known={known}
        fill={fill}
        render={(r, style, px) =>
          r.kind === "meeting" ? (
            style && px !== undefined ? (
              <MeetingBlock
                key={r.key}
                r={r}
                day={day}
                style={style}
                px={px}
                onOpen={
                  r.meeting
                    ? () => r.meeting && onNote(r.meeting, r.event?.attendees ?? [], joinOf(r))
                    : null
                }
              />
            ) : (
              <MeetingItem
                key={r.key}
                r={r}
                day={day}
                run={run}
                onNote={(m) => onNote(m, r.event?.attendees ?? [])}
              />
            )
          ) : (
            <TaskItem
              key={r.key}
              r={r}
              day={day}
              mail={mailOf(r.task)}
              run={run}
              at={r.at}
              style={style}
            />
          )
        }
      />
    </section>
  );
}

// The size a time line has on screen, read before its first paint (so an overlap never shows
// under "At the same time" for a frame) and again as it changes.
function useSize(el: HTMLElement | null) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!el) return;
    setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(([entry]) =>
      setSize({ width: entry?.contentRect.width ?? 0, height: entry?.contentRect.height ?? 0 }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return size;
}

// The nearest ancestor that scrolls: the column from lg, the page below it.
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement)
    if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}

// The minute now, moved on once a minute while the page is open.
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// An hour's height, as in a calendar's day view: the whole range fits the height the agenda
// has, never shorter than `min` (the column scrolls then) nor taller than `max` (the blocks
// stay small on a tall screen).
const HOUR_PX = { min: 40, max: 64 };
// The shortest a block is drawn, one line of its title; a block that starts later is drawn
// over what it covers, as a calendar does.
const MIN_BLOCK_PX = 16;
// A timed task keeps its row's full height (a checkbox and its ghost buttons).
const MIN_TASK_PX = 28;
// A block this tall or taller puts its time under its title.
const STACKED_PX = 36;
// The narrowest a block side by side can be and still show some of its title.
const LANE_PX = 140;
// The hour gutter left of the blocks (`left-14`).
const GUTTER_PX = 56;
// An hour label this close to now (px), above or below, gives way to now's: both are centred on
// their lines, so they collide within about a label's height either way.
const NOW_LABEL_PX = { above: 16, below: 16 };
// The box's room above and below the line (`top-1.5` and the last rule's 2px).
const LINE_INSET_PX = 8;
// How much of the day under now stays in view when the column brings now in.
const BELOW_NOW_PX = 64;

// Every time on the line in the page's clock (`clockTime`, the user's locale), from a wall
// minute of the day: "09:30", or "09:30 AM" where the locale counts to 12. An hour in the gutter
// is "9 AM" there, which fits it.
const HOUR = new Intl.DateTimeFormat(LOCALE, { hour: "numeric" });
const TWELVE = HOUR.resolvedOptions().hour12 === true;
function dateAt(day: Day, minute: number) {
  const [y = 0, m = 1, d = 1] = day.day.split("-").map(Number);
  return new Date(y, m - 1, d, 0, minute);
}
const clockAt = (day: Day, minute: number) => clockTime(dateAt(day, minute).getTime());
// The gutter writes only the hour, as a calendar does: "9 AM", or "9" where the clock runs to 24.
const hourAt = (day: Day, minute: number) =>
  TWELVE ? HOUR.format(dateAt(day, minute)) : String(Math.floor(minute / 60));
// Now in the gutter: "1:46 PM" there, as narrow as the gutter's hours.
const NOW = new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit" });
const nowAt = (day: Day, minute: number) =>
  TWELVE ? NOW.format(dateAt(day, minute)) : clockAt(day, minute);
// The gutter's labels end 16px before the rules; "11:08 AM" now needs 8px of that.
const LABEL_W = TWELVE ? "w-14" : "w-12";

// The day by the clock, as a calendar's day view: 08:00 to 20:00 (wider when something falls
// outside), every hour the same height, a solid rule on the hour and a dashed one on the half.
// Rows sit at their real time, side by side only where their times overlap, as many as fit the
// width; the rest are listed under it as rows. The line fits the height its box has left
// (`HOUR_PX`); it never scrolls itself: the column does, showing now.
function Timeline({
  day,
  rows,
  known,
  fill,
  render,
}: {
  day: Day;
  rows: TimedRow[];
  // Every calendar answered: only then is now brought into view.
  known: boolean;
  fill: boolean;
  // Without a style, the row as a plain list row; with one, a block `px` tall.
  render: (r: TimedRow, style?: CSSProperties, px?: number) => ReactNode;
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const { width, height } = useSize(box);
  const fit = width ? Math.max(1, Math.floor((width - GUTTER_PX) / LANE_PX)) : 1;
  const now = useMinute();
  const today = now >= Date.parse(day.from) && now < Date.parse(day.to);
  const spans: Span[] = rows.map((r) =>
    r.kind === "meeting"
      ? { key: r.key, start: wallMinutes(r.start, day), end: wallMinutes(r.end, day) }
      : { key: r.key, start: hmMinutes(r.at), end: hmMinutes(r.at) },
  );
  const nowMinute = today ? wallMinutes(new Date(now).toISOString(), day) : null;
  const plan = dayPlan(spans, { now: nowMinute });
  const hourPx = Math.min(
    fill ? Number.POSITIVE_INFINITY : HOUR_PX.max,
    Math.max(HOUR_PX.min, (height - LINE_INSET_PX) / plan.hours || 0),
  );
  const total = Math.round(plan.hours * hourPx);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const nearNow = (top: number) => {
    if (plan.now === null) return false;
    const px = (plan.now - top) * total;
    return px > -NOW_LABEL_PX.above && px < NOW_LABEL_PX.below;
  };
  const placed = plan.items.filter((p) => p.lane < fit);
  const rest = plan.items.filter((p) => p.lane >= fit).sort((a, b) => a.start - b.start);

  return (
    <>
      {/* The box takes the height the column leaves (never less than the range at HOUR_PX.min);
          the line inside is drawn out of flow, so its height never feeds back into the box. */}
      <div
        ref={setBox}
        className="relative flex-1"
        style={{
          minHeight: plan.hours * HOUR_PX.min + LINE_INSET_PX,
          // Past the tallest hour the box stops growing, so no empty band hangs under the day.
          maxHeight: fill ? undefined : plan.hours * HOUR_PX.max + LINE_INSET_PX,
        }}
      >
        <div
          className="absolute inset-x-0 top-1.5"
          style={{ height: total }}
          // The column brings now into view once every calendar answered and from lg, where
          // the column scrolls on its own; a day that fits stays put, and the user's scroll too.
          ref={(el) => {
            if (!el || el.dataset.placed || plan.now === null || !known || !height) return;
            el.dataset.placed = "1";
            const line = el.querySelector("[data-now]");
            const scroller = scrollerOf(el);
            if (!line || !scroller || !matchMedia("(min-width: 1024px)").matches) return;
            const below =
              line.getBoundingClientRect().bottom +
              BELOW_NOW_PX -
              scroller.getBoundingClientRect().bottom;
            if (below > 0) scroller.scrollTop += below;
          }}
        >
          {plan.rules.map((h) => (
            <div
              key={h.minute}
              aria-hidden
              // Zero high, its label level with the rule as a calendar writes it; the last hour has
              // none, and neither has one now's label would cover.
              className="pointer-events-none absolute right-0 left-0 h-0"
              style={{ top: h.top * total }}
            >
              {h.minute < plan.to && !nearNow(h.top) && (
                <span
                  className={cn(
                    "absolute top-0 left-0 -translate-y-1/2 pr-2 text-right text-2xs whitespace-nowrap text-ink-2 tabular-nums",
                    LABEL_W,
                  )}
                >
                  {hourAt(day, h.minute)}
                </span>
              )}
              <span className="absolute right-0 left-14 h-px bg-line" />
            </div>
          ))}
          {plan.halves.map((h) => (
            <span
              key={h.minute}
              aria-hidden
              className="pointer-events-none absolute right-0 left-14 h-0 border-t border-dashed border-line/50"
              style={{ top: h.top * total }}
            />
          ))}
          {/* In time order, each later block drawn over an earlier one it reaches. */}
          <ol aria-label={tx("The day by the clock")} className="absolute inset-0 left-14">
            {placed.map((p) => {
              const r = byKey.get(p.key);
              if (!r) return null;
              const lanes = Math.min(p.lanes, fit);
              const px = Math.round(
                Math.max(r.kind === "task" ? MIN_TASK_PX : MIN_BLOCK_PX, p.size * total),
              );
              return render(
                r,
                {
                  position: "absolute",
                  top: Math.round(p.top * total),
                  height: px,
                  // A block that grows past its time never gets shorter.
                  minHeight: px,
                  // 2px of air on each side and 1px under, as a calendar leaves between blocks.
                  left: `calc(${(p.lane / lanes) * 100}% + 2px)`,
                  width: `calc(${100 / lanes}% - 4px)`,
                  paddingBottom: 1,
                },
                px,
              );
            })}
          </ol>
          {plan.now !== null && nowMinute !== null && (
            <div
              aria-hidden
              data-now
              className="pointer-events-none absolute right-0 left-0 z-[1] h-0"
              style={{ top: plan.now * total }}
            >
              {/* The time now in the gutter, in place of an hour it would cover, as a calendar
                  marks it. The line keeps an edge of the background, so it still shows where it
                  crosses a block filled with the same accent. */}
              <span
                className={cn(
                  "absolute left-0 -translate-y-1/2 rounded-sm bg-[var(--glass-sticky)] px-1 pr-2 text-right text-2xs font-medium whitespace-nowrap text-primary tabular-nums",
                  LABEL_W,
                )}
              >
                {nowAt(day, nowMinute)}
              </span>
              <span className="absolute right-0 left-14 h-px bg-primary shadow-[0_0_0_1px_var(--bg)]">
                <span className="absolute -top-[3px] -left-[3px] size-[7px] rounded-full bg-primary shadow-[0_0_0_1px_var(--bg)]" />
              </span>
            </div>
          )}
        </div>
      </div>
      {rest.length > 0 && (
        <section aria-label={tx("At the same time")} className="flex shrink-0 flex-col">
          <GroupHead title={tx("At the same time")} count={rest.length} />
          <ol className="flex flex-col">
            {rest.map((p) => {
              const r = byKey.get(p.key);
              return r ? render(r) : null;
            })}
          </ol>
        </section>
      )}
    </>
  );
}

type Read = {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: object;
  refetch: () => unknown;
};

// A calendar that is not answering says so above the line, so a quiet day is never a failed
// read. One that is off says nothing: it was never part of the day. `grantable`: a missing
// Calendars grant (Outlook through the Mac) offers "Give permission".
function CalendarState({
  name,
  q,
  grantable = false,
}: {
  name: string;
  q: Read;
  grantable?: boolean;
}) {
  const code = q.error instanceof ApiError ? q.error.code : null;
  // A calendar that asked for permission keeps asking until it is read: a read again (another
  // tab, the event stream) passes through "reading…" and must not drop what "Give permission"
  // said, so it stays mounted in the same place until then.
  const [needsGrant, setNeedsGrant] = useState(false);
  if (grantable && (code === "not_granted" || code === "denied") && !needsGrant)
    setNeedsGrant(true);
  if (!q.isError && q.data !== undefined && needsGrant) setNeedsGrant(false);
  if (!q.isPending && !q.isError && !needsGrant) return null;
  return (
    <div className="flex flex-col gap-1 px-1 text-xs">
      {q.isError ? (
        <InlineError as="div" className="flex items-center gap-2">
          <span className="min-w-0 flex-1">
            {tx("{name}: {problem}", {
              name,
              problem:
                code === "reconnect_required"
                  ? tx("not connected")
                  : (macTitle(q.error) ?? errorText(q.error)),
            })}
          </span>
          <button
            type="button"
            className="btn-ghost shrink-0 text-xs text-ink"
            onClick={() => q.refetch()}
          >
            {tx("Retry")}
          </button>
        </InlineError>
      ) : (
        // As tall as the error line with its Retry, so what sits under it does not move.
        <p className="flex h-6 items-center text-ink-2">{tx("{name}: reading…", { name })}</p>
      )}
      {needsGrant && <GrantCalendar onGranted={() => q.refetch()} />}
    </div>
  );
}

// macOS asks on the Mac's screen; when it does not, the Calendars list opens there and the
// agenda is read again when the user comes back to this tab.
function GrantCalendar({ onGranted }: { onGranted: () => void }) {
  const access = useAccess();
  const [state, setState] = useState<"asking" | "settings" | "refused" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const remote = access.data?.desktop === false;
  const ask = () => {
    setState("asking");
    setError(null);
    grantCalendar()
      .then(({ calendar, settings }) => {
        if (calendar === "granted") return onGranted();
        setState(settings ? "settings" : "refused");
      })
      .catch((err) => {
        setState(null);
        setError(err);
      });
  };
  return (
    <p className="flex flex-wrap items-center gap-2 text-ink-2">
      <button
        type="button"
        className="btn shrink-0 text-xs"
        disabled={remote || state === "asking"}
        onClick={ask}
      >
        {state === "asking" ? tx("Waiting for macOS…") : tx("Give permission")}
      </button>
      <span className="min-w-0 flex-1">
        {remote
          ? tx("Given from the Mac: the macOS prompt appears on its screen.")
          : error !== null
            ? tx("Could not ask for permission: {error}", { error: errorText(error) })
            : state === "settings"
              ? tx("Settings opened: tick AgenticMac in Calendars and come back here.")
              : state === "refused"
                ? tx("macOS did not give permission.")
                : tx("macOS will ask on the Mac whether AgenticMac may read your calendars.")}
      </span>
    </p>
  );
}

// The typed line and what the rules read in it, as chips the user can take back. From lg it sticks
// to the bottom of the scrolling column, so a long day never takes the input out of view; its
// error stays under it, in view with it.
function AddTask({
  onAdd,
}: {
  onAdd: (
    goal: Parameters<ReturnType<typeof useObjectiveActions>["create"]>[0],
  ) => Promise<unknown>;
}) {
  const [text, setText] = useState("");
  const [drop, setDrop] = useState<ReadonlySet<ChipKind>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const parsed = text.trim() ? parseTask(text, new Date(), drop, LANGUAGE) : null;
  return (
    <form
      className="flex shrink-0 flex-col gap-1 border-t border-glass-line bg-[var(--glass-sticky)] pt-1.5 lg:sticky lg:bottom-0 lg:z-[var(--z-sticky)] lg:py-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed) return;
        const title = GoalTitle.safeParse(parsed.title);
        if (!title.success) return setError(tx("Write the task: up to 200 characters."));
        setError(null);
        onAdd({
          title: title.data,
          dueOn: parsed.dueOn,
          dueHm: parsed.dueHm,
          priority: parsed.priority,
          about: parsed.about,
        })
          .then(() => {
            setText("");
            setDrop(new Set());
          })
          .catch((err) => setError(errorText(err)));
      }}
    >
      <input
        aria-label={tx("New task")}
        placeholder={tx("Add… (tomorrow 4pm, friday, urgent, ABC-12)")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="glass-input h-8 w-full px-2.5 text-ui placeholder:text-ink-2"
      />
      {parsed && parsed.chips.length > 0 && (
        <ul aria-label={tx("Read from the task")} className="flex flex-wrap gap-1 px-1">
          {parsed.chips.map((c) => (
            <li key={c.kind}>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-full border border-glass-line px-2 py-0.5 text-2xs text-ink-2 hover:text-ink"
                aria-label={tx("Remove {chip}", { chip: c.label })}
                onClick={() => setDrop((d) => new Set([...d, c.kind]))}
              >
                {c.label} <span aria-hidden>×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <InlineError className="px-1 text-xs">{error}</InlineError>}
    </form>
  );
}

// A meeting's time in the line's own clock, the one its hours are written in. A meeting that
// runs past either end of the day (in the all-day rows) says which end is today's.
function timeOf(r: MeetingRow, day: Day) {
  const from =
    Date.parse(r.start) >= Date.parse(day.from) && clockAt(day, wallMinutes(r.start, day));
  const to = Date.parse(r.end) <= Date.parse(day.to) && clockAt(day, wallMinutes(r.end, day));
  return r.allDay || (!from && !to)
    ? tx("All day")
    : !from
      ? tx("Until {time}", { time: String(to) })
      : !to
        ? tx("From {time}", { time: from })
        : `${from}–${to}`;
}

// Where a meeting is joined, if its event says.
function joinOf(r: MeetingRow): Join | null {
  if (r.event?.meet) return { href: r.event.meet, meet: true };
  return r.event?.link ? { href: r.event.link, meet: false } : null;
}

// A meeting on the line, as a calendar draws it: a faint ink tint with a line around it, in
// ink, the title first and its time after it (under it when the block is tall); live, it is
// ringed; closed, it keeps only the line on the panel, struck through, in the second ink (4.5:1). No actions on it: a click or Enter opens its note, which holds Join,
// Close and Reopen. Not saved yet (the sync has not answered), it opens nothing and says so.
function MeetingBlock({
  r,
  day,
  style,
  px,
  onOpen,
}: {
  r: MeetingRow;
  day: Day;
  style: CSSProperties;
  // Its drawn height.
  px: number;
  onOpen: (() => void) | null;
}) {
  const now = Date.now();
  const live = Date.parse(r.start) <= now && now < Date.parse(r.end);
  const closed = r.meeting?.closedAt != null;
  const title = r.title ?? tx("(untitled)");
  const time = timeOf(r, day);
  const name = [
    title,
    time,
    SOURCE_NAME[r.source],
    live && tx("now"),
    closed && tx("closed", { ctx: "meeting" }),
  ]
    .filter(Boolean)
    .join(", ");
  const look = cn(
    "flex size-full min-w-0 overflow-hidden rounded-md px-2 text-left text-xs leading-4",
    px >= STACKED_PX ? "flex-col py-1" : "items-start gap-1.5 py-px",
    "border border-[var(--border-hairline)]",
    closed ? "bg-white/[0.03] text-ink-2" : "bg-[var(--glass-selected)] text-ink",
    live && "ring-2 ring-ink/70",
  );
  const body = (
    <>
      <span
        data-i18n={r.title ? "server" : undefined}
        className={cn("truncate font-semibold", closed && "line-through")}
      >
        {title}
      </span>
      <span className={cn("shrink-0 whitespace-nowrap tabular-nums", !closed && "opacity-80")}>
        {time}
      </span>
    </>
  );
  return (
    <li style={style}>
      {onOpen ? (
        // Its name is the event's own title, read as the calendar gives it.
        <button
          type="button"
          data-i18n={r.title ? "server" : undefined}
          aria-label={name}
          title={name}
          onClick={onOpen}
          className={cn(
            look,
            closed
              ? "hover:bg-[var(--hover)]"
              : "hover:bg-[color-mix(in_oklab,var(--ink)_18%,var(--panel))]",
          )}
        >
          {body}
        </button>
      ) : (
        <div
          title={tx("{name}. Its note opens once the meeting is saved.", { name })}
          className={look}
        >
          {body}
        </div>
      )}
    </li>
  );
}

// A meeting as a row: the all-day ones, and those the line has no lane for. The time first,
// then the title and its actions.
function MeetingItem({
  r,
  day,
  run,
  onNote,
}: {
  r: MeetingRow;
  day: Day;
  run: Run;
  onNote: (m: Meeting) => void;
}) {
  const now = Date.now();
  const live = !r.allDay && Date.parse(r.start) <= now && now < Date.parse(r.end);
  const closed = r.meeting?.closedAt != null;
  const join = r.event?.meet ?? r.event?.link ?? null;
  const title = r.title ?? tx("(untitled)");
  return (
    <li
      className={cn(
        "flex items-center gap-2 rounded-md px-2 py-1 hover:bg-[var(--selected)] has-[[role=status]]:flex-wrap",
        closed && "opacity-55",
      )}
    >
      <span className="flex h-6 shrink-0 items-center text-xs whitespace-nowrap text-ink-2 tabular-nums">
        {timeOf(r, day)}
      </span>
      <span
        data-i18n={r.title ? "server" : undefined}
        className="flex h-6 min-w-0 flex-1 items-center"
        title={title}
      >
        <span className={cn("truncate text-sm", closed && "line-through")}>{title}</span>
      </span>
      {live && (
        <span className="flex h-6 items-center text-2xs font-medium text-primary">{tx("now")}</span>
      )}
      <span className="flex h-6 shrink-0 items-center text-2xs text-ink-2">
        {SOURCE_NAME[r.source]}
      </span>
      {join && (
        <a
          href={join}
          target="_blank"
          rel="noreferrer"
          className="btn-ghost shrink-0 text-xs"
          aria-label={tx("Open {title}", { title })}
        >
          {r.event?.meet ? tx("Join") : tx("Open")}
        </a>
      )}
      {r.meeting && (
        <MeetingActions
          meeting={r.meeting}
          title={title}
          onNote={() => r.meeting && onNote(r.meeting)}
          run={run}
        />
      )}
    </li>
  );
}

// The tasks with no time, in the user's order: drag a row onto another, or Alt+↑/↓ on it.
function TaskOrder({
  rows,
  day,
  mailOf,
  run,
  onTick,
}: {
  rows: TaskRow[];
  day: Day;
  mailOf: (task: Task) => MailLink;
  run: Run;
  onTick: (id: number) => void;
}) {
  const act = useObjectiveActions();
  const tasks = rows.map((r) => r.task);
  const move = (index: number, step: -1 | 1) => {
    const t = tasks[index];
    const position = moved(tasks, index, step);
    if (!t || position === null) return;
    run(act.patch(t.id, { position }));
  };
  return (
    <ol className="flex flex-col">
      {rows.map((r, i) => (
        <TaskItem
          key={r.key}
          r={r}
          day={day}
          mail={mailOf(r.task)}
          run={run}
          onTick={onTick}
          onKeyDown={(e) => {
            if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            move(i, e.key === "ArrowUp" ? -1 : 1);
          }}
          onDropTask={(id) => {
            const dragged = tasks.find((t) => t.id === id);
            if (!dragged || id === r.task.id || dragged.priority !== r.task.priority) return;
            const others = tasks.filter((t) => t.id !== id);
            run(act.patch(id, { position: placedBefore(others, r.task.id) }));
          }}
        />
      ))}
    </ol>
  );
}
