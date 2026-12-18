import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { clip } from "./parsed.ts";

export type Source = {
  path: string;
  harness: "claude" | "codex" | "grok";
  sessionId: string;
  agent?: string;
  // A Claude subagent's meta file, which names its type: read into `agent` by withAgent.
  meta?: string;
  // Grok: the session folder's cwd, from its encoded name.
  cwd?: string;
  // A record of hook runs rather than a transcript: Poneglyph's run log, or Grok's updates.
  reader?: "runs" | "grok-hooks";
};

async function list(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => []);
}

const SubagentMeta = z.looseObject({ agentType: z.string().min(1) });

// A subagent's type, read from its meta file only when its transcript has something new to read.
// Opening every meta file on each run cost about 6 s with a cold disk cache (3,300 files,
// measured 2026-12-12), on a run every five minutes.
export async function withAgent(source: Source): Promise<Source> {
  if (!source.meta) return source;
  const meta = await Bun.file(source.meta)
    .json()
    .catch(() => null);
  const parsed = SubagentMeta.safeParse(meta);
  return { ...source, agent: clip(parsed.success ? parsed.data.agentType : "subagent") };
}

export async function claudeSources(home: string): Promise<Source[]> {
  const root = join(home, ".claude", "projects");
  const out: Source[] = [];
  for (const project of await list(root)) {
    const dir = join(root, project);
    for (const name of await list(dir)) {
      if (name.endsWith(".jsonl")) {
        out.push({ path: join(dir, name), harness: "claude", sessionId: basename(name, ".jsonl") });
        continue;
      }
      // A Workflow run keeps its agents one level deeper, in `workflows/<run>/`.
      const subagents = join(dir, name, "subagents");
      const workflows = join(subagents, "workflows");
      const runs = (await list(workflows)).map((run) => join(workflows, run));
      for (const folder of [subagents, ...runs])
        for (const file of await list(folder)) {
          if (!/^agent-[\w-]+\.jsonl$/.test(file)) continue;
          out.push({
            path: join(folder, file),
            harness: "claude",
            sessionId: name,
            meta: join(folder, file.replace(/\.jsonl$/, ".meta.json")),
          });
        }
    }
  }
  return out;
}

export async function codexSources(home: string): Promise<Source[]> {
  const root = join(home, ".codex", "sessions");
  const out: Source[] = [];
  for (const y of await list(root))
    for (const m of await list(join(root, y)))
      for (const d of await list(join(root, y, m)))
        for (const name of await list(join(root, y, m, d)))
          if (/^rollout-.*\.jsonl$/.test(name))
            out.push({ path: join(root, y, m, d, name), harness: "codex", sessionId: "" });
  return out;
}

export async function grokSources(home: string): Promise<Source[]> {
  const root = join(home, ".grok", "sessions");
  const out: Source[] = [];
  for (const folder of await list(root)) {
    let cwd: string;
    try {
      cwd = decodeURIComponent(folder);
    } catch {
      continue;
    }
    for (const id of await list(join(root, folder))) {
      const path = join(root, folder, id, "events.jsonl");
      if (await Bun.file(path).exists()) out.push({ path, harness: "grok", sessionId: id, cwd });
      const updates = join(root, folder, id, "updates.jsonl");
      if (await Bun.file(updates).exists())
        out.push({ path: updates, harness: "grok", sessionId: id, cwd, reader: "grok-hooks" });
    }
  }
  return out;
}

// Poneglyph's hooks log one line per run here, whichever harness ran them.
export async function hookRunSources(home: string): Promise<Source[]> {
  const root = join(home, ".claude", "learned", "hook-runs");
  return (await list(root))
    .filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name))
    .map((name) => ({ path: join(root, name), harness: "claude", sessionId: "", reader: "runs" }));
}
