import type { PainReading } from "../../../shared/observe/pain.ts";
import { t } from "../../i18n.ts";
import { Spark } from "../usage/charts.tsx";
import { seriesText, weekText } from "./view.ts";

// A pain's weekly series as the /usage spark line, oldest on the left; a week with no data is a
// gap, never a zero. One image whose name reads every week, so no figure depends on the line.
export function WeekSpark({ r }: { r: Pick<PainReading, "series" | "unit"> }) {
  const first = r.series[0];
  const last = r.series.at(-1);
  // A live reading keeps no rows of its own: the slot stays, so the columns keep their place.
  if (!first || !last)
    return <p className="text-[11px] text-ink-2">{t("No weekly history: read live")}</p>;
  return (
    <figure className="flex flex-col gap-1">
      <div role="img" aria-label={t("By week: {series}", { series: seriesText(r) })}>
        <Spark values={r.series.map((p) => p.value)} />
      </div>
      <figcaption aria-hidden className="flex justify-between text-[11px] text-ink-2 tabular-nums">
        <span>{weekText(first.weekStart)}</span>
        {r.series.length > 1 && <span>{weekText(last.weekStart)}</span>}
      </figcaption>
    </figure>
  );
}
