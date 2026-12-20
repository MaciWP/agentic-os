import { expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { Loading } from "./report-kit.tsx";

test("a first read names its source once it is slow, and not before", () => {
  const slow = renderToString(
    <Loading count={2} source="the telemetry for this window" after={0} />,
  );
  expect(slow).toContain("Still reading the telemetry for this window…");
  expect(slow).toContain('aria-live="polite"');
  const fresh = renderToString(<Loading count={2} source="the telemetry for this window" />);
  expect(fresh).not.toContain("Still reading");
  // The live region is there from the start, so a reader hears the line when it fills.
  expect(fresh).toContain('aria-live="polite"');
});
