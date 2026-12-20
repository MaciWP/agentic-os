import { readdir } from "node:fs/promises";
import { join } from "node:path";

// Claude's transcript for a session, in whichever project folder Claude filed it. Here, not in
// agents/, because the PTY host reads it too (a resume of a session never written starts anew)
// and reaches no feature but terminals.
export async function claudeTranscript(home: string, sessionId: string): Promise<string | null> {
  const root = join(home, ".claude", "projects");
  for (const dir of await readdir(root).catch(() => [] as string[])) {
    const path = join(root, dir, `${sessionId}.jsonl`);
    if (await Bun.file(path).exists()) return path;
  }
  return null;
}
