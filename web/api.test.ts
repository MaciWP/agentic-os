import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { ApiError, serverCachedQuery, unwrap } from "./api.ts";

test("a failed call keeps the server's code, detail and request ID", async () => {
  const res = new Response(JSON.stringify({ error: "pty_host_unavailable", detail: "host gone" }), {
    status: 503,
    headers: { "x-request-id": "r-1" },
  });
  const err = await unwrap(res).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err).toMatchObject({ status: 503, code: "pty_host_unavailable", requestId: "r-1" });
  expect((err as ApiError).message).toBe("503 pty_host_unavailable: host gone");
});

test("a fresh read that fails is retried fresh; only one that worked goes back to the kept copy", async () => {
  const asked: { fresh?: "1" }[] = [];
  const list = serverCachedQuery("list", async (query) => {
    asked.push(query);
    if (query.fresh && asked.filter((q) => q.fresh).length === 1) throw new Error("timeout");
    return asked.length;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } });
  await client.fetchQuery(list.query);
  await list.refresh(client);
  await client.refetchQueries({ queryKey: ["list"] });
  expect(asked).toEqual([{}, { fresh: "1" }, { fresh: "1" }, {}]);
});
