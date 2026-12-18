import { expect, test } from "bun:test";
import { queueOf, queueWakes, STALE_CLAIM_MS, staleClaims } from "./crew-queue.ts";

let seq = 0;
const post = (fromRole: string, text: string, kind: "post" | "proposal" = "post") => ({
  id: `p${++seq}`,
  fromRole,
  kind,
  text,
  createdAt: new Date(Date.UTC(2026, 11, 14, 10, seq)).toISOString(),
});
const QUEUE = post(
  "lead",
  [
    "@all **The queue.**",
    "Q1 @web Build the form.",
    "- **Q2** @api Add the route after Q1",
    "* Q3: @api Write the client after Q1, Q2.",
    "See Q4 @web in passing",
    "Q5 web no mention",
  ].join("\n"),
);
const wakes = (...a: Parameters<typeof queueWakes>) =>
  queueWakes(...a).map((i) => `${i.n}@${i.role}`);
const states = (items: ReturnType<typeof queueOf>) =>
  Object.fromEntries([...items.values()].map((i) => [i.n, i.state]));

test("the lead's queue lines define items with their roles and dependencies", () => {
  const items = queueOf([QUEUE], "lead");
  expect([...items.values()].map(({ n, role, after }) => ({ n, role, after }))).toEqual([
    { n: 1, role: "web", after: [] },
    { n: 2, role: "api", after: [1] },
    { n: 3, role: "api", after: [1, 2] },
  ]);
  // A member's queue-shaped line defines nothing; a later lead line changes the item.
  const more = queueOf(
    [QUEUE, post("web", "Q9 @web mine"), post("lead", "@all\nQ1 @ux Build the form.")],
    "lead",
  );
  expect(more.has(9)).toBe(false);
  expect(more.get(1)?.role).toBe("ux");
});

test("markers move items only when their author may move them", () => {
  const posts = [
    QUEUE,
    post("api", "@lead **Taking Q1.**"), // not its role
    post("web", "@lead **Taking Q1.**\nFiles: web/form.tsx\nCheck: bun test web/form.test.tsx"),
    post("api", "@lead **Q1 done.**"), // not its role
    post("api", "@lead **Taking Q2.**"), // not ready: Q1 is not accepted yet
  ];
  expect(states(queueOf(posts, "lead"))).toEqual({ 1: "claimed", 2: "open", 3: "open" });
  expect(queueOf(posts, "lead").get(1)?.claim?.post).toBe(posts[2]?.id);
  // A marker quoted inside a sentence moves nothing; one after a bullet does.
  posts.push(post("web", "@lead I post `**Q1 done.**` once the check passes."));
  posts.push(post("lead", "@web As agreed, **Q1 accepted.** comes after your check."));
  expect(queueOf(posts, "lead").get(1)?.state).toBe("claimed");
  posts.push(post("web", "- @lead **Q1 done.**"), post("web", "@lead **Q1 accepted.**"));
  expect(queueOf(posts, "lead").get(1)?.state).toBe("done");
  posts.push(post("lead", "@web **Q1 reopened.** The label is missing."));
  expect(queueOf(posts, "lead").get(1)?.state).toBe("claimed");
  posts.push(post("lead", "@api **Q1 accepted.** **Q2 dropped.**"));
  expect(states(queueOf(posts, "lead"))).toEqual({ 1: "accepted", 2: "dropped", 3: "open" });
  // A dropped item stays dropped; a card of the lead's moves nothing.
  posts.push(post("api", "@lead **Taking Q2.**"), post("lead", "**Q3 dropped.**", "proposal"));
  expect(states(queueOf(posts, "lead"))).toEqual({ 1: "accepted", 2: "dropped", 3: "open" });
});

test("a post wakes the roles whose items it makes ready, unless they hold a claim", () => {
  // The queue itself: Q1 is ready at once, Q2 and Q3 wait on Q1.
  expect(wakes([], QUEUE, "lead")).toEqual(["1@web"]);
  const claimed = [QUEUE, post("web", "@lead **Taking Q1.**")];
  // The member's own done frees nothing: Q2 waits for the lead's accept.
  const done = post("web", "@lead **Q1 done.**");
  expect(wakes(claimed, done, "lead")).toEqual([]);
  expect(wakes([...claimed, done], post("lead", "@web **Q1 accepted.**"), "lead")).toEqual([
    "2@api",
  ]);
  // A role already working on a claimed item is not woken for the next one.
  const busy = [
    ...claimed,
    done,
    post("lead", "@lead\nQ6 @api Other work."),
    post("api", "@lead **Taking Q6.**"),
  ];
  expect(wakes(busy, post("lead", "@web **Q1 accepted.**"), "lead")).toEqual([]);
  // An item that was ready before wakes nobody again, and the author is never woken.
  expect(wakes([QUEUE], post("lead", "@web **Still on it?**"), "lead")).toEqual([]);
  expect(wakes([], post("lead", "@all\nQ1 @lead Plan it."), "lead")).toEqual([]);
});

test("a stale claim reminds the member once, then tells the lead once", () => {
  const items = queueOf([QUEUE, post("web", "@lead **Taking Q1.**")], "lead");
  const at = Date.parse(items.get(1)?.claim?.at ?? "");
  const sent = new Map<string, number>();
  const run = (now: number, idle: number | null, held = false) =>
    staleClaims(
      items,
      now,
      () => idle,
      (p, s) => sent.get(`${p}:${s}`) ?? null,
      () => held,
    ).map((c) => `${c.item.n}:${c.step}`);
  const claim = items.get(1)?.claim?.post;
  expect(run(at + STALE_CLAIM_MS, null)).toEqual([]); // working, or cannot tell
  expect(run(at + STALE_CLAIM_MS - 1, at)).toEqual([]); // not long enough
  expect(run(at + STALE_CLAIM_MS, at, true)).toEqual([]); // waits on the user
  expect(run(at + STALE_CLAIM_MS, at)).toEqual(["1:member"]);
  sent.set(`${claim}:member`, at + STALE_CLAIM_MS);
  expect(run(at + 2 * STALE_CLAIM_MS - 1, at)).toEqual([]);
  // Worked after the reminder and went quiet again only now: not yet.
  expect(run(at + 2 * STALE_CLAIM_MS, at + 2 * STALE_CLAIM_MS - 1)).toEqual([]);
  expect(run(at + 2 * STALE_CLAIM_MS, at)).toEqual(["1:lead"]);
  sent.set(`${claim}:lead`, at + 2 * STALE_CLAIM_MS);
  expect(run(at + 9 * STALE_CLAIM_MS, at)).toEqual([]);
  // A done item is never stale.
  const closed = queueOf(
    [QUEUE, post("web", "@lead **Taking Q1.**"), post("web", "@lead **Q1 done.**")],
    "lead",
  );
  expect(
    staleClaims(
      closed,
      at + 9 * STALE_CLAIM_MS,
      () => at,
      () => null,
      () => false,
    ),
  ).toEqual([]);
});
