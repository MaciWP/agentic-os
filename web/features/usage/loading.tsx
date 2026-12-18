import { useEffect, useState } from "react";
import { t } from "../../i18n.ts";
import { SkeletonRows } from "../../ui.tsx";

export const SLOW_MS = 3000;

// A first read that takes long says which source it waits on, so a slow part of the page is
// never a blank one. Only the first load shows it: a poll keeps the figures already drawn. The
// line sits in a live region that exists from the start, so a reader hears it when it fills.
// `after` is how long counts as slow; a test passes 0.
export function Loading({
  count,
  source,
  after = SLOW_MS,
}: {
  count: number;
  source: string;
  after?: number;
}) {
  const [slow, setSlow] = useState(after <= 0);
  useEffect(() => {
    if (after <= 0) return;
    const id = setTimeout(() => setSlow(true), after);
    return () => clearTimeout(id);
  }, [after]);
  return (
    <div>
      <p aria-live="polite" className={slow ? "px-2 pt-2 text-xs text-ink-2" : undefined}>
        {slow ? t("Still reading {source}…", { source }) : ""}
      </p>
      <SkeletonRows count={count} />
    </div>
  );
}
