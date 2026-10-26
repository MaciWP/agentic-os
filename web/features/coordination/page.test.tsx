import { expect, test } from "bun:test";
import { failQuery, renderWith } from "../../test-render.tsx";
import { AgentsPage } from "../monitor/page.tsx";
import { CoordinationPage } from "./page.tsx";

const empty = {
  revision: 0,
  agents: [],
  messages: [],
  consultations: [],
  reservations: [],
  audit: [],
};
test("coordination stays inside Agents and keeps the activity view reachable", async () => {
  const html = await renderWith(<AgentsPage search={{ s: "messages" }} />, [
    [["coordination"], empty],
  ]);
  for (const name of [
    "Activity",
    "Consultations",
    "Messages",
    "Reservations",
    "No messages yet",
    "Send message",
  ])
    expect(html).toContain(name);
  expect(html).toContain("Delivered means written to the terminal");
});
test("reservations explain the cooperative limit and preserve orphaned owners", async () => {
  const html = await renderWith(<CoordinationPage section="reservations" />, [
    [
      ["coordination"],
      {
        ...empty,
        reservations: [
          {
            id: "r",
            owner: "lost-agent",
            path: "/repo/code.ts",
            reason: "API",
            status: "orphaned",
          },
        ],
      },
    ],
  ]);
  expect(html).toContain("Orphaned");
  expect(html).toContain("do not stop an editor from changing it");
  expect(html).toContain("Release");
});
test("coordination fetch failure is never rendered as an empty list", async () => {
  const html = await renderWith(
    <CoordinationPage section="consultations" />,
    [],
    failQuery(["coordination"]),
  );
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("No consultations yet");
});
