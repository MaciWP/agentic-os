import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api.ts";
import { pollEvery } from "../../poll.ts";

// The machines this hub drives and whether each answers, for the switch and the Health page.
export const useMachines = () =>
  useQuery({
    queryKey: ["machines"],
    queryFn: async () => unwrap(await api.api.machines.$get()),
    refetchInterval: pollEvery(15_000),
  });
