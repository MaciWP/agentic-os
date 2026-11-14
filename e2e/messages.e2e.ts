import { expect, test } from "@playwright/test";
import { noClippedControls, origin } from "./helpers.ts";

// Messages between the user and the agents, on a fixture of the coordination API: no harness
// receives anything. A thread opens with its bubbles, a reply goes into it, and a new message
// starts its own thread.
type Sent = { to: string; text: string; replyTo?: string };

for (const width of [1280, 390])
  test(`a thread shows, takes a reply, and a new message starts a thread at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const sent: Sent[] = [];
    const at = (min: number) => new Date(Date.now() - (30 - min) * 60_000).toISOString();
    const message = (id: string, from: string, to: string, min: number, threadId = "t1") => ({
      id,
      requestId: `req-${id}`,
      from,
      to,
      threadId,
      createdAt: at(min),
      status: "delivered",
      error: null,
      preview: `Message ${id}`,
    });
    const messages = [
      { ...message("m1", "user", "agent-1", 1), status: "answered" },
      message("m2", "agent-1", "user", 2),
    ];
    await page.route("**/api/coordination**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/coordination/messages") && route.request().method() === "POST") {
        const body = route.request().postDataJSON() as Sent & { requestId: string };
        sent.push({ to: body.to, text: body.text, ...(body.replyTo && { replyTo: body.replyTo }) });
        const id = `m${messages.length + 1}`;
        const record = {
          ...message(id, "user", body.to, 20, body.replyTo ? "t1" : `t-${id}`),
          status: "pending",
          preview: undefined,
          text: body.text,
          ...(body.replyTo && { replyTo: body.replyTo }),
        };
        messages.push({ ...record, preview: body.text });
        return route.fulfill({ status: 201, json: record });
      }
      return route.fulfill({
        json: {
          revision: messages.length,
          agents: [
            { id: "agent-1", harness: "claude", state: "running", name: null, location: "app" },
            {
              id: "agent-2",
              harness: "codex",
              state: "running",
              name: "Reviewer",
              location: "app",
            },
          ],
          messages: [...messages].reverse(),
          reservations: [],
          consultations: [],
          audit: [],
        },
      });
    });

    await page.goto(`${origin}/agents?s=messages`);
    const threads = page.getByRole("region", { name: "Threads" });
    await expect(threads.getByRole("button", { pressed: true })).toHaveCount(1);
    const thread = page.getByRole("list", { name: "Messages in the thread" });
    await expect(thread.getByText("Message m1")).toBeVisible();
    await expect(thread.getByText("Message m2")).toBeVisible();
    await expect(thread.getByText("Answered")).toBeAttached();
    await noClippedControls(page);
    await page.screenshot({ path: `data/evidence/coordination/messages-${width}.png` });

    // The agent wrote to the user, so the form answers it in this thread.
    const form = page.getByRole("form", { name: "Send message" });
    await expect(form.getByRole("combobox", { name: "Recipient" })).toHaveValue("agent-1");
    await form.getByRole("textbox", { name: "Message" }).fill("Go ahead with the fix");
    await form.getByRole("button", { name: "Reply", exact: true }).click();
    await expect
      .poll(() => sent.at(-1))
      .toEqual({
        to: "agent-1",
        text: "Go ahead with the fix",
        replyTo: "m2",
      });
    await expect(thread.getByText("Go ahead with the fix")).toBeVisible();

    // A new message to another agent: no reply, a thread of its own, opened once sent.
    await threads.getByRole("button", { name: "New message" }).click();
    const fresh = page.getByRole("form", { name: "Send message" });
    await fresh.getByRole("combobox", { name: "Recipient" }).selectOption("agent-2");
    await fresh.getByRole("textbox", { name: "Message" }).fill("Review the API change");
    await fresh.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ to: "agent-2", text: "Review the API change" });
    await expect(threads.getByRole("listitem")).toHaveCount(2);
    await expect(
      page.getByRole("list", { name: "Messages in the thread" }).getByText("Review the API change"),
    ).toBeVisible();
    await noClippedControls(page);
  });
