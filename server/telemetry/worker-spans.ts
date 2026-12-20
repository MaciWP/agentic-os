import { trace } from "@opentelemetry/api";
import { hrTimeToMilliseconds } from "@opentelemetry/core";
import { AlwaysOnSampler, type ReadableSpan, TracerProvider } from "@opentelemetry/sdk-trace";
import { failed } from "./span.ts";

// A span made inside a worker never reaches the server's processor. The worker keeps its own and
// posts them with its answer; the server's thread makes them again under the span it holds open.

export type WorkerSpan = { name: string; start: number; end: number; error: string | null };

// In the worker, before its work: every span that ends and passes `keep` lands in the list.
export function collectSpans(keep: (name: string) => boolean): WorkerSpan[] {
  const spans: WorkerSpan[] = [];
  trace.setGlobalTracerProvider(
    new TracerProvider({
      sampler: new AlwaysOnSampler(),
      spanProcessors: [
        {
          onStart() {},
          onEnd(s: ReadableSpan) {
            if (!keep(s.name)) return;
            spans.push({
              name: s.name,
              start: hrTimeToMilliseconds(s.startTime),
              end: hrTimeToMilliseconds(s.endTime),
              error: s.status.code === 2 ? (s.status.message ?? "error") : null,
            });
          },
          forceFlush: async () => {},
          shutdown: async () => {},
        },
      ],
    }),
  );
  return spans;
}

// On the server's thread, inside the span they belong under.
export function replaySpans(spans: WorkerSpan[], op: string): void {
  const tracer = trace.getTracer("agentic-os");
  for (const s of spans) {
    const child = tracer.startSpan(s.name, { startTime: s.start, attributes: { "aos.op": op } });
    if (s.error) failed(child, s.error);
    child.end(s.end);
  }
}
