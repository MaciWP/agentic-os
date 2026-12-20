import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { SessionsUsage as SessionsUsageType } from "../../../server/features/usage/types.ts";
import { type CrewInput, CrewSummary, CrewView, type DecideInput } from "../../../shared/crews.ts";
import { api, mutate, unwrap } from "../../api.ts";
import { t } from "../../i18n.ts";
import { pollEvery } from "../../poll.ts";
import { whenDeck } from "../terminals/decks.ts";
import { setCrewMembers } from "./selection.ts";

export type { CrewView };
export type RoomPostView = CrewView["posts"][number];
export type MemberView = CrewView["members"][number];

// Under "coordination": the crew store publishes that topic, so a post, a delivery mark or a
// launch reads the room again (ADR 0013, events by topic root).
const crewKey = (id: string) => ["coordination", "crew", id] as const;

export function useCrew(id: string) {
  return useQuery({
    queryKey: crewKey(id),
    queryFn: async (): Promise<CrewView> =>
      CrewView.parse(await unwrap(await api.api.crews[":id"].$get({ param: { id } }))),
  });
}

// The live crews and what waits on the user in each, for the Deck list and the alerts.
export function useCrews() {
  return useQuery({
    queryKey: ["coordination", "crews"],
    // Who belongs to which crew changes with the same read, before any page sees the list.
    queryFn: async (): Promise<CrewSummary[]> => {
      const crews = CrewSummary.array().parse(await unwrap(await api.api.crews.$get()));
      setCrewMembers(crews);
      return crews;
    },
  });
}

// The answer of GET /api/usage/sessions, checked at the boundary (server/features/usage/types.ts).
const UsageLine = z.object({
  key: z.string(),
  calls: z.number(),
  tokens: z.object({
    input: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    output: z.number(),
  }),
  cost: z.number().nullable(),
  unpricedTokens: z.number(),
  longCalls: z.number(),
  saved: z.number().nullable(),
});
const SessionsUsage = z.object({
  total: UsageLine,
  sessions: z.array(UsageLine.extend({ agents: z.array(UsageLine) })),
}) satisfies z.ZodType<SessionsUsageType>;

// What the crew's sessions spent. Outside "coordination", so a post does not read it again.
export function useCrewUsage(crew: Pick<CrewView, "id" | "createdAt" | "members">) {
  const ids = crew.members.flatMap((m) => m.sessions);
  return useQuery({
    queryKey: ["usage", "crew", crew.id, ids.join(",")],
    enabled: ids.length > 0,
    // Polled every 5 minutes: each read may run an ingest (ensureFresh, 60 s), so a faster poll
    // would run one a minute while the room is open.
    refetchInterval: pollEvery(300_000, 2),
    queryFn: async () =>
      SessionsUsage.parse(
        await unwrap(
          await api.api.usage.sessions.$get({
            query: { ids: ids.join(","), from: crew.createdAt },
          }),
        ),
      ),
  });
}

// The room's post in flight, by crew: a remounted box still sees it and does not send twice.
export const crewPostKey = (id: string) => ["crew-post", id];

export function useCrewActions(id: string) {
  const client = useQueryClient();
  const path = `/api/crews/${encodeURIComponent(id)}`;
  const settle = () => client.invalidateQueries({ queryKey: crewKey(id) });
  return {
    post: useMutation({
      mutationKey: crewPostKey(id),
      mutationFn: (p: { requestId: string; text: string; replyTo?: string }) =>
        mutate(`${path}/posts`, "POST", p),
      onSettled: settle,
    }),
    decide: useMutation({
      mutationFn: ({ post, ...d }: DecideInput & { post: string }) =>
        mutate<Pick<RoomPostView, "decision">>(
          `${path}/proposals/${encodeURIComponent(post)}`,
          "POST",
          d,
        ),
      onSettled: settle,
    }),
    retry: useMutation({ mutationFn: () => mutate(`${path}/retry`, "POST"), onSettled: settle }),
    // A slot that may have started, started again once the user checked the terminals.
    restart: useMutation({
      mutationFn: (role: string) =>
        mutate(`${path}/slots/${encodeURIComponent(role)}/restart`, "POST"),
      onSettled: settle,
    }),
    // The user's controls on one member: close it, start it again, or take it out of the crew.
    member: useMutation({
      mutationFn: ({ role, action }: { role: string; action: "stop" | "relaunch" | "remove" }) =>
        mutate(`${path}/slots/${encodeURIComponent(role)}/${action}`, "POST"),
      onSettled: settle,
    }),
    // Posts to the user marked handled: they stop waiting, nothing is said in the room.
    done: useMutation({
      mutationFn: (posts: string[]) => mutate<{ done: number }>(`${path}/done`, "POST", { posts }),
      onSettled: settle,
    }),
    stop: useMutation({ mutationFn: () => mutate(`${path}/stop`, "POST"), onSettled: settle }),
    // Esc to every running member: their turns stop, the terminals stay.
    interrupt: useMutation({
      mutationFn: (ids: string[]) => mutate("/api/terminals/interrupt", "POST", { ids }),
    }),
  };
}

// The caller opens the crew's Deck from `mutate(input, { onSuccess })`, which TanStack skips once
// the dialog is gone: a launch the user left does not pull the page to its Deck later.
export function useLaunchCrew() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: CrewInput) =>
      CrewView.parse(await mutate<unknown>("/api/crews", "POST", input)),
    // The server made the crew's Deck: it opens once this browser has it, or the grid falls
    // back to the open Deck. Ten seconds without it is an error the dialog shows.
    onSuccess: async (crew) => {
      client.setQueryData(crewKey(crew.id), crew);
      await client.invalidateQueries({ queryKey: ["workspace"] });
      if (!(await whenDeck(crew.id)))
        throw new Error(t("The crew started, but its Deck has not reached this page: reload it."));
    },
  });
}
