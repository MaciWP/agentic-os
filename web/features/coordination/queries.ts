import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Consultation, MessageRecord } from "../../../shared/coordination.ts";
import { api, mutate, unwrap } from "../../api.ts";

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
export const STATE: Record<string, string> = {
  preparing: "Preparing snapshot",
  pending: "Pending approval",
  approved: "Approved",
  running: "Running",
  finished: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
  queued: "Pending",
  succeeded: "Completed",
  timed_out: "Timed out",
  interrupted: "Interrupted",
  delivering: "Delivering",
  delivered: "Delivered",
  answered: "Answered",
  uncertain: "Delivery uncertain",
  active: "Active",
  orphaned: "Orphaned",
  lost: "Lost",
  exited: "Exited",
};
export const field = "w-full min-w-0 rounded-md border border-line bg-panel px-3 py-2 text-[13px]";
