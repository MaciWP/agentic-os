// What the sandbox proxy (sandbox-proxy.ts) lets a sandboxed local-model terminal reach: the
// public internet, and on this machine only the hub routes the session needs. Pure, so Bun's
// tests and Node's proxy share it. Loopback, private, link-local, CGNAT and multicast addresses
// are refused even when a public name resolves to them (DNS rebinding), so the model can reach
// neither the hub's other routes, nor the PTY host, nor the LAN.
import { isIP, isIPv4 } from "node:net";

// A hub route the session may call through the proxy: a path prefix for any method (the AI
// relay), or one method on one exact path (the ask hook's calls).
export type HubRule = { prefix: string } | { method: string; path: string };
// `origins`: the host:port names of the hub (aos says localhost, Claude 127.0.0.1).
export type HubRules = { origins: string[]; rules: HubRule[] };

export function isPrivateAddress(ip: string): boolean {
  if (isIPv4(ip)) {
    const [a = 0, b = 0] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const s = ip.toLowerCase();
  // IPv4-mapped (::ffff:a.b.c.d) judged as its IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped?.[1]) return isPrivateAddress(mapped[1]);
  return (
    s === "::" ||
    s === "::1" ||
    s.startsWith("fe8") ||
    s.startsWith("fe9") ||
    s.startsWith("fea") ||
    s.startsWith("feb") ||
    s.startsWith("fc") ||
    s.startsWith("fd") ||
    s.startsWith("ff") ||
    s.startsWith("::ffff:")
  );
}

// Whether a plain-HTTP request to the hub may pass. `target` is host:port as the client named
// it; the path is compared after resolving dot segments, as the hub's router will read it.
export function hubAllows(hub: HubRules, target: string, method: string, rawPath: string): boolean {
  if (!hub.origins.includes(target)) return false;
  let path: string;
  try {
    path = new URL(rawPath, "http://x").pathname;
  } catch {
    return false;
  }
  if (path.includes("%")) return false;
  return hub.rules.some((r) =>
    "prefix" in r ? path.startsWith(r.prefix) : r.method === method && r.path === path,
  );
}

// The addresses a public connection may use: all of a name's addresses must be public, so a
// name that mixes in a private one is refused outright.
export function publicAddresses(host: string, resolved: string[]): string[] {
  const all = isIP(host) ? [host] : resolved;
  return all.length > 0 && all.every((a) => !isPrivateAddress(a)) ? all : [];
}
