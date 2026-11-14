import { useQuery } from "@tanstack/react-query";
import { type HealthSince, TelemetryHealth } from "../../../shared/telemetry-health.ts";
import { api, unwrap } from "../../api.ts";
import { pollEvery } from "../../poll.ts";

// The server keeps each window a minute (HEALTH_TTL_MS), so a faster poll would only read the
// same answer.
export const HEALTH_POLL_MS = 60_000;

// The answer is checked against the shared schema: it crosses a boundary.
const healthOptions = (since: HealthSince) => ({
  queryKey: ["telemetry", "health", since],
  queryFn: async (): Promise<TelemetryHealth> =>
    TelemetryHealth.parse(await unwrap(await api.api.telemetry.health.$get({ query: { since } }))),
  refetchInterval: pollEvery(HEALTH_POLL_MS),
  // The chart keeps its shape while the next window loads.
  placeholderData: (before: TelemetryHealth | undefined) => before,
});

export const useHealth = (since: HealthSince) => useQuery(healthOptions(since));
