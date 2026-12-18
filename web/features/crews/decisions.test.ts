import { expect, test } from "bun:test";
import { answerTooLong, approveInOrder, editOf } from "./decisions.tsx";

test("Approve all stops at the first card that does not start, and says which", async () => {
  const card = (id: string, role: string) =>
    ({ id, proposal: { kind: "member", role } }) as unknown as Parameters<
      typeof approveInOrder
    >[0][number];
  const cards = [card("a", "tester"), card("b", "editor"), card("c", "fixer")];
  const asked: string[] = [];
  const ok = { decision: null };
  const result = await approveInOrder(cards, async (c) => {
    asked.push(c.id);
    return c.id === "b" ? { decision: { state: "approved", at: "", error: "crew_full: x" } } : ok;
  });
  expect(asked).toEqual(["a", "b"]);
  expect(result).toBe("@editor did not start: crew_full: x. The others still wait.");
  const thrown = await approveInOrder(cards, async () => {
    throw new Error("offline");
  });
  expect(thrown).toBe("@tester: offline");
  expect(await approveInOrder(cards, async () => ok)).toBeNull();
});

test("an answer is too long by its bytes, not its characters", () => {
  expect(answerTooLong("a".repeat(1024))).toBe(false);
  // 600 characters, 1,200 bytes.
  expect(answerTooLong("ñ".repeat(600))).toBe(true);
  expect(answerTooLong(`  ${"a".repeat(1024)}  `)).toBe(false);
});

test("an edit is sent only when it differs from the lead's words, trimmed", () => {
  const member = {
    id: "m",
    proposal: { kind: "member", role: "tester", mission: "Test all", why: "w" },
  } as unknown as Parameters<typeof editOf>[0];
  const task = {
    id: "t",
    proposal: { kind: "task", to: "web", text: "Fix it", why: "w" },
  } as unknown as Parameters<typeof editOf>[0];
  expect(editOf(member, undefined)).toEqual({});
  expect(editOf(member, " Test all ")).toEqual({});
  expect(editOf(member, "   ")).toEqual({});
  expect(editOf(member, " Test the install ")).toEqual({ mission: "Test the install" });
  expect(editOf(task, "Fix the header")).toEqual({ text: "Fix the header" });
});
