import type { RoomPost } from "./crews.ts";

// A crew's numbered queue as its room builds it (docs/adr/0017-crews.md, "The queue"). The
// lead's lines `Q<n> @<role> <task>`, ending in `after Q<m>, Q<k>` when the item waits on
// others, define items; a later line with the same number changes it. Bold markers move them:
// the item's role posts `**Taking Q<n>.**` and `**Q<n> done.**`; the lead posts
// `**Q<n> accepted.**`, `**Q<n> reopened.**` and `**Q<n> dropped.**`. Only posts count, never
// the app's own lines or cards.
export type ItemState = "open" | "claimed" | "done" | "accepted" | "dropped";
export type QueueItem = {
  n: number;
  role: string;
  after: number[];
  state: ItemState;
  // The post that claimed or reopened it last, while it is claimed.
  claim?: { post: string; at: string };
};
type QueuePost = Pick<RoomPost, "id" | "fromRole" | "kind" | "text" | "createdAt">;

const ITEM =
  /^\s*(?:[-*]\s+)?(?:\*\*)?Q(\d{1,4})(?:\*\*)?:?\s+@([a-z][a-z0-9-]{0,23})(?![A-Za-z0-9_-])(.*)$/;
const AFTER = /\bafter\s+(Q\d{1,4}(?:\s*(?:,|and|&)\s*Q\d{1,4})*)\s*\.?\s*$/i;
// A marker opens its line (after a bullet or the roles it names) or follows another marker:
// one quoted inside a sentence ("I post `**Q1 done.**` once it passes") moves nothing.
const LEAD_IN = /^\s*(?:[-*]\s+)?(?:@[a-z][a-z0-9-]{0,23}\s+)*/;
const MARK = /\*\*(?:Taking Q(\d{1,4})|Q(\d{1,4}) (done|accepted|reopened|dropped))\.\*\*\s*/y;

function* marks(text: string) {
  for (const line of text.split("\n")) {
    MARK.lastIndex = LEAD_IN.exec(line)?.[0].length ?? 0;
    for (let m = MARK.exec(line); m; m = MARK.exec(line)) yield m;
  }
}

export function queueOf(posts: readonly QueuePost[], leadRole: string): Map<number, QueueItem> {
  const items = new Map<number, QueueItem>();
  for (const p of posts) {
    if (p.kind !== "post") continue;
    if (p.fromRole === leadRole)
      for (const line of p.text.split("\n")) {
        const m = ITEM.exec(line);
        if (!m) continue;
        const n = Number(m[1]);
        const deps = AFTER.exec(m[3] ?? "")?.[1] ?? "";
        const after = [...deps.matchAll(/Q(\d{1,4})/g)]
          .map((d) => Number(d[1]))
          .filter((d) => d !== n);
        const old = items.get(n);
        items.set(
          n,
          old
            ? { ...old, role: m[2] as string, after }
            : { n, role: m[2] as string, after, state: "open" },
        );
      }
    for (const m of marks(p.text)) {
      const item = items.get(Number(m[1] ?? m[2]));
      if (!item || item.state === "dropped") continue;
      const mark = m[1] ? "taking" : (m[3] as string);
      const own = p.fromRole === item.role;
      const byLead = p.fromRole === leadRole;
      const claim = { post: p.id, at: p.createdAt };
      if (mark === "taking" && own && ready(item, items))
        Object.assign(item, { state: "claimed", claim });
      else if (mark === "done" && own && (item.state === "open" || item.state === "claimed"))
        Object.assign(item, { state: "done", claim: undefined });
      else if (mark === "accepted" && byLead)
        Object.assign(item, { state: "accepted", claim: undefined });
      else if (
        mark === "reopened" &&
        byLead &&
        (item.state === "done" || item.state === "accepted")
      )
        Object.assign(item, { state: "claimed", claim });
      else if (mark === "dropped" && byLead)
        Object.assign(item, { state: "dropped", claim: undefined });
    }
  }
  return items;
}

// Open, and everything it waits on accepted by the lead: a member's own `done` closes an item
// nobody waits on, but only the lead's accept frees the items after it.
const ready = (item: QueueItem, items: ReadonlyMap<number, QueueItem>) =>
  item.state === "open" && item.after.every((m) => items.get(m)?.state === "accepted");

// The items a new post makes ready for a role with nothing claimed meanwhile, in queue order:
// their roles wake to take them. Never the post's author's, who has just read the room.
export function queueWakes(
  posts: readonly QueuePost[],
  post: QueuePost,
  leadRole: string,
): QueueItem[] {
  const before = queueOf(posts, leadRole);
  const after = queueOf([...posts, post], leadRole);
  const busy = new Set([...after.values()].filter((i) => i.state === "claimed").map((i) => i.role));
  return [...after.values()]
    .filter((item) => {
      const was = before.get(item.n);
      return (
        ready(item, after) &&
        !(was && ready(was, before)) &&
        !busy.has(item.role) &&
        item.role !== post.fromRole
      );
    })
    .sort((a, b) => a.n - b.n);
}

// How long a claimed item may sit with its member idle before the app reminds the member, and
// again before it tells the lead.
export const STALE_CLAIM_MS = 20 * 60_000;
export type StaleStep = "member" | "lead";
export type StaleClaim = {
  item: QueueItem & { claim: { post: string; at: string } };
  step: StaleStep;
};

// The claimed items to remind someone of now, in queue order. `idleSince`: when the role's
// terminal went quiet, null while it works or cannot tell. `sent`: when that step went out for
// that claim, null if never. `held`: the role waits on the user (a card or a post to @user).
export function staleClaims(
  items: ReadonlyMap<number, QueueItem>,
  now: number,
  idleSince: (role: string) => number | null,
  sent: (claimPost: string, step: StaleStep) => number | null,
  held: (role: string) => boolean,
): StaleClaim[] {
  const out: StaleClaim[] = [];
  for (const item of [...items.values()].sort((a, b) => a.n - b.n)) {
    const claim = item.claim;
    if (item.state !== "claimed" || !claim || held(item.role)) continue;
    const idle = idleSince(item.role);
    if (idle === null || now - Math.max(idle, Date.parse(claim.at)) < STALE_CLAIM_MS) continue;
    const reminded = sent(claim.post, "member");
    if (reminded === null) out.push({ item: { ...item, claim }, step: "member" });
    else if (now - reminded >= STALE_CLAIM_MS && sent(claim.post, "lead") === null)
      out.push({ item: { ...item, claim }, step: "lead" });
  }
  return out;
}
