import type { Context } from "hono";
import type { z } from "zod";
import { isAgentHarness } from "../../../shared/harness-capabilities.ts";
import type { Terminals } from "../terminals/contract.ts";
import { CoordinationError } from "./store.ts";

// Who is calling: "user", or the id of the running agent terminal named by `x-aos-agent-id`
// (set by `aos` from AOS_AGENT_ID). Local attribution, not authentication (ADR 0010).
export function identity(terminals: Pick<Terminals, "get">) {
  async function actor(c: Context) {
    const id = c.req.header("x-aos-agent-id");
    if (!id) return "user";
    const t = await terminals.get(id);
    if (t?.state !== "running" || !isAgentHarness(t.harness))
      throw new CoordinationError(
        "unknown_agent",
        "identity must name a running managed harness",
        403,
      );
    return t.id;
  }
  // Refuses a call that carries an agent identity: the user's own decisions.
  async function user(c: Context, detail: string) {
    if ((await actor(c)) !== "user")
      throw new CoordinationError("user_approval_required", detail, 403);
  }
  return { actor, user };
}

// A JSON body checked against `schema`; anything else is a 400 bad_request.
export async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new CoordinationError("bad_request", parsed.error.message, 400);
  return parsed.data;
}
