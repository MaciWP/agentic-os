import { describe, expect, test } from "bun:test";
import { terminalMenu } from "./phone-chrome.tsx";

describe("Restart", () => {
  test("the phone menu offers it only while it can restart", () => {
    const menu = (onRestart: false | (() => void)) =>
      terminalMenu({
        id: "t1",
        reading: null,
        onView: () => {},
        agent: true,
        onMessage: false,
        onRename: false,
        onRestart,
        onHibernate: false,
        onStop: false,
      });
    expect(menu(() => {})).toContainEqual(expect.objectContaining({ label: "Restart" }));
    expect(menu(false)).not.toContainEqual(expect.objectContaining({ label: "Restart" }));
  });
});
