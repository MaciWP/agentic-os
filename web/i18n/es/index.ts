import type { Dictionary } from "../../i18n.ts";
import { AGENTS } from "./agents.ts";
import { COMMON } from "./common.ts";
import { DECK } from "./deck.ts";
import { HOME } from "./home.ts";
import { OBSERVE } from "./observe.ts";
import { PROJECTS } from "./projects.ts";
import { SHELL } from "./shell.ts";
import { USAGE } from "./usage.ts";

// One dictionary per zone, so that each crew member writes its own file. A key lives in one zone
// only; web/i18n.test.ts fails on a key two zones define.
export const ZONES: Readonly<Record<string, Dictionary>> = {
  agents: AGENTS,
  common: COMMON,
  deck: DECK,
  home: HOME,
  observe: OBSERVE,
  projects: PROJECTS,
  shell: SHELL,
  usage: USAGE,
};
