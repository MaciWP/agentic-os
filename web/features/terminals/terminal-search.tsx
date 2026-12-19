import type { ISearchOptions, SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import { type RefObject, useEffect, useRef, useState } from "react";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";

// The matches drawn over the screen: every one in the dim tone, the current one brighter. Hex,
// as xterm reads them itself (terminal-socket.ts); the rulers mark them on the scrollbar.
const OPTIONS: ISearchOptions = {
  incremental: true,
  decorations: {
    matchBackground: "#4a4b4f",
    matchOverviewRuler: "#7a7a82",
    activeMatchBackground: "#eeb154",
    activeMatchColorOverviewRuler: "#eeb154",
  },
};

// Find in a terminal's scrollback: ⌘F, or Ctrl+Shift+F off a Mac (keys.ts), over the
// screen's top right. Typing and Enter go to the next match, Shift+Enter to the one before, as
// VS Code's terminal has it (`incremental` only works forwards); Esc closes it and hands the keys back to the terminal. The addon is fetched on first use, as
// the GPU one is (renderer.ts), and leaves with the box.
// ponytail: a reconnect while open keeps the addon on the old xterm; reopen it. Upgrade trigger:
// a search lost after a reconnect.
export function TerminalSearch({
  termRef,
  onClose,
}: {
  termRef: RefObject<Terminal | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ at: number; of: number } | null>(null);
  const addon = useRef<SearchAddon | null>(null);
  // What is typed before the addon arrives is looked for once it does.
  const typed = useRef("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const term = termRef.current;
    if (!term) return;
    let gone = false;
    let results: { dispose: () => void } | undefined;
    void import("@xterm/addon-search").then(({ SearchAddon }) => {
      if (gone) return;
      const a = new SearchAddon();
      term.loadAddon(a);
      addon.current = a;
      results = a.onDidChangeResults((r) => setFound({ at: r.resultIndex, of: r.resultCount }));
      if (typed.current) a.findNext(typed.current, OPTIONS);
    });
    return () => {
      gone = true;
      results?.dispose();
      addon.current?.clearDecorations();
      addon.current?.dispose();
      addon.current = null;
    };
  }, [termRef]);

  const find = (text: string, back = false) => {
    const a = addon.current;
    if (!a) return;
    if (!text) {
      a.clearDecorations();
      setFound(null);
      return;
    }
    if (back) a.findPrevious(text, OPTIONS);
    else a.findNext(text, OPTIONS);
  };

  const count =
    !query || !found
      ? ""
      : found.of === 0
        ? tx("No matches")
        : found.at < 0
          ? tx("{n} matches", { n: found.of })
          : tx("{at} of {n}", { at: found.at + 1, n: found.of });

  return (
    <search
      className="float-glass absolute top-2 right-3 z-20 flex items-center gap-1 rounded-full focus-within:border-ink-2 py-0.5 pr-1 pl-3 text-xs text-term-ink"
      aria-label={tx("Find in the terminal")}
    >
      <Icon name="search" size={13} />
      <input
        ref={input}
        type="search"
        name="terminal-find"
        autoComplete="off"
        spellCheck={false}
        value={query}
        aria-label={tx("Find in the terminal")}
        placeholder={tx("Find…")}
        // The pill's border marks the focus (focus-within): the global ring is unlayered and only
        // an important utility beats it; the browser's own clear button would be a second ×.
        className="w-40 bg-transparent py-1 placeholder:text-ink-2 focus-visible:outline-none! [&::-webkit-search-cancel-button]:appearance-none"
        onChange={(e) => {
          typed.current = e.target.value;
          setQuery(e.target.value);
          find(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            find(query, e.shiftKey);
          }
        }}
      />
      <span aria-live="polite" className="min-w-[4.5rem] text-right text-ink-2 tabular-nums">
        {count}
      </span>
      <button
        type="button"
        className="rounded-full p-1 text-ink-2 hover:text-term-ink"
        aria-label={tx("Previous match")}
        title={tx("Previous match")}
        onClick={() => find(query, true)}
      >
        <Icon name="up" size={13} />
      </button>
      <button
        type="button"
        className="rounded-full p-1 text-ink-2 hover:text-term-ink"
        aria-label={tx("Next match")}
        title={tx("Next match")}
        onClick={() => find(query)}
      >
        <Icon name="down" size={13} />
      </button>
      <button
        type="button"
        className="rounded-full p-1 text-ink-2 hover:text-term-ink"
        aria-label={tx("Close ({key})", { key: "Esc" })}
        title={tx("Close ({key})", { key: "Esc" })}
        onClick={onClose}
      >
        <Icon name="close" size={13} />
      </button>
    </search>
  );
}
