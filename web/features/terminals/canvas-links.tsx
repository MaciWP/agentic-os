import { useEffect, useMemo, useRef, useState } from "react";
import { AGENT_HARNESSES } from "../../../shared/harness-capabilities.ts";
import { t as tr } from "../../i18n.ts";
import { hidden, reduced } from "../../motion.ts";
import { useCoordination } from "../coordination/queries.ts";
import type { CanvasLayout } from "./canvas-layout.ts";
import type { TerminalInfo } from "./queries.ts";
import { arrivals, type Edge, relations, type Seen } from "./relations.ts";

type Rect = CanvasLayout["cards"][number];
export type Trip = { key: string; from: string; to: string; delay: number };

// Moving across the canvas: a strong ease-in-out (improve-animations, "on-screen movement").
// SVG's own timing, since keySplines cannot read a CSS variable.
const EASE = "0.77 0 0.175 1";
// Over the 300ms UI budget on purpose: it explains where a message went across the canvas,
// it answers no click, and it plays once per message.
export const TRIP_MS = 800;
// Closer than this, side to side, two cards are neighbours; their arch rises this high.
const NEAR = 48;
// Peak of a cubic is 3/4 of ARCH: 10.5px, inside the 12px between rows (canvas-layout.ts).
const ARCH = 14;

// A curve between two cards, leaving each by the side that faces the other: cards in one Deck
// sit 12px apart (canvas-layout.ts), so a line from their centres would hide under them.
export function route(a: Rect, b: Rect): string {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const gap = Math.abs(dx) - (a.w + b.w) / 2;
  if (Math.abs(dy) < Math.min(a.h, b.h) / 2 && gap < NEAR) {
    // Neighbours in a row: an arch over both, from top centre to top centre, reads as a link
    // where a 12px stub would not.
    const top = Math.min(a.y, b.y);
    return `M${ax} ${a.y} C${ax} ${top - ARCH} ${bx} ${top - ARCH} ${bx} ${b.y}`;
  }
  const gapY = Math.abs(dy) - (a.h + b.h) / 2;
  if (Math.abs(dx) < Math.min(a.w, b.w) / 2 && gapY < NEAR) {
    // Neighbours in a column: the same arch, out to the right of both.
    const right = Math.max(a.x + a.w, b.x + b.w);
    return `M${a.x + a.w} ${ay} C${right + ARCH} ${ay} ${right + ARCH} ${by} ${b.x + b.w} ${by}`;
  }
  if (Math.abs(dx) * a.h >= Math.abs(dy) * a.w) {
    const s = Math.sign(dx) || 1;
    const px = ax + (s * a.w) / 2;
    const qx = bx - (s * b.w) / 2;
    const k = s * Math.max(24, Math.abs(qx - px) / 2);
    return `M${px} ${ay} C${px + k} ${ay} ${qx - k} ${by} ${qx} ${by}`;
  }
  const s = Math.sign(dy) || 1;
  const py = ay + (s * a.h) / 2;
  const qy = by - (s * b.h) / 2;
  const k = s * Math.max(24, Math.abs(qy - py) / 2);
  return `M${ax} ${py} C${ax} ${py + k} ${bx} ${qy - k} ${bx} ${qy}`;
}

const HARNESSES = [...AGENT_HARNESSES, "shell"] as const;

// The lines between cards, over them so a short one between neighbours still shows, never in
// the way of a click. Spawn: solid, in the launcher's harness colour, an arrow on the worker.
// Talk: dashed and quiet, a grey arrow on whoever was written to (both ends when both
// wrote). Hovering or focusing a card lights its lines and dims the rest.
// Decoration only: each card says the same in words (canvas.tsx, Kin).
export function CanvasLinks({
  edges,
  rects,
  harnessOf,
  zoom,
  hot,
  flash,
  trips,
  onTripEnd,
  size,
}: {
  edges: Edge[];
  rects: Map<string, Rect>;
  harnessOf: (id: string) => string;
  zoom: number;
  hot: string | null;
  flash: ReadonlySet<string>;
  trips: Trip[];
  onTripEnd: (key: string) => void;
  size: { w: number; h: number };
}) {
  const drawn = edges.flatMap((e) => {
    const a = rects.get(e.from);
    const b = rects.get(e.to);
    return a && b ? [{ ...e, d: route(a, b), key: `${e.from} ${e.to}` }] : [];
  });
  if (!drawn.length) return null;
  const pathOf = new Map(drawn.map((e) => [e.key, e]));
  // Arrows and dots keep their size on screen at any zoom, like the lines.
  const unit = 1 / zoom;
  return (
    <svg
      aria-hidden
      data-links
      width={size.w}
      height={size.h}
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
    >
      <defs>
        {HARNESSES.map((h) => (
          <marker
            key={h}
            id={`aos-arrow-${h}`}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth={8 * unit}
            markerHeight={8 * unit}
            orient="auto"
          >
            <path d="M0 1 L9 5 L0 9 z" fill={`var(--h-${h})`} />
          </marker>
        ))}
        <marker
          id="aos-talk"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerUnits="userSpaceOnUse"
          markerWidth={7 * unit}
          markerHeight={7 * unit}
          orient="auto-start-reverse"
        >
          <path d="M1 1 L9 5 L1 9" fill="none" stroke="var(--ink-2)" strokeWidth="1.5" />
        </marker>
      </defs>
      {drawn.map((e) => {
        const near = hot === e.from || hot === e.to;
        const lit = near || flash.has(e.key);
        const opacity = lit ? 1 : hot ? 0.12 : e.kind === "spawn" ? 0.7 : 0.5;
        const h = harnessOf(e.from);
        return (
          <path
            key={e.key}
            data-edge={e.kind}
            data-from={e.from}
            data-to={e.to}
            d={e.d}
            fill="none"
            vectorEffect="non-scaling-stroke"
            stroke={e.kind === "spawn" ? `var(--h-${h})` : "var(--ink-2)"}
            strokeWidth={e.kind === "spawn" ? 1.5 : 1}
            strokeDasharray={e.kind === "talk" ? "4 4" : undefined}
            markerEnd={e.kind === "spawn" ? `url(#aos-arrow-${h})` : "url(#aos-talk)"}
            markerStart={e.both ? "url(#aos-talk)" : undefined}
            opacity={opacity}
            className="transition-opacity duration-150 ease-out"
          />
        );
      })}
      {trips.map((t) => {
        const e = pathOf.get(`${t.from} ${t.to}`) ?? pathOf.get(`${t.to} ${t.from}`);
        return e ? (
          <TripDot
            key={t.key}
            d={e.d}
            back={e.from !== t.from}
            r={3.5 * unit}
            delay={t.delay}
            onEnd={() => onTripEnd(t.key)}
          />
        ) : null;
      })}
    </svg>
  );
}

// One message on its way: a dot along the line from sender to recipient, once.
function TripDot({
  d,
  back,
  r,
  delay,
  onEnd,
}: {
  d: string;
  back: boolean;
  r: number;
  delay: number;
  onEnd: () => void;
}) {
  const motion = useRef<SVGAnimateMotionElement>(null);
  const show = useRef<SVGSetElement>(null);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    // Hidden until it starts, so a delayed dot never waits at the canvas origin.
    const start = setTimeout(() => {
      show.current?.beginElement();
      motion.current?.beginElement();
    }, delay);
    const done = setTimeout(() => end.current(), delay + TRIP_MS);
    return () => {
      clearTimeout(start);
      clearTimeout(done);
    };
  }, [delay]);
  return (
    <circle data-trip r={r} fill="var(--accent)" opacity="0">
      <animateMotion
        ref={motion}
        begin="indefinite"
        dur={`${TRIP_MS}ms`}
        path={d}
        keyPoints={back ? "1;0" : "0;1"}
        keyTimes="0;1"
        calcMode="spline"
        keySplines={EASE}
        fill="remove"
      />
      <set ref={show} attributeName="opacity" to="1" begin="indefinite" dur={`${TRIP_MS}ms`} />
    </circle>
  );
}

const MAX_TRIPS = 6;
const STAGGER_MS = 80;

// The Canvas's lines and what moves on them: edges from launches and messages, the card the
// pointer or focus is on, and the messages travelling now (relations.ts, arrivals). Nothing
// travels while the page is hidden; with reduced motion a message lights its line instead.
export function useLinks(terminals: TerminalInfo[], shown: ReadonlySet<string>) {
  const messages = useCoordination().data?.messages;
  const edges: Edge[] = useMemo(() => relations(terminals, messages ?? []), [terminals, messages]);
  const [hot, setHot] = useState<string | null>(null);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef<Seen | null>(null);
  // The cards on the canvas now, read when a message arrives, not a reason to re-read them.
  const onCanvas = useRef(shown);
  onCanvas.current = shown;
  useEffect(() => {
    if (!messages) return;
    const next = arrivals(seen.current, messages);
    seen.current = next.seen;
    if (!next.travel.length || hidden()) return;
    // Oldest first, so a burst plays in the order it was sent.
    // Only between two cards on the canvas: a dot with no line would hold a place forever.
    const go = next.travel
      .toReversed()
      .filter((m) => onCanvas.current.has(m.from) && onCanvas.current.has(m.to))
      .slice(-MAX_TRIPS);
    if (reduced()) {
      const keys = go.flatMap((m) => [`${m.from} ${m.to}`, `${m.to} ${m.from}`]);
      setFlash(new Set(keys));
      return;
    }
    setTrips((now) =>
      [
        ...now,
        ...go.map((m, i) => ({ key: m.id, from: m.from, to: m.to, delay: i * STAGGER_MS })),
      ].slice(-MAX_TRIPS),
    );
  }, [messages]);
  // Its own effect: a status change re-reads the messages within TRIP_MS and must not keep it lit.
  useEffect(() => {
    if (!flash.size) return;
    const off = setTimeout(() => setFlash(new Set()), TRIP_MS);
    return () => clearTimeout(off);
  }, [flash]);
  const tripEnd = (key: string) => setTrips((now) => now.filter((t) => t.key !== key));
  return { edges, hot, setHot, trips, tripEnd, flash };
}

// What the two lines mean, beside the zoom; only when a line shows.
export function Legend() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-lg border border-line bg-[var(--panel)] px-2.5 py-1.5 text-[11px] text-ink-2 shadow-sm"
    >
      <span className="flex items-center gap-1.5">
        <svg width="18" height="6" aria-hidden>
          <path d="M0 3 H18" stroke="var(--ink-2)" strokeWidth="1.5" />
        </svg>
        {tr("launched")}
      </span>
      <span className="flex items-center gap-1.5">
        <svg width="18" height="6" aria-hidden>
          <path d="M0 3 H17" stroke="var(--ink-2)" strokeWidth="1" strokeDasharray="4 4" />
          <path d="M14 0.5 L17.5 3 L14 5.5" fill="none" stroke="var(--ink-2)" strokeWidth="1.2" />
        </svg>
        {tr("messages")}
      </span>
    </div>
  );
}
