import { expect, test } from "bun:test";
import { createDrafts } from "./drafts.ts";

const unloadTarget = () => {
  let listener: ((e: { preventDefault(): void }) => void) | undefined;
  return {
    target: {
      addEventListener: (type: string, fn: typeof listener) => {
        if (type === "beforeunload") listener = fn;
      },
    } as unknown as Pick<Window, "addEventListener">,
    // Whether a reload would ask first.
    asks() {
      let asked = false;
      listener?.({
        preventDefault: () => {
          asked = true;
        },
      });
      return asked;
    },
  };
};

test("a kept draft comes back until it is forgotten", () => {
  const drafts = createDrafts<{ text: string }>(unloadTarget().target);
  drafts.keep("a", { text: "x" });
  expect(drafts.get("a")).toEqual({ text: "x" });
  drafts.keep("a", null);
  expect(drafts.get("a")).toBeUndefined();
});

test("a reload asks first only while a draft is kept", () => {
  const page = unloadTarget();
  const drafts = createDrafts<string>(page.target);
  expect(page.asks()).toBe(false);
  drafts.keep("a", "x");
  expect(page.asks()).toBe(true);
  drafts.keep("a", null);
  expect(page.asks()).toBe(false);
});

test("an empty draft is still a draft", () => {
  const drafts = createDrafts<string>(unloadTarget().target);
  drafts.keep("a", "");
  expect(drafts.get("a")).toBe("");
});
