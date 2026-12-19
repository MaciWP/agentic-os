import { type Context, Hono } from "hono";
import { z } from "zod";
import { CrewInput, DecideInput, PostInput, ProposalInput, Role } from "../../../shared/crews.ts";
import { log } from "../../log.ts";
import { body, identity } from "../coordination/identity.ts";
import { CoordinationError } from "../coordination/store.ts";
import type { Terminals } from "../terminals/contract.ts";
import type { Crews } from "./service.ts";

// `since`: the room post after which to read; `paths=1` gives pasted images as file paths.
const ViewQuery = z.object({
  since: z.string().min(1).max(200).optional(),
  paths: z.enum(["0", "1"]).optional(),
});

const logger = log("crews");
// The posts the user marks "Done" at once: "Clear all" sends every one that waits.
const DoneInput = z.object({ posts: z.array(z.string().min(1).max(100)).min(1).max(500) });

// /api/crews (docs/adr/0017-crews.md). The user, or an agent of no crew, launches; the user
// decides and stops; the crew's
// agents post in its room and its lead proposes. `x-aos-agent-id` is attribution, not
// authentication (ADR 0010): refusing it on the user's routes stops an agent's own `aos`
// call from approving for the user, nothing more.
export function crewRoutes({
  crews,
  terminals,
}: {
  crews: Crews;
  terminals: Pick<Terminals, "get">;
}) {
  const who = identity(terminals);
  const user = (c: Context) => who.user(c, "Only the user does this, in the crew's room");
  const agent = async (c: Context) => {
    const id = await who.actor(c);
    if (id === "user") throw new CoordinationError("unknown_agent", "an agent's own call", 403);
    return id;
  };
  return (
    new Hono()
      // The user, or an agent of no crew (`aos crew launch` in its terminal). A crew's own agent
      // proposes members in its room instead, for the user to approve.
      .post("/", async (c) => {
        const from = await who.actor(c);
        // A crew's agent, or one it started (its parent chain), never launches a crew: the
        // user approves what a crew grows into. Cooperative, as the identity is (ADR 0010).
        for (let id: string | null | undefined = from, n = 0; id && id !== "user" && n < 8; n++) {
          if (crews.crewOf(id))
            throw new CoordinationError(
              "user_approval_required",
              "An agent of a crew proposes in its room: aos crew propose",
              403,
            );
          id = (await terminals.get(id))?.parent;
        }
        const crew = await crews.launch(await body(c, CrewInput));
        if (from !== "user")
          logger.info("crew launched by an agent", { crew: crew.id, agent: from });
        return c.json(crew, 201);
      })
      .get("/", async (c) => c.json(await crews.summaries()))
      // Declared before /:id so "self" is never read as a crew id.
      .get("/self", async (c) => c.json(crews.self(await agent(c))))
      .get("/:id", async (c) => {
        const q = ViewQuery.safeParse(c.req.query());
        if (!q.success)
          throw new CoordinationError("bad_request", "since: a post id; paths: 1", 400);
        return c.json(await crews.view(c.req.param("id"), q.data.since, q.data.paths === "1"));
      })
      .post("/:id/retry", async (c) => {
        await user(c);
        return c.json(await crews.retry(c.req.param("id")));
      })
      // Starts again a slot that may have started: only after the user checked the terminals.
      .post("/:id/slots/:role/restart", async (c) => {
        await user(c);
        const role = Role.safeParse(c.req.param("role"));
        if (!role.success) throw new CoordinationError("bad_request", "not a role", 400);
        return c.json(await crews.restart(c.req.param("id"), role.data));
      })
      // The user's controls on one member: close it, start it again, or take it out.
      .post("/:id/slots/:role/:action{stop|relaunch|remove}", async (c) => {
        await user(c);
        const role = Role.safeParse(c.req.param("role"));
        if (!role.success) throw new CoordinationError("bad_request", "not a role", 400);
        const id = c.req.param("id");
        const action = c.req.param("action");
        return c.json(
          action === "stop"
            ? await crews.stopMember(id, role.data)
            : action === "relaunch"
              ? await crews.relaunch(id, role.data)
              : await crews.removeMember(id, role.data),
        );
      })
      .post("/:id/done", async (c) => {
        await user(c);
        return c.json(crews.done(c.req.param("id"), (await body(c, DoneInput)).posts));
      })
      .post("/:id/posts", async (c) => {
        const from = await who.actor(c);
        return c.json(await crews.post(c.req.param("id"), from, await body(c, PostInput)), 201);
      })
      .post("/:id/proposals", async (c) => {
        const from = await agent(c);
        return c.json(
          await crews.propose(c.req.param("id"), from, await body(c, ProposalInput)),
          201,
        );
      })
      .post("/:id/proposals/:post", async (c) => {
        await user(c);
        return c.json(
          await crews.decide(c.req.param("id"), c.req.param("post"), await body(c, DecideInput)),
        );
      })
      .post("/:id/stop", async (c) => {
        await user(c);
        return c.json(await crews.stop(c.req.param("id")));
      })
  );
}
