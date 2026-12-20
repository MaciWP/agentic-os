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

function privateV4(a: number, b: number): boolean {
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

// An IPv6 address as its eight 16-bit groups, whatever its spelling (long, compressed, with an
// IPv4 tail); null when it is not one.
function groups(ip: string): number[] | null {
  let host: string;
  try {
    host = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head = "", tail] = host.split("::");
  const part = (s: string) => (s ? s.split(":").map((g) => Number.parseInt(g, 16)) : []);
  const front = part(head);
  const back = tail === undefined ? [] : part(tail);
  const all = [...front, ...Array(8 - front.length - back.length).fill(0), ...back];
  return all.length === 8 && all.every((g) => g >= 0 && g <= 0xffff) ? all : null;
}

// Judged on the address's value, never its spelling: `0:0:0:0:0:ffff:7f00:1` is 127.0.0.1.
// Anything that does not parse counts as private.
export function isPrivateAddress(ip: string): boolean {
  if (isIPv4(ip)) {
    const [a = 0, b = 0] = ip.split(".").map(Number);
    return privateV4(a, b);
  }
  const g = groups(ip);
  if (!g) return true;
  const [g0 = 0, g1 = 0, , , , g5 = 0, g6 = 0] = g;
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  // IPv4-mapped (::ffff:0:0/96): its IPv4 address. IPv4-compatible and :: and ::1 (::/96).
  if (zeros(5) && g5 === 0xffff) return privateV4(g6 >> 8, g6 & 0xff);
  if (zeros(6)) return true;
  // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address too.
  if (g0 === 0x64 && g1 === 0xff9b) return true;
  if (g0 === 0x2002) return privateV4(g1 >> 8, g1 & 0xff);
  return (
    (g0 & 0xffc0) === 0xfe80 || // link-local
    (g0 & 0xffc0) === 0xfec0 || // site-local
    (g0 & 0xfe00) === 0xfc00 || // unique local
    (g0 & 0xff00) === 0xff00 // multicast
  );
}

// Whether a plain-HTTP request to the hub may pass. `target` is host:port as the client named
// it; the path is compared after resolving dot segments, as the hub's router will read it.
export function hubAllows(hub: HubRules, target: string, method: string, rawPath: string): boolean {
  if (!hub.origins.includes(target)) return false;
  // A path the hub would read as `//host/...` is not the one judged below.
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return false;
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
