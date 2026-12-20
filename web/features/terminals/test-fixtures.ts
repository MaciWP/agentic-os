import type { TerminalInfo } from "./queries.ts";

// Bun has no FileReader; uploads read each file or piece as a data URL with it.
globalThis.FileReader ??= class {
  result = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
      this.onload?.();
    });
  }
} as unknown as typeof FileReader;

// A terminal for component tests; only what a test sets differs.
export const terminal = (over: Partial<TerminalInfo>): TerminalInfo => ({
  id: "t1",
  harness: "claude",
  location: "app",
  cwd: "/work/repo",
  ticket: null,
  name: null,
  env: null,
  action: null,
  state: "running",
  exitCode: null,
  signal: null,
  error: null,
  overflowed: false,
  attached: false,
  activity: "idle",
  lastOutputAt: null,
  pid: null,
  startedAt: "2026-10-01T08:00:00Z",
  endedAt: null,
  ...over,
});
