import { expect, test } from "bun:test";
import { memoryStorage } from "../../test-storage.ts";
import { savedFontSize, savedView, saveView, sends } from "./mobile.tsx";

test("each terminal keeps its own view; one never switched opens on the terminal", () => {
  // A stale global pick from before must not leak into any terminal.
  const disk = memoryStorage("local", {
    "aos.terminal-touch-view": "read",
    "terminal-touch-view": "read",
  });
  try {
    expect(savedView("t1")).toBe("terminal");
    saveView("t1", "read");
    expect(savedView("t1")).toBe("read");
    expect(savedView("t2")).toBe("terminal");
    saveView("t2", "terminal");
    saveView("t1", "terminal");
    saveView("t1", "read");
    expect(savedView("t1")).toBe("read");
    expect(savedView("t2")).toBe("terminal");
    expect(savedView("t3")).toBe("terminal");
    expect(disk.data.get("aos.terminal-touch-view")).toBe("read");
    disk.data.set("aos.terminal-view:t4", "other");
    expect(savedView("t4")).toBe("terminal");
  } finally {
    disk.restore();
  }
});

test("the letter size moves from its old name and keeps its bounds", () => {
  const disk = memoryStorage("local", { "terminal-font-size": "17" });
  try {
    expect(savedFontSize()).toBe(17);
    expect(Object.fromEntries(disk.data)).toEqual({ "aos.terminal-font-size": "17" });
    for (const size of ["8", "21", "12.5", "big", ""]) {
      disk.data.set("aos.terminal-font-size", size);
      expect(savedFontSize()).toBe(13);
    }
  } finally {
    disk.restore();
  }
});

test("a send not yet confirmed keeps its request id under the new name", () => {
  const disk = memoryStorage("local", { "aos.message.draft:t1:request": "r-1" });
  try {
    expect(sends.get("t1")).toBe("r-1");
    expect(Object.fromEntries(disk.data)).toEqual({ "aos.message.request:t1": "r-1" });
    expect(sends.remove("t1")).toBe(true);
    expect(disk.data.size).toBe(0);
  } finally {
    disk.restore();
  }
});
