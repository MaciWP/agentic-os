import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { ApiError } from "../../api.ts";
import { useEscape } from "../../hooks/use-escape.ts";
import { t as tr } from "../../i18n.ts";
import { errorText } from "../../ui.tsx";
import { TERM_ICON } from "./panel.tsx";
import {
  createTerminal,
  HARNESS_LABEL,
  HARNESSES,
  type Harness,
  type TerminalInfo,
} from "./queries.ts";
import type { Exit, Status } from "./terminal-socket.ts";

// The small parts of a terminal's view: the name field, the next step after an env create, the
// exit's words and the phone's "⋯" menu.

const FOLDER_ERROR: Record<string, string> = {
  editor_not_configured: tr("No editor: add terminals.editor to config.json."),
  folder_gone: tr("This terminal's folder no longer exists."),
};

// Why a rename or "Open folder" failed, in words.
export const actionError = (err: unknown): string =>
  (err instanceof ApiError && FOLDER_ERROR[err.code]) || errorText(err);

// The name being edited in the header: Enter or leaving the field saves, Esc cancels. Keys stay
// here, so neither the palette nor the Deck sees them.
export function NameField({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (name?: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (name?: string) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") finish(value);
    else if (e.key === "Escape") finish();
  }
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: opened by the Rename button, which it replaces.
      autoFocus
      aria-label={tr("Terminal name")}
      className="h-6 w-40 min-w-0 shrink rounded-sm border border-white/25 bg-term-bg px-1.5 text-xs text-term-ink"
      maxLength={40}
      placeholder={tr("No name")}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(value)}
    />
  );
}

// What the view says above the screen when it does not show the terminal live, and the button
// that fixes it. `quiet` drops "open elsewhere" where nothing needs the terminal here.
// `hibernated`: the agent sleeps, whatever the socket says of it.
export function bannerFor(status: Status, quiet: boolean, hibernated = false) {
  if (hibernated)
    return {
      text: tr("Hibernated to free memory. It wakes with its conversation when you type."),
      action: tr("Wake"),
      take: false,
    };
  if (status.kind === "elsewhere")
    return quiet
      ? null
      : { text: tr("Open in another window."), action: tr("Bring here"), take: true };
  if (status.kind === "closed")
    return { text: status.reason, action: tr("Reconnect"), take: false };
  if (status.kind === "missing")
    return { text: tr("This terminal no longer exists."), action: null, take: false };
  if (status.kind === "lost")
    return { text: tr("Lost when the server restarted."), action: tr("Resume"), take: false };
  return null;
}

export function exitText(exit: Exit): string {
  if (exit.state === "failed")
    return tr("Did not start: {error}", { error: exit.error ?? tr("unknown error") });
  if (exit.state === "lost") return tr("Lost when the server restarted.");
  if (exit.state === "hibernated") return tr("Hibernated.");
  if (exit.signal) return tr("Ended by {signal}.", { signal: exit.signal });
  return tr("Ended with code {code}.", { code: exit.code ?? "?" });
}

// After the env provider's create: the next step is launching in the new env. The server
// checks the env against the provider's list on that launch, so a bad create cannot pass.
export function EnvNext({
  info,
  exit,
  onOpen,
}: {
  info: TerminalInfo;
  exit: Exit | null;
  onOpen: (terminal: TerminalInfo) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const env = info.env ?? "";
  const ok =
    (exit ?? info).state === "exited" &&
    (exit ?? info).signal === null &&
    (exit ? exit.code : info.exitCode) === 0;
  async function launch(harness: Harness) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const { terminal } = await createTerminal(harness, `env:${env}`, {
        ticket: info.ticket ?? undefined,
      });
      onOpen(terminal);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }
  if (info.state === "running" && !exit) {
    return (
      <p className="bg-term-bar px-3 py-2 text-xs text-white/70">
        {tr(
          "Creating the environment {env}. Stopping it midway may leave it half-created; it is not removed on its own.",
          { env },
        )}
      </p>
    );
  }
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 bg-term-bar px-3 py-2 text-xs">
      {ok ? (
        <>
          <span>{tr("Creation finished. Launch in {env}:", { env })}</span>
          {HARNESSES.map((h) => (
            <button
              key={h}
              type="button"
              className="rounded-sm bg-term-accent px-2 py-0.5 font-medium text-[var(--on-accent)] disabled:opacity-50"
              disabled={pending}
              onClick={() => launch(h)}
            >
              {HARNESS_LABEL[h]}
            </button>
          ))}
        </>
      ) : (
        <span>
          {tr(
            "Creation did not finish well; check the output. The environment {env} is not deleted on its own.",
            { env },
          )}
        </span>
      )}
      {error && <span className="basis-full text-bad">{error}</span>}
    </div>
  );
}

export function MoreMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Dismissed, the menu unmounts: focus goes back to its button, never to <body>.
  const dismiss = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEscape(dismiss, open);
  return (
    <div className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        className={`${TERM_ICON} pointer-coarse:size-10`}
        aria-label={tr("More actions")}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ⋯
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label={tr("Close the menu")}
            className="fixed inset-0 z-30 cursor-default"
            onClick={dismiss}
          />
          <div className="float-glass absolute top-full right-0 z-[var(--z-popover)] mt-1 flex gap-1 rounded-lg p-1 *:size-11">
            {children}
          </div>
        </>
      )}
    </div>
  );
}

// The header's first group of actions (V2): the tile's tools in the secondary ink. `own` sits
// outside the recolour, so a button that shows its state in colour (the mic's red while it
// records) keeps it.
export function ToolGroup({ own, children }: { own?: ReactNode; children: ReactNode }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 pointer-coarse:[&>a]:size-10 pointer-coarse:[&>button]:size-10">
      {own}
      <span
        data-part="tools"
        className="contents pointer-coarse:[&>a]:size-10 pointer-coarse:[&>button]:size-10 [&_button]:text-ink-2"
      >
        {children}
      </span>
    </span>
  );
}
