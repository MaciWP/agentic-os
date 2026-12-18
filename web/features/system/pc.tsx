import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { MachineView } from "../../../shared/machine-view.ts";
import type { Orphan } from "../../../shared/orphans.ts";
import { t as tx } from "../../i18n.ts";
import { UI_LANGUAGE } from "../../locale.ts";
import { errorText, InlineError } from "../../ui.tsx";
import { askDesktop, type DesktopPermission, desktopPermission } from "../alerts/desktop.ts";
import { HarnessChip } from "../terminals/harness.tsx";
import { useOpenTile } from "../terminals/node-link.tsx";
import type { TerminalInfo } from "../terminals/queries.ts";
import {
  NO_TERMINALS,
  type RendererChoice,
  type RendererState,
  setRendererChoice,
  useRenderer,
} from "../terminals/renderer.ts";
import { closeSystem, openSystem } from "./open.ts";
import { OrphansSection, useOrphans, useStopOrphans } from "./orphans.tsx";
import { DesktopRow, PausedSection, RendererRow, Row, ScreenRow, usageOr } from "./panel-rows.tsx";
import {
  gbOfKb,
  MEMORY_PART,
  MEMORY_SHORT,
  memoryShort,
  pcFigures,
  pressureOf,
  TONE_TEXT,
  USER_GROUP,
} from "./pc-text.ts";
import {
  askLanguage,
  type ScreenChoice,
  type SystemSnapshot,
  useHoldScreen,
  useResumePaused,
} from "./queries.ts";
import { Card } from "./subscriptions.tsx";

// The PC dialog: the Mac's figures in one strip, where its memory goes, what was left running
// without a terminal (closed in one go), the app itself with its restarts, and the settings.

// Each part of the memory bar: shades of the ink, darker for what is easier to get back. The
// legend names each in words; the colour only tells the parts apart.
const PART_FILL = {
  app: "bg-ink",
  kernel: "bg-ink/70",
  gpu: "bg-ink/55",
  compressed: "bg-ink/40",
  cache: "bg-ink/20",
  free: "bg-line",
} as const;

// The figures read first, large; the rest on one quiet line under them, unless one is bad
// (round 10, 12-14: at a glance).
const MAIN_FIGURES = new Set(["pressure", "swap", "cpu", "disk"]);

function Strip({ m }: { m: MachineView }) {
  const all = pcFigures(m);
  const main = all.filter((f) => MAIN_FIGURES.has(f.key) || f.tone === "bad");
  const rest = all.filter((f) => !main.includes(f));
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
        {main.map((f) => (
          <div
            key={f.key}
            className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-line bg-bg px-3 py-2.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]"
          >
            <dt className="text-2xs text-ink-2">{f.label}</dt>
            <dd
              className={`font-semibold text-lg leading-6 tabular-nums ${TONE_TEXT[f.tone] || "text-ink"}`}
            >
              {f.value}
            </dd>
            {f.sub && (
              // Wraps rather than cut: it carries figures ("7.9 of 8 cores busy").
              <dd className="text-pretty text-2xs text-ink-2 tabular-nums">{f.sub}</dd>
            )}
          </div>
        ))}
      </dl>
      {rest.length > 0 && (
        <dl className="flex flex-wrap gap-x-6 gap-y-1 px-1 text-xs">
          {rest.map((f) => (
            <div key={f.key} className="flex min-w-0 items-baseline gap-1.5">
              <dt className="text-ink-2">{f.label}</dt>
              <dd className={`font-medium tabular-nums ${TONE_TEXT[f.tone] || "text-ink"}`}>
                {f.value}
              </dd>
              {f.sub && <dd className="text-2xs text-ink-2 tabular-nums">{f.sub}</dd>}
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function MemoryCard({ m }: { m: MachineView }) {
  const pressure = pressureOf(m);
  const total = m.memory.totalKb;
  return (
    <Card
      title={tx("Memory · {total}", { total: gbOfKb(total) })}
      aside={
        <span className={TONE_TEXT[pressure.tone]}>
          {tx("Pressure: {word}", { word: pressure.word })}
        </span>
      }
    >
      {m.memory.parts.length === 0 ? (
        <p className="text-xs text-ink-2">{tx("The last reading did not split the memory.")}</p>
      ) : (
        <>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-line" aria-hidden>
            {m.memory.parts.map((p) => (
              <div
                key={p.part}
                className={PART_FILL[p.part]}
                style={{ width: `${(p.kb / total) * 100}%` }}
              />
            ))}
          </div>
          <ul
            aria-label={tx("Memory by part")}
            className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs"
          >
            {m.memory.parts.map((p) => (
              <li key={p.part} className="flex min-w-0 items-center gap-1.5">
                <span className={`size-2 shrink-0 rounded-sm ${PART_FILL[p.part]}`} />
                <span className="truncate text-ink-2">{MEMORY_PART[p.part]}</span>
                <span className="ml-auto whitespace-nowrap text-ink tabular-nums">
                  {gbOfKb(p.kb)}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-2xs text-ink-2">
            {tx(
              "Compressed memory grows before swap does: it is the first sign that the Mac is running short.",
            )}
          </p>
        </>
      )}
    </Card>
  );
}

function WhoCard({ m }: { m: MachineView }) {
  const top = m.groups[0]?.kb ?? 0;
  return (
    <Card title={tx("Who uses the memory")} aside={tx("every 30 s")}>
      <ul aria-label={tx("Memory by group")} className="flex flex-col gap-2">
        {m.groups.map((g) => {
          const names = g.top.map((t) => t.label).join(", ");
          return (
            <li key={g.group} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="text-ink">{USER_GROUP[g.group]}</span>
                <span className="text-ink-2 tabular-nums">{gbOfKb(g.kb)}</span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-line" aria-hidden>
                <div
                  className="h-full rounded-full bg-ink-2"
                  style={{ width: `${top ? (g.kb / top) * 100 : 0}%` }}
                />
              </div>
              {names && (
                <p className="truncate text-2xs text-ink-2" title={names}>
                  {names}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-2xs text-ink-2">
        {tx(
          "Each process's footprint counts its compressed pages whole, so the groups can add up to more than the Mac has.",
        )}
      </p>
    </Card>
  );
}

// The processes left with no terminal, by command: one confirm closes them all.
export function groupOrphans(list: Orphan[]) {
  const groups = new Map<string, { command: string; n: number; mb: number }>();
  for (const o of list) {
    const g = groups.get(o.command) ?? { command: o.command, n: 0, mb: 0 };
    g.n += 1;
    g.mb += o.footprintMb ?? 0;
    groups.set(o.command, g);
  }
  return [...groups.values()].sort((a, b) => b.n - a.n);
}

function ProcessesCard({ lit }: { lit: boolean }) {
  const q = useOrphans();
  const stop = useStopOrphans();
  const [asking, setAsking] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const none = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  const list = q.data?.orphans ?? [];
  const empty = q.isSuccess && list.length === 0;
  // The last one closed takes its button with it: the focus moves to what is said instead.
  useEffect(() => {
    if (empty && document.activeElement === document.body) none.current?.focus();
  }, [empty]);
  const result = stop.data;
  return (
    <Card id="pc-processes" title={tx("Processes without a terminal")} lit={lit}>
      {q.isPending ? (
        <p className="text-xs text-ink-2">{tx("Reading the processes…")}</p>
      ) : q.isError && !q.data ? (
        <InlineError className="text-xs">
          {tx("Could not list them: {error}", { error: errorText(q.error) })}
        </InlineError>
      ) : empty ? (
        <p ref={none} tabIndex={-1} className="text-xs text-ink-2">
          {tx("None: every process the app or its agents started has its terminal.")}
        </p>
      ) : (
        <>
          <ul aria-label={tx("By command")} className="flex flex-col gap-1">
            {groupOrphans(list).map((g) => (
              <li key={g.command} className="flex items-baseline justify-between gap-3 text-xs">
                <span className="min-w-0 truncate font-mono text-ink" title={g.command}>
                  {g.command}
                </span>
                <span className="shrink-0 text-ink-2 tabular-nums">
                  {g.n} · {gbOfKb(g.mb * 1024)}
                </span>
              </li>
            ))}
          </ul>
          {asking ? (
            <fieldset className="flex flex-wrap items-center gap-2 text-xs">
              <legend className="sr-only">{tx("Close every process without a terminal")}</legend>
              <span className="min-w-0 flex-1 text-ink">
                {list.length === 1
                  ? tx("Close it? What it had not saved is lost.")
                  : tx("Close all {n}? What they had not saved is lost.", { n: list.length })}
              </span>
              <button
                type="button"
                className="btn btn-danger h-7 px-2"
                onClick={() => {
                  setAsking(false);
                  stop.mutate(list);
                }}
              >
                {list.length === 1 ? tx("Close it") : tx("Close them")}
              </button>
              <button
                ref={keep}
                type="button"
                className="btn h-7 px-2"
                onClick={() => setAsking(false)}
              >
                {tx("Keep")}
              </button>
            </fieldset>
          ) : (
            <button
              type="button"
              className="btn self-start"
              disabled={stop.isPending}
              onClick={() => setAsking(true)}
            >
              {stop.isPending
                ? tx("Closing…")
                : list.length === 1
                  ? tx("Close it…")
                  : tx("Close all {n}…", { n: list.length })}
            </button>
          )}
          <details className="text-xs">
            <summary className="cursor-pointer text-ink-2 hover:text-ink">
              {tx("One by one")}
            </summary>
            <div className="mt-2">
              <OrphansSection titled={false} />
            </div>
          </details>
        </>
      )}
      <p role="status" className="text-2xs text-ink-2 empty:hidden">
        {result
          ? [
              tx("{n} closed", { n: result.stopped.length }),
              result.refused.length === 1
                ? tx("1 no longer an orphan, left alone")
                : result.refused.length
                  ? tx("{n} no longer orphans, left alone", { n: result.refused.length })
                  : "",
            ]
              .filter(Boolean)
              .join(" · ")
          : ""}
      </p>
      {result?.failed.map((f) => (
        <InlineError key={f.pid} className="text-xs">
          {tx("Pid {pid} not closed: {error}", { pid: f.pid, error: f.error })}
        </InlineError>
      ))}
      {stop.isError && (
        <InlineError className="text-xs">
          {tx("Not closed: {error}", { error: errorText(stop.error) })}
        </InlineError>
      )}
    </Card>
  );
}

function AppCard({
  s,
  list,
  onOpen,
}: {
  s: SystemSnapshot;
  list: TerminalInfo[];
  onOpen: (id: string) => void;
}) {
  const resume = useResumePaused();
  const short = memoryShort(s);
  const byId = new Map(list.map((t) => [t.id, t]));
  return (
    <Card title="Agentic OS">
      <div className="flex flex-col gap-1">
        <Row label={tx("Server")} value={usageOr(s.app.server)} />
        <Row label={tx("PTY host")} value={usageOr(s.app.host)} />
      </div>
      {s.app.hostStale && (
        <p className="text-xs text-warn">
          {tx(
            "The PTY host is running old code: new terminals start with its flags. “Restart everything” loads the new one.",
          )}
        </p>
      )}
      {short && (
        <p className={`text-xs ${short === "critical" ? "text-bad" : "text-warn"}`}>
          {tx("{short}: resting agents hibernate sooner, and a new terminal may slow it further.", {
            short: MEMORY_SHORT[short],
          })}
        </p>
      )}
      <PausedSection
        paused={s.paused}
        pending={resume.isPending}
        error={resume.isError ? errorText(resume.error) : null}
        onResume={() => resume.mutate()}
      />
      <details className="text-xs">
        <summary className="cursor-pointer text-ink-2 hover:text-ink">
          {tx("Running terminals ({n})", { n: s.terminals.length })}
        </summary>
        <div className="mt-2 flex flex-col gap-0.5">
          {s.terminals.length === 0 && <p className="text-ink-2">{tx("None")}</p>}
          {s.terminals.map((u) => {
            const t = byId.get(u.id);
            return (
              <button
                key={u.id}
                type="button"
                data-terminal={u.id}
                onClick={() => onOpen(u.id)}
                className="-mx-1 rounded px-1 text-left hover:bg-hover"
                title={tx("Open in the Deck")}
              >
                <Row label={t ? <HarnessChip t={t} /> : u.id} value={usageOr(u)} />
              </button>
            );
          })}
        </div>
      </details>
      <button type="button" className="btn self-start" onClick={() => openSystem("restart")}>
        {tx("Restart…")}
      </button>
    </Card>
  );
}

const LANGUAGES = [
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
] as const;

function LanguageRow() {
  const change = useMutation({ mutationFn: askLanguage });
  const chosen = change.data?.language ?? (UI_LANGUAGE === "es" ? "es" : "en");
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 font-medium text-xs text-ink">{tx("Language")}</legend>
      <div className="flex flex-wrap gap-1.5">
        {LANGUAGES.map((l) => (
          <button
            key={l.id}
            type="button"
            lang={l.id}
            aria-pressed={chosen === l.id}
            disabled={change.isPending}
            className={`btn ${chosen === l.id ? "bg-[var(--selected)] text-ink" : ""}`}
            onClick={() => change.mutate(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
      {change.data?.restart && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink">
          {tx("Saved. It applies once the server restarts.")}
          <button type="button" className="btn h-7 px-2" onClick={() => openSystem("restart")}>
            {tx("Restart…")}
          </button>
        </p>
      )}
      {change.isError && (
        <InlineError className="text-xs">
          {tx("Not changed: {error}", { error: errorText(change.error) })}
        </InlineError>
      )}
    </fieldset>
  );
}

function Setting({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="font-medium text-xs text-ink">{title}</p>
      {children}
    </div>
  );
}

function SettingsCard({ s }: { s: SystemSnapshot }) {
  const hold = useHoldScreen();
  const renderer = useRenderer();
  // Read on each render: the alert cards can change it too. `bump` redraws after asking.
  const [, bump] = useState(0);
  return (
    <SettingsView
      s={s}
      screen={{
        pending: hold.isPending,
        error: hold.isError ? errorText(hold.error) : null,
        onScreen: (choice) => hold.mutate(choice),
      }}
      desktop={{
        permission: desktopPermission(),
        onAsk: () => void askDesktop().then(() => bump((n) => n + 1)),
      }}
      renderer={{ state: renderer, onChoose: setRendererChoice }}
      language={<LanguageRow />}
    />
  );
}

export function SettingsView({
  s,
  screen = { pending: false, error: null, onScreen: () => {} },
  desktop = { permission: "unsupported", onAsk: () => {} },
  renderer = { state: NO_TERMINALS, onChoose: () => {} },
  language,
}: {
  s: SystemSnapshot;
  screen?: { pending: boolean; error: string | null; onScreen: (choice: ScreenChoice) => void };
  desktop?: { permission: DesktopPermission; onAsk: () => void };
  renderer?: { state: RendererState; onChoose: (choice: RendererChoice) => void };
  language?: ReactNode;
}) {
  return (
    <Card title={tx("Settings")}>
      {/* Full width under both stacks, two settings a row (round 10). */}
      <div className="grid items-start gap-x-8 gap-y-4 md:grid-cols-2">
        {language && <div className="flex flex-col gap-1.5">{language}</div>}
        <Setting title={tx("Keep awake")}>
          <p className="text-xs text-ink-2">
            {s.awake.remote
              ? tx("Remote access: stays awake while charging. The screen may turn off or lock.")
              : s.awake.held
                ? tx("The Mac will not sleep while terminals are running (on the charger).")
                : tx("Free: no terminals are running.")}
          </p>
          <ScreenRow screen={s.awake.screen} {...screen} />
        </Setting>
        <Setting title={tx("Terminal rendering")}>
          <RendererRow {...renderer} />
        </Setting>
        <Setting title={tx("System notifications")}>
          <DesktopRow {...desktop} />
        </Setting>
      </div>
    </Card>
  );
}

export function PcView({
  s,
  list,
  focus,
  onOpen,
  live = true,
}: {
  s: SystemSnapshot;
  list: TerminalInfo[];
  focus: string | null;
  onOpen: (id: string) => void;
  // false in unit tests: the cards that read their own data stay out.
  live?: boolean;
}) {
  const m = s.machine ?? null;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus === "processes")
      box.current?.querySelector("#pc-processes")?.scrollIntoView({ block: "nearest" });
  }, [focus]);
  return (
    <div ref={box} className="flex flex-col gap-3 p-4">
      {m ? (
        <Strip m={m} />
      ) : (
        <p className="text-xs text-ink-2">
          {tx("No reading of the Mac yet: it is read every 30 seconds, on macOS only.")}
        </p>
      )}
      <div className="grid items-start gap-3 md:grid-cols-2">
        {/* Balanced by height (round 10): the memory, what runs loose and the app on one side,
            the long list of who uses the memory on the other. */}
        <div className="flex min-w-0 flex-col gap-3">
          {m && <MemoryCard m={m} />}
          {live && <ProcessesCard lit={focus === "processes"} />}
          <AppCard s={s} list={list} onOpen={onOpen} />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          {m && m.groups.length > 0 && <WhoCard m={m} />}
        </div>
      </div>
      {live ? <SettingsCard s={s} /> : <SettingsView s={s} />}
    </div>
  );
}

// The dialog's body with the app's own hooks: opening a terminal closes it.
export function LivePc({
  s,
  list,
  focus,
}: {
  s: SystemSnapshot;
  list: TerminalInfo[];
  focus: string | null;
}) {
  const openTile = useOpenTile();
  return (
    <PcView
      s={s}
      list={list}
      focus={focus}
      onOpen={(id) => {
        closeSystem();
        openTile(id);
      }}
    />
  );
}
