// Hot-path PreToolUse guard entrypoint (~10ms). Imports only pure policy + host adapters.
import { evaluateGuard, HOST_IDS, type HostId } from "./hosts.ts";
import { POLICY } from "./policy.ts";

function parseHost(argv: readonly string[]): HostId | null {
  const idx = argv.indexOf("--host");
  const value = idx >= 0 ? argv[idx + 1] : undefined;
  return HOST_IDS.includes(value as HostId) ? (value as HostId) : null;
}

const host = parseHost(process.argv);
if (!host) {
  console.error(`guard: expected --host <${HOST_IDS.join("|")}>`);
  process.exit(0);
}

try {
  const raw = await Bun.stdin.text();
  if (!raw.trim()) process.exit(0);
  const output = evaluateGuard(POLICY, host, JSON.parse(raw));
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
} catch {
  // Fail open so malformed host payloads never break unrelated shell commands.
  console.error(`guard (${host}): skipped malformed hook payload`);
  process.exit(0);
}
