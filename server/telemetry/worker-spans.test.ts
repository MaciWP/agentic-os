import { expect, test } from "bun:test";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { type ReadableSpan, TracerProvider } from "@opentelemetry/sdk-trace";
import { replaySpans } from "./worker-spans.ts";

test("a worker's spans are made again under the span that waited for it, at their own times", () => {
  const ended: ReadableSpan[] = [];
  const provider = new TracerProvider({
    spanProcessors: [
      {
        onStart() {},
        onEnd: (s: ReadableSpan) => void ended.push(s),
        forceFlush: async () => {},
        shutdown: async () => {},
      },
    ],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const tracer = provider.getTracer("test");
  trace.setGlobalTracerProvider(provider);
  try {
    const at = Date.now();
    tracer.startActiveSpan("usage.ingest", (parent) => {
      replaySpans(
        [
          { name: "usage.list", start: at - 300, end: at - 200, error: null },
          { name: "usage.read", start: at - 200, end: at - 50, error: "disk" },
        ],
        "usage",
      );
      parent.end();
    });
    const [list, read, parent] = ended;
    expect(ended.map((s) => s.name)).toEqual(["usage.list", "usage.read", "usage.ingest"]);
    expect(list?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(read?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(list?.attributes["aos.op"]).toBe("usage");
    expect(Math.round((list?.duration[1] ?? 0) / 1e6)).toBe(100);
    expect(read?.status).toMatchObject({ code: 2, message: "disk" });
  } finally {
    trace.disable();
    // No restore: getTracerProvider() is always a proxy, and registering it again would leave a
    // global provider that makes the next file's setGlobalTracerProvider a silent no-op.
    context.disable();
  }
});
