import { Hono } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";
import { SummaryRequest } from "../../../shared/notes.ts";
import { CONVERSATION, IMAGE_LINE, sniffImage as sniff } from "../../../shared/terminals.ts";
import type { Deps } from "../../deps.ts";
import { agentCommands } from "../agents/commands.ts";
import { terminalContext } from "../agents/context-usage.ts";
import { terminalConversation, terminalImage, terminalRunning } from "../agents/conversation.ts";
import { titled } from "../agents/turns.ts";
import type { SessionSources } from "../sessions/scan.ts";
import type { TerminalInfo } from "../terminals/contract.ts";
import type { AgentSummaries } from "../usage/summary.ts";
import { agentsSnapshot, type ProcRow } from "./monitor.ts";

const ImageRef = z.object({
  line: z.string().regex(IMAGE_LINE),
  n: z.coerce.number().int().min(0).max(999),
});

// `steps=1`: the reader also wants each answer's tool calls and thinking. Never refused: a bad
// value reads as its default.
const ConversationQuery = z.looseObject({
  limit: z.coerce.number().int().min(1).max(CONVERSATION.max).optional().catch(undefined),
  steps: z.literal("1").optional().catch(undefined),
});

export function agentRoutes(
  {
    terminals,
    summaries,
    titles,
  }: Pick<Deps, "terminals"> & {
    summaries: AgentSummaries;
    // A terminal's plan titles by task id, as the workboard keeps them.
    titles?: (t: TerminalInfo) => ReadonlyMap<string, string>;
  },
  sessions: SessionSources,
  ps?: () => Promise<ProcRow[]>,
) {
  return (
    new Hono()
      .get("/", async (c) => c.json(await agentsSnapshot({ terminals, sessions, ps })))
      // What an agent terminal said, for the reader. Read only: it never attaches, so
      // the window that holds the terminal keeps it and its size.
      .get(
        "/:id/conversation",
        validator("query", (q) => ConversationQuery.parse(q)),
        async (c) => {
          const q = c.req.valid("query");
          const limit = q.limit ?? CONVERSATION.limit;
          const steps = q.steps === "1";
          const t = await terminals.get(c.req.param("id"));
          if (!t) return c.json({ error: "not_found" }, 404);
          const messages = await terminalConversation(sessions.home, t, limit, steps);
          if (!messages) return c.json({ error: "no_conversation" }, 409);
          if (!steps) return c.json({ messages });
          return c.json({
            messages: titles ? titled(messages, titles(t)) : messages,
            ...(await terminalRunning(sessions.home, t)),
            // The last `/context` it ran, for the reader's card.
            context: (await terminalContext(sessions.home, t)) ?? undefined,
          });
        },
      )
      // An image the conversation names (ConversationImage), out of the agent's transcript. Its
      // record never changes, so the browser keeps it; only this origin may embed it.
      .get("/:id/images/:line/:n", async (c) => {
        const ref = ImageRef.safeParse(c.req.param());
        if (!ref.success) return c.json({ error: "bad_request" }, 400);
        const t = await terminals.get(c.req.param("id"));
        if (!t) return c.json({ error: "not_found" }, 404);
        const image = await terminalImage(sessions.home, t, ref.data.line, ref.data.n);
        if (!image) return c.json({ error: "image_gone" }, 404);
        // The bytes must be what the block says they are, as the image history checks.
        if (sniff(image.bytes) !== image.mime) return c.json({ error: "not_an_image" }, 422);
        return c.body(new Uint8Array(image.bytes), 200, {
          "Content-Type": image.mime,
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
          "Cache-Control": "private, max-age=31536000, immutable",
        });
      })
      // What a "/" offers in a Claude terminal's reader, besides Claude's own commands: the
      // skills and custom commands of its project and of the user, by name.
      .get("/:id/commands", async (c) => {
        const t = await terminals.get(c.req.param("id"));
        if (!t) return c.json({ error: "not_found" }, 404);
        if (t.harness !== "claude") return c.json({ commands: [] });
        return c.json({ commands: await agentCommands(sessions.home, t.cwd) });
      })
      // «Summarize»: a cheap model reads what the agent said and leaves it as a Canvas note.
      .post("/:id/summary", async (c) => {
        const req = SummaryRequest.safeParse(await c.req.json().catch(() => null));
        if (!req.success)
          return c.json({ error: "bad_request", detail: req.error.issues[0]?.message ?? "" }, 400);
        const t = await terminals.get(c.req.param("id"));
        const r = await summaries.summarize(t, req.data);
        if (!("error" in r)) return c.json(r);
        const { status, ...refusal } = r;
        return c.json(refusal, status);
      })
  );
}
