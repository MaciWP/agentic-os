import type { ExternalSession } from "../../../server/features/sessions/scan.ts";
import { t as tx } from "../../i18n.ts";

const WORDS = {
  idle: tx("waiting"),
  busy: tx("working"),
  waiting: tx("waiting on you"),
  shell: tx("in shell"),
};

// Claude's own status word, shown only when the process is proven alive. Any other word
// has no label.
export const STATUS: typeof WORDS & Record<string, string | undefined> = WORDS;

export function sessionLabel(s: ExternalSession): { label: string; dot: string } {
  if (s.state === "active")
    return { label: (s.status && STATUS[s.status]) ?? tx("active"), dot: "bg-ok" };
  if (s.state === "recent") return { label: tx("recent activity"), dot: "bg-warn" };
  return { label: tx("unknown state"), dot: "bg-ink-2" };
}
