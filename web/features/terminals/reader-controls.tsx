import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AgentCommands,
  CLAUDE_COMMANDS,
  type SlashCommand,
  slashMatches,
  slashWord,
} from "../../../shared/agent-commands.ts";
import type { ContextUsage } from "../../../shared/context-usage.ts";
import {
  CLAUDE_MODELS,
  HARNESS_CAPABILITIES,
  LOCAL_MODEL,
} from "../../../shared/harness-capabilities.ts";
import { ScreenText } from "../../../shared/host-contract.ts";
import { keysFor, stopRefusal } from "../../../shared/interrupt.ts";
import type { TerminalKey } from "../../../shared/terminals.ts";
import { api, mutate, unwrap } from "../../api.ts";
import { t as tx } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import { useActiveOption } from "../../listbox.ts";
import { errorText } from "../../ui.tsx";
import { useScreenText } from "./ask-card.tsx";
import {
  Composer,
  type ComposerAssist,
  type ComposerProps,
  draftOf,
  sentHistory,
  setDraft,
  useDraft,
} from "./composer.tsx";
import { type Drive, drive, useDriving } from "./driving.ts";
import {
  type Figure,
  FigureCells,
  FigureItem,
  HudBar,
  useCodexFigures,
  useHudFigures,
} from "./hud-strip.tsx";
import { keepFocus } from "./mobile.tsx";
import { boxText, MODES, type Mode, modeLabel, modeOf, type WalkEnd, walk } from "./mode.ts";
import { kindLabel, type TerminalInfo } from "./queries.ts";
import { conversationQuery } from "./reader.tsx";
import {
  aliasOf,
  modelName,
  type Pick,
  pickOf,
  type Running,
  runningWith,
  samePick,
} from "./reader-model.ts";
import { attachAgain } from "./terminal-socket.ts";

// What the terminal gives beyond a message, from the reader: interrupting the agent (the
// tile's own "Stop" ends the terminal, so this one is not called that), its permission mode,
// the commands after a "/", and the model it runs. Every key goes through /send, after
// the terminal's state is read again: a key that lands on a dialog answers it.

// The terminal as the server has it now, not as last drawn.
async function freshTerminal(client: QueryClient, id: string) {
  await client.refetchQueries({ queryKey: ["terminals"], exact: true }, { throwOnError: true });
  return client
    .getQueryData<{ terminals: TerminalInfo[] }>(["terminals"])
    ?.terminals.find((x) => x.id === id);
}
const sendTo = (id: string, body: { keys: TerminalKey[] } | { text: string; enter: true }) =>
  mutate(`/api/terminals/${encodeURIComponent(id)}/send`, "POST", body);

// After an interrupt went out, how long another is refused: the agent's state takes a moment
// to say it stopped, and a second Esc meanwhile opens Claude Code's rewind menu.
const INTERRUPT_HOLD_MS = 3000;

// Claude Code gives a message back when its turn is interrupted before it answers: the words
// return to its own prompt box, and the next thing sent would follow them there. Measured on
// 2.1.329. When the box holds the message this page sent last, it is taken back: one Ctrl+C
// empties Claude's box (it also arms "Press Ctrl-C again to exit" for some 2 s: never two) and
// the words return to the reader's box. Any other text there is left alone and said.
const GIVEN_BACK_MS = 600;
const GIVEN_BACK_READ_MS = 250;
const GIVEN_BACK_READS = 12;
const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();
async function takeBack(client: QueryClient, id: string, sent: string): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, GIVEN_BACK_MS));
  const screen = ScreenText.parse(
    await unwrap(await api.api.terminals[":id"].text.$get({ param: { id } })),
  );
  const held = boxText(screen.text);
  if (!held) return "";
  // Its state says the turn stopped a moment after the screen does (a watched file, a poll as
  // fallback): wait for it, and never leave the words there unsaid.
  let now = await freshTerminal(client, id);
  for (let i = 0; i < GIVEN_BACK_READS && now?.agent?.state === "working"; i++) {
    await new Promise((resolve) => setTimeout(resolve, GIVEN_BACK_READ_MS));
    now = await freshTerminal(client, id);
  }
  if (now?.state !== "running") return "";
  if (now.agent?.state !== "needs_you" || asksSomething(now))
    return tx(
      "Claude may hold your message in its own box: check the terminal view before sending.",
    );
  const mine = squeezed(sent);
  if (!mine || !(held === mine || (held.length >= 40 && mine.startsWith(held.slice(0, 40)))))
    return tx(
      "Claude holds text in its own box (maybe your message, as a paste): it goes before the next message. Edit it in the terminal view.",
    );
  await sendTo(id, { keys: ["ctrl-c"] });
  const draft = draftOf(id);
  setDraft(id, draft ? `${sent}\n${draft}` : sent);
  return tx("Interrupted before it answered: your message is back in the box.");
}

// Stops what a terminal is doing now, where that is safe (shared/interrupt.ts). `stop` is null
// when there is nothing to stop from here: no button. The state is read again before the key
// goes: a turn that has since turned into a permission would take the Esc as a "no".
// `lastSent`: the message this page sent last, for a reader that can take it back.
export function useInterrupt(t: TerminalInfo, lastSent?: () => string) {
  const client = useQueryClient();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [held, setHeld] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setHeld(false), INTERRUPT_HOLD_MS);
    return () => clearTimeout(timer);
  }, [held]);
  async function interrupt() {
    if (running.current || held) return;
    running.current = true;
    setNotice("");
    setPending(true);
    try {
      let now: TerminalInfo | undefined;
      try {
        now = await freshTerminal(client, t.id);
      } catch {
        return setNotice(tx("Could not check its state; nothing was sent."));
      }
      const keys = now?.state === "running" ? keysFor(now) : null;
      if (!keys)
        return setNotice(
          tx("Nothing was sent: {why}.", {
            why: (now?.state === "running" && stopRefusal(now)) || tx("it is not running"),
          }),
        );
      // One key at a time, stopping at the first that fails.
      // Read before the key: the turn's end clears it.
      const sent = lastSent?.() ?? "";
      for (const key of keys) await sendTo(t.id, { keys: [key] });
      setHeld(true);
      if (lastSent && t.harness === "claude")
        setNotice(
          await takeBack(client, t.id, sent).catch((error) =>
            tx("Interrupted. Its own box could not be checked: {error}.", {
              error: errorText(error),
            }),
          ),
        );
    } catch (error) {
      setNotice(tx("Could not send the key: {error}.", { error: errorText(error) }));
    } finally {
      running.current = false;
      setPending(false);
    }
  }
  return { stop: keysFor(t), pending: pending || held, notice, interrupt };
}

const asksSomething = (t: TerminalInfo | undefined) =>
  Boolean(t?.agent?.asks) || Boolean(t?.agent?.permits?.length);

// How long the mode a key reached stays said under the controls.
const REACHED_MS = 4000;
const WALK_NOTICE: Record<WalkEnd, (target: Mode | null) => string> = {
  there: () => "",
  unread: () => tx("Could not read the mode on its screen; check it in the terminal."),
  absent: (target) =>
    target
      ? tx("This session has no {mode} mode in its Shift+Tab cycle.", { mode: modeLabel(target) })
      : tx("This session has no such mode in its Shift+Tab cycle."),
  stuck: () => tx("The mode did not change; check it in the terminal."),
  blocked: () => tx("It asks something: answer that first."),
};

// A Claude terminal's permission mode: read from its screen when the reader shows, when the
// agent's state changes, after each key, and every ASK_POLL_MS while `watch` (the box has the
// focus). Changed with Shift+Tab, as in the terminal (mode.ts). While the agent asks, nothing
// is read and no mode is said: a dialog covers the footer, and the screen is its card's.
export function useMode(t: TerminalInfo, watch: boolean) {
  const client = useQueryClient();
  const blocked = asksSomething(t);
  // While the terminal is restarted with another model its screen is not read: the mode it had
  // stays said, and the restart walks back to it (ClaudeComposer applyModel).
  const frozen = useDriving(t.id) === "model";
  const q = useScreenText(t.id, watch && !blocked && !frozen, !blocked && !frozen);
  const live = useMemo(() => (blocked ? null : modeOf(q.data?.text)), [blocked, q.data]);
  const last = useRef(live);
  if (!frozen) last.current = live;
  const mode = frozen ? last.current : live;
  const { refetch } = q;
  // A turn that ended, a plan approved, a dialog answered: its footer may say another mode.
  const state = `${t.agent?.state}|${t.agent?.asks}|${t.agent?.permits?.length ?? 0}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the state changes
  useEffect(() => {
    if (!blocked) void refetch({ cancelRefetch: false });
  }, [state, blocked, refetch]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  // The mode a key reached is said, for who cannot see the control change, and then goes.
  const [reached, setReached] = useState("");
  useEffect(() => {
    if (!reached) return;
    const timer = setTimeout(() => setReached(""), REACHED_MS);
    return () => clearTimeout(timer);
  }, [reached]);
  const running = useRef(false);
  // A pick walks through the modes between, bypass among them: never begun under a turn at
  // work, where a tool call could run unasked on the way. One step is Claude's own key, at any
  // time. A pick under way goes on when a turn starts meanwhile (a message from another
  // session): stopping in a mode between would be the worse end.
  const atWork = (now: TerminalInfo | undefined) => now?.agent?.state === "working";
  // Said only while it is true: the turn that refused the pick may end the next second.
  const [refusedAtWork, setRefusedAtWork] = useState(false);
  const busyNotice = tx(
    "{who} is at work: pick the mode when it is free, or press Shift+Tab for one step. Nothing was sent.",
    { who: kindLabel(t) },
  );
  const working = atWork(t);
  useEffect(() => {
    if (!working) setRefusedAtWork(false);
  }, [working]);
  // `held`: the caller holds the terminal already (a model change walking back to its mode).
  async function run(target: Mode | null, held = false): Promise<WalkEnd | "refused"> {
    if (running.current) return "refused";
    const done = held ? null : await drive(t.id, "mode", () => walked(target));
    if (done && !done.ran) {
      setNotice(tx("Another change is under way here: nothing was sent."));
      return "refused";
    }
    return done ? done.value : walked(target);
  }
  async function walked(target: Mode | null): Promise<WalkEnd | "refused"> {
    setReached("");
    setRefusedAtWork(false);
    const refuse = () => {
      setNotice("");
      setRefusedAtWork(true);
      return "refused" as const;
    };
    if (blocked) {
      setNotice(`${WALK_NOTICE.blocked(target)}${tx(" Nothing was sent.")}`);
      return "blocked";
    }
    if (target && atWork(t)) return refuse();
    running.current = true;
    setBusy(true);
    setNotice("");
    // The last mode read on the way: where a walk that stopped early left it.
    let last: Mode | null = null;
    let presses = 0;
    let refused = false;
    try {
      const end = await walk(target, {
        read: async () => {
          const read = modeOf((await refetch({ throwOnError: true })).data?.text);
          if (read) last = read;
          return read;
        },
        press: () => {
          presses += 1;
          return sendTo(t.id, { keys: ["shift-tab"] });
        },
        allowed: async () => {
          const now = await freshTerminal(client, t.id);
          refused = !!target && presses === 0 && atWork(now);
          return now?.state === "running" && !asksSomething(now) && !refused;
        },
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      const at: Mode | null = last;
      if (end === "there") {
        setReached(at ? tx("Mode: {mode}.", { mode: modeLabel(at) }) : "");
        return end;
      }
      const where =
        at && end !== "absent" ? tx(" It is in {mode} mode now.", { mode: modeLabel(at) }) : "";
      if (refused) return refuse();
      const none = end === "blocked" && presses === 0 ? tx(" Nothing was sent.") : "";
      setNotice(`${WALK_NOTICE[end](target)}${none}${where}`);
      return end;
    } catch (error) {
      setNotice(
        tx("Could not change the mode: {error}. Check it in the terminal.", {
          error: errorText(error),
        }),
      );
      return "unread";
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return {
    mode,
    // The mode on its screen now, read again.
    read: async () => modeOf((await refetch({ throwOnError: true })).data?.text),
    busy,
    blocked,
    notice: (refusedAtWork && atWork(t) ? busyNotice : notice) || reached,
    goTo: (m: Mode, held = false) => run(m, held),
    step: () => run(null),
  };
}

// Claude's own commands, then the skills and custom commands the server finds for the terminal.
function useCommands(id: string, on: boolean) {
  const q = useQuery({
    queryKey: ["agent-commands", id],
    queryFn: async () =>
      AgentCommands.parse(
        await unwrap(await api.api.agents[":id"].commands.$get({ param: { id } })),
      ).commands,
    enabled: on,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const all = useMemo<SlashCommand[]>(
    () => [
      ...CLAUDE_COMMANDS,
      ...(q.data ?? []).filter((c) => !CLAUDE_COMMANDS.some((own) => own.name === c.name)),
    ],
    [q.data],
  );
  return { all, error: q.error };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A terminal restarted with another model is back when it runs again and waits for a message.
// Claude takes some seconds to draw; past this the reader stops waiting and says so.
const BACK_READ_MS = 500;
const BACK_READS = 60;
// Its footer, where the mode is read, is drawn a moment after its state says it is free.
const FOOTER_READS = 20;
// What `/context` reports reaches the transcript within a second of the command.
const CONTEXT_READ_MS = 400;
const CONTEXT_READS = 12;

// A control of the box's rows; its colour is each one's.
const CHIP =
  "inline-flex h-7 min-w-0 shrink-0 items-center gap-1 rounded border border-white/15 px-2 text-2xs hover:bg-[var(--hover)] aria-disabled:opacity-50 aria-disabled:hover:bg-transparent";
// A command of the box's last row: words only, as quiet as the row.
// In the row's group (round 10: the top bar's .bar-seg).
const FOOT = "bar-item min-w-0 text-xs aria-disabled:opacity-50 aria-disabled:hover:bg-transparent";

// Plan colours the frame: the agent changes nothing. Bypass stays neutral (word and icon only),
// because amber belongs to a wait and bypass is the usual mode, not something to answer.
const FRAME_TONE: Partial<Record<Mode, string>> = {
  plan: "border-[color-mix(in_oklab,var(--term-plan)_55%,rgb(255_255_255/0.15))]",
};
const TAB_TONE: Partial<Record<Mode, string>> = {
  plan: "bg-[color-mix(in_oklab,var(--term-plan)_18%,transparent)] text-[color-mix(in_oklab,var(--term-plan)_60%,white)]",
};

// Where Shift+Tab is the way back to the control before: never taken for the mode there.
const LEAVES_BACK = "a[href],button,input,select,textarea,summary,[tabindex]:not([tabindex='-1'])";

// The reader's composer for a Claude terminal: one framed box whose first row holds the mode,
// the model and the hud's figures, and whose last row holds Claude's own commands beside Send.
// Another harness gets the plain box: its keys and commands are not measured.
// A Codex terminal's box: the frame a Claude one has, with what its rollout says (when it asks,
// what it may touch, model and effort, context) and the Codex plan's windows. Read only: Codex
// has no Shift+Tab modes, and its model is chosen at launch.
// ponytail: model shown only; upgrade when Codex's /model is measured by keys.
function CodexComposer({ info, ...box }: ComposerProps & { info: TerminalInfo }) {
  const said = useQuery({ ...conversationQuery(info), enabled: false }).data;
  const hudBox = useRef<HTMLDivElement>(null);
  const all = useCodexFigures(said?.contextPercent);
  // Claude's bypass only when it neither asks nor has a sandbox; otherwise Codex's own words.
  const bypass = said?.approval === "never" && said.sandbox === "danger-full-access";
  const policy = [said?.approval, said?.sandbox].filter(Boolean).join(" · ");
  const model = said?.model && `${said.model}${said.effort ? ` · ${said.effort}` : ""}`;
  // The policy under the box, where a Claude terminal has its mode; the model and the figures
  // in the strip over the box (round 13).
  const strip = (
    <HudBar
      box={hudBox}
      all={all}
      model={
        model && (
          <span
            className="min-w-0 truncate px-1 text-white/85"
            title={tx("Model and effort of this session")}
          >
            <span className="sr-only">{tx("Model")}: </span>
            {model}
          </span>
        )
      }
      context={(figure) => figure}
    />
  );
  return (
    <Composer
      {...box}
      assist={{
        onKeyDown: () => false,
        onFocus: () => {},
        frame: {
          className: "border-white/18",
          top: strip,
          foot: policy && (
            <span
              title={bypass ? MODES.find((m) => m.key === "bypass")?.hint : policy}
              className="inline-flex h-[22px] min-w-0 shrink-0 items-center gap-1 rounded-[var(--radius)] bg-[var(--selected)] px-2 font-semibold text-ink text-xs"
            >
              <span className="sr-only">{tx("Permission mode")}: </span>
              {bypass && (
                <span aria-hidden className="shrink-0">
                  ⏵⏵
                </span>
              )}
              <span className="min-w-0 truncate">{bypass ? modeLabel("bypass") : policy}</span>
            </span>
          ),
        },
      }}
    />
  );
}

// `member`: a crew's member. Its conversation is the crew's work, so it is not cleared here.
export function ReaderComposer({
  info,
  onTerminal,
  member = false,
  ...box
}: ComposerProps & { info: TerminalInfo; onTerminal: () => void; member?: boolean }) {
  // What the user sent this agent, for ↑: the reader's own read of the conversation, watched
  // here without asking again.
  const said = useQuery({ ...conversationQuery(info), enabled: false }).data;
  const history = useMemo(() => (said ? sentHistory(said.messages) : undefined), [said]);
  return info.harness === "claude" ? (
    <ClaudeComposer
      info={info}
      onTerminal={onTerminal}
      member={member}
      history={history}
      {...box}
    />
  ) : info.harness === "codex" ? (
    <CodexComposer info={info} history={history} {...box} />
  ) : (
    <Composer history={history} {...box} />
  );
}

function ClaudeComposer({
  info,
  onTerminal,
  member,
  ...box
}: ComposerProps & { info: TerminalInfo; onTerminal: () => void; member: boolean }) {
  const id = info.id;
  const who = kindLabel(info);
  const client = useQueryClient();
  const draft = useDraft(id);
  const [focused, setFocused] = useState(false);
  const mode = useMode(info, focused);
  const driving = useDriving(id);
  const lastSent = useRef("");
  const stop = useInterrupt(info, () => lastSent.current);
  // A turn that ended has its message answered or taken back: an old one never matches a
  // later give-back.
  const agentState = info.agent?.state;
  useEffect(() => {
    if (agentState === "needs_you") lastSent.current = "";
  }, [agentState]);
  // What a command could not do, said for the text it was written as: the next letter clears it.
  const [refused, setRefused] = useState<{ draft: string; text: string } | null>(null);
  const setNotice = (text: string) => setRefused(text ? { draft: draftOf(id), text } : null);
  const notice = refused?.draft === draft ? refused.text : "";
  const canSend = box.enabled && !box.held;
  // Free for a command of Claude's own: its turn ended and it asks nothing.
  const free = info.agent?.state === "needs_you" && !asksSomething(info);

  // The reader's own read of the conversation, watched here without asking again: the model
  // and effort of its last answer, and the last `/context` it ran.
  const said = useQuery({ ...conversationQuery(info), enabled: false }).data;
  const now = runningWith(info, {
    model: said?.model,
    effort: said?.effort,
    lastAnswerAt: said?.messages.findLast((m) => m.role === "assistant")?.at,
  });
  const local = info.model === LOCAL_MODEL;
  const [modelOpen, setModelOpen] = useState(false);
  // The report the card shows, by its time: a newer one is asked for, never shown unasked.
  const [contextAt, setContextAt] = useState<string | null>(null);
  const usage = said?.context?.at === contextAt ? said?.context : undefined;

  const hudBox = useRef<HTMLDivElement>(null);
  const figures = useHudFigures(id, mode.blocked || driving === "model", hudBox);

  const word = slashWord(draft);
  const commands = useCommands(id, word !== undefined);
  // Esc closes the list for the text as it is; one more letter opens it again.
  const [closed, setClosed] = useState<string | null>(null);
  const matches = useMemo(
    () => (word === undefined || closed === draft ? [] : slashMatches(commands.all, word)),
    [word, closed, draft, commands.all],
  );
  const listId = useId();
  const list = useActiveOption(matches.length, `${listId}-o`);
  const open = matches.length > 0;

  const heldBy = (by: Drive) =>
    by === "model"
      ? tx("The model is being changed: nothing was sent.")
      : tx("Another change is under way here: nothing was sent.");

  // A command, as the "/" list, the box's last row and the context figure ask for it.
  async function run(c: SlashCommand) {
    setNotice("");
    if (!canSend) return setNotice(tx("Nothing was sent: answer what it asks first."));
    if (c.builtin && !free)
      return setNotice(
        tx("/{command} runs when {who} is free; nothing was sent.", { command: c.name, who }),
      );
    if (driving) return setNotice(heldBy(driving));
    // A crew member's conversation is the crew's work: listed, so Enter never sends it raw,
    // and refused here.
    if (c.builtin && c.name === "clear" && member)
      return setNotice(tx("A crew member's conversation is not cleared from here."));
    // Asked always, from the list too: the conversation leaves its context for good.
    if (
      c.builtin &&
      c.name === "clear" &&
      !window.confirm(
        tx("Clear the conversation? {who} starts a new one and forgets this one.", { who }),
      )
    )
      return;
    if (c.native === "model") {
      setDraft(id, "");
      if (!local) setModelOpen(true);
      else setNotice(tx("The local model is chosen when the terminal is launched."));
      return;
    }
    try {
      const done = await drive(id, "command", async () => {
        // Claude's own commands run alone: text left in its box would go with them.
        if (c.builtin && !(await ownBoxEmpty(id)))
          return tx(
            "Claude holds text in its own box: /{command} was not sent. Edit it in the terminal view.",
            { command: c.name },
          );
        // The report there now, read again: only another one is this send's. (Claude stamps it
        // on the Mac's clock, which a remote browser's need not match.)
        const key = conversationQuery(info).queryKey;
        if (c.native === "context") await client.refetchQueries({ queryKey: key, exact: true });
        const before = client.getQueryData(key)?.context?.at;
        await sendTo(id, { text: `/${c.name}`, enter: true });
        setDraft(id, "");
        // The card's figures are old once the context is compacted or cleared.
        if (c.name === "clear" || c.name === "compact") setContextAt(null);
        if (c.native !== "context") return "";
        for (let i = 0; i < CONTEXT_READS; i++) {
          await wait(CONTEXT_READ_MS);
          await client.refetchQueries({ queryKey: key, exact: true });
          const read = client.getQueryData(key)?.context;
          if (read && read.at !== before) {
            setContextAt(read.at);
            // Said, not focused: the next message may be under way in the box.
            return tx("What fills the context is shown above the box.");
          }
        }
        // Never a part of it, never an old one: the terminal has the report.
        onTerminal();
        return "";
      });
      setNotice(done.ran ? done.value : heldBy(done.by));
    } catch (error) {
      setNotice(
        tx("Could not send /{command}: {error}.", { command: c.name, error: errorText(error) }),
      );
    }
  }
  const builtin = (name: string, native?: SlashCommand["native"]) =>
    void run({ name, hint: "", builtin: true, native });
  const clear = () => builtin("clear");

  // Why the model cannot change now; "" when it can.
  const modelRefusal = () =>
    !canSend
      ? tx("Nothing was sent: answer what it asks first.")
      : !free
        ? tx("The model changes when {who} is free; nothing was sent.", { who })
        : driving
          ? heldBy(driving)
          : "";
  // The model and effort picked in the menu: the same session resumed with them (the restart
  // route), so the change is this session's alone. A restart comes back in bypass, so the mode
  // read before is walked back to.
  async function applyModel(pick: Pick) {
    const why = modelRefusal();
    setNotice(why);
    if (why) return;
    const startedAt = info.startedAt;
    try {
      const done = await drive(id, "model", async () => {
        // The mode to come back to, read now: the one drawn may be a poll old.
        const before = (await mode.read().catch(() => null)) ?? mode.mode;
        await mutate(`/api/terminals/${encodeURIComponent(id)}/restart`, "POST", pick);
        // As the window's own Restart: its socket saw the old process end, so this box stays
        // off until the window attaches to the new one.
        attachAgain(id);
        // The card's figures were the old model's.
        setContextAt(null);
        let back = false;
        for (let i = 0; i < BACK_READS && !back; i++) {
          await wait(BACK_READ_MS);
          const t = await freshTerminal(client, id).catch(() => undefined);
          back =
            t?.state === "running" && t.startedAt !== startedAt && t.agent?.state === "needs_you";
        }
        if (!back)
          return before
            ? tx(
                "It was restarted with the new model and is not back yet: check the terminal, and its mode (it was in {mode} mode).",
                { mode: modeLabel(before) },
              )
            : tx("It was restarted with the new model and is not back yet: check the terminal.");
        if (!before)
          return tx("Its mode could not be read before the change: check the mode it is in now.");
        let read: Mode | null = null;
        for (let i = 0; i < FOOTER_READS && !read; i++) {
          await wait(BACK_READ_MS);
          read = await mode.read().catch(() => null);
        }
        const end = await mode.goTo(before, true);
        return end === "there"
          ? ""
          : tx("It was in {mode} mode before the change: check the mode it is in now.", {
              mode: modeLabel(before),
            });
      });
      setNotice(done.ran ? done.value : heldBy(done.by));
    } catch (error) {
      setNotice(tx("The model was not changed: {error}.", { error: errorText(error) }));
    }
  }

  // Shift+Tab steps the mode from anywhere in the reader, as in the terminal: with the focus on
  // the conversation's text as well as in the box. A control that Shift+Tab leaves (a button, a
  // link, a field) keeps the key for moving back.
  const step = useRef(mode.step);
  step.current = mode.step;
  const enabled = box.enabled;
  useEffect(() => {
    const reader = hudBox.current?.closest<HTMLElement>("[data-conversation]");
    if (!reader || !enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !e.shiftKey || e.defaultPrevented || e.isComposing) return;
      // Only a control inside the reader: the tile around it is focusable too.
      const control = e.target instanceof Element ? e.target.closest(LEAVES_BACK) : null;
      if (control && control !== reader && reader.contains(control)) return;
      e.preventDefault();
      void step.current();
    };
    reader.addEventListener("keydown", onKey);
    return () => reader.removeEventListener("keydown", onKey);
  }, [enabled]);

  const told = [notice, mode.notice, stop.notice].filter(Boolean).join(" ");
  const changing = driving === "model";
  // Not `disabled` on any of them: a press then says why nothing was sent, by keyboard too.
  const off = !canSend || !free || Boolean(driving);
  // Why, said before a press too (round 12): on hover, and read with the button.
  const offWhy = !off
    ? ""
    : info.state === "hibernated"
      ? tx("{who} is asleep: wake it first.", { who })
      : driving
        ? heldBy(driving)
        : asksSomething(info)
          ? tx("{who} is waiting for an answer: answer it first.", { who })
          : info.agent?.state === "working"
            ? tx("{who} is working: this runs when its turn ends.", { who })
            : tx("{who} is not ready for a command yet.", { who });
  const offTitle = (what: string) => (offWhy ? `${what}. ${offWhy}` : what);
  // A menu hidden by a turn stays closed when the turn ends: it never opens unasked.
  useEffect(() => {
    if (off) setModelOpen(false);
  }, [off]);
  // The model and the figures in the strip over the box (round 13); the mode under the box,
  // beside the commands it goes with (direction A, 12-13).
  const modePill = (
    <ModePill
      mode={mode.mode}
      off={!box.enabled || mode.blocked || mode.mode === null || changing}
      busy={mode.busy}
      why={
        mode.blocked
          ? tx("Answer what it asks first")
          : mode.mode === null
            ? tx("The mode could not be read on its screen")
            : `${MODES.find((m) => m.key === mode.mode)?.hint ?? tx("Permission mode")}${tx(" · Shift+Tab steps to the next mode")}`
      }
      onPick={(m) => void mode.goTo(m)}
    />
  );
  const strip = (
    <HudBar
      box={hudBox}
      all={figures}
      model={
        !local && (
          <ModelMenu
            now={now}
            open={modelOpen}
            onOpen={setModelOpen}
            off={off}
            changing={changing}
            why={
              free
                ? tx("Model and effort of this session")
                : tx("The model changes when {who} is free", { who })
            }
            onRefused={() => setNotice(modelRefusal())}
            onApply={(pick) => void applyModel(pick)}
          />
        )
      }
      context={(figure) => (
        <button
          type="button"
          className="rounded px-1 hover:bg-[var(--hover)] aria-disabled:hover:bg-transparent"
          aria-disabled={off}
          title={tx("Show what fills the context (/context)")}
          onClick={() => builtin("context", "context")}
        >
          {figure}
          <span className="sr-only">{tx(": show what fills it")}</span>
        </button>
      )}
    />
  );
  const assist: ComposerAssist = {
    onFocus: setFocused,
    onSent: (text) => {
      lastSent.current = text;
    },
    // A Claude command typed whole and sent with Send or Enter (the "/" list shut by Esc, or the
    // space Tab adds) takes the list's path: its checks, and Clear's question.
    onSubmit: (text) => {
      const c = CLAUDE_COMMANDS.find((k) => `/${k.name}` === text.trim());
      if (!c) return false;
      void run(c);
      return true;
    },
    onKeyDown: (e) => {
      if (e.nativeEvent.isComposing) return false;
      if (open) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setClosed(draft);
          return true;
        }
        const at = matches[list.at];
        if (e.key === "Tab" && !e.shiftKey && at) {
          e.preventDefault();
          setDraft(id, `/${at.name} `);
          return true;
        }
        if (
          list.onKeyDown(e, (i) => {
            const c = matches[i];
            if (c) void run(c);
          })
        )
          return true;
      }
      // Claude's own key for the mode, as in the terminal: with text in the box too.
      if (e.key === "Tab" && e.shiftKey && box.enabled) {
        e.preventDefault();
        void mode.step();
        return true;
      }
      return false;
    },
    // The box stays a text box (a `textarea` takes no other role, and a role that changes
    // under the focus is often missed): it says a list completes it, and points at the list
    // only while there is one.
    box: {
      "aria-autocomplete": "list",
      "aria-keyshortcuts": "Shift+Tab",
      ...(open && { "aria-controls": listId, "aria-activedescendant": list.activeId }),
    },
    above: (
      <>
        {usage && (
          <ContextCard
            usage={usage}
            figures={figures.filter((f) => f.key === "cache" || f.key === "cost")}
            off={off}
            onCompact={() => builtin("compact")}
            onClose={() => setContextAt(null)}
          />
        )}
        {/* The "/" list stays next to the box it points from. */}
        {open && (
          <div
            id={listId}
            role="listbox"
            aria-label={tx("Commands")}
            className="option-list max-h-[10.5rem] rounded-md border border-white/15 bg-term-bar text-ui text-term-ink"
          >
            {matches.map((c, i) => (
              // biome-ignore lint/a11y/useFocusableInteractive: the box keeps the focus and points here
              // biome-ignore lint/a11y/useKeyWithClickEvents: chosen with Enter from the box
              <div
                key={c.name}
                id={list.optionId(i)}
                role="option"
                aria-selected={i === list.at}
                className="option h-7 aria-selected:bg-white/12"
                onPointerDown={keepFocus}
                onPointerMove={() => list.setActive(i)}
                onClick={() => void run(c)}
              >
                <span
                  className="max-w-[70%] shrink-0 truncate font-mono"
                  translate="no"
                  title={`/${c.name}`}
                >
                  /{c.name}
                </span>
                <span className="min-w-0 truncate text-ink-2" title={hintOf(c)}>
                  {hintOf(c)}
                </span>
              </div>
            ))}
          </div>
        )}
        {open && commands.error && (
          <p role="status" className="break-words px-2 text-2xs text-ink-2">
            {tx("Skills could not be listed: {error}.", { error: errorText(commands.error) })}
          </p>
        )}
      </>
    ),
    frame: {
      className: (mode.mode && FRAME_TONE[mode.mode]) ?? "border-white/18",
      top: strip,
      foot: (
        <>
          {modePill}
          <button
            type="button"
            className={`${FOOT} @max-[34rem]:hidden`}
            aria-disabled={off}
            aria-description={offWhy || undefined}
            title={offTitle(tx("Summarize the conversation to free context (/compact)"))}
            onClick={() => builtin("compact")}
          >
            {tx("Compact")}
          </button>
          {!member && (
            <button
              type="button"
              className={`${FOOT} @max-[34rem]:hidden`}
              aria-disabled={off}
              aria-description={offWhy || undefined}
              title={offTitle(tx("Start a new conversation (/clear)"))}
              onClick={clear}
            >
              {tx("New conversation…")}
            </button>
          )}
          <MoreMenu
            figures={figures}
            off={off}
            why={offWhy}
            onCompact={() => builtin("compact")}
            onClear={member ? undefined : clear}
          />
        </>
      ),
      beforeSend: stop.stop && (
        <button
          type="button"
          className={`${CHIP} border-bad/60 text-bad hover:bg-bad/15`}
          // Not `disabled`: that would drop the focus out of the tile.
          aria-disabled={stop.pending}
          title={tx("Stop what {who} is doing now (Esc in the terminal)", { who })}
          onClick={() => void stop.interrupt()}
        >
          <Icon name="stop" size={11} />
          {tx("Interrupt")}
        </button>
      ),
    },
    below: (
      // Always there: a status region added together with its words is often not read.
      <p role="status" className={told ? "break-words text-xs text-warn" : "sr-only"}>
        {told}
      </p>
    ),
  };
  return <Composer {...box} assist={assist} />;
}

// Claude's own commands in the reader's language; a skill's hint stays as its file words it.
function hintOf(c: SlashCommand): string {
  if (!c.builtin) return c.hint;
  switch (c.name) {
    case "clear":
      return tx("Start a new conversation");
    case "compact":
      return tx("Summarize the conversation to free context");
    case "context":
      return tx("What fills the context");
    case "model":
      return tx("Choose the model, for this session");
    case "effort":
      return tx("Choose the effort, for this session");
    default:
      return c.hint;
  }
}

// Whether Claude's own prompt box is empty, as its screen draws it now.
async function ownBoxEmpty(id: string) {
  const screen = ScreenText.parse(
    await unwrap(await api.api.terminals[":id"].text.$get({ param: { id } })),
  );
  return boxText(screen.text) === "";
}

// The mode as the terminal says it, in its glyph and colour, as the tab that opens the box's
// first row, and a menu whose pick walks there: each pick goes through the Shift+Tab cycle,
// never jumps. With no mode read it says "Mode" and takes nothing: a mode is never assumed.
function ModePill({
  mode,
  off,
  busy,
  why,
  onPick,
}: {
  mode: Mode | null;
  off: boolean;
  busy: boolean;
  why: string;
  onPick: (mode: Mode) => void;
}) {
  const whyId = useId();
  // Not `disabled`: that would drop the focus out of the tile when a question opens; while
  // off, the menu does not open.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (off) setOpen(false);
  }, [off]);
  return (
    <DropdownMenu modal={false} open={open && !off} onOpenChange={(o) => setOpen(o && !off)}>
      {/* The tooltip's words for who has no pointer, also while it is disabled. */}
      <span id={whyId} className="sr-only">
        {why}
      </span>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-describedby={whyId}
          aria-disabled={off || undefined}
          aria-busy={busy}
          title={why}
          className={`inline-flex h-[22px] min-w-0 shrink-0 items-center gap-1 rounded-[var(--radius)] px-2 font-semibold text-xs hover:brightness-125 aria-disabled:opacity-60 aria-disabled:hover:brightness-100 ${(mode && TAB_TONE[mode]) ?? "bg-[var(--selected)] text-ink"}`}
        >
          <span className="sr-only">{tx("Permission mode")}: </span>
          {mode && (
            <span aria-hidden className="shrink-0">
              {mode === "plan" ? "⏸" : "⏵⏵"}
            </span>
          )}
          <span className="min-w-0 truncate">{mode ? modeLabel(mode) : tx("Mode")}</span>
          {busy && <span aria-hidden>…</span>}
          <span aria-hidden className="flex rotate-90 opacity-60">
            <Icon name="chevron" size={10} />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        <DropdownMenuLabel className="text-2xs normal-case tracking-normal">
          {tx("Each pick steps there with Shift+Tab")}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mode ?? ""}
          onValueChange={(v) => {
            const picked = MODES.find((m) => m.key === v);
            if (picked && !busy) onPick(picked.key);
          }}
        >
          {MODES.filter((m) => m.key !== "dontAsk" || mode === "dontAsk").map((m) => (
            <DropdownMenuRadioItem key={m.key} value={m.key} disabled={busy}>
              <span className="flex min-w-0 flex-col py-0.5">
                <span>{m.label}</span>
                <span className="text-2xs text-muted-foreground">{m.hint}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const EFFORTS = HARNESS_CAPABILITIES.claude.interactive;

// The model and effort the session runs with, and a menu that picks others: nothing is sent
// until "Apply", which resumes the session once with both.
function ModelMenu({
  now,
  open,
  onOpen,
  off,
  changing,
  why,
  onRefused,
  onApply,
}: {
  now: Running;
  open: boolean;
  onOpen: (open: boolean) => void;
  off: boolean;
  changing: boolean;
  why: string;
  // A press while off: says why nothing opens.
  onRefused: () => void;
  onApply: (pick: Pick) => void;
}) {
  const whyId = useId();
  return (
    <DropdownMenu
      modal={false}
      open={open && !off}
      onOpenChange={(o) => {
        if (o && off) return onRefused();
        onOpen(o);
      }}
    >
      <span id={whyId} className="sr-only">
        {why}
      </span>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex min-w-0 items-center gap-1 rounded px-1 text-white/85 hover:bg-[var(--hover)] aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
          aria-disabled={off || undefined}
          aria-busy={changing}
          // Its name is what it shows; what a press does is its description.
          aria-describedby={whyId}
          title={why}
          translate="no"
        >
          <span className="sr-only">{tx("Model")}: </span>
          <span className="min-w-0 truncate">
            {changing
              ? tx("changing…")
              : `${now.model ? modelName(now.model) : tx("Model")}${now.effort ? ` · ${now.effort}` : ""}`}
          </span>
          <span aria-hidden className="flex rotate-90 opacity-60">
            <Icon name="chevron" size={10} />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-60">
        <ModelPicks now={now} onApply={onApply} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The menu's picks, drawn while it is open: each opening starts from what runs now.
function ModelPicks({ now, onApply }: { now: Running; onApply: (pick: Pick) => void }) {
  const current = pickOf(now);
  const [pick, setPick] = useState<Pick>(current);
  const stay = (e: Event) => e.preventDefault();
  const noteId = useId();
  return (
    <>
      <DropdownMenuLabel>{tx("Model")}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={pick.model ?? ""}
        onValueChange={(v) => setPick((p) => ({ ...p, model: aliasOf(v) }))}
      >
        {CLAUDE_MODELS.map((m) => (
          <DropdownMenuRadioItem key={m} value={m} onSelect={stay} translate="no">
            {modelName(m)}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{tx("Effort")}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={pick.effort ?? ""}
        onValueChange={(v) =>
          setPick((p) => ({ ...p, effort: EFFORTS.find((effort) => effort === v) }))
        }
      >
        {EFFORTS.map((effort) => (
          <DropdownMenuRadioItem key={effort} value={effort} onSelect={stay} translate="no">
            {effort}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <p id={noteId} className="max-w-60 px-2 py-1 text-2xs text-muted-foreground">
        {tx(
          "Resumes this conversation with what you pick. This session only; its prompt cache starts cold.",
        )}
      </p>
      <DropdownMenuItem
        disabled={samePick(pick, current)}
        // The words above are out of the menu's arrow path: they describe Apply.
        aria-describedby={noteId}
        // A real button at the foot, the composer's Send colour (round 10).
        className="mt-1 justify-center bg-term-accent font-medium text-[var(--on-accent)] focus:bg-term-accent focus:text-[var(--on-accent)] focus:brightness-110"
        onSelect={() => onApply(pick)}
      >
        {tx("Apply")}
      </DropdownMenuItem>
    </>
  );
}

// Everything the bar drops in a narrow box, and the commands of the last row: all the hud's
// figures at any width, so nothing is ever out of reach.
function MoreMenu({
  figures,
  off,
  why,
  onCompact,
  onClear,
}: {
  figures: Figure[];
  off: boolean;
  // Why the commands are off, said on them before a press (round 12).
  why: string;
  onCompact: () => void;
  onClear?: () => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className={`${FOOT} @min-[40rem]:hidden`}>
          {tx("More")}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        {/* Items, so the arrows and a screen reader reach them; choosing one does nothing. One
            grid for all, so labels, gauges and values line up (round 10). */}
        <DropdownMenuGroup className="grid grid-cols-[auto_2.5rem_auto_minmax(0,1fr)] gap-x-2">
          {figures.map((f) => (
            <DropdownMenuItem
              key={f.key}
              className={`tone-${f.tone} col-span-4 grid min-w-0 grid-cols-subgrid py-1 text-2xs`}
              title={f.title}
              onSelect={(e) => e.preventDefault()}
            >
              <FigureCells f={f.label ? f : { ...f, label: tx("Work") }} />
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {figures.length > 0 && <DropdownMenuSeparator />}
        {/* Not `disabled` while off: the press says why nothing was sent. */}
        <DropdownMenuItem
          className="aria-disabled:opacity-50"
          aria-disabled={off || undefined}
          aria-description={why || undefined}
          title={why || undefined}
          onSelect={onCompact}
        >
          {tx("Compact")}
        </DropdownMenuItem>
        {onClear && (
          <DropdownMenuItem
            className="aria-disabled:opacity-50"
            aria-disabled={off || undefined}
            aria-description={why || undefined}
            title={why || undefined}
            onSelect={onClear}
          >
            {tx("New conversation…")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// What fills the context, as `/context` reported it: every category with its share. Over the
// box until closed; a new one is asked for from the bar.
function ContextCard({
  usage,
  figures,
  off,
  onCompact,
  onClose,
}: {
  usage: ContextUsage;
  figures: Figure[];
  off: boolean;
  onCompact: () => void;
  onClose: () => void;
}) {
  // Closing it hands the focus back to the box, never to the page.
  const card = useRef<HTMLElement>(null);
  const close = () => {
    const box = card.current?.closest("[data-composer]")?.querySelector("textarea");
    onClose();
    box?.focus();
  };
  return (
    <section
      ref={card}
      aria-label={tx("Context")}
      data-context-card
      className="tone-info min-w-0 rounded-md border border-white/15 bg-term-bar px-2.5 py-2 text-2xs text-term-ink"
    >
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="font-semibold">{tx("Context")}</h3>
        <span className="min-w-0 truncate tabular-nums text-ink-2" translate="no">
          {usage.used} / {usage.total} · {usage.percent} %
        </span>
        <button
          type="button"
          className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded text-ink-2 hover:bg-[var(--hover)] hover:text-white"
          aria-label={tx("Close the context breakdown")}
          onClick={close}
        >
          <Icon name="close" size={12} />
        </button>
      </div>
      <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_minmax(2rem,5rem)_auto_auto] items-center gap-x-2.5 gap-y-0.5">
        {usage.rows.map((row) => (
          <div key={row.name} className="contents">
            {/* Claude's own names for them, as its report words them. */}
            <dt className="min-w-0 truncate text-ink-2" translate="no" title={row.name}>
              {row.name}
            </dt>
            <dd aria-hidden className="h-1 overflow-hidden rounded-full bg-white/12">
              <span
                className="block h-full rounded-full bg-[var(--tone)]"
                style={{ width: `${Math.min(100, row.percent)}%` }}
              />
            </dd>
            <dd className="text-right tabular-nums" translate="no">
              {row.tokens}
            </dd>
            <dd className="text-right tabular-nums text-ink-2">{row.percent} %</dd>
          </div>
        ))}
      </dl>
      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-white/8 border-t pt-1.5">
        {figures.map((f) => (
          <FigureItem key={f.key} f={f} />
        ))}
        <button
          type="button"
          className={`${CHIP} ml-auto h-6`}
          aria-disabled={off}
          onClick={onCompact}
        >
          {tx("Compact")}
        </button>
      </div>
    </section>
  );
}
