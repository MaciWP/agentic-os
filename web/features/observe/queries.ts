import { useQuery } from "@tanstack/react-query";
import { UnusedList } from "../../../shared/observe/controls.ts";
import { PainsReport } from "../../../shared/observe/pain.ts";
import { QuotaView } from "../../../shared/observe/quota.ts";
import { api, unwrap } from "../../api.ts";
import { pollEvery } from "../../poll.ts";

// The server keeps each cut a minute (PAINS_TTL_MS), so a faster poll would read the same answer.
export const OBSERVE_POLL_MS = 60_000;

// Each answer is checked against its shared schema: it crosses a boundary. The page reads the
// latest cut; a past one (`?until=`) is the CLI's job (`bin/aos pains --until`).
export const usePains = () =>
  useQuery({
    queryKey: ["observe", "pains"],
    queryFn: async (): Promise<PainsReport> =>
      PainsReport.parse(await unwrap(await api.api.observe.pains.$get({ query: {} }))),
    refetchInterval: pollEvery(OBSERVE_POLL_MS),
  });

export const useQuota = () =>
  useQuery({
    queryKey: ["observe", "quota"],
    queryFn: async (): Promise<QuotaView> =>
      QuotaView.parse(await unwrap(await api.api.observe.quota.$get({ query: {} }))),
    refetchInterval: pollEvery(OBSERVE_POLL_MS),
  });

export const useUnused = () =>
  useQuery({
    queryKey: ["observe", "unused"],
    queryFn: async (): Promise<UnusedList> =>
      UnusedList.parse(await unwrap(await api.api.observe.unused.$get({ query: {} }))),
    // Week-long counts: read once a visit, never polled.
    staleTime: Number.POSITIVE_INFINITY,
  });
