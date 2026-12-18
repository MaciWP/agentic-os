import { join } from "node:path";
import { type Context, Hono } from "hono";
import type { z } from "zod";
import { AskAnswerBody, AskDoneBody, AskOpenBody } from "../../../shared/agent-asks.ts";
import { APP_ROOT } from "../../config-host.ts";
import { holdOpen } from "../../deadline.ts";
import type { Services } from "../../deps.ts";

// What `aos ask-hook` sends from a Claude agent (asks.ts), and the page's answer. The hook names
// its terminal with `x-aos-agent-id`, as every `aos` call does: local attribution, not
// authentication (ADR 0010), the same trust as a prompt sent to a terminal.

// How long the answer to a refused permission waits for Claude to leave its dialog: 0.1 s
// measured (Claude Code 2.1.327).
export const LEFT_MS = 5_000;

// A crew's agent never waits on the user in its terminal: the room is where the user decides
// (ADR 0017), and its permissions are already skipped. Its question comes back refused with the
// way to ask, so the agent goes on instead of blocking its crew: the lead with a card, a member
// through its lead (only the lead proposes).
const AOS = join(APP_ROOT, "bin", "aos");
export const crewAsk = (lead: string | null) =>
  `You are in a crew: the user does not watch your terminal. Do not use AskUserQuestion. ${
    lead === null
      ? `Ask with a card in the room: ${AOS} crew propose --ask "<question>" --option "<a>" --option "<b>" --recommend <n> --why "<context>"`
      : `Ask your lead in the room: ${AOS} room post --text "@${lead} <question, in one sentence>"`
  }, then carry on with what does not depend on the answer.`;

export function askRoutes(deps: Pick<Services, "terminals" | "asks" | "crews">) {
  const { terminals, asks, crews } = deps;
  // The running Claude terminal the hook names, or null.
  const agentOf = async (c: Context) => {
    const id = c.req.header("x-aos-agent-id");
    const t = id ? await terminals.get(id) : undefined;
    return t?.state === "running" && t.harness === "claude" ? t.id : null;
  };
  const parse = async <S extends z.ZodType>(c: Context, schema: S) =>
    schema.safeParse(await c.req.json().catch(() => null)) as z.ZodSafeParseResult<z.infer<S>>;
  const notAgent = (c: Context) =>
    c.json({ error: "unknown_agent", detail: "only a running Claude agent's hook asks" }, 403);
  return (
    new Hono()
      // Held open until the page answers or the ask ends: `{decision}`, null for none.
      .post("/", async (c) => {
        const terminal = await agentOf(c);
        if (!terminal) return notAgent(c);
        const b = await parse(c, AskOpenBody);
        if (!b.success) return c.json({ error: "bad_request", detail: b.error.issues }, 400);
        if (b.data.tool === "AskUserQuestion" && crews.crewOf(terminal)) {
          const me = crews.self(terminal);
          const message = crewAsk(me.role === me.lead ? null : me.lead);
          return c.json({ decision: { behavior: "deny", message } });
        }
        holdOpen(c.env, c.req.raw);
        return c.json({ decision: await asks.open(terminal, b.data, c.req.raw.signal) });
      })
      .post("/done", async (c) => {
        const terminal = await agentOf(c);
        if (!terminal) return notAgent(c);
        const b = await parse(c, AskDoneBody);
        if (!b.success) return c.json({ error: "bad_request", detail: b.error.issues }, 400);
        asks.done(terminal, b.data);
        return c.json({ ok: true });
      })
      .post("/:id/answer", async (c) => {
        const b = await parse(c, AskAnswerBody);
        if (!b.success) return c.json({ error: "bad_request", detail: b.error.issues }, 400);
        const id = c.req.param("id");
        // A permission refused while its dialog is on the terminal's screen.
        const dialog = "permit" in b.data && !b.data.permit ? asks.dialogOf(id) : null;
        const result = asks.answer(id, b.data);
        if (result === "gone")
          return c.json({ error: "ask_gone", detail: "the agent is no longer asking this" }, 409);
        if (result === "invalid")
          return c.json({ error: "bad_answer", detail: "the answer does not fit the ask" }, 400);
        // `left`: Claude left that dialog, so the page may write to the terminal (what to do
        // instead). Without it the page keeps the text in the composer.
        if (!dialog) return c.json({ ok: true });
        return c.json({ ok: true, left: await asks.left(dialog, LEFT_MS, c.req.raw.signal) });
      })
  );
}
