import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type BarButton, PROMPT_REFUSAL_TEXT, promptRefusal } from "../../../shared/work-bar.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { useWorkBar } from "../memory/queries.ts";
import { bringErrorText, bringTo } from "./bring.ts";
import type { TerminalInfo } from "./queries.ts";
import { RitualEditor } from "./work-bar.tsx";

// How many rituals a finished turn offers as pills: the first ones of the bar, in its order.
const REPLIES = 4;

const PILL = "pill float-glass h-6 text-xs text-ink hover:bg-white/12 focus-visible:outline-2";

// Why this terminal cannot take a ritual now, or null when its turn is free.
const notNow = (t: TerminalInfo) => {
  if (t.state !== "running") return tx("the terminal is not running");
  const refusal = promptRefusal(t);
  return refusal ? PROMPT_REFUSAL_TEXT[refusal] : null;
};

// The rituals (saved prompts marked "On the bar") where the turn ends, as round pills at the top
// right of the tile: what the user types again and again ("what is missing?", "100% sure?"),
// sent with its context filled in. The pills show only while the agent's turn is free; the round
// "⋯" is always there, on any tile, and holds every ritual, its editor and a new one.
export function TurnReplies({
  t,
  limit = REPLIES,
  className = "",
  pillsClassName = "",
}: {
  t: TerminalInfo;
  limit?: number;
  className?: string;
  // The pills only (a tile shows them on hover once the turn is seen); the "⋯" never hides.
  pillsClassName?: string;
}) {
  const q = useWorkBar();
  const bar = q.data?.buttons ?? [];
  const [sent, setSent] = useState<{ turn: string; text: string; ok: boolean } | null>(null);
  const [editing, setEditing] = useState<BarButton | null>(null);
  // A reply belongs to one turn: the next one starts clean.
  const turn = t.lastOutputAt ?? t.startedAt;
  const why = notNow(t);
  const send = async (b: BarButton) => {
    const label = b.label ?? b.title;
    try {
      await bringTo(t.id, { prompt: b.id });
      setSent({ turn, text: tx("“{label}” sent", { label }), ok: true });
    } catch (err) {
      setSent({
        turn,
        text: tx("Could not send “{label}”: {error}", { label, error: bringErrorText(err) }),
        ok: false,
      });
    }
  };
  const said = sent?.turn === turn ? sent : null;
  return (
    // A click here is not a click on the tile behind.
    // biome-ignore lint/a11y/noStaticElementInteractions: it only stops the click going up.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keys reach the buttons inside, not this box.
    <div
      className={`flex min-w-0 flex-wrap items-center justify-end gap-1 ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {said && (
        <span role="status" className={`text-2xs ${said.ok ? "text-ink-2" : "text-bad"}`}>
          {said.text}
        </span>
      )}
      {!why && bar.length > 0 && (
        <fieldset
          aria-label={tx("Reply with a ritual")}
          className={`flex min-w-0 flex-wrap items-center justify-end gap-1 ${pillsClassName}`}
        >
          {bar.slice(0, limit).map((b) => (
            <button
              key={b.id}
              type="button"
              title={b.description ?? b.title}
              className={`${PILL} max-w-[14rem] truncate px-2`}
              onClick={() => void send(b)}
            >
              {b.label ?? b.title}
            </button>
          ))}
        </fieldset>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={tx("Rituals")}
            title={tx("Rituals: send, edit or add one")}
            className={`${PILL} w-6 justify-center p-0`}
          >
            ⋯
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-72">
          {q.isError ? (
            <DropdownMenuItem onSelect={() => void q.refetch()}>
              {tx("Rituals do not load. Retry")}
            </DropdownMenuItem>
          ) : bar.length === 0 ? (
            <DropdownMenuLabel className="font-normal text-ink-2 normal-case tracking-normal text-xs">
              {q.data ? tx("No rituals: mark a prompt “On the bar”") : tx("Loading…")}
            </DropdownMenuLabel>
          ) : (
            <>
              <DropdownMenuLabel className="font-normal text-ink-2 normal-case tracking-normal text-xs">
                {why ? tx("Not now: {why}", { why }) : tx("Send to this agent")}
              </DropdownMenuLabel>
              {bar.map((b) => (
                <DropdownMenuItem
                  key={b.id}
                  disabled={!!why}
                  title={b.description ?? b.title}
                  onSelect={() => void send(b)}
                >
                  <span className="truncate">{b.label ?? b.title}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Icon name="pencil" size={14} />
                  {tx("Edit a ritual")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-w-72">
                  {bar.map((b) => (
                    <DropdownMenuItem key={b.id} onSelect={() => setEditing(b)}>
                      <span className="truncate">{b.label ?? b.title}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          )}
          <DropdownMenuItem asChild>
            <Link to="/docs" title={tx("Create a prompt in Prompts and mark it “On the bar”")}>
              <Icon name="plus" size={14} />
              {tx("New ritual")}
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {editing && <RitualEditor button={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
