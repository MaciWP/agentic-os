import { useIsMutating } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { firstLine, mentions, roomTile, routeOf } from "../../../shared/crews.ts";
import { MAX_BRING_IMAGES } from "../../../shared/terminals.ts";
import { minSec } from "../../format.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { isMacClient, shortcut } from "../../keys.ts";
import { cn } from "../../lib/utils.ts";
import { useActiveOption } from "../../listbox.ts";
import { InlineError } from "../../ui.tsx";
import {
  AttachButton,
  AttachStrip,
  attachDrop,
  attachedTo,
  attachIds,
  attachPaste,
  attachPicked,
  clearAttached,
  detach,
  dropIfGone,
  useAttached,
} from "../terminals/attachments.tsx";
import { bringErrorText, sendWithImages } from "../terminals/bring.ts";
import { CLOSED, ImagePicker, type Picker } from "../terminals/images.tsx";
import { openTerminalWindow, useTerminals } from "../terminals/queries.ts";
import { DictationKeys } from "../voice/hotkey.ts";
import { createPendingStore } from "../voice/pending.ts";
import { transcribe, useDictation, useVoice, voiceErrorText } from "../voice/use-dictation.ts";
import { commandMatches, commandWord, isCommand, plan, type RoomCommand } from "./commands.ts";
import { cardRole, waitingMember } from "./decisions.tsx";
import { RoleChip } from "./members.tsx";
import { type CrewView, crewPostKey, useCrewActions } from "./queries.ts";
import { arm, armedButton, boxDraft, setBoxDraft, useBoxDraft } from "./selection.ts";

// The box to post in the room: @role mentions with a list to pick from, whom the draft reaches,
// and the post it answers. It also dictates, holds images in a strip until the post goes, runs
// the room's "/" commands (never posted) and walks the user's earlier posts with ↑ and ↓.

// What the composer starts with: a mention, and the post it answers ("Reply").
export type Mention = { role: string; n: number; replyTo?: string };

// The @word being typed just before the caret, if any.
const typing = (text: string, caret: number) => /(?:^|\s)@([a-z0-9-]*)$/.exec(text.slice(0, caret));

// Dictated text lands at the end of the room's draft, by crew (`crew:<id>`), read before it is
// posted; like the terminals' drafts, it outlives a Deck switch.
const ROOM_KEY = "crew:";
export function appendDictation(crew: string, text: string) {
  const t = boxDraft(crew).text;
  setBoxDraft(crew, { text: t && !/\s$/.test(t) ? `${t} ${text}` : t + text });
}
const roomTranscriptions = createPendingStore({
  transcribe,
  send: async (key, text) => appendDictation(key.slice(ROOM_KEY.length), text),
  message: voiceErrorText,
});

// Whom a draft from the user reaches, by the rule the server applies, and why a role it names
// gets nothing: a member with no terminal yet, a card still waiting, or no such member.
export function reachOf(crew: CrewView, text: string) {
  const route = routeOf({ slots: crew.members }, "user", text);
  const ids = new Set(route.ok ? route.wake : []);
  const members = new Map(crew.members.map((m) => [m.role, m]));
  const proposed = new Set(crew.posts.filter(waitingMember).map(cardRole));
  const why = (r: string) => {
    const m = members.get(r);
    if (m) return m.terminalId ? null : tx("@{role} has not started yet", { role: r });
    if (r === "all" || r === "user") return null;
    return proposed.has(r)
      ? tx("@{role} is not a member yet: approve its card above", { role: r })
      : tx("No member is @{role}", { role: r });
  };
  return {
    roles: crew.members.filter((m) => m.terminalId && ids.has(m.terminalId)).map((m) => m.role),
    warnings: [...mentions(text)].map(why).filter((w): w is string => w !== null),
  };
}

// A post's images, one markdown line each after its text: the feed draws them and the agents
// get their files (`notePaths` on the server). They are note images (attachments.tsx), so a
// post keeps them for as long as its crew is kept (server/app.ts).
const IMAGE_LINE = /^!\[[^\]\n]*\]\(\/api\/images\/([^)\s]+)\)$/;
export const withImages = (text: string, ids: readonly string[]) =>
  [text, ...ids.map((id) => `![Attached image](/api/images/${id})`)].filter(Boolean).join("\n");
// A post back into its text and its images, for ↑; older posts wrote the line in the text.
export function splitImages(body: string) {
  const ids: string[] = [];
  const text = body
    .split("\n")
    .filter((line) => {
      const id = IMAGE_LINE.exec(line.trim())?.[1];
      if (id) ids.push(id);
      return !id;
    })
    .join("\n")
    .trim();
  return { text, ids };
}
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

// The user's posts in this room, newest first: what ↑ walks.
export const pastPosts = (crew: Pick<CrewView, "posts">) =>
  crew.posts
    .filter((p) => p.from === "user" && p.kind === "post")
    .map((p) => p.text)
    .reverse();

export function Composer({
  crew,
  mention,
  onOpen,
}: {
  crew: CrewView;
  // "Message @role" or "Reply": the box starts with that mention, focused.
  mention: Mention | null;
  // "/open @role": shows that member's pane.
  onOpen: (terminal: string) => void;
}) {
  const act = useCrewActions(crew.id);
  const posting = useIsMutating({ mutationKey: crewPostKey(crew.id) }) > 0;
  // The unsent text and reply live in the store: a Deck switch remounts the room.
  const { text, replyTo } = useBoxDraft(crew.id);
  const setText = (t: string) => setBoxDraft(crew.id, { text: t });
  const setReplyTo = (r: string | null) => setBoxDraft(crew.id, { replyTo: r });
  const [caret, setCaret] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const answered = replyTo ? crew.posts.find((p) => p.id === replyTo) : undefined;
  // What a command, a dictation or an image could not do; the next letter clears it.
  const [notice, setNotice] = useState<{ for: string; text: string } | null>(null);
  const say = (t: string) => setNotice({ for: boxDraft(crew.id).text, text: t });
  const told = notice && notice.for === text ? notice.text : "";
  const terminals = useTerminals().data?.terminals;
  const [running, setRunning] = useState(false);
  // The images waiting for the post, kept like the text; the history picks into them.
  const imageKey = roomTile(crew.id);
  const attached = useAttached(imageKey);
  const [picker, setPicker] = useState<Picker>(CLOSED);
  // ↑ and ↓ on an empty box: the index in `past`, while the box still shows that post.
  const past = useMemo(() => pastPosts(crew), [crew]);
  const [walk, setWalk] = useState<number | null>(null);
  const shown = walk === null ? null : splitImages(past[walk] ?? "");
  const walking =
    walk !== null &&
    shown &&
    shown.text === text &&
    // An older post may name more images than a box takes; the strip holds the first ones.
    same(shown.ids.slice(0, MAX_BRING_IMAGES), attached.ids)
      ? walk
      : null;
  const showPost = (post: string) => {
    const { text: words, ids } = splitImages(post);
    setText(words);
    clearAttached(imageKey);
    attachIds(imageKey, ids);
  };

  const voice = useVoice().data?.configured === true;
  const dictation = useDictation(
    `${ROOM_KEY}${crew.id}`,
    () => box.current?.focus(),
    (message) => say(tx("Could not transcribe: {message}.", { message })),
    roomTranscriptions,
  );
  // Holding ⌃⌘ with the focus in the room's chat dictates into this box, as over a terminal.
  const live = useRef({ dictation, voice });
  live.current = { dictation, voice };
  useEffect(() => {
    const chat = form.current?.closest<HTMLElement>("[data-room-chat]");
    if (!chat) return;
    const keys = new DictationKeys(
      (action) => {
        const d = live.current.dictation;
        if (action === "start") d.start();
        else if (action === "stop") void d.stop();
        else d.cancel();
      },
      {
        enabled: () => live.current.voice,
        busy: () => live.current.dictation.phase !== "idle",
      },
    );
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (keys.handle(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onOut = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node) || !chat.contains(e.relatedTarget)) keys.blur();
    };
    chat.addEventListener("keydown", onKey, true);
    chat.addEventListener("keyup", onKey, true);
    chat.addEventListener("focusout", onOut);
    return () => {
      chat.removeEventListener("keydown", onKey, true);
      chat.removeEventListener("keyup", onKey, true);
      chat.removeEventListener("focusout", onOut);
      keys.blur();
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each press (`n`) adds it once
  useEffect(() => {
    if (!mention) return;
    setReplyTo(mention.replyTo ?? null);
    const tag = `@${mention.role} `;
    const t = boxDraft(crew.id).text;
    setText(t.startsWith(tag) ? t : tag + t.replace(/^@\S+ /, ""));
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(tag.length, tag.length);
    });
  }, [mention?.n]);

  // One list at a time: the commands while the command's word is typed, else the mentions.
  const cmdWord = commandWord(text);
  const word = cmdWord === undefined ? typing(text, caret) : null;
  const roles = [...crew.members.map((m) => m.role), "all"];
  // Esc closes the list until the text changes.
  const [closed, setClosed] = useState<string | null>(null);
  const commands: readonly RoomCommand[] =
    cmdWord !== undefined && closed !== text ? commandMatches(cmdWord) : [];
  const found = word ? roles.filter((r) => r.startsWith(word[1] ?? "")) : [];
  const matches = word && closed !== text ? found : [];
  const listLength = commands.length || matches.length;
  const listId = commands.length ? `commands-${crew.id}` : `mentions-${crew.id}`;
  const list = useActiveOption(listLength, listId);
  const { at, optionId, setActive } = list;
  const command = isCommand(text);
  const reach = reachOf(crew, text);

  // The caret goes where a completion ends once React has put the new text in the box: in a
  // layout effect, before the next key. A frame later, a key typed meanwhile (a loaded machine)
  // would land after a caret moved back behind it ("@eadl").
  const caretTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    const n = caretTo.current;
    if (n === null) return;
    caretTo.current = null;
    box.current?.focus();
    box.current?.setSelectionRange(n, n);
  });
  const placeCaret = (n: number) => {
    setCaret(n);
    caretTo.current = n;
  };
  const complete = (role: string) => {
    if (!word) return;
    const start = caret - (word[1]?.length ?? 0);
    setText(`${text.slice(0, start)}${role} ${text.slice(caret)}`);
    placeCaret(start + role.length + 1);
  };
  const pickCommand = (c: RoomCommand) => {
    setActive(0);
    // A command that takes nothing runs at once; one that takes a role waits for it.
    if (!c.arg) return void run(`/${c.name}`);
    const next = `/${c.name} @`;
    setText(next);
    placeCaret(next.length);
  };

  async function run(line: string) {
    if (running) return;
    const p = plan(line, crew, terminals ?? []);
    if (p.kind === "refused") return say(`${p.why}.`);
    // Images go only where words to someone go: a post, or a /dm typed after them.
    const images = attachedTo(imageKey);
    if (images.length && !(p.kind === "send" && !p.text.startsWith("/")))
      return say(tx("Images go with a post or a /dm."));
    const done = () => {
      setText("");
      setNotice(null);
    };
    if (p.kind === "interrupt") {
      act.interrupt.mutate(p.terminals);
      return done();
    }
    if (p.kind === "open") {
      onOpen(p.terminal);
      return done();
    }
    if (p.kind === "arm") {
      const button = document.getElementById(armedButton(crew.id, p.what));
      if (!button)
        return say(
          p.what === "approve"
            ? tx("No two member cards wait to approve.")
            : tx("The crew is not running."),
        );
      done();
      arm(crew.id, p.what);
      button.focus();
      return;
    }
    setRunning(true);
    try {
      // As the reader's Send; typed, the images are the member's, so the strip lets them go.
      const problem = await sendWithImages(p.terminal, images, p.text, () => {
        for (const id of images) detach(imageKey, id);
      });
      if (problem) return say(problem);
      done();
      if (p.opens === "terminal") openTerminalWindow(p.terminal);
      else if (!p.text.startsWith("/")) {
        const role = crew.members.find((m) => m.terminalId === p.terminal)?.role;
        say(tx("Sent to @{role} alone; it answers in its terminal.", { role: role ?? "" }));
      }
    } catch (err) {
      say(tx("Could not send: {error}.", { error: bringErrorText(err) }));
    } finally {
      setRunning(false);
    }
  }

  // Set while a post's images are checked, so a second Enter does not post twice; the state
  // shows it on the button.
  const checking = useRef(false);
  const [checkingShown, setCheckingShown] = useState(false);
  const send = async () => {
    const body = text.trim();
    const images = attachedTo(imageKey);
    if ((!body && !images.length) || posting || checking.current || attached.uploading) return;
    if (command) return void run(body);
    // Note images are served immutable, so a thumbnail can draw one the history has since
    // pruned: ask the history first, and post nothing if one is gone (the strip says why).
    if (images.length) {
      checking.current = true;
      setCheckingShown(true);
      try {
        await Promise.all(images.map((id) => dropIfGone(imageKey, id)));
      } finally {
        checking.current = false;
        setCheckingShown(false);
      }
      const left = attachedTo(imageKey);
      if (images.some((id) => !left.includes(id))) return;
    }
    // Cleared through the promise, which settles even if a Deck switch unmounted the box; text
    // typed and images added meanwhile stay.
    act.post
      .mutateAsync({
        requestId: crypto.randomUUID(),
        text: withImages(body, images),
        ...(replyTo && { replyTo }),
      })
      .then(
        () => {
          if (boxDraft(crew.id).text.trim() === body)
            setBoxDraft(crew.id, { text: "", replyTo: null });
          for (const id of images) detach(imageKey, id);
        },
        () => {},
      );
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // ⌘⇧V: the image history, to pick images for the post.
    if (e.key.toLowerCase() === "v" && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey) {
      e.preventDefault();
      setPicker({ ...CLOSED, open: true });
      return;
    }
    const listed = listLength > 0;
    const choose = (i: number) => {
      const c = commands[i];
      if (c) return pickCommand(c);
      const r = matches[i];
      if (r) complete(r);
      setActive(0);
    };
    // The arrows move round the list, Enter or Tab picks; ⌘ Enter still posts.
    if (listed && !e.shiftKey && !e.metaKey && !e.ctrlKey && list.onKeyDown(e, choose)) return;
    if (listed && e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      choose(at);
      return;
    }
    if (listed && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setClosed(text);
      return;
    }
    // ↑ on an empty box, or while walking: the user's earlier posts, newest first, their images
    // back in the strip. In a post of several lines the arrows move the caret until it reaches
    // the first (↑) or last (↓) line.
    const caretAt = e.currentTarget.selectionStart;
    const edge =
      e.key === "ArrowUp"
        ? !text.slice(0, caretAt).includes("\n")
        : !text.slice(caretAt).includes("\n");
    if (
      (e.key === "ArrowUp" || e.key === "ArrowDown") &&
      ((text === "" && !attached.ids.length) || (walking !== null && edge))
    ) {
      const next =
        e.key === "ArrowUp" ? Math.min((walking ?? -1) + 1, past.length - 1) : (walking ?? 0) - 1;
      if (e.key === "ArrowUp" && !past.length) return;
      e.preventDefault();
      if (next < 0) {
        setWalk(null);
        showPost("");
        return;
      }
      setWalk(next);
      showPost(past[next] ?? "");
      return;
    }
    if (walking !== null && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setWalk(null);
      showPost("");
      return;
    }
    // A command line runs with Enter, as one line; a post goes with ⌘ Enter (Ctrl+Enter).
    if (e.key === "Enter" && !e.shiftKey && (command || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void send();
    }
  };

  const recording = dictation.phase === "recording";
  return (
    <form
      ref={form}
      className="shrink-0 border-t border-line bg-term-header p-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      // Images pasted or dropped here wait in the strip until the post; text pastes as usual.
      onPaste={attachPaste(imageKey, "note")}
      {...attachDrop(imageKey, "note")}
    >
      <div className="relative mx-auto w-full max-w-[80ch]">
        {listLength > 0 && (
          <div
            id={listId}
            role="listbox"
            aria-label={commands.length ? tx("Room commands") : tx("Mentions")}
            className={cn(
              "absolute bottom-full left-0 z-10 mb-1 rounded-md border border-line bg-panel p-1 text-ui shadow-sm",
              commands.length ? "grid w-[min(36rem,100%)]" : "flex gap-1",
            )}
          >
            {commands.map((c, i) => (
              <div
                key={c.name}
                id={optionId(i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === at}
                className={cn(
                  "flex h-7 min-w-0 cursor-pointer items-center gap-2.5 rounded px-2 hover:bg-[var(--hover)]",
                  i === at && "bg-[var(--selected)]",
                )}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickCommand(c)}
                onKeyDown={() => {}}
              >
                <span className="shrink-0 font-mono">
                  /{c.name}
                  {c.arg && <span className="text-ink-2"> {c.arg}</span>}
                </span>
                <span className="min-w-0 truncate text-ink-2">{c.hint}</span>
                {c.tag && <span className="ms-auto shrink-0 text-2xs text-ink-2">{c.tag}</span>}
              </div>
            ))}
            {matches.map((r, i) => (
              <div
                key={r}
                id={optionId(i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === at}
                className={cn(
                  "cursor-pointer rounded px-1.5 py-0.5 hover:bg-[var(--hover)]",
                  i === at && "bg-[var(--selected)]",
                )}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => complete(r)}
                onKeyDown={() => {}}
              >
                @{r}
              </div>
            ))}
          </div>
        )}
        {answered && !command && (
          <p className="mb-1 flex min-w-0 items-center gap-1.5 text-2xs text-ink-2">
            <span className="shrink-0">
              <span aria-hidden="true">↳</span> {tx("Replying to")}
            </span>
            <RoleChip role={answered.fromRole} />
            <span className="min-w-0 flex-1 truncate">{firstLine(answered.text)}</span>
            <button
              type="button"
              aria-label={tx("Do not reply to that post")}
              className="btn-ghost h-auto min-h-5 py-0"
              onClick={() => setReplyTo(null)}
            >
              <Icon name="close" />
            </button>
          </p>
        )}
        <p className="mb-1 flex min-h-[18px] flex-wrap items-center gap-1 text-2xs text-ink-2">
          {command ? (
            tx("A command runs here and is never posted · Enter runs it")
          ) : walking !== null ? (
            tx("Your post {n} of {total} · ↑ ↓ to walk · Esc for an empty box", {
              n: walking + 1,
              total: past.length,
            })
          ) : reach.roles.length ? (
            <>
              {tx("Reaches")}
              {reach.roles.map((r) => (
                <RoleChip key={r} role={r} />
              ))}
            </>
          ) : (
            <span className="text-warn">{tx("Reaches nobody")}</span>
          )}
          {!command &&
            reach.warnings.map((w) => (
              <span key={w} className="text-warn">
                {w}
              </span>
            ))}
        </p>
        <AttachStrip attachKey={imageKey} className="mb-1.5" />
        <div className="flex items-end gap-1.5">
          <textarea
            ref={box}
            aria-label={tx("Post in the room")}
            aria-autocomplete="list"
            aria-keyshortcuts={command ? "Enter" : isMacClient() ? "Meta+Enter" : "Control+Enter"}
            {...(listLength > 0 && {
              "aria-controls": listId,
              "aria-activedescendant": list.activeId,
            })}
            name="post"
            autoComplete="off"
            rows={2}
            value={text}
            placeholder={
              voice
                ? tx(
                    "Write to everyone, or start with @role and only that member answers · / for commands · hold ⌃⌘ to dictate",
                  )
                : tx(
                    "Write to everyone, or start with @role and only that member answers · / for commands",
                  )
            }
            className="max-h-48 min-h-16 flex-1 resize-none rounded-md border border-white/15 bg-term-bar px-2.5 py-1.5 text-sm text-term-ink [field-sizing:content] placeholder:text-term-ink/50"
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setActive(0);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKey}
          />
          {recording ? (
            <button
              type="button"
              className="btn shrink-0 gap-1.5 bg-bad/20 text-bad"
              aria-label={tx("Stop dictation")}
              onClick={() => void dictation.stop()}
            >
              <Icon name="mic" size={15} />
              <span className="font-mono tabular-nums">{minSec(dictation.seconds)}</span>
            </button>
          ) : dictation.phase === "transcribing" ? (
            <button
              type="button"
              className="btn shrink-0"
              aria-label={tx("Discard dictation")}
              onClick={dictation.cancel}
            >
              {tx("Transcribing…")}
            </button>
          ) : (
            voice && (
              <button
                type="button"
                className="btn min-w-8 shrink-0 justify-center px-0"
                aria-label={tx("Dictate")}
                title={tx("Dictate · or hold ⌃⌘")}
                onClick={dictation.start}
              >
                <Icon name="mic" size={15} />
              </button>
            )
          )}
          <AttachButton
            attachKey={imageKey}
            source="note"
            className="btn min-w-8 shrink-0 justify-center px-0"
          />
          <ImagePicker
            id={null}
            blocked={null}
            picker={picker}
            onChange={setPicker}
            onClosed={() => box.current?.focus()}
            onPick={(ids) => void attachPicked(imageKey, ids, "note")}
            trigger="btn min-w-8 shrink-0 justify-center px-0"
          />
          <button
            type="submit"
            className="btn btn-primary text-xs"
            disabled={
              posting ||
              checkingShown ||
              running ||
              attached.uploading > 0 ||
              (!text.trim() && !attached.ids.length)
            }
            title={command ? "Enter" : shortcut("Enter")}
          >
            {command ? tx("Run") : posting || checkingShown ? tx("Posting…") : tx("Post")}
          </button>
        </div>
        {recording && (
          <button
            type="button"
            className="mt-1 text-xs text-ink-2 hover:text-ink"
            onClick={dictation.cancel}
          >
            {tx("Discard the recording")}
          </button>
        )}
        <p role="status" className={told ? "mt-1 text-xs text-warn" : "sr-only"}>
          {told}
        </p>
        {act.post.isError && <InlineError>{act.post.error.message}</InlineError>}
        {act.interrupt.isError && <InlineError>{act.interrupt.error.message}</InlineError>}
      </div>
    </form>
  );
}
