import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { TerminalKind } from "../../../server/features/terminals/contract.ts";
import type { ConversationImage, ConversationStep, StepDetail } from "../../../shared/terminals.ts";
import { copyText } from "../../clipboard.ts";
import { clockTime, msText } from "../../format.ts";
import { plural, t as tx } from "../../i18n.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { machineUrl } from "../../machine.ts";
import { errorText, Modal } from "../../ui.tsx";
import { Prose } from "../memory/prose.tsx";
import { RICH_CODE } from "../memory/rich-code.tsx";
import { HarnessLogo } from "./logos.tsx";

// The parts of a conversation as the reader draws them, shared with the crew room (Crews v3):
// flat posts (no card), a header of logo, harness chip and time, the body indented under it,
// and each tool call as a small box with a sentence, grouped under "Thinking" (as in
// IndyDevDan's agent panel).

// What an agent wrote, at reading size: the post's body, not a panel's (AgentText). Running
// text keeps a reading measure; code, tables and diagrams take the column's whole width.
export const ReadingText = ({ text }: { text: string }) => (
  <Prose
    text={text}
    frontMatter={false}
    components={RICH_CODE}
    className="max-w-none [&>:is(p,ul,ol,h1,h2,h3,h4,blockquote)]:max-w-[80ch] select-text break-words text-[1em] leading-[1.55] text-term-ink [&>*+*]:mt-2 [&>:first-child]:mt-0 [&_h2]:mt-3 [&_h2]:text-[1.05em] [&_h3]:mt-3 [&_h3]:text-[1em]"
  />
);

// The terminal whose transcript the images of a conversation come from; without one (the crew
// room's feed) no image is drawn.
export const ImagesOf = createContext<string | null>(null);
const imageKey = (i: ConversationImage) => `${i.line}/${i.n}`;

// Images in a conversation: those the user attached, or a tool gave back. Small, and loaded
// only when they scroll near; a click shows one large. One that does not load (a transcript
// cut, an older server) leaves a line, never an empty frame.
export function ConversationImages({ images }: { images: readonly ConversationImage[] }) {
  const terminal = useContext(ImagesOf);
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState<readonly string[]>([]);
  if (!terminal || !images.length) return null;
  const src = (i: ConversationImage) =>
    machineUrl(`/api/agents/${encodeURIComponent(terminal)}/images/${i.line}/${i.n}`);
  const shown = images.filter((i) => !failed.includes(imageKey(i)));
  const large = shown.find((i) => imageKey(i) === open);
  return (
    <div className="mt-1.5 space-y-1">
      {shown.length > 0 && (
        <ul aria-label={tx("Images")} className="flex flex-wrap gap-1.5">
          {shown.map((image, i) => (
            <li key={imageKey(image)}>
              <button
                type="button"
                aria-label={tx("View image {n} larger", { n: i + 1 })}
                onClick={() => setOpen(imageKey(image))}
                className="block cursor-zoom-in rounded-md hover:brightness-110 focus-visible:outline-2 focus-visible:outline-term-accent"
              >
                <img
                  src={src(image)}
                  alt=""
                  width={64}
                  height={64}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  onError={() => setFailed((all) => [...all, imageKey(image)])}
                  className="size-16 rounded-md border border-white/15 bg-term-bar object-cover"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      {failed.length > 0 && (
        <p className="text-[0.8em] text-white/50">
          {plural(failed.length, {
            one: "An image could not be loaded.",
            other: "{n} images could not be loaded.",
          })}
        </p>
      )}
      {large && (
        <Modal title={tx("Image")} onClose={() => setOpen(null)}>
          <div className="grid place-items-center bg-bg p-2">
            <img
              src={src(large)}
              alt={tx("From the conversation")}
              className="max-h-[70vh] max-w-full object-contain"
            />
          </div>
        </Modal>
      )}
    </div>
  );
}

// A post's header: who wrote it and when. `harness` draws the agent's logo and chip; without
// one it is the user's.
export function PostHeader({
  harness,
  who,
  at,
}: {
  harness?: TerminalKind;
  who: string;
  at: string | null | undefined;
}) {
  return (
    <header className="mb-1 flex min-w-0 items-center gap-1.5 text-[0.8em] text-ink-2">
      {harness ? (
        <>
          <HarnessLogo kind={harness} size={12} />
          <span className="harness-chip shrink-0" data-harness={harness}>
            {who}
          </span>
        </>
      ) : (
        <span className="rounded border border-term-accent/50 bg-term-accent/15 px-1.5 font-medium text-term-ink">
          {who}
        </span>
      )}
      {at && <time dateTime={at}>{clockTime(at)}</time>}
    </header>
  );
}

type Tool = Extract<ConversationStep, { type: "tool" }>;
// An answer as drawn: its words, and between them the runs of what it did. A run reads as a
// group under "Thinking" when the agent thought before acting; consecutive calls of one tool
// that went well read as one box ("Read 4 files").
// `at`: the place of a row's or a box's first step in the whole answer (`offset` counts the
// steps before the ones shown), which is its key: it stays the same as the window of steps
// moves, so a box left open stays on its own call.
type Box = { at: number; tools: Tool[] };
// A call the reader draws with its content (a mod's, a message to another session) is a row of
// its own between the runs.
type Row =
  | { kind: "text"; at: number; text: string }
  | { kind: "detail"; at: number; tool: Tool; detail: StepDetail }
  | { kind: "run"; at: number; thought: boolean; boxes: Box[]; others: string[] };

export function rowsOf(steps: ConversationStep[], offset = 0): Row[] {
  const rows: Row[] = [];
  const run = (at: number): Extract<Row, { kind: "run" }> => {
    const last = rows.at(-1);
    if (last?.kind === "run") return last;
    const next: Row = { kind: "run", at, thought: false, boxes: [], others: [] };
    rows.push(next);
    return next;
  };
  steps.forEach((s, i) => {
    const at = offset + i;
    if (s.type === "text") rows.push({ kind: "text", at, text: s.text });
    else if (s.type === "thinking") run(at).thought = true;
    else if (s.type === "other") run(at).others.push(s.kind);
    else if (s.detail) rows.push({ kind: "detail", at, tool: s, detail: s.detail });
    else {
      const r = run(at);
      const box = r.boxes.at(-1);
      const prev = box?.tools.at(-1);
      if (box && prev?.name === s.name && prev.state === "ok" && s.state === "ok")
        box.tools.push(s);
      else r.boxes.push({ at, tools: [s] });
    }
  });
  // A run of thinking alone shows only at the end, where the agent is still at it; between
  // two texts it says nothing.
  return rows.filter(
    (r, i) => r.kind !== "run" || r.boxes.length > 0 || (r.thought && i === rows.length - 1),
  );
}

// A tool call as a sentence, the way a person reports it.
const VERBS: Record<string, [one: string, many: string]> = {
  // A command's sentence is the agent's own description of it (the summary).
  Bash: ["", tx("Ran {n} commands")],
  Read: [tx("Read", { ctx: "tool" }), tx("Read {n} files")],
  Edit: [tx("Edited"), tx("Edited {n} files")],
  MultiEdit: [tx("Edited"), tx("Edited {n} files")],
  Write: [tx("Wrote"), tx("Wrote {n} files")],
  NotebookEdit: [tx("Edited"), tx("Edited {n} notebooks")],
  Grep: [tx("Searched for"), tx("Ran {n} searches")],
  Glob: [tx("Listed"), tx("Listed {n} patterns")],
  WebFetch: [tx("Fetched"), tx("Fetched {n} pages")],
  WebSearch: [tx("Searched the web for"), tx("Ran {n} web searches")],
  Agent: [tx("Launched"), tx("Launched {n} agents")],
  Task: [tx("Launched"), tx("Launched {n} agents")],
  Skill: [tx("Loaded", { ctx: "tool" }), tx("Loaded {n} skills")],
  ToolSearch: [tx("Loaded tools"), tx("Loaded tools {n} times")],
};
export function toolSentence(tools: Tool[]): string {
  const first = tools[0];
  if (!first) return "";
  const verbs = VERBS[first.name];
  if (tools.length > 1)
    return verbs
      ? verbs[1].replace("{n}", String(tools.length))
      : `${first.name} × ${tools.length}`;
  // Bash's summary is the agent's own description of the command: it is the sentence.
  const verb = verbs?.[0];
  if (!verb) return first.summary || first.name;
  return first.summary ? `${verb} ${first.summary}` : verb;
}

const PLAIN_BOX = "border border-white/10 bg-white/[0.035]";
const TOOL_TONE: Record<string, string> = {
  Bash: "text-[#38bdf8] border-[#38bdf8]/30 bg-[#38bdf8]/10",
  Edit: "text-[#f59e0b] border-[#f59e0b]/30 bg-[#f59e0b]/10",
  MultiEdit: "text-[#f59e0b] border-[#f59e0b]/30 bg-[#f59e0b]/10",
  Write: "text-[#f59e0b] border-[#f59e0b]/30 bg-[#f59e0b]/10",
  NotebookEdit: "text-[#f59e0b] border-[#f59e0b]/30 bg-[#f59e0b]/10",
  Read: "text-[#a78bfa] border-[#a78bfa]/30 bg-[#a78bfa]/10",
  Grep: "text-[#a78bfa] border-[#a78bfa]/30 bg-[#a78bfa]/10",
  Glob: "text-[#a78bfa] border-[#a78bfa]/30 bg-[#a78bfa]/10",
  WebFetch: "text-[#60a5fa] border-[#60a5fa]/30 bg-[#60a5fa]/10",
  WebSearch: "text-[#60a5fa] border-[#60a5fa]/30 bg-[#60a5fa]/10",
  Agent: "text-[#34d399] border-[#34d399]/30 bg-[#34d399]/10",
  Task: "text-[#34d399] border-[#34d399]/30 bg-[#34d399]/10",
  Skill: "text-[#fb7185] border-[#fb7185]/30 bg-[#fb7185]/10",
};
const DEFAULT_TOOL_TONE = "text-ink-2 border-white/12 bg-white/[0.04]";
const STATE: Record<
  Tool["state"],
  { icon: "check" | "warning" | "spinner" | "minus"; tone: string; box: string; words: string }
> = {
  ok: { icon: "check", tone: "text-ok/70", box: PLAIN_BOX, words: tx("done", { ctx: "tool" }) },
  // A failed call must not be missed: the strong dress (tokens.css .tone-strong).
  error: {
    icon: "warning",
    tone: "tone-ink",
    box: "tone-bad tone-strong",
    words: tx("failed", { ctx: "tool" }),
  },
  running: {
    icon: "spinner",
    tone: "tone-ink",
    box: "tone-run tone",
    words: tx("running", { ctx: "tool" }),
  },
  interrupted: {
    icon: "minus",
    tone: "text-white/45",
    box: PLAIN_BOX,
    words: tx("interrupted", { ctx: "tool" }),
  },
};

function ToolBox({ tools }: { tools: Tool[] }) {
  const first = tools[0];
  if (!first) return null;
  const state = STATE[first.state];
  const detail = tools.length > 1 || Boolean(first.error);
  // How long it took: shown for every timed call, sub-second ones in ms.
  const ms = tools.every((t) => t.ms !== undefined)
    ? tools.reduce((sum, t) => sum + (t.ms ?? 0), 0)
    : 0;
  const badgeTone = TOOL_TONE[first.name] ?? DEFAULT_TOOL_TONE;
  const line = (
    <>
      <span className={`shrink-0 ${state.tone}`} title={state.words}>
        <Icon name={state.icon} size={12} />
        <span className="sr-only">{state.words}</span>
      </span>
      <span
        className={`shrink-0 rounded border px-1.5 py-px font-mono text-[0.74em] font-medium ${badgeTone}`}
      >
        {first.name}
      </span>
      <span
        className={`min-w-0 flex-1 truncate font-mono text-[0.9em] ${first.state === "error" ? "text-bad" : "text-white/85"}`}
      >
        {toolSentence(tools)}
      </span>
      {ms > 0 && (
        <span className="shrink-0 font-mono text-[0.78em] text-ink-2 tabular-nums">
          {msText(ms)}
        </span>
      )}
    </>
  );
  const box = `flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-[0.86em] ${state.box}`;
  // What the calls gave back as images, under the box.
  const images = tools.flatMap((t) => t.images ?? []);
  const shown = images.length > 0 && <ConversationImages images={images} />;
  if (!detail)
    return (
      <>
        <div className={box} title={first.summary || undefined}>
          {line}
        </div>
        {shown}
      </>
    );
  return (
    <>
      <details className="group min-w-0">
        <summary
          className={`${box} cursor-pointer list-none hover:brightness-125 [&::-webkit-details-marker]:hidden`}
        >
          {line}
          <span className="shrink-0 text-white/35 transition-transform duration-150 group-open:rotate-90">
            <Icon name="chevron" size={10} />
          </span>
        </summary>
        <div className="mt-1.5 space-y-1 rounded-lg border border-dashed border-white/14 bg-black/25 px-3 py-2 font-mono text-[0.8em] text-ink-2">
          {tools.length > 1 &&
            tools.map((t, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a line of text, no state
              <p key={i} className="flex items-baseline justify-between gap-2 select-text">
                <span className="min-w-0 truncate" title={t.summary}>
                  {t.summary || t.name}
                </span>
                {t.ms !== undefined && t.ms > 0 && (
                  <span className="shrink-0 text-[0.9em] text-white/45 tabular-nums">
                    {msText(t.ms)}
                  </span>
                )}
              </p>
            ))}
          {first.error && (
            <pre className="select-text whitespace-pre-wrap break-words font-mono text-bad">
              {first.error}
            </pre>
          )}
        </div>
      </details>
      {shown}
    </>
  );
}

// A long run shows its last boxes; the rest open on demand, so a busy answer stays readable.
const SHOWN = 4;
function Run({ row }: { row: Extract<Row, { kind: "run" }> }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, row.boxes.length - SHOWN);
  // A failure among the folded boxes is said on their button (round 12): a later call that went
  // well must not hide that an earlier one did not.
  const failures = row.boxes
    .slice(0, hidden)
    .flatMap((b) => b.tools.filter((t) => t.state === "error"));
  const failed = failures.length;
  return (
    // What it did after thinking hangs from a subtle hairline rule (`thread=limpio`, 12-18).
    // Only print the "Thinking" header when the agent is actively thinking with no tool boxes yet;
    // redacted empty thinking steps above finished tool calls add noise without information.
    <div className={`space-y-1 ${row.thought ? "border-white/12 border-l pl-3" : ""}`}>
      {row.thought && row.boxes.length === 0 && (
        <p className="flex items-center gap-1.5 text-[10px] text-ink-2 uppercase tracking-[0.07em]">
          <Icon name="compass" size={11} />
          {tx("Thinking")}
        </p>
      )}
      {hidden > 0 && (
        <button
          type="button"
          className="rounded px-1 text-[0.8em] text-white/45 hover:text-white/75"
          onClick={() => setAll(true)}
        >
          {plural(hidden, { one: "{n} earlier action", other: "{n} earlier actions" })}
          {failed > 0 && (
            <span className="text-bad" title={toolSentence([failures[0] as Tool])}>
              {" · "}
              {plural(failed, { one: "1 failed", other: "{n} failed" })}
            </span>
          )}
        </button>
      )}
      {row.boxes.slice(hidden).map((b) => (
        <ToolBox key={b.at} tools={b.tools} />
      ))}
    </div>
  );
}

// An answer's steps in order: its words as Markdown between the groups of what it did,
// plus a quiet mono turn summary when multiple tools ran (M3, 12-18).
export const Steps = memo(function Steps({
  steps,
  earlier,
}: {
  steps: ConversationStep[];
  earlier?: number;
}) {
  const tools = steps.filter((s): s is Tool => s.type === "tool");
  const totalMs = tools.reduce((sum, t) => sum + (t.ms ?? 0), 0);
  const failedTools = tools.filter((t) => t.state === "error").length;
  const showSummary = tools.length >= 2 && (totalMs >= 1000 || failedTools > 0);
  return (
    <div className="space-y-2.5">
      {earlier ? (
        <p className="text-[0.8em] text-ink-2">
          {plural(earlier, { one: "{n} earlier step", other: "{n} earlier steps" })}
        </p>
      ) : null}
      {rowsOf(steps, earlier).map((row) =>
        row.kind === "text" ? (
          <Said key={row.at} text={row.text} />
        ) : row.kind === "detail" ? (
          <DetailCard key={row.at} tool={row.tool} detail={row.detail} />
        ) : (
          <Run key={row.at} row={row} />
        ),
      )}
      {showSummary && (
        <p
          data-turn-summary
          className="flex flex-wrap items-center gap-x-2 font-mono text-[0.76em] text-ink-2 tabular-nums"
        >
          <span>{tx("{n} tools", { n: tools.length })}</span>
          {totalMs >= 1000 && <span>· {msText(totalMs)}</span>}
          {failedTools > 0 && (
            <span className="text-bad">
              · {plural(failedTools, { one: "1 failed", other: "{n} failed" })}
            </span>
          )}
        </p>
      )}
    </div>
  );
});

// What the user sent, as in a chat: a bubble on the right in the accent's tint, so it stands
// out from the answers. A long one (a pasted plan, a dictated page) shows its first lines and
// opens on demand.
const CLAMP = 10;
const isLong = (text: string) => text.split("\n").length > CLAMP || text.length > CLAMP * 90;
// right-aligned prompt capsule tinted with the agent/block hue + top specular rim.
const USER_BUBBLE =
  "max-w-[85%] min-w-0 rounded-xl rounded-br-sm border border-[color-mix(in_oklab,var(--agent,var(--blk-blue))_46%,transparent)] bg-[color-mix(in_oklab,var(--agent,var(--blk-blue))_18%,rgb(10_18_28/0.78))] px-3.5 py-2.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.1)]";
const PROMPT_LABEL =
  "mb-1 block text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:color-mix(in_oklab,var(--agent,var(--blk-blue))_68%,white)]";
// `markdown`: for a post written as Markdown (a crew room's); what he types in a terminal is
// plain text and stays as typed.
export function UserPost({
  text,
  markdown,
  images = [],
}: {
  text: string;
  markdown?: boolean;
  images?: readonly ConversationImage[];
}) {
  const [all, setAll] = useState(false);
  const long = isLong(text);
  if (markdown)
    return (
      <div className={USER_BUBBLE}>
        <span className={PROMPT_LABEL}>{tx("Your prompt")}</span>
        <Folded long={long}>
          <ReadingText text={text} />
        </Folded>
      </div>
    );
  return (
    <div className={USER_BUBBLE}>
      <span className={PROMPT_LABEL}>{tx("Your prompt")}</span>
      {text && (
        <p
          className={`select-text whitespace-pre-wrap break-words leading-[1.55] text-term-ink ${long && !all ? "line-clamp-10" : ""}`}
        >
          {text}
        </p>
      )}
      <ConversationImages images={images} />
      {long && (
        <button
          type="button"
          aria-expanded={all}
          className="mt-1 rounded text-[0.8em] text-white/50 hover:text-white/80"
          onClick={() => setAll((v) => !v)}
        >
          {all ? tx("Show less") : tx("Show all")}
        </button>
      )}
    </div>
  );
}

// A message the user did not type (a plugin's, a background task's): who sent it, then its
// first line; it opens to the whole text.
export function FromRow({ from, text }: { from: string; text: string }) {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  return (
    <details className="group min-w-0 text-[0.86em]">
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        <span className="tone-info tone inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-px text-[0.9em] text-term-ink/85">
          <Icon name="mail" size={11} />
          {fromLabel(from)}
        </span>
        <span className="min-w-0 flex-1 truncate text-ink-2">{line}</span>
        <span className="shrink-0 text-white/30 transition-transform group-open:rotate-90">
          <Icon name="chevron" size={10} />
        </span>
      </summary>
      <p className="mt-1 ml-3 select-text whitespace-pre-wrap break-words border-l border-white/10 pl-2.5 text-ink-2">
        {text}
      </p>
    </details>
  );
}

// What an agent wrote, with the two lines the user's own harness adds taken out of the
// Markdown: the skill router's note first (a grey line that opens), and the closing "ROBIN:"
// sentence as the answer's last word, set apart.
const ROUTER = /^\s*(?:\*\*)?Router:(?:\*\*)?[ \t]*(\S[^\n]*)(?:\n|$)/;
const ROBIN = /(?:^|\n)[ \t]*(?:\*\*)?ROBIN:(?:\*\*)?[ \t]*(\S[^\n]*)\s*$/;
export function saidParts(text: string): { router?: string; body: string; robin?: string } {
  const router = ROUTER.exec(text);
  const rest = router ? text.slice(router[0].length) : text;
  const robin = ROBIN.exec(rest);
  return {
    ...(router?.[1] ? { router: router[1].trim() } : {}),
    body: (robin ? rest.slice(0, robin.index) : rest).trim(),
    ...(robin?.[1] ? { robin: robin[1].trim() } : {}),
  };
}

export function Said({ text }: { text: string }) {
  const { router, body, robin } = saidParts(text);
  if (!router && !robin) return <ReadingText text={text} />;
  return (
    <div className="space-y-2">
      {router && (
        <details className="group min-w-0 text-[0.8em] text-ink-2">
          <summary className="flex min-w-0 cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden">
            <span className="tone-info tone-ink flex shrink-0 items-center gap-1.5">
              <Icon name="route" size={11} />
              {tx("Router")}
            </span>
            <span className="min-w-0 flex-1 truncate group-open:invisible">{router}</span>
            <span className="shrink-0 text-white/30 transition-transform group-open:rotate-90">
              <Icon name="chevron" size={10} />
            </span>
          </summary>
          <p className="mt-0.5 ml-[17px] select-text break-words">{router}</p>
        </details>
      )}
      {body && <ReadingText text={body} />}
      {robin && (
        <div className="tone-ok tone-strong flex min-w-0 items-baseline gap-2 rounded-md px-2.5 py-1.5">
          <span className="tone-ink shrink-0 text-[0.72em] font-semibold tracking-[0.04em]">
            ROBIN
          </span>
          <div className="min-w-0 flex-1 font-medium">
            <ReadingText text={robin} />
          </div>
        </div>
      )}
    </div>
  );
}

// A long text behind its first lines, opened on demand: Markdown has blocks, so the cut is a
// height (some ten lines), not a line clamp.
function Folded({ long, children }: { long: boolean; children: ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <div
        className={
          long && !all
            ? "max-h-[15.5em] overflow-hidden [mask-image:linear-gradient(#000_70%,transparent)]"
            : undefined
        }
      >
        {children}
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={all}
          className="mt-1 rounded text-[0.8em] text-ink-2 hover:text-white/80"
          onClick={() => setAll((v) => !v)}
        >
          {all ? tx("Show less") : tx("Show all")}
        </button>
      )}
    </>
  );
}

// A message between agents, as in a chat: a bubble on the left with who is at the other end.
// `to`: what this agent sent (drawn inside its answer); else what another session or a crew's
// room sent it.
const PEER = "w-fit max-w-[min(92%,46em)] min-w-0 rounded-2xl rounded-bl-md px-3 py-2";
function PeerChip({ label, at }: { label: string; at?: string | null }) {
  return (
    <header className="mb-1 flex min-w-0 items-center gap-1.5 text-[0.8em] text-ink-2">
      <span className="tone-ink inline-flex min-w-0 items-center gap-1 font-medium" title={label}>
        <span className="shrink-0">
          <Icon name="mail" size={11} />
        </span>
        <span className="min-w-0 truncate">{label}</span>
      </span>
      {at && (
        <time className="shrink-0" dateTime={at}>
          {clockTime(at)}
        </time>
      )}
    </header>
  );
}
// The server names an unnamed sender "another session" (turns.ts), in English.
// The server names two senders in English words of its own (turns.ts): said in the UI's.
const fromLabel = (from: string) =>
  from === "another session"
    ? tx("From another session")
    : from === "Background task"
      ? tx("From a background task")
      : tx("From {from}", { from });
export function PeerPost({ from, text, at }: { from: string; text: string; at?: string | null }) {
  return (
    <div className={`${PEER} tone-info tone`}>
      <PeerChip label={fromLabel(from)} at={at} />
      <Folded long={isLong(text)}>
        <ReadingText text={text} />
      </Folded>
    </div>
  );
}

// "Copy" for a text the reader shows: the note beside it says how it went, to the eye and to a
// screen reader alike, and goes after a moment. Never disabled: copying again is harmless.
const COPY_NOTE_MS = 2500;
function CopyButton({ text, what }: { text: string; what: string }) {
  const [note, setNote] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () =>
    copyText(text)
      .then(
        () => setNote(tx("Copied")),
        (err) => setNote(tx("Not copied: {error}", { error: errorText(err) })),
      )
      .then(() => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setNote(""), COPY_NOTE_MS);
      });
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span role="status" className="min-w-0 break-words text-[0.9em] text-white/65">
        {note}
      </span>
      <button
        type="button"
        className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded border border-white/15 px-1.5 text-[0.9em] text-white/75 hover:border-white/30 hover:text-term-ink"
        aria-label={tx("Copy {what}", { what })}
        onClick={() => void copy()}
      >
        <Icon name={note === tx("Copied") ? "check" : "copy"} size={11} />
        {tx("Copy")}
      </button>
    </span>
  );
}

// A list that shows its first rows and the rest on demand.
const ROWS = 8;
function useRows<T>(all: T[]): { shown: T[]; more: ReactNode } {
  const [open, setOpen] = useState(false);
  const hidden = open ? 0 : Math.max(0, all.length - ROWS);
  return {
    shown: hidden ? all.slice(0, ROWS) : all,
    more: all.length > ROWS && (
      <button
        type="button"
        aria-expanded={open}
        className="mt-1 rounded text-[0.92em] text-ink-2 hover:text-white/80"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? tx("Show less") : tx("Show all {n}", { n: all.length })}
      </button>
    ),
  };
}

type Detail<K extends StepDetail["kind"]> = Extract<StepDetail, { kind: K }>;

const TASK: Record<
  NonNullable<Detail<"tasks">["tasks"][number]["state"]>,
  { icon: IconName | null; tone: string; words: string }
> = {
  pending: { icon: null, tone: "text-white/40", words: tx("pending", { ctx: "task" }) },
  running: { icon: "play", tone: "tone-run tone-ink", words: tx("in progress", { ctx: "task" }) },
  blocked: { icon: "stop", tone: "text-warn", words: tx("blocked", { ctx: "task" }) },
  completed: { icon: "check", tone: "text-ok", words: tx("completed", { ctx: "task" }) },
  failed: { icon: "bad", tone: "text-bad", words: tx("failed", { ctx: "task" }) },
};

// A workboard call: the tasks it names, each with its state; a subtask sits under its feature.
function TaskList({ detail }: { detail: Detail<"tasks"> }) {
  const { shown, more } = useRows(detail.tasks);
  return (
    <>
      <ul className="space-y-0.5">
        {shown.map((t) => {
          const state = t.state ? TASK[t.state] : null;
          return (
            <li key={t.id} className={`flex min-w-0 items-start gap-2 ${t.parent ? "pl-4" : ""}`}>
              <span
                className={`mt-[0.3em] flex size-[1em] shrink-0 items-center justify-center ${state?.tone ?? "text-white/40"}`}
              >
                {state?.icon ? (
                  <Icon name={state.icon} size={11} />
                ) : (
                  <span className="size-[0.55em] rounded-full border border-current" />
                )}
                <span className="sr-only">{state?.words ?? tx("no state given")}</span>
              </span>
              <span
                className={`min-w-0 flex-1 select-text break-words ${
                  t.state === "completed"
                    ? "text-ink-2"
                    : t.parent
                      ? "text-white/80"
                      : "font-medium text-term-ink"
                }`}
              >
                {t.title || <span className="font-mono text-[0.9em] text-ink-2">{t.id}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {detail.more ? (
        <p className="mt-1 text-ink-2">{tx("and {n} more", { n: detail.more })}</p>
      ) : null}
      {more}
    </>
  );
}

// A comparison as the table it is: options across, one row per criterion, the best value of a
// row marked by a tick and its weight. In a narrow tile each row stacks, every value under the
// name of its option.
function CompareTable({ detail }: { detail: Detail<"compare"> }) {
  const caption = useId();
  return (
    <div className="@container min-w-0">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must be reachable by keyboard */}
      <section aria-labelledby={caption} tabIndex={0} className="overflow-x-auto rounded">
        <table className="w-full border-collapse text-left @max-[26rem]:block">
          <caption id={caption} className="sr-only">
            {detail.title || tx("Comparison")}
          </caption>
          <thead className="@max-[26rem]:hidden">
            <tr className="border-b border-white/15">
              <td />
              {detail.options.map((o, i) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
                  key={i}
                  scope="col"
                  className="px-2 pb-1 align-bottom font-medium text-term-ink"
                >
                  <span className="break-words">{o}</span>
                </th>
              ))}
            </tr>
          </thead>
          {detail.topics.map((topic, ti) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
            <tbody key={ti} className="@max-[26rem]:block">
              {topic.name && (
                <tr className="@max-[26rem]:block">
                  <th
                    scope="rowgroup"
                    colSpan={detail.options.length + 1}
                    className="pt-2 pb-0.5 text-[0.86em] font-medium tracking-[0.03em] text-ink-2 uppercase @max-[26rem]:block"
                  >
                    {topic.name}
                  </th>
                </tr>
              )}
              {topic.rows.map((row, ri) => (
                <tr
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
                  key={ri}
                  className="border-t border-white/[0.07] align-top @max-[26rem]:block @max-[26rem]:py-1"
                >
                  <th
                    scope="row"
                    className="py-1 pr-2 font-normal break-words text-white/65 @max-[26rem]:block @max-[26rem]:py-0 @max-[26rem]:font-medium @max-[26rem]:text-term-ink"
                  >
                    {row.label}
                  </th>
                  {row.values.map((v, vi) => (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
                      key={vi}
                      className={`px-2 py-1 break-words select-text @max-[26rem]:flex @max-[26rem]:gap-2 @max-[26rem]:px-0 @max-[26rem]:py-0 ${
                        row.best === vi ? "font-medium text-ok" : "text-white/75"
                      }`}
                    >
                      <span className="hidden w-[38%] shrink-0 break-words font-normal text-ink-2 @max-[26rem]:block">
                        {detail.options[vi]}
                      </span>
                      <span className="min-w-0">
                        {row.best === vi && (
                          <span className="mr-1 inline-block align-[-0.1em] text-ok">
                            <Icon name="check" size={11} />
                            <span className="sr-only">{tx("Best: ")}</span>
                          </span>
                        )}
                        {v}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </section>
      {detail.verdict && (
        <div className="mt-2 border-t border-white/15 pt-1.5">
          <ReadingText text={detail.verdict} />
        </div>
      )}
    </div>
  );
}

function CardList({ detail }: { detail: Detail<"cards"> }) {
  const { shown, more } = useRows(detail.items);
  return (
    <>
      <ul className="divide-y divide-white/[0.07]">
        {shown.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
          <li key={i} className="min-w-0 py-1 first:pt-0 last:pb-0">
            <p className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 select-text break-words font-medium text-term-ink">
                {item.name}
              </span>
              {item.badge && (
                <span
                  title={item.badge}
                  className="max-w-[40%] shrink-0 truncate rounded border border-white/15 px-1 text-[0.9em] text-white/65"
                >
                  {item.badge}
                </span>
              )}
              {item.metric && (
                <span className="max-w-[45%] shrink-0 select-text break-words text-right text-term-ink tabular-nums">
                  {item.metric}
                </span>
              )}
            </p>
            {item.detail && <p className="select-text break-words text-ink-2">{item.detail}</p>}
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}

// A text the agent drafted for the user to use elsewhere (a commit message, a PR body): whole,
// as written, with one button to take it.
function Draft({ detail }: { detail: Detail<"draft"> }) {
  const whole = detail.subject ? `${detail.subject}\n\n${detail.body}` : detail.body;
  return (
    <>
      {detail.subject && (
        <p className="select-text break-words font-medium text-term-ink">{detail.subject}</p>
      )}
      <section
        aria-label={tx("Text of {what}", { what: detail.label || detail.title || tx("the draft") })}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a long draft scrolls, by keyboard too
        tabIndex={0}
        className="mt-1 max-h-[18em] overflow-y-auto rounded"
      >
        <pre className="select-text whitespace-pre-wrap break-words font-mono text-[0.95em] leading-[1.5] text-white/80">
          {detail.body}
        </pre>
      </section>
      <p className="mt-1.5 flex justify-end">
        <CopyButton text={whole} what={detail.label || detail.title || tx("the draft")} />
      </p>
    </>
  );
}

const LINK: Record<string, IconName> = { file: "code", url: "external", finder: "folder" };
// Only a web address opens from here; a file or a folder is named, and opened from the dock.
const WEB = /^https?:\/\//i;
function LinkList({ detail }: { detail: Detail<"links"> }) {
  const { shown, more } = useRows(detail.items);
  return (
    <>
      <ul className="space-y-0.5">
        {shown.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
          <li key={i} className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 translate-y-[0.1em] text-white/45">
              <Icon name={LINK[item.kind] ?? "link"} size={11} />
            </span>
            <span className="min-w-0 flex-1">
              {item.target && WEB.test(item.target) ? (
                <a
                  href={item.target}
                  target="_blank"
                  rel="noreferrer"
                  className="break-words text-term-ink underline decoration-white/30 underline-offset-2 hover:decoration-white/70"
                >
                  {item.label || item.target}
                  <span className="sr-only">{tx(" (opens in a new tab)")}</span>
                </a>
              ) : (
                <span className="select-text break-words text-term-ink">{item.label}</span>
              )}
              {item.target && (
                <span className="block select-text break-all font-mono text-[0.9em] text-ink-2">
                  {item.target}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}

const CARD: Record<
  Exclude<StepDetail["kind"], "message" | "effort" | "plan">,
  { icon: IconName; label: string; tone: string }
> = {
  tasks: { icon: "flag", label: tx("Plan"), tone: "tone-plan" },
  compare: { icon: "columns", label: tx("Comparison"), tone: "tone-info" },
  cards: { icon: "list", label: tx("Cards"), tone: "tone-info" },
  draft: { icon: "pencil", label: tx("Draft"), tone: "tone-info" },
  links: { icon: "link", label: tx("Links"), tone: "tone-quiet" },
};

// A call whose content the reader draws: a message to another agent as a bubble, the change
// of effort as one line, and each mod's as a card: a head that says what it is, and its body.
function DetailCard({ tool, detail }: { tool: Tool; detail: StepDetail }) {
  const failed = tool.state === "error" && (
    <pre className="mt-1 select-text whitespace-pre-wrap break-words font-mono text-[0.86em] text-bad">
      {tool.error || tx("The call failed.")}
    </pre>
  );
  if (detail.kind === "message") {
    // A session addressed by its socket has no name to show.
    const to =
      detail.via === "room"
        ? tx("To the room")
        : /^uds:|^\//.test(detail.to)
          ? tx("To another session")
          : tx("To {to}", { to: detail.to });
    return (
      <div
        className={`${PEER} ${tool.state === "error" ? "tone-bad tone-strong" : "tone-info tone"}`}
      >
        <PeerChip label={tool.state === "error" ? tx("Not sent · {to}", { to }) : to} />
        {detail.text ? (
          <Folded long={isLong(detail.text)}>
            <ReadingText text={detail.text} />
          </Folded>
        ) : (
          <p className="text-[0.9em] text-ink-2">
            {tx("Its words were in a file this reader does not hold.")}
          </p>
        )}
        {failed}
      </div>
    );
  }
  if (detail.kind === "effort")
    return (
      <div className="min-w-0 text-[0.86em]">
        <p className="flex min-w-0 items-baseline gap-1.5 text-white/65">
          <span className="tone-info tone-ink shrink-0 translate-y-[0.1em]">
            <Icon name="cpu" size={11} />
          </span>
          <span className="min-w-0 break-words">
            {tx("Effort set to")} <span className="font-medium text-term-ink">{detail.effort}</span>
            {detail.reason && ` · ${detail.reason}`}
          </span>
        </p>
        {failed}
      </div>
    );
  // The plan it proposed on leaving plan mode: while it waits, the reader's panel shows it
  // whole with its answers, so here it is only named; afterwards it stays, folded.
  if (detail.kind === "plan") {
    const waits = tool.state === "running";
    return (
      <section
        aria-label={tx("Plan proposed")}
        className="tone-plan tone min-w-0 max-w-[min(100%,76em)] rounded-md text-[0.86em]"
      >
        <header
          className={`flex min-w-0 items-baseline gap-2 px-2.5 py-1 ${waits ? "" : "tone-head"}`}
        >
          <span className="tone-ink shrink-0 translate-y-[0.1em]">
            <Icon name="flag" size={11} />
          </span>
          <span className="min-w-0 flex-1 break-words font-medium text-term-ink">
            {tx("Plan proposed")}
          </span>
          <span className="tone-ink shrink-0 text-[0.92em]">
            {waits
              ? tx("waits for your answer")
              : tool.state === "ok"
                ? tx("approved", { ctx: "plan" })
                : tx("not approved")}
          </span>
        </header>
        {!waits && (
          <div className="min-w-0 px-2.5 py-1.5 text-[1.16em]">
            <Folded long={isLong(detail.text)}>
              <ReadingText text={detail.text} />
            </Folded>
          </div>
        )}
      </section>
    );
  }
  const head = CARD[detail.kind];
  const title = "title" in detail ? detail.title : "";
  return (
    <section
      aria-label={title ? tx("{label}: {title}", { label: head.label, title }) : head.label}
      className={`${tool.state === "error" ? "tone-bad" : head.tone} tone min-w-0 rounded-md text-[0.86em] ${
        detail.kind === "compare" ? "max-w-[min(100%,76em)]" : "max-w-[min(100%,54em)]"
      }`}
    >
      <header className="tone-head flex min-w-0 items-baseline gap-2 px-2.5 py-1">
        <span className="tone-ink shrink-0 translate-y-[0.1em]">
          <Icon name={head.icon} size={11} />
        </span>
        <span className="min-w-0 flex-1 break-words font-medium text-term-ink">
          {title || head.label}
        </span>
        {title && <span className="tone-ink shrink-0 text-[0.92em]">{head.label}</span>}
      </header>
      <div className="min-w-0 px-2.5 py-1.5">
        {detail.kind === "tasks" ? (
          <TaskList detail={detail} />
        ) : detail.kind === "compare" ? (
          <CompareTable detail={detail} />
        ) : detail.kind === "cards" ? (
          <CardList detail={detail} />
        ) : detail.kind === "draft" ? (
          <Draft detail={detail} />
        ) : (
          <LinkList detail={detail} />
        )}
        {failed}
      </div>
    </section>
  );
}
