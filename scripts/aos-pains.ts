// `aos pains`: the observability register for an agent, read straight from the databases, so it
// answers while the server is down too. One line per pain, worst first: the figure, its change
// against the window before, the verdict and the action. `--json` for every field, plus what a
// rerun needs to agree: the cut, what the cut can see (cursor) and the last ingest.
import { homedir } from "node:os";
import { resolve } from "node:path";
import { DATA_DIR } from "../server/config-host.ts";
import {
  closeObserveDbs,
  type ObserveDbs,
  openObserveDbs,
  type PainSource,
} from "../server/features/observe/dbs.ts";
import { minuteCut, painsReport } from "../server/features/observe/report.ts";
import {
  byWorst,
  Cut,
  type Harness,
  type PainReading,
  type PainsReport,
} from "../shared/observe/pain.ts";
import { parseSince } from "./aos-trace.ts";

const WEEK_MS = 7 * 86_400_000;

export type PainsArgs = {
  since?: string;
  until?: string;
  json?: boolean;
  wide?: boolean;
  project?: string;
};

export async function pains(
  a: PainsArgs,
  dbs: ObserveDbs,
  now: number,
  sources?: PainSource[],
): Promise<PainsReport> {
  let until: number | undefined;
  if (a.until !== undefined) {
    if (!Cut.safeParse(a.until).success)
      throw new Error(`--until takes an ISO time with its offset (…Z or …+01:00), not ${a.until}`);
    until = minuteCut(Date.parse(a.until));
  }
  const report = await painsReport(
    { until, spanMs: parseSince(a.since, WEEK_MS) },
    dbs,
    now,
    sources,
  );
  const project = projectName(a.project, dbs);
  if (!project) return report;
  const known = new Set(
    [...report.historical, ...report.live].flatMap((r) =>
      (r.byProject ?? []).map((p) => p.project),
    ),
  );
  if (!known.has(project))
    throw new Error(`unknown project ${project}; known: ${[...known].sort().join(", ") || "none"}`);
  return forProject(report, project);
}

// A path (".", "~/x", "/a/b", "../c") names the project it is in; anything else is a name.
export function projectName(arg: string | undefined, dbs: Pick<ObserveDbs, "projectOf">) {
  if (arg === undefined || arg === "all") return null;
  if (!/^[.~/]/.test(arg)) return arg;
  return dbs.projectOf(resolve(arg.replace(/^~(?=\/|$)/, homedir())));
}

// The report as one project sees it: each figure is that project's; a reading that cannot be
// split says so instead of passing the whole off as the project's.
export function forProject(report: PainsReport, project: string): PainsReport {
  const one = (r: PainReading): PainReading => {
    // An account-wide figure is the same for every project: shown whole, and named so on the line.
    if (!r.byProject)
      return {
        ...r,
        title: `${r.title} (account wide)`,
        coverage: /not split by project|no project split/.test(r.coverage)
          ? r.coverage
          : `not split by project; ${r.coverage}`,
      };
    const p = r.byProject.find((x) => x.project === project);
    // The verdict was judged on all projects; a project's own is unknown unless its source
    // judged it.
    return {
      ...r,
      value: p?.value ?? null,
      previous: p?.previous ?? null,
      // The snapshot day dated the whole's previous figure, not the project's.
      previousAt: undefined,
      // The whole's reason is not the project's: a project with no figure just had none.
      notComparable: p?.value != null || r.value === null ? r.notComparable : undefined,
      verdict: p?.verdict ?? "unknown",
      coverage: `project ${project}; all projects are ${r.verdict}; ${r.coverage}`,
      byProject: p ? [p] : [],
    };
  };
  return {
    ...report,
    historical: report.historical.map(one).sort(byWorst),
    live: report.live.map(one).sort(byWorst),
  };
}

const HARNESS: Record<Harness, string> = { claude: "Claude", codex: "Codex", grok: "Grok" };
export const harnessLabel = (h: Harness[]) =>
  h.length === 1 ? `${HARNESS[h[0] as Harness]} only` : h.map((x) => HARNESS[x]).join(" + ");

// The project that fares worst on this measure, among those with a figure. For a count the top
// project is only the largest (the busiest one always has most), so it is named so.
function worstProject(r: PainReading) {
  const seen = (r.byProject ?? []).filter((p) => p.value !== null);
  if (seen.length < 2) return null;
  const sign = r.better === "lower" ? 1 : -1;
  return seen.reduce((w, p) => (sign * ((p.value ?? 0) - (w.value ?? 0)) > 0 ? p : w));
}

const num = (v: number) =>
  Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
const figure = (v: number | null, unit: string) =>
  v === null ? "no data" : unit === "count" ? num(v) : `${num(v)} ${unit}`;

// "the 7 d before", "the 12 h before": what `previous` covers, from the window asked.
export function before(report: PainsReport): string {
  const ms = Date.parse(report.until) - Date.parse(report.since);
  const span = ms % 86_400_000 === 0 ? `${ms / 86_400_000} d` : `${num(ms / 3_600_000)} h`;
  return `the ${span} before`;
}

function change(r: PainReading, prior: string): string {
  // With no figure yet, the reason says since when it counts and when its first figure is due.
  if (r.notComparable && r.value === null) return `no figure yet: ${r.notComparable}`;
  if (r.notComparable) return `not comparable with ${prior}: ${r.notComparable}`;
  if (r.value === null)
    return r.kind === "live" ? "read now, no history to compare" : "no figure for this window";
  if (r.previous === null)
    return r.kind === "live" ? "read now, no history to compare" : `nothing for ${prior}`;
  // A live figure's previous is its snapshot of about a week before, whatever window was asked.
  const vs = r.previousAt ? r.previousAt.slice(0, 10) : prior;
  const d = r.value - r.previous;
  if (d === 0) return `same as ${vs}`;
  const worse = r.better === "lower" ? d > 0 : d < 0;
  return `${d > 0 ? "+" : ""}${num(d)} vs ${vs} (${worse ? "worse" : "better"})`;
}

// A default line fits a terminal: code, verdict, name, figure, change and action. `--wide` adds
// what it covers, when a live figure was read and the worst project.
export const LINE_MAX = 160;
const clip = (s: string) => (s.length <= LINE_MAX ? s : `${s.slice(0, LINE_MAX - 1)}…`);

export function render(report: PainsReport, wide = false): string {
  const all = [...report.historical, ...report.live];
  const { usageToUntil: u } = report.cursor;
  const head = `pains ${report.since} → ${report.until} · ingest ${report.lastIngest ?? "never"} · cursor ${u.rows} calls`;
  if (!all.length) return `${head}\nno measures yet`;
  const prior = before(report);
  const lines = all.sort(byWorst).map((r) => {
    const head = [
      `${r.id} ${r.verdict.toUpperCase()} ${r.title}: ${figure(r.value, r.unit)}`,
      change(r, prior),
      `do: ${r.action}`,
    ].join(" · ");
    if (!wide) return clip(head);
    const when = r.kind === "live" ? `live at ${r.at}` : "";
    const worst = worstProject(r);
    return [
      head,
      `${harnessLabel(r.harnesses)}: ${r.coverage}${when ? ` · ${when}` : ""}`,
      ...(worst
        ? [
            `${r.unit === "count" ? "largest" : "worst"} project ${worst.project}: ${figure(worst.value, r.unit)}`,
          ]
        : []),
    ].join(" · ");
  });
  return [head, ...lines].join("\n");
}

export async function runPains(
  a: PainsArgs,
  out: (s: string) => void,
  dataDir = DATA_DIR,
  now = Date.now(),
): Promise<number> {
  const dbs = openObserveDbs(dataDir);
  try {
    const report = await pains(a, dbs, now);
    out(a.json ? JSON.stringify(report, null, 2) : render(report, a.wide));
    return 0;
  } finally {
    closeObserveDbs(dbs);
  }
}
