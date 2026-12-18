import { t } from "../../i18n.ts";
import { HARNESS_LABEL } from "../terminals/queries.ts";
import type { Summary } from "./queries.ts";

// Who sent, received or holds something between agents: the user, an agent of this app, or an
// id no terminal has any more (a lost owner, or an agent on another machine).

type Agent = Summary["agents"][number];

const agentOf = (agents: Agent[], id: string) => agents.find((a) => a.id === id);

// "You", the agent's name or harness, or the id's first eight characters (and its machine).
export function partyName(agents: Agent[], id: string): string {
  if (id === "user") return t("You");
  const a = agentOf(agents, id);
  if (a) return a.name ?? HARNESS_LABEL[a.harness as keyof typeof HARNESS_LABEL] ?? a.harness;
  const [local = id, machine] = id.split("@");
  return machine ? `${local.slice(0, 8)}@${machine}` : local.slice(0, 8);
}

export const partyHarness = (agents: Agent[], id: string) => agentOf(agents, id)?.harness;

// The name in its harness colour; the user and unknown ids stay neutral. The full id is in
// `title`, so a short one can still be checked.
export function Party({ agents, id }: { agents: Agent[]; id: string }) {
  const harness = partyHarness(agents, id);
  const name = partyName(agents, id);
  if (id === "user") return <span className="shrink-0 font-semibold">{name}</span>;
  return (
    <span className="harness-chip" data-harness={harness} title={id}>
      <span className={harness ? "truncate" : "truncate font-mono"}>{name}</span>
    </span>
  );
}
