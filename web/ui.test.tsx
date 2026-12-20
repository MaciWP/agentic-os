import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { ApiError } from "./api.ts";
import { failQuery, renderWith } from "./test-render.tsx";
import { ErrorState, GroupHead, InfoTip, InlineError, KpiStat, Segmented } from "./ui.tsx";

const reconnect = new ApiError(401, "reconnect_required", "token expired");
const render = (remote: boolean) =>
  renderWith(<ErrorState error={reconnect} />, [[["access"], { remote, desktop: !remote }]]);

describe("ErrorState", () => {
  test("Jira's reconnect links to the OAuth start only on the Mac; remote says where to do it", async () => {
    const mac = await render(false);
    expect(mac).toContain('href="/auth/atlassian/start"');
    // The remote ingress refuses /auth/* with a 409 JSON page: no link there.
    const remote = await render(true);
    expect(remote).not.toContain("/auth/");
    expect(remote).toContain("Reconnect it from the Mac");
  });

  test("a failed access read keeps the reconnect link: the Mac is the usual case", async () => {
    const html = await renderWith(<ErrorState error={reconnect} />, [], failQuery(["access"]));
    expect(html).toContain('href="/auth/atlassian/start"');
  });
});

describe("ErrorState request ID", () => {
  test("a failed call shows the ID that finds its line in the server log", async () => {
    const err = new ApiError(503, "pty_host_unavailable", "host gone", null, null, "r-1");
    expect(await renderWith(<ErrorState error={err} />)).toContain("Request ID: r-1");
    expect(await renderWith(<ErrorState error={reconnect} />)).not.toContain("Request ID");
  });
});

describe("InlineError", () => {
  test("is read out at once, in the app's red, with the caller's spacing", async () => {
    const html = await renderWith(
      <InlineError className="px-4 text-[12px]">push failed</InlineError>,
    );
    expect(html).toBe('<p role="alert" class="text-bad px-4 text-[12px]">push failed</p>');
    const inline = await renderWith(<InlineError as="span">bad path</InlineError>);
    expect(inline).toBe('<span role="alert" class="text-bad">bad path</span>');
  });
});

describe("GroupHead", () => {
  test("a 28px row: title in sentence case, then its count and an action at the right", () => {
    const html = renderToString(
      <GroupHead
        title="Waiting"
        count={3}
        mark={<i>dot</i>}
        action={<button type="button">Add</button>}
        as="h2"
      />,
    );
    expect(html).toContain('class="flex h-7');
    expect(html).toMatch(
      /<i>dot<\/i><h2 title="Waiting" class="truncate text-xs font-semibold text-ink-2">Waiting<\/h2>/,
    );
    expect(html).toContain(">3</span>");
    expect(html).toContain(
      '<span class="ml-auto shrink-0"><button type="button">Add</button></span>',
    );
    expect(html).not.toContain("uppercase");
  });

  test("leaves out the count and the action when there are none", () => {
    const html = renderToString(<GroupHead title="Done" />);
    expect(html).toBe(
      '<div class="flex h-7 min-w-0 shrink-0 items-center gap-2"><h3 title="Done" class="truncate text-xs font-semibold text-ink-2">Done</h3></div>',
    );
  });
});

describe("InfoTip", () => {
  test("an info button whose name is the whole note", () => {
    const html = renderToString(<InfoTip>Counts only this machine.</InfoTip>);
    expect(html).toContain('aria-label="Counts only this machine."');
    expect(html).toContain('type="button"');
  });
});

describe("KpiStat and Segmented", () => {
  test("KpiStat renders micro-label, tabular value, clamped progress bar and subtitle", () => {
    const html = renderToString(
      <KpiStat label="Context" value="42" unit="%" progress={140} tone="warn" sub="84K / 200K" />,
    );
    expect(html).toContain("Context");
    expect(html).toContain(">42<");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("width:100%");
    expect(html).toContain("84K / 200K");
  });

  test("Segmented marks only the active option as pressed inside a labelled fieldset", () => {
    const html = renderToString(
      <Segmented
        label="View"
        value="lanes"
        options={[
          { value: "state", label: "By state" },
          { value: "lanes", label: "Lanes" },
        ]}
        onChange={() => {}}
      />,
    );
    expect(html).toContain('aria-label="View"');
    expect(html).toMatch(/aria-pressed="false"[^>]*>By state</);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Lanes</);
  });
});
