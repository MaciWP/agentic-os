import { z } from "zod";
import { errorMessage } from "../../error-message.ts";

// A call is the meeting app holding the microphone: Teams 2 runs input in
// com.microsoft.teams2.modulehost from the moment the user joins until they hang up (seen on a
// real call, 2026-10-22). The helper's `probe` reads that without any grant, so the server asks
// it on a tick (paced in `CallWatcher`) instead of keeping a watcher process alive.
export const ProbeData = z.object({
  processes: z.array(z.object({ bundleId: z.string(), isRunningInput: z.boolean() })),
});

export const inCallOf = (data: unknown, prefix: string) =>
  ProbeData.parse(data).processes.some((p) => p.bundleId.startsWith(prefix) && p.isRunningInput);

export type CallPorts = {
  inCall: () => Promise<boolean>;
  // The recording running now, if any.
  running: () => { id: string; createdAt: string } | null;
  // Whether a recording was made at or after this instant (ms).
  recordedSince: (at: number) => boolean;
  // Whether a calendar meeting is about to start or on now at this instant (ms); absent, never.
  expected?: (at: number) => boolean;
  start: () => Promise<void>;
  stop: (id: string) => void;
  // Each change of the call state, for the server log.
  log?: (line: string) => void;
};

// Recording starts once a call has lasted `startMs`, so a device test or a ring does not record,
// and stops once the call let the microphone go for `stopMs`, so a short drop does not split it.
// Only a recording begun before that release stops: one started by hand outside a call stays. A
// call that already has a recording, stopped by hand, is not recorded again.
// Two meetings back to back leave the microphone free for well under a minute (28 s and 35 s
// between two Teams calls, 2026-10-23), so a short wait is what splits them. A network drop
// longer than it splits one meeting in two, which the user accepted.
// The helper is asked on every 5 s tick while a call, its release, a recording or the minute
// after the last microphone signal is live (back to back meetings leave under 40 s). With none
// of those it is asked every `nearMs` from `CALL_LEAD_MS` before a calendar meeting until its
// scheduled end, and every `idleMs` otherwise, so an unplanned call (3 of 9 recordings in 14
// days) is still seen. A meeting that overruns stays on the tick pace while the microphone is
// taken. A calendar that cannot be read counts as a meeting near, the safer pace.
export const CALL_LEAD_MS = 5 * 60_000;
// A tick may land a little early; without this slack it would push the probe a whole tick late.
const SLACK_MS = 1_000;
export const CALL_TIMING = {
  startMs: 5_000,
  stopMs: 10_000,
  nearMs: 15_000,
  idleMs: 120_000,
  graceMs: 60_000,
};

export type CallTiming = {
  startMs: number;
  stopMs: number;
  nearMs: number;
  idleMs: number;
  graceMs: number;
};

export class CallWatcher {
  private since: number | null = null;
  private released: number | null = null;
  private last = false;
  private probedAt: number | null = null;
  // The last probe that found the microphone taken.
  private heardAt: number | null = null;
  private calendarFailed = false;

  constructor(
    private readonly ports: CallPorts,
    private readonly timing: CallTiming,
  ) {}

  // How long the helper may go unasked: nothing while a call is live or just ended.
  private pace(now: number) {
    const live =
      this.last ||
      this.since !== null ||
      (this.heardAt !== null && now - this.heardAt < this.timing.graceMs) ||
      this.ports.running();
    if (live) return 0;
    return this.near(now) ? this.timing.nearMs : this.timing.idleMs;
  }

  private near(now: number) {
    try {
      const near = this.ports.expected?.(now) ?? false;
      this.calendarFailed = false;
      return near;
    } catch (err) {
      // Logged once per run of failures, not on every tick.
      if (!this.calendarFailed) this.ports.log?.(`call: calendar unreadable: ${errorMessage(err)}`);
      this.calendarFailed = true;
      return true;
    }
  }

  async tick(now: number) {
    if (this.probedAt !== null && now - this.probedAt + SLACK_MS < this.pace(now)) return;
    // Set before the probe, so a failing helper is retried at the idle pace too.
    this.probedAt = now;
    const inCall = await this.ports.inCall();
    if (inCall !== this.last)
      this.ports.log?.(inCall ? "call: microphone taken" : "call: microphone released");
    this.last = inCall;
    if (inCall) {
      this.heardAt = now;
      this.released = null;
      this.since ??= now;
      if (
        now - this.since >= this.timing.startMs &&
        !this.ports.running() &&
        !this.ports.recordedSince(this.since)
      )
        await this.ports.start();
      return;
    }
    if (this.since === null) return;
    this.released ??= now;
    if (now - this.released < this.timing.stopMs) return;
    const rec = this.ports.running();
    if (rec && Date.parse(rec.createdAt) < this.released) this.ports.stop(rec.id);
    this.since = null;
    this.released = null;
  }
}
