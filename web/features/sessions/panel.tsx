import type { ExternalSession } from "../../../server/features/sessions/scan.ts";

const WORDS = {
  idle: "waiting",
  busy: "working",
  waiting: "waiting on you",
  shell: "in shell",
};

// Claude's own status word, shown only when the process is proven alive. Any other word
// has no label.
export const STATUS: typeof WORDS & Record<string, string | undefined> = WORDS;

export function sessionLabel(s: ExternalSession): { label: string; dot: string } {
  if (s.state === "active")
    return { label: (s.status && STATUS[s.status]) ?? "active", dot: "bg-ok" };
  if (s.state === "recent") return { label: "recent activity", dot: "bg-warn" };
  return { label: "unknown state", dot: "bg-ink-2" };
}
