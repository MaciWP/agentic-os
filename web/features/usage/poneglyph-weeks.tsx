import { useState } from "react";
import { ErrorState, SkeletonRows, StaleNotice } from "../../ui.tsx";
import { harnessName } from "./charts.tsx";
import { Section } from "./kit.tsx";
import { Choice } from "./period.tsx";
import { PONEGLYPH_HARNESSES, type PoneglyphHarness, poneglyphView } from "./poneglyph-view.ts";
import { usePoneglyphWeeks } from "./queries.ts";
import { WeeksBody } from "./weeks.tsx";

// The Poneglyph tab: what the rules, skills and hooks in ~/.claude cost and change, on the
// same weeks and changes as the chart at the foot of General, one harness at a time.
export function PoneglyphWeeksSection() {
  const q = usePoneglyphWeeks();
  const [harness, setHarness] = useState<PoneglyphHarness>("claude");
  return (
    <Section
      id="usage-poneglyph"
      title="Cost and effect, week by week"
      hint="last 7 quota weeks · hollow point: week in progress · dashed line: a change"
    >
      <Choice
        label="Harness"
        options={PONEGLYPH_HARNESSES.map((h) => [h, harnessName(h)])}
        value={harness}
        onChange={setHarness}
      />
      {q.isPending ? (
        <SkeletonRows count={4} />
      ) : q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data ? (
        <>
          {q.isError && <StaleNotice error={q.error} onRetry={() => q.refetch()} />}
          <WeeksBody v={poneglyphView(q.data, harness, Date.now())} />
        </>
      ) : null}
    </Section>
  );
}
