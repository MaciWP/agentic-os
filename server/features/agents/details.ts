import { z } from "zod";
import { DETAIL, type StepDetail, TASK_STATES } from "../../../shared/terminals.ts";

// What a tool call shows, for the reader to draw as its own card instead of a row that says
// nothing: the user's mods (workboard, vista, log-pose, dock) and a message to another session
// or to a crew's room. Taken from the call's input only, by the tool's full name (another MCP
// server may have a tool of the same short name), cut to DETAIL and cleaned by the caller's
// `clean` (home shortened, secrets covered). An input that does not fit gives no detail: the
// call stays the plain row it was.

type Clean = (text: string, max: number) => string;
// A detail, and the file its words are in when the call only names it (`aos … --text-file`).
export type Detailed = { detail: StepDetail; needs?: string };

const S = z.string();
const maybe = S.optional().catch(undefined);

const Workboard = z.looseObject({
  update: z.looseObject({
    tasks: z
      .array(
        z.looseObject({
          id: S,
          title: maybe,
          state: z.enum(TASK_STATES).optional().catch(undefined),
          parent: maybe,
        }),
      )
      .min(1),
  }),
});
const Compare = z.looseObject({
  kind: z.literal("compare"),
  title: S.catch(""),
  options: z.array(z.coerce.string()).min(1),
  topics: z.array(
    z.looseObject({
      name: S.catch(""),
      rows: z.array(
        z.looseObject({
          label: S.catch(""),
          values: z.array(z.coerce.string()),
          best: z.unknown().optional(),
        }),
      ),
    }),
  ),
  verdict: maybe,
});
const Cards = z.looseObject({
  kind: z.literal("cards"),
  title: S.catch(""),
  items: z.array(z.looseObject({ name: S, metric: maybe, badge: maybe, detail: maybe })).min(1),
});
const Draft = z.looseObject({
  kind: z.literal("draft"),
  title: S.catch(""),
  label: maybe,
  subject: maybe,
  body: S,
});
const Effort = z.looseObject({ effort: S, reason: S.catch("") });
const Dock = z.looseObject({
  title: S.catch(""),
  items: z
    .array(
      z.looseObject({
        label: S,
        kind: S.catch(""),
        path: maybe,
        href: maybe,
        cwd: maybe,
        line: z.number().optional().catch(undefined),
      }),
    )
    .min(1),
});
const Send = z.looseObject({ to: maybe, recipient: maybe, message: maybe, content: maybe });

const some = (text: string | undefined) => (text ? { text } : undefined);

function vista(input: unknown, clean: Clean): StepDetail | undefined {
  const cell = (text: string) => clean(text, DETAIL.cell);
  const compare = Compare.safeParse(input);
  if (compare.success) {
    const { title, options, topics, verdict } = compare.data;
    let left = DETAIL.rows;
    return {
      kind: "compare",
      title: cell(title),
      options: options.slice(0, 6).map(cell),
      topics: topics.flatMap((t) => {
        const rows = t.rows.slice(0, left);
        left -= rows.length;
        if (!rows.length) return [];
        return {
          name: cell(t.name),
          rows: rows.map((r) => {
            // The best value by its index, or by the value itself.
            const at = typeof r.best === "number" ? r.best : r.values.indexOf(String(r.best));
            const best = Number.isInteger(at) && at >= 0 && at < r.values.length ? at : undefined;
            return {
              label: cell(r.label),
              values: r.values.slice(0, 6).map(cell),
              ...(best !== undefined && best < 6 ? { best } : {}),
            };
          }),
        };
      }),
      ...(verdict ? { verdict: clean(verdict, DETAIL.chars) } : {}),
    };
  }
  const cards = Cards.safeParse(input);
  if (cards.success)
    return {
      kind: "cards",
      title: cell(cards.data.title),
      items: cards.data.items.slice(0, DETAIL.rows).map((i) => ({
        name: cell(i.name),
        ...(i.metric ? { metric: cell(i.metric) } : {}),
        ...(i.badge ? { badge: cell(i.badge) } : {}),
        ...(i.detail ? { detail: clean(i.detail, DETAIL.cell * 2) } : {}),
      })),
    };
  const draft = Draft.safeParse(input);
  if (draft.success)
    return {
      kind: "draft",
      title: cell(draft.data.title),
      ...(draft.data.label ? { label: cell(draft.data.label) } : {}),
      ...(draft.data.subject ? { subject: cell(draft.data.subject) } : {}),
      body: clean(draft.data.body, DETAIL.chars),
    };
  return undefined;
}

// `aos message send <recipient>` and `aos room post`, as agents write them in a Bash call.
const AOS =
  /(?:^|[\s;&|(])(?:\S*\/)?aos\s+(?:message\s+send\s+("[^"]*"|'[^']*'|\S+)|(room\s+post))(?=\s)/;
const QUOTED = /--text\s+(?:"((?:[^"\\]|\\[\s\S])*)"|'([^']*)')/;
const HEREDOC = /<<-?\s*["']?(\w+)["']?[^\n]*\n([\s\S]*?)\n[ \t]*\1(?=\s|\)|"|$)/;
const TEXT_FILE = /--text-file\s+("[^"]*"|'[^']*'|\S+)/;
const unquote = (v: string) => v.replace(/^(["'])([\s\S]*)\1$/, "$2");

function aosMessage(command: string, clean: Clean): Detailed | undefined {
  const m = AOS.exec(command);
  if (!m) return undefined;
  const rest = command.slice(m.index);
  const head = {
    kind: "message" as const,
    via: m[2] ? ("room" as const) : ("session" as const),
    to: m[2] ? "" : clean(unquote(m[1] ?? ""), DETAIL.cell),
  };
  // The words: a heredoc of the same command (the file it writes, or stdin), else the quoted
  // text, else a file written earlier in the turn, which the caller looks for.
  const file = TEXT_FILE.exec(rest)?.[1];
  const quoted = QUOTED.exec(rest);
  const literal = quoted ? (quoted[1]?.replace(/\\(["\\$`])/g, "$1") ?? quoted[2] ?? "") : "";
  const heredoc = HEREDOC.exec(command)?.[2];
  const body = file || literal.startsWith("$(") ? heredoc : literal;
  if (body?.trim()) return { detail: { ...head, text: clean(body.trim(), DETAIL.chars) } };
  const path = file && unquote(file);
  return {
    detail: { ...head, text: "" },
    ...(path && path !== "-" && !path.includes("$") ? { needs: path } : {}),
  };
}

const PlanInput = z.object({ plan: z.string() });

export function detailOf(name: string, input: unknown, clean: Clean): Detailed | undefined {
  const cell = (text: string) => clean(text, DETAIL.cell);
  if (name === "mcp__workboard__progress") {
    const r = Workboard.safeParse(input);
    if (!r.success) return undefined;
    const { tasks } = r.data.update;
    return {
      detail: {
        kind: "tasks",
        tasks: tasks.slice(0, DETAIL.rows).map((t) => ({
          id: cell(t.id),
          title: cell(t.title ?? ""),
          ...(t.state ? { state: t.state } : {}),
          ...(t.parent ? { parent: cell(t.parent) } : {}),
        })),
        ...(tasks.length > DETAIL.rows ? { more: tasks.length - DETAIL.rows } : {}),
      },
    };
  }
  if (name === "ExitPlanMode") {
    const r = PlanInput.safeParse(input);
    return r.success && r.data.plan.trim()
      ? { detail: { kind: "plan", text: clean(r.data.plan, DETAIL.plan) } }
      : undefined;
  }
  if (name === "mcp__vista__show") {
    const detail = vista(input, clean);
    return detail && { detail };
  }
  if (name === "mcp__log-pose__set") {
    const r = Effort.safeParse(input);
    return r.success
      ? { detail: { kind: "effort", effort: cell(r.data.effort), reason: cell(r.data.reason) } }
      : undefined;
  }
  if (name === "mcp__dock__actions") {
    const r = Dock.safeParse(input);
    if (!r.success) return undefined;
    return {
      detail: {
        kind: "links",
        title: cell(r.data.title),
        items: r.data.items.slice(0, DETAIL.rows).map((i) => {
          const where = i.path ?? i.href ?? i.cwd;
          const target = where && `${where}${i.path && i.line ? `:${i.line}` : ""}`;
          return {
            label: cell(i.label),
            kind: cell(i.kind),
            ...(target ? { target: cell(target) } : {}),
          };
        }),
      },
    };
  }
  if (name === "SendMessage") {
    const r = Send.safeParse(input);
    const to = r.success ? (r.data.to ?? r.data.recipient) : undefined;
    if (!r.success || !to) return undefined;
    const said = some(r.data.message ?? r.data.content);
    return {
      detail: {
        kind: "message",
        via: "session",
        to: cell(to),
        text: said ? clean(said.text, DETAIL.chars) : "",
      },
    };
  }
  if (name === "Bash") {
    const command = z.looseObject({ command: S }).safeParse(input);
    return command.success ? aosMessage(command.data.command, clean) : undefined;
  }
  return undefined;
}

// What a Write call wrote, for the message that names its file as its words later in the turn.
export function writtenBy(
  name: string,
  input: unknown,
  clean: Clean,
): { path: string; text: string } | undefined {
  if (name !== "Write") return undefined;
  const r = z.looseObject({ file_path: S, content: S }).safeParse(input);
  return r.success
    ? { path: r.data.file_path, text: clean(r.data.content.trim(), DETAIL.chars) }
    : undefined;
}
