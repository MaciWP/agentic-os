import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS } from "../../../shared/agent-commands.ts";
import { agentCommands } from "./commands.ts";

const root = await mkdtemp(join(tmpdir(), "aos-commands-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const home = join(root, "home");
const cwd = join(root, "project");

async function put(path: string, text: string) {
  await mkdir(join(path, ".."), { recursive: true });
  await Bun.write(path, text);
}
const skill = (base: string, folder: string, frontmatter: string) =>
  put(join(base, ".claude", "skills", folder, "SKILL.md"), `---\n${frontmatter}\n---\n\n# Body\n`);

describe("agentCommands", () => {
  test("lists the user's and the project's skills and commands, by name", async () => {
    await skill(home, "dev-workflow", "name: dev-workflow\ndescription: Applies the loop. More.");
    await skill(cwd, "impeccable", 'name: impeccable\ndescription: "Design review: critique"');
    await skill(cwd, "no-frontmatter-name", "description: Named after its folder");
    await skill(cwd, "shadcn", "name: shadcn\nuser-invocable: false\ndescription: Model only");
    await put(
      join(home, ".claude", "commands", "expert-role.md"),
      "---\ndescription: A role\n---\n",
    );
    await put(join(home, ".claude", "commands", "sync.ts"), "export {};\n");
    await put(join(cwd, ".claude", "commands", "plain.md"), "No frontmatter here.\n");
    expect(await agentCommands(home, cwd)).toEqual([
      { name: "dev-workflow", hint: "Applies the loop." },
      { name: "expert-role", hint: "A role" },
      { name: "impeccable", hint: "Design review: critique" },
      { name: "no-frontmatter-name", hint: "Named after its folder" },
      { name: "plain", hint: "" },
    ]);
  });

  test("a folded description gives its first sentence; a long one is cut", async () => {
    const base = join(root, "folded");
    await skill(
      base,
      "folded",
      "name: folded\ndescription: >-\n  First line goes on\n  and ends here. Second sentence.\nother: x",
    );
    await skill(base, "long", `name: long\ndescription: ${"word ".repeat(100)}`);
    const [folded, long] = await agentCommands(join(root, "nobody"), base);
    expect(folded).toEqual({ name: "folded", hint: "First line goes on and ends here." });
    expect(long?.hint).toHaveLength(COMMANDS.hint);
  });

  test("the project's wins over the user's of the same name; an odd name is left out", async () => {
    const mine = join(root, "home2");
    const proj = join(root, "project2");
    await skill(mine, "same", "name: same\ndescription: The user's");
    await skill(proj, "same", "name: same\ndescription: The project's");
    await skill(proj, "odd", "name: has spaces and /slashes\ndescription: No");
    expect(await agentCommands(mine, proj)).toEqual([{ name: "same", hint: "The project's" }]);
  });

  test("a linked command file counts; a link to nowhere is left out", async () => {
    const base = join(root, "linked");
    const kept = join(root, "elsewhere", "shared.md");
    await put(kept, "---\ndescription: Kept in another repo\n---\n");
    await mkdir(join(base, ".claude", "commands"), { recursive: true });
    await symlink(kept, join(base, ".claude", "commands", "shared.md"));
    await symlink(join(root, "missing.md"), join(base, ".claude", "commands", "gone.md"));
    expect(await agentCommands(join(root, "nobody"), base)).toEqual([
      { name: "shared", hint: "Kept in another repo" },
    ]);
  });

  test("no folders, no commands", async () => {
    expect(await agentCommands(join(root, "none"), join(root, "nowhere"))).toEqual([]);
  });
});
