import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ScreenText } from "../../../shared/host-contract.ts";
import type { ASK_KEY_NAMES, TerminalKey } from "../../../shared/terminals.ts";
import { api, unwrap } from "../../api.ts";
import { t } from "../../i18n.ts";
import { pollEvery } from "../../poll.ts";
import { errorText } from "../../ui.tsx";
import { keepFocus } from "./mobile.tsx";

export const ASK_POLL_MS = 1500;
// For a key press with no live terminal socket to fall back on.
export const noSocket = () => {};
// Enough for a permission prompt or a menu of choices with its question.
const ASK_LINES = 12;
export const ASK_KEYS: [string, (typeof ASK_KEY_NAMES)[number]][] = [
  ["↑", "up"],
  ["↓", "down"],
  ["Enter", "enter"],
  ["Esc", "esc"],
];

// The last `n` rows of a screen's text, without trailing spaces; blank rows dropped unless kept.
export const screenLines = (text: string | undefined, n: number, blanks = false) =>
  text
    ?.split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => blanks || line !== "")
    .slice(-n);

// A terminal's screen as text, read through the server every ASK_POLL_MS while the page is
// visible, or once when not `live`; not at all while not `enabled`. One query per terminal:
// the ask card, the Canvas's open card, the reader's mode and its hud strip share it (`every`:
// the strip's slower pace).
export const useScreenText = (id: string, live = true, enabled = true, every = ASK_POLL_MS) =>
  useQuery({
    queryKey: ["terminal-text", id],
    queryFn: async () =>
      ScreenText.parse(await unwrap(await api.api.terminals[":id"].text.$get({ param: { id } }))),
    refetchInterval: live ? pollEvery(every) : false,
    enabled,
  });

// While the agent asks (a permission, a menu), the phone shows what it asks as the terminal
// draws it and the keys that answer, without holding the terminal: the text is read through
// the server, the keys go through /send. Shown only while it asks.
export function AskCard({
  id,
  press,
  live = true,
}: {
  id: string;
  press: (key: TerminalKey) => void;
  live?: boolean;
}) {
  const q = useScreenText(id, live);
  // In use again: read it now, not at the next poll, so the keys sit beside today's screen.
  const { refetch } = q;
  useEffect(() => {
    if (live) void refetch();
  }, [live, refetch]);
  const lines = screenLines(q.data?.text, ASK_LINES);
  return (
    <section
      aria-label={t("The agent is asking")}
      className="border-b border-term-line bg-term-ask/60"
    >
      {q.error ? (
        <p role="alert" className="px-3 py-2 text-ui text-bad">
          {t("Could not read the terminal: {error}.", { error: errorText(q.error) })}
        </p>
      ) : (
        <pre className="max-h-[40dvh] overflow-auto px-3 py-2 font-mono text-xs leading-snug whitespace-pre-wrap break-words text-term-ink">
          {lines ? lines.join("\n") : t("Reading the terminal…")}
        </pre>
      )}
      <div className="grid grid-cols-4 gap-1.5 px-2 pb-2">
        {ASK_KEYS.map(([label, key]) => (
          <button
            key={key}
            type="button"
            className="btn min-h-11 justify-center font-medium"
            onPointerDown={keepFocus}
            onClick={() => press(key)}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
