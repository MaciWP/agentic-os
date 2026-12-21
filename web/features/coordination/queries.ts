import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Consultation, MessageRecord } from "../../../shared/coordination.ts";
import { api, mutate, unwrap } from "../../api.ts";
import { t } from "../../i18n.ts";
import { money, tokenText } from "../usage/queries.ts";

const load = async () => unwrap(await api.api.coordination.$get());
export type Summary = Awaited<ReturnType<typeof load>>;
export function useCoordination() {
  return useQuery({
    queryKey: ["coordination"],
    queryFn: load,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
export function useCapabilities() {
  return useQuery({
    queryKey: ["coordination", "capabilities"],
    queryFn: async () => unwrap(await api.api.coordination.capabilities.$get()),
    staleTime: 60_000,
  });
}
export function useConsultation(id: string) {
  return useQuery({
    queryKey: ["coordination", "consultation", id],
    enabled: Boolean(id),
    queryFn: async () =>
      Consultation.parse(
        await unwrap(await api.api.coordination.consultations[":id"].$get({ param: { id } })),
      ),
  });
}
export function useMessage(id: string) {
  return useQuery({
    queryKey: ["coordination", "message", id],
    enabled: Boolean(id),
    queryFn: async () =>
      MessageRecord.parse(
        await unwrap(await api.api.coordination.messages[":id"].$get({ param: { id } })),
      ),
  });
}
export function useCoordAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      path,
      method = "POST",
      body = {},
    }: {
      path: string;
      method?: "POST" | "DELETE";
      body?: unknown;
    }) => mutate<unknown>(`/api/coordination${path}`, method, body),
    onSettled: () => client.invalidateQueries({ queryKey: ["coordination"] }),
  });
}
// Some releases of a batch failed while the rest went through: how many, and the first reason.
export class PartialRelease extends Error {
  constructor(
    readonly failed: number,
    readonly total: number,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}
// Several releases at once, each through the one-reservation DELETE: every one is tried, and
// the list refreshes once.
export function useReleaseMany() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      const results = await Promise.allSettled(
        ids.map((id) => mutate<unknown>(`/api/coordination/reservations/${id}`, "DELETE", {})),
      );
      const failed = results.filter((r) => r.status === "rejected");
      if (failed[0]) throw new PartialRelease(failed.length, ids.length, failed[0].reason);
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["coordination"] }),
  });
}
export const STATE: Record<string, string> = {
  preparing: t("Preparing snapshot"),
  pending: t("Pending approval"),
  approved: t("Approved"),
  running: t("Running"),
  finished: t("Finished"),
  failed: t("Failed"),
  cancelled: t("Cancelled"),
  queued: t("Pending"),
  succeeded: t("Completed"),
  timed_out: t("Timed out"),
  interrupted: t("Interrupted", { ctx: "status" }),
  delivering: t("Delivering"),
  delivered: t("Delivered"),
  answered: t("Answered", { ctx: "status" }),
  uncertain: t("Delivery uncertain"),
  active: t("Active"),
  orphaned: t("Orphaned"),
  lost: t("Lost"),
  exited: t("Exited"),
};

// A reservation's place under its project: the path relative to the root, or the whole path when
// it is not under it.
export const relPath = (r: { root: string; path: string }) => {
  const base = r.root.replace(/\/+$/, "");
  return r.path.startsWith(`${base}/`) ? r.path.slice(base.length + 1) : r.path;
};

export type PathNode<T> = { name: string; dirs: PathNode<T>[]; files: { name: string; item: T }[] };

// Paths as a folder tree, sorted by name. A folder that holds only one folder joins it
// ("src/features/"), so a deep path costs one row, not one per segment.
export function pathTree<T extends { root: string; path: string }>(items: T[]): PathNode<T> {
  const top: PathNode<T> = { name: "", dirs: [], files: [] };
  for (const item of items) {
    const rel = relPath(item);
    if (rel === item.path) {
      top.files.push({ name: rel, item });
      continue;
    }
    const parts = rel.split("/").filter(Boolean);
    let node = top;
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.find((d) => d.name === part);
      if (!next) {
        next = { name: part, dirs: [], files: [] };
        node.dirs.push(next);
      }
      node = next;
    }
    node.files.push({ name: parts.at(-1) ?? rel, item });
  }
  const tidy = (node: PathNode<T>): PathNode<T> => {
    let n = node;
    while (n.name && n.files.length === 0 && n.dirs.length === 1) {
      const [only] = n.dirs as [PathNode<T>];
      n = { ...only, name: `${n.name}/${only.name}` };
    }
    return {
      ...n,
      dirs: n.dirs.map(tidy).sort((a, b) => a.name.localeCompare(b.name)),
      files: n.files.toSorted((a, b) => a.name.localeCompare(b.name)),
    };
  };
  return tidy(top);
}

type Thread<M> = { id: string; messages: M[]; last: M };

// Messages by thread, each oldest first, the threads by their latest message, newest first.
export function groupThreads<M extends { threadId: string; createdAt: string }>(
  messages: M[],
): Thread<M>[] {
  const by = new Map<string, M[]>();
  for (const m of messages) by.set(m.threadId, [...(by.get(m.threadId) ?? []), m]);
  return [...by.entries()]
    .map(([id, list]) => {
      const sorted = list.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
      return { id, messages: sorted, last: sorted.at(-1) as M };
    })
    .sort((a, b) => b.last.createdAt.localeCompare(a.last.createdAt));
}

// Whom the user writes to from a thread, and the message the send answers. The store takes a
// reply only to a message sent to the user by that same recipient; any other send starts a new
// thread.
export function replyTarget<M extends { id: string; from: string; to: string }>(
  messages: M[],
): { to: string; replyTo?: string } {
  const toUser = messages.findLast((m) => m.to === "user");
  if (toUser) return { to: toUser.from, replyTo: toUser.id };
  const other = messages.findLast((m) => m.from !== "user") ?? messages.at(-1);
  return { to: other ? (other.from === "user" ? other.to : other.from) : "" };
}

const count = z.number().nonnegative().optional().catch(undefined);
// What a harness reports about one answer: Claude its tokens by kind and its own price, Codex its
// tokens with the cached part of the input. Anything else in the record is left out.
const AnswerUsage = z.object({
  total_cost_usd: count,
  input_tokens: count,
  cache_read_input_tokens: count,
  cache_creation_input_tokens: count,
  cached_input_tokens: count,
  output_tokens: count,
  reasoning_output_tokens: count,
});

// The cost and tokens of one answer as the harness reported them, in Usage's words; no total
// across kinds, and a cost only when the harness gave one.
export function usageFacts(usage: Record<string, unknown> | null): string[] {
  if (!usage) return [];
  const u = AnswerUsage.parse(usage);
  const part = (n: number | undefined, label: string) =>
    n === undefined ? [] : [`${label} ${tokenText(n)}`];
  return [
    ...(u.total_cost_usd === undefined ? [] : [money(u.total_cost_usd)]),
    ...part(u.input_tokens, t("input")),
    ...part(u.cached_input_tokens, t("cached")),
    ...part(u.cache_read_input_tokens, t("cache read")),
    ...part(u.cache_creation_input_tokens, t("cache write")),
    ...part(u.output_tokens, t("output")),
    ...part(u.reasoning_output_tokens, t("reasoning")),
  ];
}
