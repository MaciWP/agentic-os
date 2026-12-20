import { useState } from "react";
import { utf8Bytes } from "../../../shared/coordination.ts";
import {
  CrewBudget,
  MAX_AGENTS,
  MISSION_BYTES,
  Role,
  type Slot,
  TEXT_BYTES,
} from "../../../shared/crews.ts";
import { plural, t as tx } from "../../i18n.ts";
import { LOCALE } from "../../locale.ts";
import { ErrorState, InlineError, Modal, SkeletonRows } from "../../ui.tsx";
import { WhereSelect } from "../terminals/launch.tsx";
import { useEnvs, useTerminals } from "../terminals/queries.ts";
import { AGENTS, agentOf } from "./agents.ts";
import { type CrewView, useLaunchCrew } from "./queries.ts";

// "New crew": a name, its purpose, one checkout and 1 to 20 agents, the first one the lead.
// With the lead alone, it proposes the members it needs in the room (docs/adr/0017-crews.md).
// An optional budget, in dollars, minutes or both, is a challenge: it never stops the crew.

type Row = { role: string; agent: string; mission: string };
// The other terminals in the checkout named in the warning; the rest are counted.
const NAMED = 3;

export function NewCrewDialog({
  onLaunched,
  onClose,
}: {
  onLaunched: (crew: CrewView) => void;
  onClose: () => void;
}) {
  const envs = useEnvs();
  const terminals = useTerminals();
  return (
    <Modal title={tx("New crew")} onClose={onClose}>
      <div className="p-4">
        {envs.isPending || terminals.isPending ? (
          <SkeletonRows count={3} />
        ) : envs.isError ? (
          <ErrorState error={envs.error} onRetry={() => envs.refetch()} />
        ) : terminals.isError ? (
          <ErrorState error={terminals.error} onRetry={() => terminals.refetch()} />
        ) : (
          <CrewForm
            envs={envs.data}
            others={terminals.data.locations}
            running={terminals.data.terminals}
            onLaunched={(crew) => {
              onLaunched(crew);
              onClose();
            }}
          />
        )}
      </div>
    </Modal>
  );
}

function CrewForm({
  envs,
  others,
  running,
  onLaunched,
}: {
  envs: Parameters<typeof WhereSelect>[0]["envs"];
  others: { id: string; label: string }[];
  running: { location: string; state: string; name: string | null; harness: string }[];
  onLaunched: (crew: CrewView) => void;
}) {
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [location, setLocation] = useState("");
  const [usd, setUsd] = useState("");
  const [minutes, setMinutes] = useState("");
  const [rows, setRows] = useState<Row[]>([
    { role: "lead", agent: "claude:opus:medium", mission: "" },
  ]);
  // One id per dialog: a double click or a retry after a lost answer is the same crew.
  const [requestId] = useState(() => crypto.randomUUID());
  const launch = useLaunchCrew();
  const set = (i: number, patch: Partial<Row>) =>
    setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const roles = rows.map((r) => r.role.trim());
  // Both fields empty: no budget. Otherwise CrewBudget says whether the numbers hold.
  const budget =
    usd.trim() || minutes.trim()
      ? CrewBudget.safeParse({
          ...(usd.trim() && { usd: Number(usd) }),
          ...(minutes.trim() && { minutes: Number(minutes) }),
        })
      : null;
  // Agents already at work in that checkout: the crew's reservations do not cover them.
  const busy = running.filter(
    (t) => t.location === location && (t.state === "running" || t.state === "hibernated"),
  );
  const problem = !name.trim()
    ? tx("Name the crew.")
    : !purpose.trim()
      ? tx("Say what the crew is for.")
      : utf8Bytes(purpose.trim()) > TEXT_BYTES
        ? tx("The purpose is too long (1 KB at most).")
        : !location
          ? tx("Pick where it works.")
          : roles.some((r) => !Role.safeParse(r).success)
            ? tx("A role is lower case letters, digits and dashes, and not all or user.")
            : new Set(roles).size !== roles.length
              ? tx("Two agents share a role.")
              : rows.some((r) => utf8Bytes(r.mission.trim()) > MISSION_BYTES)
                ? tx("A mission is too long (4 KB at most).")
                : budget && !budget.success
                  ? tx("A budget is a number above zero, and its minutes are whole.")
                  : null;
  const submit = () => {
    if (problem) return;
    const slots: Slot[] = rows.map((r) => {
      const slot: Slot = { role: r.role.trim(), ...agentOf(r.agent) };
      if (r.mission.trim()) slot.mission = r.mission.trim();
      return slot;
    });
    launch.mutate(
      {
        requestId,
        name: name.trim(),
        purpose: purpose.trim(),
        location,
        slots,
        ...(budget?.success && { budget: budget.data }),
      },
      { onSuccess: onLaunched },
    );
  };
  return (
    <form
      className="space-y-3 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="block text-ink-2">
        {tx("Name")}
        <input
          data-autofocus
          autoComplete="off"
          className="btn mt-1 w-full text-ink"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="block text-ink-2">
        {tx("Purpose")}
        <textarea
          className="mt-1 w-full resize-y rounded-md border border-line bg-panel px-2 py-1.5 text-ink"
          rows={3}
          value={purpose}
          placeholder={tx("What the crew delivers, and how you will know it is done.")}
          onChange={(e) => setPurpose(e.target.value)}
        />
      </label>
      <WhereSelect
        value={location}
        onChange={setLocation}
        envs={envs}
        others={others}
        placeholder={tx("Pick a place…")}
      />
      {busy.length > 0 && (
        <p className="break-words text-warn">
          {plural(
            busy.length,
            {
              one: "{count} other terminal runs in this checkout ({names}) and does not reserve files. The lead is told to check git status before it edits.",
              other:
                "{count} other terminals run in this checkout ({names}) and do not reserve files. The lead is told to check git status before it edits.",
            },
            {
              count: busy.length.toLocaleString(LOCALE),
              names:
                busy
                  .slice(0, NAMED)
                  .map((t) => t.name ?? t.harness)
                  .join(", ") +
                (busy.length > NAMED ? ` ${tx("and {n} more", { n: busy.length - NAMED })}` : ""),
            },
          )}
        </p>
      )}
      <fieldset className="space-y-2">
        <legend className="text-ink-2">
          {tx("Agents · {n} of {max}", { n: rows.length, max: MAX_AGENTS })}
        </legend>
        {rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id until launched; order is identity
          <div key={i} className="space-y-1 rounded-md border border-line p-2">
            <div className="flex items-center gap-2">
              <span className="text-ink-2">@</span>
              <input
                aria-label={i === 0 ? tx("Lead’s role") : tx("Role of agent {n}", { n: i + 1 })}
                autoComplete="off"
                spellCheck={false}
                className="btn w-32 text-ink"
                maxLength={24}
                value={r.role}
                onChange={(e) => set(i, { role: e.target.value.toLowerCase() })}
              />
              <select
                aria-label={tx("Agent for @{role}", { role: r.role || i + 1 })}
                className="btn min-w-0 flex-1"
                value={r.agent}
                onChange={(e) => set(i, { agent: e.target.value })}
              >
                {AGENTS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              {i === 0 ? (
                <span className="w-14 text-right text-ink-2">{tx("lead")}</span>
              ) : (
                <button
                  type="button"
                  className="btn-ghost w-14"
                  aria-label={tx("Remove @{role}", { role: r.role || i + 1 })}
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                >
                  {tx("Remove")}
                </button>
              )}
            </div>
            <textarea
              aria-label={tx("Mission of @{role}", { role: r.role || i + 1 })}
              className="w-full resize-y rounded-md border border-line bg-panel px-2 py-1 text-ink"
              rows={1}
              value={r.mission}
              placeholder={
                i === 0
                  ? tx("Its own part, if any. It splits the work and checks each member’s.")
                  : tx("Its part. Empty: the lead gives it one in the room.")
              }
              onChange={(e) => set(i, { mission: e.target.value })}
            />
          </div>
        ))}
        {rows.length < MAX_AGENTS && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() =>
              setRows((rs) => [...rs, { role: "", agent: "claude:sonnet:medium", mission: "" }])
            }
          >
            {tx("Add an agent")}
          </button>
        )}
        {rows.length === 1 && (
          <p className="text-ink-2">
            {tx(
              "The lead alone: it proposes the members it needs in the room, and you approve each.",
            )}
          </p>
        )}
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="text-ink-2">{tx("Budget, optional")}</legend>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-ink-2">
            $
            <input
              aria-label={tx("Budget in dollars at API prices")}
              inputMode="decimal"
              autoComplete="off"
              className="btn w-24 text-ink tabular-nums"
              value={usd}
              onChange={(e) => setUsd(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-1 text-ink-2">
            <input
              aria-label={tx("Budget in minutes")}
              inputMode="numeric"
              autoComplete="off"
              className="btn w-20 text-ink tabular-nums"
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
            {tx("min")}
          </label>
        </div>
        <p className="text-ink-2">
          {tx(
            "A challenge: every agent sees what is left, and the lead is told at 80 % and 100 %. Nothing stops the crew.",
          )}
        </p>
      </fieldset>
      <p className="text-ink-2">
        {tx(
          "Every agent works in the same checkout, without permission prompts. They reserve the files they edit; reservations are cooperative, not locks.",
        )}
      </p>
      {launch.isError && <InlineError>{launch.error.message}</InlineError>}
      <div className="flex items-center justify-end gap-2">
        {problem && (name || purpose) && <span className="text-ink-2">{problem}</span>}
        <button
          type="submit"
          className="btn btn-primary"
          disabled={Boolean(problem) || launch.isPending}
        >
          {launch.isPending ? tx("Starting…") : tx("Launch crew")}
        </button>
      </div>
    </form>
  );
}
