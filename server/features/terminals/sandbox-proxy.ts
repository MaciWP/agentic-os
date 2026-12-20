// The HTTP proxy that srt hands every connection of a sandboxed local-model terminal to
// (`network.httpProxyPort`, sandbox.ts). Runs under Node, which srt needs anyway: Bun's
// node:http does not serve CONNECT. Argv: <port> <HubRules JSON>; prints `listening <port>`.
// Every request on a kept-alive connection reaches the handler, so each one is judged.
import { lookup } from "node:dns/promises";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { type HubRules, hubAllows, publicAddresses } from "./sandbox-net.ts";

const port = Number(process.argv[2] ?? 0);
const hub = JSON.parse(process.argv[3] ?? "{}") as HubRules;
const say = (line: string) => process.stdout.write(`${line}\n`);

async function publicAddress(host: string): Promise<string | null> {
  const resolved = await lookup(host, { all: true }).then(
    (r) => r.map((a) => a.address),
    () => [],
  );
  return publicAddresses(host.replace(/^\[|\]$/g, ""), resolved)[0] ?? null;
}

const server = createServer(async (req, res) => {
  req.on("error", () => res.destroy());
  let url: URL;
  try {
    url = new URL(req.url ?? "");
  } catch {
    res.writeHead(400).end();
    return;
  }
  const target = url.host.includes(":") ? url.host : `${url.host}:80`;
  const toHub = hubAllows(hub, target, req.method ?? "", url.pathname + url.search);
  // The hub listens on IPv4 loopback only, whichever name the client used.
  const ip = toHub ? "127.0.0.1" : await publicAddress(url.hostname);
  if (!ip) {
    say(`deny http ${url.host}${url.pathname}`);
    res.writeHead(403, { "content-type": "text/plain" }).end("blocked by the sandbox proxy\n");
    return;
  }
  const upstream = request(
    {
      host: ip,
      port: Number(url.port || 80),
      method: req.method,
      path: url.pathname + url.search,
      headers: { ...req.headers, host: url.host },
    },
    (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    },
  );
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});

server.on("connect", async (req, socket, head) => {
  // Before any await: a client that drops mid-lookup must not take the proxy down.
  socket.on("error", () => socket.destroy());
  const at = (req.url ?? "").lastIndexOf(":");
  const host = (req.url ?? "").slice(0, at);
  const portText = (req.url ?? "").slice(at + 1);
  const target = Number(portText);
  const valid = at > 0 && /^\d+$/.test(portText) && target >= 1 && target <= 65535;
  const ip = valid ? await publicAddress(host) : null;
  if (!ip) {
    say(`deny connect ${req.url}`);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const upstream = connect(target, ip, () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
});

// Its stdin is a pipe from the PTY host; it closes when the host dies, and the proxy goes too.
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  say(`listening ${typeof address === "object" && address ? address.port : port}`);
});
