import { ApiError } from "../../api.ts";
import { plural } from "../../format.ts";
import { Icon } from "../../icons.tsx";
import { InlineError } from "../../ui.tsx";
import { sync } from "./changes.ts";
import {
  type GitStatus,
  gitErrorText,
  type PullResult,
  type PushResult,
  type SyncOp,
  type SyncResult,
  submoduleText,
  type useGitSync,
} from "./queries.ts";
import { TerminalsInside } from "./terminals-inside.tsx";

export function Header({ s, write }: { s: GitStatus; write: ReturnType<typeof useGitSync> }) {
  const { text, words } = sync(s.ahead, s.behind);
  const busy = write.isPending;
  const doing = (op: SyncOp, idle: string, active: string) =>
    busy && write.variables === op ? active : idle;
  const canPush = Boolean(s.branch) && (!s.upstream || Boolean(s.ahead));
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2 text-[12px]">
      <span className="font-mono font-medium">{s.branch ?? "detached HEAD"}</span>
      {s.upstream ? (
        <span className="truncate font-mono text-ink-2">→ {s.upstream}</span>
      ) : (
        s.branch && <span className="text-ink-2">no upstream</span>
      )}
      {text && (
        <span className="font-mono text-ink-2 tabular-nums" title={words}>
          <span aria-hidden>{text}</span>
          <span className="sr-only">{words}</span>
        </span>
      )}
      <span className="ml-auto flex flex-wrap gap-1">
        {s.upstream && (
          <button
            type="button"
            className="btn-ghost"
            disabled={busy}
            title="git fetch: brings the remote branches without touching your files"
            onClick={() => write.mutate("fetch")}
          >
            {doing("fetch", "Fetch", "Fetching…")}
          </button>
        )}
        {s.branch && s.upstream && Boolean(s.behind) && (
          <button
            type="button"
            className="btn-ghost gap-1"
            disabled={busy}
            title={`Advances ${s.branch} to ${s.upstream}, only if nothing has to be merged`}
            onClick={() => write.mutate("pull")}
          >
            <Icon name="down" size={13} />
            {doing("pull", "Advance", "Advancing…")}
          </button>
        )}
        {canPush && (
          <button
            type="button"
            className="btn-ghost gap-1"
            disabled={busy}
            title={
              s.upstream
                ? `Pushes ${plural(s.ahead ?? 0, "commit", "commits")} to ${s.upstream}; never forced`
                : `Publishes ${s.branch} to the remote and makes it follow it`
            }
            onClick={() => write.mutate("push")}
          >
            <Icon name="up" size={13} />
            {doing("push", s.upstream ? "Push" : "Publish branch", "Pushing…")}
          </button>
        )}
      </span>
    </div>
  );
}

const isPush = (r: SyncResult): r is PushResult => r !== null && "remote" in r;

// What the last fetch, fast-forward or push did; a refusal in the server's words.
export function SyncNote({
  op,
  result,
  error,
  location,
}: {
  location: string;
  op: SyncOp | undefined;
  result: SyncResult | undefined;
  error: Error | null;
}) {
  const line = "border-b border-line px-3 py-2 text-[12px]";
  if (error instanceof ApiError && error.terminals.length > 0) {
    return (
      <div className={`${line} text-ink-2`}>
        <TerminalsInside location={location} terminals={error.terminals} refused="Not advanced" />
      </div>
    );
  }
  if (error) {
    const what = op === "fetch" ? "Could not fetch" : op === "push" ? "Not pushed" : "Not advanced";
    return (
      <InlineError className={line}>
        {what}: {gitErrorText(error)}
      </InlineError>
    );
  }
  if (result === undefined) return null;
  if (result && isPush(result)) {
    return (
      <p role="status" className={`${line} text-ink-2`}>
        {result.upstreamSet
          ? `${result.branch} published to ${result.remote}; it now follows it.`
          : `${result.branch} pushed to ${result.remote}: ${plural(result.commits, "commit", "commits")}.`}
      </p>
    );
  }
  const pulled = result as PullResult | null;
  return (
    <p role="status" className={`${line} ${pulled?.submodules?.error ? "text-bad" : "text-ink-2"}`}>
      {!pulled
        ? "Remote checked: the counters now include what is new."
        : [
            pulled.result === "updated"
              ? `${pulled.branch} advanced ${plural(pulled.commits, "commit", "commits")}: ${pulled.from?.slice(0, 7)} → ${pulled.to?.slice(0, 7)}.`
              : `${pulled.branch} was already up to date with its upstream.`,
            submoduleText(pulled.submodules),
          ]
            .filter(Boolean)
            .join(" ")}
    </p>
  );
}
