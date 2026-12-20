import { afterAll, beforeAll, expect, test } from "bun:test";
import { connect } from "node:net";
import { join } from "node:path";
import { hubRules } from "./sandbox.ts";

// The real proxy under Node, in front of a stand-in hub on loopback.
const node = Bun.which("node");
const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => new Response(req.url) });
let proxy: ReturnType<typeof Bun.spawn> | undefined;
let proxyPort = 0;

beforeAll(async () => {
  if (!node) return;
  const rules = hubRules(`http://127.0.0.1:${hub.port}/api/machines/win/ai`);
  proxy = Bun.spawn([node, join(import.meta.dir, "sandbox-proxy.ts"), "0", JSON.stringify(rules)], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const reader = (proxy.stdout as ReadableStream<Uint8Array>).getReader();
  let text = "";
  while (!/listening (\d+)\n/.test(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  proxyPort = Number(/listening (\d+)/.exec(text)?.[1]);
});

afterAll(() => {
  proxy?.kill();
  hub.stop(true);
});

// One raw request to the proxy; the status line it answers with.
function ask(request: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(proxyPort, "127.0.0.1", () => socket.write(request));
    let got = "";
    socket.on("data", (d) => {
      got += d.toString();
      if (got.includes("\r\n")) {
        socket.destroy();
        resolve(got.split("\r\n")[0] ?? "");
      }
    });
    socket.on("error", () => resolve("error"));
    socket.on("close", () => resolve(got.split("\r\n")[0] ?? "closed"));
  });
}

const get = (method: string, path: string) =>
  ask(
    `${method} http://127.0.0.1:${hub.port}${path} HTTP/1.1\r\nHost: 127.0.0.1:${hub.port}\r\n` +
      "Content-Length: 0\r\nConnection: close\r\n\r\n",
  );

test.skipIf(!node)("the hub answers only the relay's model API and the ask hook", async () => {
  expect(await get("POST", "/api/machines/win/ai/v1/messages")).toContain("200");
  expect(await get("POST", "/api/agent-asks")).toContain("200");
  expect(await get("GET", "/api/terminals")).toContain("403");
  expect(await get("POST", "/api/machines/win/ai/stop")).toContain("403");
  expect(await get("POST", "/api/machines/win/ai/v1/../../../../terminals")).toContain("403");
});

test.skipIf(!node)("a tunnel to this machine is refused however it is spelled", async () => {
  for (const host of [
    `127.0.0.1:${hub.port}`,
    `localhost:${hub.port}`,
    `[::1]:${hub.port}`,
    `[0:0:0:0:0:ffff:7f00:1]:${hub.port}`,
    `0:0:0:0:0:ffff:7f00:1:${hub.port}`,
  ])
    expect(await ask(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`)).toContain("403");
});

test.skipIf(!node)("a bad tunnel port is refused and the proxy keeps serving", async () => {
  expect(await ask("CONNECT 192.0.2.1:99999 HTTP/1.1\r\n\r\n")).toContain("403");
  expect(await ask("CONNECT 192.0.2.1:x HTTP/1.1\r\n\r\n")).toContain("403");
  expect(await get("POST", "/api/agent-asks")).toContain("200");
});
