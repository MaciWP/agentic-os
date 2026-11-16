import { useQuery } from "@tanstack/react-query";
import { ScreenText } from "../../../shared/host-contract.ts";
import type { ASK_KEY_NAMES, TerminalKey } from "../../../shared/terminals.ts";
import { api, unwrap } from "../../api.ts";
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

// A terminal's screen as text, read through the server every ASK_POLL_MS while the page is
// visible. One query per terminal: the ask card and the Canvas's open card share it.
export const useScreenText = (id: string) =>
  useQuery({
    queryKey: ["terminal-text", id],
    queryFn: async () =>
      ScreenText.parse(await unwrap(await api.api.terminals[":id"].text.$get({ param: { id } }))),
    refetchInterval: pollEvery(ASK_POLL_MS),
  });

// While the agent asks (a permission, a menu), the phone shows what it asks as the terminal
// draws it and the keys that answer, without holding the terminal: the text is read through
// the server, the keys go through /send. Shown only while it asks.
export function AskCard({ id, press }: { id: string; press: (key: TerminalKey) => void }) {
  const q = useScreenText(id);
  const lines = q.data?.text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-ASK_LINES);
  return (
    <section aria-label="The agent is asking" className="border-b border-white/10 bg-term-ask/60">
      {q.error ? (
        <p role="alert" className="px-3 py-2 text-[13px] text-bad">
          Could not read the terminal: {errorText(q.error)}.
        </p>
      ) : (
        <pre className="max-h-[40dvh] overflow-auto px-3 py-2 font-mono text-[12px] leading-snug whitespace-pre-wrap break-words text-white/90">
          {lines ? lines.join("\n") : "Reading the terminal…"}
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
