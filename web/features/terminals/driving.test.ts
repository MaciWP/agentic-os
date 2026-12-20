import { expect, test } from "bun:test";
import { drive } from "./driving.ts";

test("one drive per terminal: a second is refused and runs nothing, another terminal goes on", async () => {
  let release = () => {};
  const first = drive("t1", "model", () => new Promise<string>((r) => (release = () => r("ok"))));
  let ran = false;
  expect(
    await drive("t1", "command", async () => {
      ran = true;
    }),
  ).toEqual({ ran: false, by: "model" });
  expect(ran).toBe(false);
  expect(await drive("t2", "command", async () => 2)).toEqual({ ran: true, value: 2 });
  release();
  expect(await first).toEqual({ ran: true, value: "ok" });
});

test("a drive that throws lets go of the terminal", async () => {
  await expect(
    drive("t3", "mode", async () => {
      throw new Error("no");
    }),
  ).rejects.toThrow("no");
  expect(await drive("t3", "mode", async () => 1)).toEqual({ ran: true, value: 1 });
});
