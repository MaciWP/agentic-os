import { describe, expect, test } from "bun:test";
import { renderWith } from "../../test-render.tsx";
import { CheckBody, EnvsActions, NewEnvBody } from "./env.tsx";
import type { RemovePreview } from "./env-jobs.ts";
import { newEnvProblem } from "./env-new.tsx";
import { RemoveEnv, removeRequest } from "./env-remove.tsx";
import {
  porcelain,
  RemoveIntro,
  RemoveLastCall,
  RemoveLosses,
  Stepper,
} from "./env-remove-steps.tsx";
import { JobOutput } from "./job-output.tsx";
import { job, projects, summary, withJob } from "./test-fixtures.ts";

describe("newEnvProblem", () => {
  const ok = (key: string, name: string) => newEnvProblem(key, name, ["backend"], ["abc-1"]);

  test("a ticket key, a free name and a repo can start", () => {
    expect(ok("ABC-123", "abc-123")).toBeNull();
    expect(ok("ABC-123", "other.name_2")).toBeNull();
  });

  test("names the missing or malformed ticket", () => {
    expect(ok("", "x")).toContain("Enter the ticket key");
    expect(ok("FEATURE/ABC-1", "x")).toContain("is not a ticket key");
    expect(ok("ABC", "x")).toContain("is not a ticket key");
  });

  test("names a name the provider would refuse", () => {
    expect(ok("ABC-2", "")).toContain("Enter a name");
    for (const name of ["con espacio", "-opcion", ".oculto", "a/b", "x".repeat(64)])
      expect(ok("ABC-2", name)).toContain("only allows");
  });

  test("an env that exists and no repos are refused", () => {
    expect(ok("ABC-1", "abc-1")).toBe("There is already an environment “abc-1”.");
    expect(newEnvProblem("ABC-2", "abc-2", [], [])).toBe("Pick at least one repo.");
  });
});

describe("JobOutput", () => {
  test("a finished job shows how long it took and what the provider wrote", async () => {
    const html = await renderWith(<JobOutput summary={summary()} />, [
      withJob(job({ output: "pulled backend\n" })),
    ]);
    expect(html).toContain('aria-label="Result: Update env-a"');
    expect(html).toContain("finished · 1:05");
    expect(html).toContain("pulled backend");
  });

  test("a failure says why; a long output says it shows only its end", async () => {
    const failed = { state: "failed", error: "exited with 3" } as const;
    const html = await renderWith(<JobOutput summary={summary(failed)} />, [
      withJob(job({ ...failed, output: "x", truncated: true })),
    ]);
    expect(html).toContain("failed: exited with 3");
    expect(html).toContain("its last 256 KB");
  });

  test("a running job with nothing written yet says it waits", async () => {
    const running = { state: "running", endedAt: null } as const;
    const html = await renderWith(<JobOutput summary={summary(running)} />, [
      withJob(job(running)),
    ]);
    expect(html).toContain("running");
    expect(html).toContain("Waiting for the provider’s first line");
  });
});

describe("removing an env", () => {
  const preview = (over: Partial<RemovePreview> = {}): RemovePreview => ({
    dirty: {},
    unpublished: {},
    recoverableOnly: false,
    warnings: [],
    fingerprint: "f".repeat(64),
    open: [],
    ...over,
  });
  const noop = () => {};

  test("the stepper marks the steps done, the current one and how many there are", async () => {
    const html = await renderWith(<Stepper steps={["intro", "losses", "last"]} current="losses" />);
    expect(html).toContain("Step 2 of 3 · What would be lost");
    expect(html).toContain('aria-current="step" aria-label="Step 2: What would be lost"');
    const clean = await renderWith(<Stepper steps={["intro", "last"]} current="last" />);
    expect(clean).toContain("Step 2 of 2 · Last warning");
  });

  test("step 1 says what goes and waits for the dry run before going on", async () => {
    const props = { name: "env-a", onRecheck: noop, onCancel: noop, onNext: noop };
    const checking = await renderWith(<RemoveIntro {...props} checking error={null} />);
    expect(checking).toContain(
      "Git branches stay. Terminals open inside the environment close on delete.",
    );
    expect(checking).toContain("Checking what would be lost");
    expect(checking).toMatch(/disabled=""[^>]*>Yes, continue</);
    const failed = await renderWith(<RemoveIntro {...props} checking={false} error="boom" />);
    expect(failed).toContain("Could not check: boom");
    expect(failed).toContain(">Check again</button>");
  });

  test("step 2 lists every loss, commits first, and goes on only once reviewed", async () => {
    const files = Array.from({ length: 12 }, (_, i) => ` M src/f${i}.ts`);
    const html = await renderWith(
      <RemoveLosses
        preview={preview({
          unpublished: { contract: ["abc123 wip"] },
          dirty: { backend: ["?? reports/", ...files] },
        })}
        onBack={noop}
        onNext={noop}
      />,
    );
    expect(html).toContain("14 pending changes");
    expect(html.indexOf("Commits not on any remote")).toBeLessThan(
      html.indexOf("Uncommitted changes"),
    );
    // Every line, without a cut: the last place to see them.
    expect(html).toContain("src/f11.ts");
    expect(html).toContain("I have reviewed the 14 changes that would be lost");
    expect(html).toMatch(/disabled=""[^>]*>Yes, continue</);
  });

  test("step 3 is the last call: one box ticked, a red button that starts off", async () => {
    const props = { name: "env-a", pending: false, onBack: noop, onRecheck: noop, onRemove: noop };
    const lossy = preview({
      dirty: { backend: ["?? reports/"], contract: [" M package-lock.json"] },
    });
    const html = await renderWith(<RemoveLastCall {...props} preview={lossy} error={null} />);
    expect(html).toContain("This cannot be undone");
    expect(html).toContain("2 changes in backend, contract would be lost.");
    expect(html).toContain(
      'Yes, delete <span class="font-mono">env-a</span> and lose these changes',
    );
    expect(html).not.toContain('type="text"');
    expect(html).toMatch(/class="btn btn-danger[^"]*" disabled=""/);
    expect(html).not.toContain("open terminal");
    const clean = await renderWith(
      <RemoveLastCall
        {...props}
        preview={preview({ warnings: ["docker: not running"] })}
        error="what is pending has changed"
      />,
    );
    expect(clean).toContain("No work is lost");
    expect(clean).toContain("docker: not running");
    expect(clean).toContain("what is pending has changed");
    expect(clean).toContain(">Check again</button>");
  });

  test("step 3 names the open terminals the remove closes, without asking anything more", async () => {
    const props = { name: "env-a", pending: false, onBack: noop, onRecheck: noop, onRemove: noop };
    const open = [
      { id: "t1", name: "claude", folder: "env-a/backend" },
      { id: "t2", name: "shell", folder: "env-a" },
    ];
    const html = await renderWith(
      <RemoveLastCall {...props} preview={preview({ open })} error={null} />,
    );
    expect(html).toContain("2 open terminals will close. Check they have nothing half-done:");
    expect(html).toContain('“claude” in <span class="font-mono">env-a/backend</span>');
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    const one = await renderWith(
      <RemoveLastCall {...props} preview={preview({ open: open.slice(0, 1) })} error={null} />,
    );
    expect(one).toContain("1 open terminal will close. Check it has nothing half-done:");
  });

  test("the remove sends the fingerprint of the approved losses, and none when clean", () => {
    const approved = preview({ dirty: { backend: ["?? reports/"] }, fingerprint: "a".repeat(64) });
    expect(removeRequest("env-a", approved)).toEqual({
      action: "remove",
      name: "env-a",
      confirm: "env-a",
      seen: "a".repeat(64),
    });
    expect(removeRequest("env-a", preview())).not.toHaveProperty("seen");
  });

  test("the remove closes only the open terminals the user saw listed", () => {
    const open = [{ id: "t1", name: "claude", folder: "env-a/backend" }];
    expect(removeRequest("env-a", preview({ open }))).toMatchObject({ close: ["t1"] });
    expect(removeRequest("env-a", preview())).not.toHaveProperty("close");
  });

  test("porcelain lines read as a word and a path", () => {
    expect(porcelain("?? reports/")).toEqual({ word: "new", path: "reports/" });
    expect(porcelain(" M package-lock.json")).toEqual({
      word: "modified",
      path: "package-lock.json",
    });
    expect(porcelain("D  old.ts")).toEqual({ word: "deleted", path: "old.ts" });
    expect(porcelain("contract:  M openapi.yaml")).toEqual({
      word: "modified",
      path: "contract/openapi.yaml",
    });
    expect(porcelain("something else")).toEqual({ word: null, path: "something else" });
  });
});

describe("env panes", () => {
  test("“Delete environment…” waits while the env is busy and opens no modal by itself", async () => {
    const busy = await renderWith(<RemoveEnv name="env-a" busy />);
    expect(busy).toMatch(/disabled=""[^>]*aria-label="Delete environment…"/);
    const idle = await renderWith(<RemoveEnv name="env-a" busy={false} />);
    expect(idle).toContain('aria-label="Delete environment…"');
    expect(idle).not.toMatch(/disabled=""[^>]*aria-label="Delete environment…"/);
    expect(idle).not.toContain("<dialog");
  });

  const created = summary({ id: "c1", action: "create", env: "abc-9" });
  const status: [unknown[], unknown] = [
    ["envjobs", "status"],
    {
      configured: true,
      shared: { value: { running: 3, envs: ["env-a"], ports: {} }, error: null },
      proxy: { value: null, error: "proxy status exited with 4: boom" },
    },
  ];
  const idle = { pending: false, error: null, start: async () => true };

  test("the Environments buttons: a create running shows on “New”, and no modal opens by itself", async () => {
    const html = await renderWith(<EnvsActions envs={projects().envs} />, [
      [["envjobs"], { jobs: [{ ...created, state: "running", endedAt: null }] }],
    ]);
    expect(html).toContain('aria-label="New environment (one is being created)"');
    expect(html).toContain('aria-label="Diagnostics"');
    expect(html).not.toContain("<dialog");
  });

  test("New environment: the form, every repo, and the new env's progress", async () => {
    const html = await renderWith(<NewEnvBody envs={projects().envs} jobs={idle} />, [
      [["envjobs"], { jobs: [created] }],
      withJob(job({ ...created, output: "cloning backend" })),
    ]);
    expect(html).toContain('aria-label="New environment"');
    expect(html).toContain(">backend</span>");
    expect(html).toMatch(/disabled=""[^>]*>Create environment</);
    expect(html).toContain("cloning backend");
  });

  test("Diagnostics: every status and the check-up", async () => {
    const html = await renderWith(<CheckBody envs={projects().envs} check={idle} />, [
      [["envjobs"], { jobs: [created] }],
      status,
    ]);
    expect(html).toContain("3 running");
    expect(html).toContain("used by env-a");
    expect(html).toContain("proxy status exited with 4: boom");
    expect(html).toContain('<span class="font-mono">env-a</span>');
    expect(html).toContain(">Check</button>");
    expect(html).not.toContain('aria-label="Result: Diagnosis"');
    // The create's progress belongs to "New environment".
    expect(html).not.toContain("abc-9");
  });
});
