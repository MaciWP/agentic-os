import { pains as context } from "./context.ts";
import { pains as crews } from "./crews.ts";
import type { PainSource } from "./dbs.ts";
import { pains as poneglyph } from "./poneglyph.ts";
import { pains as quota } from "./quota.ts";
import { pains as system } from "./system.ts";
import { pains as usageLeft } from "./usage-left.ts";
import { pains as waits } from "./waits.ts";
import { pains as work } from "./work.ts";

// Every area's measures, in register order (A, B, C). `bin/aos pains` and the /observe worker
// read this list, so a pain shows in both or in neither. An area joins once its owner posts it.
export const PAIN_SOURCES: PainSource[] = [
  quota,
  waits,
  context,
  work,
  poneglyph,
  system,
  usageLeft,
  crews,
];
