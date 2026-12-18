// One job in a worker of its own, for a route whose reads are synchronous SQLite work that would
// hold up the server's thread (the Health page, /observe). The worker posts its answer, or
// `{ error }`; a worker that has not answered within `timeoutMs` has hung, and its caller gets an
// error, not a wait.
export function runWorker<J, R extends object>(
  url: URL,
  job: J,
  { timeoutMs, what }: { timeoutMs: number; what: string },
): Promise<R> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(url.href);
    const end = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      end();
      reject(new Error(`${what} took over ${timeoutMs / 1000} s`));
    }, timeoutMs);
    worker.onmessage = ({ data }: MessageEvent<R | { error: string }>) => {
      end();
      if ("error" in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = (event) => {
      end();
      reject(new Error(event.message));
    };
    worker.postMessage(job);
  });
}
