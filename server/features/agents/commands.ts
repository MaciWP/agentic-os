import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type AgentCommand, COMMANDS } from "../../../shared/agent-commands.ts";
import { FRONTMATTER, frontmatterFields } from "../../../shared/work-bar.ts";

// What the user can invoke after a "/" in a Claude terminal, besides Claude's own commands:
// the skills and custom commands of its project and of the user. Read from their files' first
// bytes: the name and one line of the description, nothing of the body.
// ponytail: plugin skills and commands in subfolders (`/folder:name`) are not listed; add them
// when one is missed in the reader's list.

// A frontmatter fits well inside this; the body is never read.
const HEAD_BYTES = 4096;

// The description's first line. A folded or literal block (`description: >-`) continues on the
// indented lines below its key.
function describe(head: string, value: string | undefined): string {
  let text = value ?? "";
  if (/^[>|][+-]?$/.test(text)) {
    const lines = FRONTMATTER.exec(head)?.[1]?.split(/\r?\n/) ?? [];
    const at = lines.findIndex((line) => /^description:/.test(line));
    const block: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (!/^\s+\S/.test(line)) break;
      block.push(line.trim());
    }
    text = block.join(" ");
  }
  const sentence = /^(.*?\.)(\s|$)/.exec(text)?.[1] ?? text;
  return sentence.slice(0, COMMANDS.hint);
}

async function headOf(path: string): Promise<string | null> {
  try {
    return await Bun.file(path).slice(0, HEAD_BYTES).text();
  } catch {
    return null;
  }
}

const names = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((e) => !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

// A skill is a folder with a SKILL.md; one marked `user-invocable: false` is the model's only.
async function skillsIn(root: string): Promise<AgentCommand[]> {
  const out: AgentCommand[] = [];
  for (const entry of await names(root)) {
    if (entry.isFile()) continue;
    const head = await headOf(join(root, entry.name, "SKILL.md"));
    if (head === null) continue;
    const fields = Object.fromEntries(frontmatterFields(head).reverse());
    if (fields["user-invocable"] === "false") continue;
    out.push({ name: fields.name || entry.name, hint: describe(head, fields.description) });
  }
  return out;
}

// A custom command is a Markdown file named after it.
async function commandsIn(root: string): Promise<AgentCommand[]> {
  const out: AgentCommand[] = [];
  for (const entry of await names(root)) {
    // A linked file counts (a command kept in another repo); a link to nowhere has no head.
    if (!(entry.isFile() || entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue;
    const head = await headOf(join(root, entry.name));
    if (head === null) continue;
    const fields = Object.fromEntries(frontmatterFields(head).reverse());
    out.push({ name: entry.name.slice(0, -3), hint: describe(head, fields.description) });
  }
  return out;
}

// The project's first: where two share a name, Claude Code runs the project's.
export async function agentCommands(home: string, cwd: string): Promise<AgentCommand[]> {
  const roots = [join(cwd, ".claude"), join(home, ".claude")];
  const found = (
    await Promise.all(
      roots.flatMap((root) => [skillsIn(join(root, "skills")), commandsIn(join(root, "commands"))]),
    )
  ).flat();
  const byName = new Map<string, AgentCommand>();
  for (const c of found) {
    const name = c.name.trim();
    if (!/^[\w:.-]+$/.test(name) || name.length > COMMANDS.name || byName.has(name)) continue;
    byName.set(name, { name, hint: c.hint });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, COMMANDS.max);
}
