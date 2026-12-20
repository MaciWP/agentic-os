// A read that failed is asked `slowBy` times less often: a server or a worker that is down is not
// hammered, and the normal pace comes back with the first answer.
export const backoff = (ms: number, failed: boolean, slowBy = 6) => (failed ? ms * slowBy : ms);

// The same rule as a query's refetchInterval.
export const pollEvery = (ms: number, slowBy?: number) => (query: { state: { status: string } }) =>
  backoff(ms, query.state.status === "error", slowBy);
