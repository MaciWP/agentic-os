import { useEffect, useRef } from "react";
import type { CanvasLayout } from "./canvas-layout.ts";
import type { Edge } from "./relations.ts";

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

const HARNESSES = ["claude", "codex", "grok", "shell"] as const;

// The lines between cards, over them so a short one between neighbours still shows, never in
// the way of a click. Spawn: solid, in the launcher's harness colour, an arrow on the worker.
// Talk: dashed and quiet. Hovering or focusing a card lights its lines and dims the rest.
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
            markerEnd={e.kind === "spawn" ? `url(#aos-arrow-${h})` : undefined}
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
