import type { PlanProgress } from "../../../server/features/terminals/contract.ts";
import { t as tr } from "../../i18n.ts";
import type { TerminalInfo } from "./queries.ts";

// What a Deck's card and a crew member's card share: the frame's classes for each state and the
// plan's bar.

// A card's frame: quiet at rest, the accent when open, its wait's colour (`--kc`) while it
// waits on the user. The dark variants repeat the light ones over the Tabs defaults.
export const CARD_REST = "border-white/[0.06] bg-[rgb(255_255_255/0.02)]";
// While its lead works: a light tint and a hairline of the block's colour all round (a bar at
// its start thinned out at the rounded corners and read as cut).
export const CARD_WORKS =
  "data-[working]:border-[color-mix(in_oklab,var(--blk,var(--accent))_35%,transparent)] data-[working]:bg-[color-mix(in_oklab,var(--blk,var(--accent))_7%,transparent)]";
// The open card takes its block's colour on smoked glass with a subtle top specular rim, at the
// same compact height as the other cards.
export const CARD_OPEN =
  "data-active:border-[color-mix(in_oklab,var(--blk,var(--accent))_52%,transparent)] data-active:bg-[color-mix(in_oklab,var(--blk,var(--accent))_16%,rgb(16_20_28/0.78))] data-active:shadow-[inset_0_1px_0_rgb(255_255_255/0.09)] dark:data-active:border-[color-mix(in_oklab,var(--blk,var(--accent))_52%,transparent)] dark:data-active:bg-[color-mix(in_oklab,var(--blk,var(--accent))_16%,rgb(16_20_28/0.78))] dark:data-active:shadow-[inset_0_1px_0_rgb(255_255_255/0.09)]";
// A card that waits glows: the resting
// card's fill, a hairline of its wait's colour all round and a soft light of it outside, no bar
// and no fill that shouts. A finished turn glows less than a question. The frame is said again
// after CARD_OPEN, whose block colour would take it on the open or focused card.
export const CARD_WAITS =
  "border-[color-mix(in_oklab,var(--kc)_30%,transparent)] bg-[rgb(255_255_255/0.03)] shadow-[0_0_22px_color-mix(in_oklab,var(--kc)_12%,transparent)] data-[wait=turn]:shadow-[0_0_16px_color-mix(in_oklab,var(--kc)_7%,transparent)]";
// Two attributes, so it outranks CARD_OPEN's border whatever order Tailwind writes them in.
export const CARD_WAITS_BAR =
  "data-[wait]:data-active:border-[color-mix(in_oklab,var(--kc)_45%,transparent)] dark:data-[wait]:data-active:border-[color-mix(in_oklab,var(--kc)_45%,transparent)] data-[wait]:focus-visible:border-[color-mix(in_oklab,var(--kc)_45%,transparent)]";

// The plan in words, for a tooltip or a screen reader.
export const planText = (plan: PlanProgress | null | undefined) =>
  plan ? tr("Plan {done} of {total}", { done: plan.done, total: plan.total }) : "";

// A workboard plan as a 2 px bar: done over total, in its harness's colour (`--h`), so it says
// whose plan it is and does not change with the open Deck. Nothing without a plan. Its words go
// to the caller's tooltip or description. `className` sets its width and place.
export function PlanBar({
  plan,
  harness,
  className = "w-full",
}: {
  plan: PlanProgress | null | undefined;
  harness: TerminalInfo["harness"] | null;
  className?: string;
}) {
  if (!plan) return null;
  return (
    <span
      aria-hidden
      data-plan={`${plan.done}/${plan.total}`}
      data-harness={harness ?? undefined}
      className={`block h-0.5 overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--line)_90%,transparent)] ${className}`}
    >
      <span
        className="block h-full rounded-full bg-[var(--h,var(--accent))]"
        style={{ width: `${(plan.done / plan.total) * 100}%` }}
      />
    </span>
  );
}
