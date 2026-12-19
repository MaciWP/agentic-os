import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";
import { DisabledState, ErrorState, GroupHead, isOff, SkeletonRows } from "../../ui.tsx";

// The pieces of "Today": a section that says how its source was read.

type Read<T> = {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: T | { disabled: true };
  refetch: () => unknown;
};

export function Section<T>({
  title,
  q,
  count,
  children,
  provider = "Google",
  errorTitle,
  action,
  className,
}: {
  title: string;
  q: Read<T>;
  count: (data: T) => string;
  children: (data: T) => ReactNode;
  provider?: string;
  // The heading for a failure the provider names (Mail closed, a missing grant).
  errorTitle?: (error: unknown) => string | undefined;
  // A control after the count, such as reading the list again.
  action?: ReactNode;
  className?: string;
}) {
  const data = q.data && !isOff(q.data) ? q.data : undefined;
  return (
    <section aria-label={title} className={cn("flex flex-col gap-1", className)}>
      <GroupHead
        title={title}
        action={
          <span className="flex items-center gap-1">
            {data && <span className="text-[11px] text-ink-2 tabular-nums">{count(data)}</span>}
            {action}
          </span>
        }
      />
      {q.isPending ? (
        <SkeletonRows count={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} title={errorTitle?.(q.error)} onRetry={() => q.refetch()} />
      ) : q.data && isOff(q.data) ? (
        <DisabledState provider={provider} />
      ) : data ? (
        children(data)
      ) : null}
    </section>
  );
}

export const Quiet = ({ children }: { children: ReactNode }) => (
  <p className="px-1 py-2 text-[13px] text-ink-2">{children}</p>
);
