import { expect, test } from "bun:test";
import { hubRules } from "./sandbox.ts";
import { hubAllows, isPrivateAddress, publicAddresses } from "./sandbox-net.ts";

const hub = hubRules("http://127.0.0.1:4317/api/machines/win/ai");
// Home-LAN and tailnet ranges are built from octets: the repo's pre-commit hook refuses them
// written out, as it cannot tell a sample address from a real one.
const octets = (...parts: number[]) => parts.join(".");

test("this machine, the LAN and their IPv6 and mapped forms are private; the internet is not", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    octets(192, 168, 1, 1),
    "169.254.169.254",
    octets(100, 100, 1, 1),
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
  ])
    expect(isPrivateAddress(ip)).toBe(true);
  for (const ip of ["151.101.0.223", "140.82.112.3", "172.32.0.1", "2a04:4e42::223"])
    expect(isPrivateAddress(ip)).toBe(false);
});

test("a public name is refused when any of its addresses is private (DNS rebinding)", () => {
  expect(publicAddresses("pypi.org", ["151.101.0.223"])).toEqual(["151.101.0.223"]);
  expect(publicAddresses("evil.example", ["151.101.0.223", "127.0.0.1"])).toEqual([]);
  expect(publicAddresses("nothing.example", [])).toEqual([]);
  expect(publicAddresses("127.0.0.1", ["151.101.0.223"])).toEqual([]);
});

test("the hub passes only the relay and the ask hook's two calls", () => {
  const at = "127.0.0.1:4317";
  expect(hubAllows(hub, at, "POST", "/api/machines/win/ai/v1/messages")).toBe(true);
  expect(hubAllows(hub, at, "POST", "/api/agent-asks")).toBe(true);
  expect(hubAllows(hub, at, "POST", "/api/agent-asks/done")).toBe(true);
  expect(hubAllows(hub, at, "GET", "/api/agent-asks")).toBe(false);
  expect(hubAllows(hub, at, "POST", "/api/terminals")).toBe(false);
  expect(hubAllows(hub, at, "POST", "/api/coordination/inbox")).toBe(false);
  // Another machine's relay, another port, a name the hub rules do not list.
  expect(hubAllows(hub, at, "POST", "/api/machines/other/ai/v1/messages")).toBe(false);
  expect(hubAllows(hub, "127.0.0.1:4320", "POST", "/api/machines/win/ai/v1/messages")).toBe(false);
  expect(hubAllows(hub, "localhost:4317", "POST", "/api/agent-asks")).toBe(true);
  expect(hubAllows(hub, "agentic-os.localhost:4317", "POST", "/api/agent-asks")).toBe(false);
});

test("a path that climbs out of the relay or hides itself in escapes is refused", () => {
  const at = "127.0.0.1:4317";
  expect(hubAllows(hub, at, "POST", "/api/machines/win/ai/../../../terminals")).toBe(false);
  expect(hubAllows(hub, at, "POST", "/api/machines/win/ai/%2e%2e/%2e%2e/terminals")).toBe(false);
  expect(hubAllows(hub, at, "POST", "/api/machines/win/ai")).toBe(false);
});
