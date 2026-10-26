import { describe, expect, test } from "bun:test";
import type { ExternalSession } from "../../../server/features/sessions/scan.ts";
import { sessionLabel } from "./panel.tsx";

const session = (over: Partial<ExternalSession>): ExternalSession => ({
  harness: "claude",
  id: "s",
  pid: 1,
  cwd: "/w/env-a/backend",
  name: null,
  kind: null,
  status: null,
  state: "active",
  startedAt: null,
  updatedAt: null,
  ...over,
});

describe("sessionLabel", () => {
  test("only a proven process reads as alive; the rest say how sure they are", () => {
    expect(sessionLabel(session({ status: "waiting" })).label).toBe("waiting on you");
    expect(sessionLabel(session({ status: "something-new" })).label).toBe("active");
    expect(sessionLabel(session({ state: "recent", status: "busy" })).label).toBe(
      "recent activity",
    );
    expect(sessionLabel(session({ state: "unknown" })).label).toBe("unknown state");
  });
});
