import "@xterm/xterm/css/xterm.css";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { ScreenAnsi } from "../../../shared/host-contract.ts";
import { ApiError, unwrap } from "../../api.ts";
import { t as tr } from "../../i18n.ts";
import { machineUrl } from "../../machine.ts";
import { backoff } from "../../poll.ts";
import { InlineError } from "../../ui.tsx";
import { TERMINAL_FONT, terminalTheme } from "./terminal-socket.ts";

// How soon the first look is asked for, and how often it is asked again while shown.
const FIRST_MS = 100;
const EVERY_MS = 1000;

// A look at a terminal's screen, in colour, without attaching to it: the server's own copy of
// the visible rows (no scrollback), replayed into a read-only xterm of the same size and shrunk
// to the panel's width. Asked for again each second while the page is visible (slower after a
// failed read), one request at a time, redrawn only when the screen changed; it stops with the
// terminal or when it unmounts.
export function Peek({ id }: { id: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const box = outer.current;
    const el = inner.current;
    if (!box || !el) return;
    const stop = new AbortController();
    let term: Terminal | null = null;
    let size = "";
    let seq = -1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The screen's own width shrunk to the panel's; never grown past its size.
    const fit = () => {
      const screen = el.querySelector<HTMLElement>(".xterm-screen");
      if (!screen?.offsetWidth) return;
      const scale = Math.min(1, box.clientWidth / screen.offsetWidth);
      el.style.transform = `scale(${scale})`;
      box.style.height = `${screen.offsetHeight * scale}px`;
    };
    const resized = new ResizeObserver(fit);
    resized.observe(box);
    const draw = (shot: ScreenAnsi) => {
      const next = `${shot.cols}x${shot.rows}`;
      if (!term || next !== size) {
        term?.dispose();
        term = new Terminal({
          cols: shot.cols,
          rows: shot.rows,
          fontFamily: TERMINAL_FONT,
          fontSize: 12,
          scrollback: 0,
          disableStdin: true,
          cursorBlink: false,
          theme: terminalTheme(),
          allowProposedApi: true,
        });
        term.loadAddon(new Unicode11Addon());
        term.unicode.activeVersion = "11";
        term.open(el);
        size = next;
        seq = -1;
      }
      if (shot.seq === seq) return;
      seq = shot.seq;
      // One write that also resets (RIS), so no blank frame shows between the two.
      term.write(`\x1bc${shot.data}`, fit);
    };
    const tick = async () => {
      let ended = false;
      let failed = false;
      if (document.visibilityState === "visible") {
        try {
          const path = `/api/terminals/${encodeURIComponent(id)}/text?format=ansi`;
          const res = await fetch(machineUrl(path), {
            signal: stop.signal,
          });
          const got = ScreenAnsi.safeParse(await unwrap(res));
          // A server and PTY host from before the peek answer with plain text.
          if (!got.success)
            throw new Error(
              tr(
                "this server and its terminal host have no peek yet: press Restart everything in the system panel",
              ),
            );
          const shot = got.data;
          draw(shot);
          setReady(true);
          setError(null);
          ended = shot.state !== "running";
        } catch (err) {
          if (stop.signal.aborted) return;
          failed = true;
          setError(err instanceof Error ? err.message : String(err));
          // A removed terminal has no screen to ask for again.
          ended = err instanceof ApiError && err.status === 404;
        }
      }
      if (!stop.signal.aborted && !ended) timer = setTimeout(tick, backoff(EVERY_MS, failed));
    };
    timer = setTimeout(tick, FIRST_MS);
    return () => {
      stop.abort();
      clearTimeout(timer);
      resized.disconnect();
      term?.dispose();
    };
  }, [id]);
  return (
    <figure className="m-0 border-line border-b">
      {/* The screen is a picture of the terminal; its words are in the replies below. */}
      <div
        ref={outer}
        data-peek={id}
        aria-hidden
        className="pointer-events-none relative h-0 overflow-hidden bg-[var(--term-bg)]"
      >
        <div ref={inner} className="absolute top-0 left-0 origin-top-left" />
      </div>
      <figcaption className="flex items-center gap-2 px-2 py-1 text-[11px] text-ink-2">
        {error ? (
          <InlineError className="text-[11px]">
            {tr("Screen not shown: {error}", { error })}
          </InlineError>
        ) : ready ? (
          tr("Screen · read only")
        ) : (
          tr("Loading the screen…")
        )}
      </figcaption>
    </figure>
  );
}
