import { useEffect, useMemo, useRef, useState } from "react";
import { t as tx } from "../../i18n.ts";
import { errorText, InlineError } from "../../ui.tsx";
import { rankFiles } from "./nav.ts";
import { useCodeFiles } from "./queries.ts";

// ⌘P inside a code tile: a search box over the checkout's files, as git sees them, laid over
// the top of the tile (never a window of its own). Its own ranking, not cmdk's: a big repo
// has tens of thousands of paths and only the best 50 are drawn.
export function QuickOpen({
  location,
  onPick,
  onClose,
}: {
  location: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const files = useCodeFiles(location, true);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => rankFiles(files.data?.files ?? [], query), [files.data, query]);
  useEffect(() => input.current?.focus(), []);
  const pick = (path: string | undefined) => {
    if (path) onPick(path);
  };

  return (
    <div className="float-glass absolute inset-x-2 top-2 z-[var(--z-tile-overlay)] mx-auto max-w-[36rem] overflow-hidden rounded-xl focus-within:border-[color-mix(in_oklab,var(--block,var(--accent))_65%,transparent)]">
      <input
        ref={input}
        aria-label={tx("Open file")}
        role="combobox"
        aria-expanded
        aria-controls={`quick-open-${location}`}
        aria-activedescendant={shown[at] ? `quick-open-${location}-${at}` : undefined}
        placeholder={tx("File name…")}
        className="h-9 w-full border-glass-line border-b bg-transparent px-3 font-mono text-xs text-ink outline-none"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.parentElement?.contains(e.relatedTarget)) onClose();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          else if (e.key === "Enter") pick(shown[at]);
          else if (e.key === "ArrowDown") setAt(Math.min(shown.length - 1, at + 1));
          else if (e.key === "ArrowUp") setAt(Math.max(0, at - 1));
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {files.isError ? (
        <InlineError className="px-3 py-2 text-xs">{errorText(files.error)}</InlineError>
      ) : files.isPending ? (
        <p className="px-3 py-2 text-xs text-ink-2">{tx("Reading the files…")}</p>
      ) : !files.data.git ? (
        <p className="px-3 py-2 text-xs text-ink-2">
          {tx("There is no git repo here: browse the tree.")}
        </p>
      ) : (
        <div id={`quick-open-${location}`} role="listbox" className="max-h-80 overflow-auto py-1">
          {shown.map((f, i) => {
            const slash = f.lastIndexOf("/");
            return (
              <div
                key={f}
                id={`quick-open-${location}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === at}
                className="flex cursor-pointer items-baseline gap-2 truncate px-3 py-1 font-mono text-xs aria-selected:bg-[var(--selected)]"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(f);
                }}
                onMouseEnter={() => setAt(i)}
              >
                <span className="text-ink">{f.slice(slash + 1)}</span>
                <span className="truncate text-ink-2">{f.slice(0, slash + 1)}</span>
              </div>
            );
          })}
          {shown.length === 0 && <p className="px-3 py-1 text-xs text-ink-2">{tx("Nothing")}</p>}
          {files.data.truncated && (
            <p className="px-3 py-1 text-xs text-warn">{tx("List cut at 50,000 files.")}</p>
          )}
        </div>
      )}
    </div>
  );
}
