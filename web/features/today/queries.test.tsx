import { afterEach, describe, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import type { MailInbox } from "../../../shared/mail-inbox.ts";
import { failQuery, renderWith } from "../../test-render.tsx";
import { memoryStorage } from "../../test-storage.ts";
import { Section } from "./parts.tsx";
import { useMail } from "./queries.ts";

const KEY = "aos.inicio.mail.gmail";
const inbox = (subject: string): MailInbox => ({
  threads: [
    {
      id: "t1",
      subject,
      from: "Ana",
      at: "2026-10-23T08:00:00Z",
      snippet: "",
      messages: 1,
      unread: true,
      starred: false,
      link: "https://mail.google.com/",
    },
  ],
  total: 1,
});

let readAgain: () => unknown = () => {};
function Probe() {
  const q = useMail();
  readAgain = q.refetch;
  return (
    <Section title="Personal" q={q} count={() => ""}>
      {(d) => <p>{d.threads[0]?.subject}</p>}
    </Section>
  );
}

const realFetch = globalThis.fetch;
let storage = memoryStorage("local");
afterEach(() => {
  globalThis.fetch = realFetch;
  storage.restore();
});

describe("the inbox this browser kept", () => {
  test("a reopened page draws it before any read answers", async () => {
    storage = memoryStorage("local", { [KEY]: JSON.stringify(inbox("Saved")) });
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    expect(await renderWith(<Probe />)).toContain("Saved");
  });

  test("a read that works replaces it; a provider turned off is never kept", async () => {
    storage = memoryStorage("local");
    let answer: unknown = inbox("Fresh");
    globalThis.fetch = (async () => Response.json(answer)) as unknown as typeof fetch;
    let client: QueryClient | undefined;
    await renderWith(<Probe />, [], (c) => {
      client = c;
    });
    // The query as the page built it; with no observer left, it is read by hand.
    const read = () =>
      client
        ?.getQueryCache()
        .find({ queryKey: ["google", "inbox"] })
        ?.fetch();
    await read();
    expect(JSON.parse(storage.data.get(KEY) ?? "null")).toEqual(inbox("Fresh"));
    answer = { disabled: true };
    await read();
    expect(JSON.parse(storage.data.get(KEY) ?? "null")).toEqual(inbox("Fresh"));
  });

  test("reading again asks the server for a fresh inbox; the poll never does", async () => {
    storage = memoryStorage("local");
    const urls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      urls.push(String(url instanceof Request ? url.url : url));
      return Response.json(inbox("Fresh"));
    }) as unknown as typeof fetch;
    let client: QueryClient | undefined;
    await renderWith(<Probe />, [], (c) => {
      client = c;
    });
    // The poll's read, by hand as above (nothing fetches in a static render), then the user's.
    await client
      ?.getQueryCache()
      .find({ queryKey: ["google", "inbox"] })
      ?.fetch();
    await readAgain();
    expect(urls.some((u) => u.includes("fresh=1"))).toBe(true);
    expect(urls[0]).not.toContain("fresh=1");
  });

  test("a read that fails shows the failure, never the kept list", async () => {
    storage = memoryStorage("local", { [KEY]: JSON.stringify(inbox("Saved")) });
    const html = await renderWith(
      <Probe />,
      [],
      failQuery(["google", "inbox"], inbox("Saved"), "Gmail down"),
    );
    expect(html).toContain("Retry");
    expect(html).not.toContain("Saved");
  });
});
