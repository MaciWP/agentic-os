import { type PointerEvent, useRef } from "react";
import type { SourceInfo } from "../../../server/features/memory/store.ts";
import { plural, t } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { GroupHead, InfoTip } from "../../ui.tsx";
import { dayKey, dayLabel, shortDate } from "./journal.ts";
import type { DocSummary, SourceId } from "./queries.ts";
import {
  dayAt,
  inRange,
  type Range,
  RIVER_ROWS,
  rangeOf,
  riverBuckets,
  WEEKS,
  windowDays,
} from "./river.ts";

// The river: each source a row, each note a mark on the day it last changed, over the activity
// map's thirteen weeks. Dragging across it, or the two range sliders, picks the days the list
// shows. Marks of notes outside what the page narrows to (a search, a filter) stay dim.

const LABEL: Record<SourceId, string> = {
  notes: t("Notes"),
  memory: t("App memory"),
  prompts: t("Prompts"),
  "claude-memory": t("Claude memory"),
  "claude-md": t("CLAUDE.md"),
  codex: "Codex",
  grok: "Grok",
};

// The user's own sources in the accent, each harness in its own colour.
const COLOUR: Record<SourceId, string> = {
  notes: "var(--accent)",
  memory: "var(--accent)",
  prompts: "var(--accent)",
  "claude-memory": "var(--h-claude)",
  "claude-md": "var(--h-claude)",
  codex: "var(--h-codex)",
  grok: "var(--h-grok)",
};

const ROW = 14;
const HEIGHT = ROW * RIVER_ROWS.length;
// A mark grows with the notes of its day, a step per doubling, up to the row.
const tall = (n: number) => (n === 0 ? 0 : Math.min(ROW - 2, 3 + 3 * Math.log2(n)));

export function River({
  docs,
  now,
  sources,
  lit,
  hits,
  range,
  setRange,
}: {
  docs: DocSummary[];
  now: number;
  sources: SourceInfo[];
  lit: ((d: DocSummary) => boolean) | null;
  hits: number | null;
  range: Range | null;
  setRange: (r: Range | null) => void;
}) {
  const days = windowDays(now);
  const today = dayKey(now);
  const last = days.indexOf(today);
  const rows = riverBuckets(docs, days, lit ?? undefined);
  const drag = useRef<number | null>(null);
  const from = range ? days.indexOf(range.from) : 0;
  const to = range ? days.indexOf(range.to) : last;
  const inWindow = docs.filter((d) => inRange(d, { from: days[0] ?? today, to: today }));
  const count = range ? docs.filter((d) => inRange(d, range)).length : inWindow.length;

  // The whole window picked is no range at all.
  const pick = (a: number, b: number) => {
    const r = rangeOf(days, a, b, today);
    setRange(r && (r.from !== days[0] || r.to !== today) ? r : null);
  };
  const dayOf = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return dayAt((e.clientX - box.left) / box.width, days.length);
  };
  const dayText = (day: string) => `${dayLabel(day, now)}, ${shortDate(day)}`;
  // Each month named where it starts, when its name fits before the end; the first day only when
  // a month starts well after it.
  const firstStart = days.findIndex((day) => day.endsWith("-01"));
  const monthStarts = days.flatMap((day, i) =>
    (day.endsWith("-01") && i < days.length - 6) || (i === 0 && (firstStart < 0 || firstStart > 7))
      ? [{ i, text: new Date(`${day}T12:00:00`).toLocaleDateString(LOCALE, { month: "short" }) }]
      : [],
  );
  const summary = RIVER_ROWS.map(
    (s) => `${LABEL[s]} ${(rows.get(s) ?? []).reduce((n, b) => n + b.n, 0)}`,
  ).join(", ");
  const head = range
    ? t("Last change · {days}", {
        days:
          range.from === range.to
            ? dayText(range.from)
            : `${shortDate(range.from)} – ${shortDate(range.to)}`,
      })
    : t("Last change · {n} weeks", { n: WEEKS });

  return (
    <section aria-label={t("River")} className="hidden flex-col md:flex">
      <div title={head} className="px-1">
        <GroupHead
          as="h2"
          title={head}
          count={count}
          action={
            <span className="flex items-center gap-1">
              {/* The server returns at most 50 hits. */}
              {hits !== null && (
                <span className="text-2xs text-ink-2">
                  {hits >= 50
                    ? t("First 50 hits")
                    : plural(
                        hits,
                        { one: "{n} hit", other: "{n} hits" },
                        { n: hits.toLocaleString(LOCALE) },
                      )}
                </span>
              )}
              <InfoTip>{t("Last change, not creation date. Drag across to pick days.")}</InfoTip>
              {range && (
                <button type="button" className="btn-ghost text-xs" onClick={() => setRange(null)}>
                  {t("Clear")}
                </button>
              )}
            </span>
          }
        />
      </div>
      <div className="flex gap-2 px-1 pt-1">
        <ul className="w-[96px] shrink-0">
          {RIVER_ROWS.map((s) => {
            const info = sources.find((x) => x.id === s);
            const n = (rows.get(s) ?? []).reduce((sum, b) => sum + b.n, 0);
            const text = info?.missing
              ? t("{source} · not found", { source: LABEL[s] })
              : t("{source}: {notes} in {weeks} weeks", {
                  source: LABEL[s],
                  notes: plural(
                    n,
                    { one: "{n} note", other: "{n} notes" },
                    { n: n.toLocaleString(LOCALE) },
                  ),
                  weeks: WEEKS,
                });
            return (
              <li
                key={s}
                title={text}
                className="flex items-center gap-1.5 text-2xs leading-[14px] text-ink-2"
              >
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ background: COLOUR[s] }}
                />
                <span className="truncate">
                  {info?.missing ? t("{source} · not found", { source: LABEL[s] }) : LABEL[s]}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="relative min-w-0 flex-1 rounded-sm outline-offset-2 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-[var(--accent)]">
          <svg
            role="img"
            aria-label={t("Notes by last change over {weeks} weeks: {summary}", {
              weeks: WEEKS,
              summary,
            })}
            viewBox={`0 0 ${days.length} ${HEIGHT}`}
            preserveAspectRatio="none"
            className="block w-full cursor-crosshair touch-none select-none"
            style={{ height: HEIGHT }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = dayOf(e);
              pick(drag.current, drag.current);
            }}
            onPointerMove={(e) => {
              if (drag.current !== null) pick(drag.current, dayOf(e));
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
          >
            {Array.from({ length: WEEKS + 1 }, (_, w) => (
              <line
                // biome-ignore lint/suspicious/noArrayIndexKey: one line per week of a fixed grid
                key={w}
                x1={w * 7}
                x2={w * 7}
                y1={0}
                y2={HEIGHT}
                stroke="var(--line)"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {range && (
              <rect
                x={from}
                width={to - from + 1}
                y={0}
                height={HEIGHT}
                fill="var(--accent)"
                fillOpacity={0.16}
              />
            )}
            <rect
              x={last + 1}
              width={days.length - last - 1}
              y={0}
              height={HEIGHT}
              fill="var(--hover)"
            />
            {RIVER_ROWS.map((s, r) => {
              const base = (r + 1) * ROW - 1;
              return (rows.get(s) ?? []).map((b) => (
                <g key={`${s}:${b.i}`} fill={COLOUR[s]}>
                  {b.lit < b.n && (
                    <rect
                      x={b.i + 0.15}
                      width={0.7}
                      y={base - tall(b.n)}
                      height={tall(b.n)}
                      fillOpacity={0.3}
                    />
                  )}
                  {b.lit > 0 && (
                    <rect x={b.i + 0.15} width={0.7} y={base - tall(b.lit)} height={tall(b.lit)} />
                  )}
                </g>
              ));
            })}
          </svg>
          <div aria-hidden className="relative h-4 overflow-hidden text-2xs leading-4 text-ink-2">
            {monthStarts.map((m) => (
              <span
                key={m.i}
                className="absolute"
                style={{ left: `${(m.i / days.length) * 100}%` }}
              >
                {m.text}
              </span>
            ))}
          </div>
          <input
            type="range"
            aria-label={t("Range start")}
            className="sr-only"
            min={0}
            max={last}
            value={from}
            aria-valuetext={dayText(days[from] ?? today)}
            onChange={(e) => pick(Number(e.target.value), Math.max(Number(e.target.value), to))}
          />
          <input
            type="range"
            aria-label={t("Range end")}
            className="sr-only"
            min={0}
            max={last}
            value={to}
            aria-valuetext={dayText(days[to] ?? today)}
            onChange={(e) => pick(Math.min(Number(e.target.value), from), Number(e.target.value))}
          />
        </div>
      </div>
    </section>
  );
}
