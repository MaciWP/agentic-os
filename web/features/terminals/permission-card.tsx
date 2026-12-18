import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { AgentPermit } from "../../../shared/agent-asks.ts";
import { ApiError, mutate } from "../../api.ts";
import { t } from "../../i18n.ts";
import { createStore } from "../../store.ts";
import { errorText } from "../../ui.tsx";
import { joinDictated, useDictationField } from "../voice/field-target.ts";
import { AskCard, noSocket, useScreenText } from "./ask-card.tsx";
import { appendDraft } from "./composer.tsx";
import { useKeyPress } from "./mobile.tsx";
import { keysFor, type Permission, parsePermission, sameAsk, writtenFor } from "./permission.ts";

// A permission the agent asks, drawn in the conversation where it happens. Two sources, one
// look: what its hook brought (PermitCard: the exact command, answered through the hook), or,
// for a terminal without it, Claude's dialog read from the screen (PermissionCard).

function Frame({
  label,
  title,
  onTerminal,
  children,
}: {
  label: string;
  title: string;
  onTerminal: () => void;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="enter-rise overflow-hidden rounded-lg border border-warn/60 bg-[var(--panel)] text-ink"
    >
      <header className="flex items-center gap-2 border-b border-warn/40 bg-warn/10 px-2.5 py-1 text-[0.86em]">
        <span className="pill border-warn/60 text-warn">{t("Permission")}</span>
        <span className="min-w-0 flex-1 truncate text-ink-2" title={title}>
          {title}
        </span>
        <button type="button" className="btn-ghost shrink-0" onClick={onTerminal}>
          {t("View terminal")}
        </button>
      </header>
      {children}
    </section>
  );
}

// What it is for and the tool, then what would run, as it is. A long tool name (an MCP tool's)
// takes its own line and breaks there, so it never pushes the lead out of the card.
function Asked({ lead, tool, code }: { lead: string; tool: string; code: string | null }) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <p className="min-w-0 flex-1 basis-[12em] font-medium break-words">{lead}</p>
        {tool !== lead && (
          <span className="min-w-0 font-mono text-[0.8em] break-all text-ink-2">{tool}</span>
        )}
      </div>
      {code && (
        <pre
          translate="no"
          className="max-h-[9.5em] overflow-auto rounded-md border border-white/10 bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[0.86em] leading-snug whitespace-pre-wrap break-all select-text"
        >
          {code}
        </pre>
      )}
    </>
  );
}

// Every option weighs the same: the card must not lean towards "Yes".
const OPTION = "btn min-h-8 max-w-full text-left whitespace-normal disabled:opacity-50";

type PermitReply = { ok: true; left?: boolean };
// What became of the words that went with a "No": waiting for Claude to leave its dialog, left
// in the composer because it did not, or settled (sent, or still in the card).
// "lost": not sent, and the browser could not keep them either, so the reader shows them.
export type Instead = { state: "waiting" | "kept" | "lost" | "settled"; text: string };
export const SETTLED: Instead = { state: "settled", text: "" };

// The words half written in a card, by terminal and what is asked, with the permission they
// were written for: they come back for that same permission (the card drawn again), and for the
// one a server restart brings back under a new id (the same hook run), never for a later ask of
// the same command (`writtenFor`). This tab only.
type Written = { permit: string; askId: string; text: string };
const written = createStore<Readonly<Record<string, Written>>>({});
const unwrite = (kept: string) => written.update(({ [kept]: _, ...rest }) => rest);

// The permission as the hook brought it: "Yes" lets Claude run exactly what it shows, "No" stops
// the agent that asked. What to do instead goes with "No" as the user's next message, sent only
// once the server saw Claude leave its dialog (text typed before that would end with its Enter
// on the dialog's "Yes"); otherwise it waits in the composer.
export function PermitCard({
  id,
  who,
  permit,
  onTerminal,
  onShown,
  onAnswered,
  onInstead,
}: {
  id: string;
  who: string;
  permit: AgentPermit;
  onTerminal: () => void;
  // The card appeared: the reader scrolls it into view.
  onShown: () => void;
  // Answered from here, when the dialog it closes is on this terminal's screen: told on the
  // press, before the server answers, as the card may be gone by then.
  onAnswered?: () => void;
  // The reader says it: this card goes as soon as the server ends the wait.
  onInstead: (said: Instead) => void;
}) {
  const kept = `${id}|${permit.sub ?? ""}|${permit.tool}|${permit.code}`;
  const [instead, setInstead] = useState(() => {
    const w = written.get()[kept];
    return w && writtenFor(w, permit) ? w.text : "";
  });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [notice, setNotice] = useState("");
  // Answered first in the terminal: said, not a failure.
  const [gone, setGone] = useState(false);
  useEffect(() => onShown(), [onShown]);
  const text = instead.trim();
  const write = (text: string) => {
    const entry = { permit: permit.id, askId: permit.askId, text };
    written.update((w) => ({ ...w, [kept]: entry }));
    setInstead(text);
  };
  // A dictation released in the field adds to it while the card is here and unanswered.
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // A subagent has no dialog on this terminal, and a message here would go to its lead.
  const own = permit.sub === null;
  const asker = own ? who : t("{who}'s {sub} subagent", { who, sub: permit.sub ?? "" });

  async function answer(allow: boolean) {
    if (busy || done) return;
    setBusy(true);
    setNotice("");
    onAnswered?.();
    const words = !allow && text;
    // Not sent: the words go to the composer, and the reader says so.
    const keep = () => onInstead({ state: appendDraft(id, text) ? "kept" : "lost", text });
    if (words) onInstead({ state: "waiting", text });
    try {
      const reply = await mutate<PermitReply>(
        `/api/agent-asks/${encodeURIComponent(permit.id)}/answer`,
        "POST",
        { permit: allow },
      );
      setDone(true);
      unwrite(kept);
      if (!words) return;
      if (!reply.left) return keep();
      await mutate(`/api/terminals/${encodeURIComponent(id)}/send`, "POST", {
        text,
        enter: true,
      }).then(() => onInstead(SETTLED), keep);
    } catch (error) {
      // Answered first in the terminal: the card goes with the next list; his words stay.
      if (error instanceof ApiError && error.status === 409) {
        setDone(true);
        unwrite(kept);
        setGone(true);
        if (words) keep();
      } else {
        setNotice(t("Could not answer: {error}. Nothing was sent.", { error: errorText(error) }));
        if (words) onInstead(SETTLED);
      }
    } finally {
      setBusy(false);
    }
  }
  const off = busy || done;
  const insteadField = useDictationField(permit.sub === null ? id : undefined, (said) => {
    if (!live.current || off) return false;
    write(joinDictated(instead, said));
    return true;
  });

  return (
    <Frame
      label={t("{who} asks permission", { who: asker })}
      title={t("{who} asks before going on", { who: asker })}
      onTerminal={onTerminal}
    >
      <div className="space-y-2 px-3 py-2.5">
        <Asked lead={permit.lead} tool={permit.tool} code={permit.code} />
        {permit.clipped && (
          <p className="break-words text-[0.82em] text-ink-2">
            {t(
              "Only its start fits here. Read it whole in the terminal to allow it; from here it can only be refused.",
            )}
          </p>
        )}
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="mb-1.5 break-words text-[0.92em]">
            {own
              ? t("Do you want to proceed?")
              : t("Do you want to proceed? No stops that subagent.")}
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {!permit.clipped && (
              <button type="button" disabled={off} className={OPTION} onClick={() => answer(true)}>
                {t("Yes")}
              </button>
            )}
            <button type="button" disabled={off} className={OPTION} onClick={() => answer(false)}>
              {text ? t("No, and send this") : t("No")}
            </button>
          </div>
          {own && (
            <input
              type="text"
              ref={insteadField}
              name="instead"
              autoComplete="off"
              disabled={off}
              aria-label={t("With No: tell {who} what to do instead", { who })}
              placeholder={t("With No: tell {who} what to do instead…", { who })}
              className="h-8 w-full min-w-0 rounded border border-line bg-[var(--bg)] px-2 text-[0.92em] disabled:opacity-50"
              value={instead}
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && text) void answer(false);
              }}
            />
          )}
        </fieldset>
      </div>
      {gone && (
        <p role="status" className="px-3 pb-2 text-[0.86em] text-ink-2">
          {t("Already answered in the terminal.")}
        </p>
      )}
      {notice && (
        <p role="alert" className="px-3 pb-2 text-[0.86em] text-bad">
          {notice}
        </p>
      )}
    </Frame>
  );
}

// The dialog read from the screen: one button per option of Claude's dialog. A button reads
// the screen again and answers only if the dialog is still the one drawn, with the keys the
// dialog takes (arrows to the option, Enter). A screen that does not read as a dialog shows as
// it is, with its keys.
export function PermissionCard({
  id,
  who,
  onTerminal,
  onShown,
}: {
  id: string;
  who: string;
  onTerminal: () => void;
  // The card appeared: the reader scrolls it into view.
  onShown: () => void;
}) {
  const q = useScreenText(id);
  const p = useMemo(() => (q.data ? parsePermission(q.data.text) : null), [q.data]);
  const { press, keyNotice } = useKeyPress(id, false, noSocket);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // The dialog answered: its buttons stay off until the screen shows another one.
  const [sent, setSent] = useState<Permission | null>(null);
  const shown = Boolean(q.data);
  useEffect(() => {
    if (shown) onShown();
  }, [shown, onShown]);

  async function choose(index: number) {
    if (!p || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const fresh = await q.refetch();
      const now = fresh.data ? parsePermission(fresh.data.text) : null;
      if (!now || !sameAsk(p, now)) {
        setNotice(t("The question on screen changed: read it again."));
        return;
      }
      // One key at a time, stopping at the first that fails: an arrow lost before a delivered
      // Enter would pick the option marked, which is not the one asked for.
      for (const key of keysFor(now, index))
        await mutate(`/api/terminals/${encodeURIComponent(id)}/send`, "POST", { keys: [key] });
      setSent(now);
    } catch (error) {
      setNotice(
        t("Could not answer: {error}. Nothing more was sent; read the screen.", {
          error: errorText(error),
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  const off = busy || Boolean(p && sent && sameAsk(p, sent));
  const problem = notice || keyNotice;

  return (
    <Frame
      label={t("{who} asks permission", { who })}
      title={t("{who} asks before going on", { who })}
      onTerminal={onTerminal}
    >
      {p ? (
        <div className="space-y-2 px-3 py-2.5">
          <Asked lead={p.lead || p.title} tool={p.title} code={p.code} />
          {p.notes.map((n, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines of one dialog, no state
            <p key={i} className="break-words text-[0.82em] text-ink-2">
              {n}
            </p>
          ))}
          <fieldset className="min-w-0">
            <legend className="mb-1.5 break-words text-[0.92em]">{p.question}</legend>
            <div className="flex flex-wrap gap-1.5">
              {p.options.map((o, i) => (
                <button
                  key={o.n}
                  type="button"
                  disabled={off}
                  aria-current={i === p.selected || undefined}
                  className={OPTION}
                  onClick={() => void choose(i)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      ) : q.error ? (
        <p role="alert" className="px-3 py-2 text-[0.9em] text-bad">
          {t("Could not read the terminal: {error}.", { error: errorText(q.error) })}
        </p>
      ) : q.data ? (
        <AskCard id={id} press={press} />
      ) : (
        <p className="px-3 py-2 text-[0.9em] text-ink-2">{t("Reading the terminal…")}</p>
      )}
      {problem && (
        <p role="alert" className="px-3 pb-2 text-[0.86em] text-bad">
          {problem}
        </p>
      )}
    </Frame>
  );
}
