import { expect, test } from "bun:test";
import { arrivals, kinOf, relations, WINDOW } from "./relations.ts";

const t = (id: string, parent: string | null = null) => ({ id, parent });
const at = (s: number) => new Date(Date.UTC(2026, 10, 14, 16, 0, s)).toISOString();
const m = (id: string, from: string, to: string, s = 0) => ({ id, from, to, createdAt: at(s) });

test("a launch draws spawn, messages draw talk, one edge per pair and spawn wins", () => {
  const edges = relations(
    [t("lead"), t("w1", "lead"), t("w2", "lead"), t("peer")],
    [m("1", "w1", "lead"), m("2", "lead", "w1"), m("3", "w1", "w2"), m("4", "w2", "w1")],
  );
  expect(edges).toEqual([
    { from: "lead", to: "w1", kind: "spawn" },
    { from: "lead", to: "w2", kind: "spawn" },
    { from: "w1", to: "w2", kind: "talk", both: true },
  ]);
  // One way only: the arrow on whoever was written to.
  expect(relations([t("a"), t("b")], [m("1", "a", "b"), m("2", "a", "b")])).toEqual([
    { from: "a", to: "b", kind: "talk" },
  ]);
  expect(kinOf(edges, "lead")).toEqual({ runs: 2, parent: null });
  expect(kinOf(edges, "w2")).toEqual({ runs: 0, parent: "lead" });
});

test("the user, other machines, unknown terminals and self messages draw nothing", () => {
  const edges = relations(
    [t("a"), t("b"), t("c", "gone"), t("d", "d")],
    [m("1", "user", "a"), m("2", "a", "b@win"), m("3", "a", "ghost"), m("4", "b", "b")],
  );
  expect(edges).toEqual([]);
});

test("only messages new since the last snapshot and recent on the server's clock travel", () => {
  const first = arrivals(null, [m("1", "a", "b", 0)]);
  expect(first.travel).toEqual([]);

  const later = arrivals(first.seen, [
    m("1", "a", "b", 0),
    m("2", "b", "a", 3),
    m("3", "a", "user", 4),
  ]);
  expect(later.travel.map((x) => x.id)).toEqual(["2"]);

  // A reconnect brings back a minute of messages: only the last WINDOW of them travel.
  const burst = Array.from({ length: 7 }, (_, i) => m(`r${i}`, "a", "b", 10 + i * 10));
  const back = arrivals(later.seen, burst);
  const newest = Date.parse(at(70));
  expect(back.travel.every((x) => Date.parse(x.createdAt) >= newest - WINDOW)).toBe(true);
  expect(back.travel.map((x) => x.id)).toEqual(["r5", "r6"]);
});
