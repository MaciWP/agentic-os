// The `--agent-*` hues of web/tokens.css, in a fixed order (docs/DESIGN_SYSTEM.md, one colour
// per agent). A new hue goes at the end: the id hash reads only the first two.
export const AGENT_TONES = ["teal", "orchid", "fuchsia"] as const;
export type AgentTone = (typeof AGENT_TONES)[number];

// The hues the id hash picks from, frozen as they first shipped, for agents launched before the
// workspace kept hues (`tonesSince`): the hash is taken modulo this length, so it stays 2.
export const HASH_TONES: readonly AgentTone[] = AGENT_TONES.slice(0, 2);

// FNV-1a, 32 bits, over the string's UTF-16 code units: any id, a UUID or a fixture's "d-ask".
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

// The hue an agent's id hashes to: the colour of an agent launched before the workspace kept
// hues, or of one whose hue has not come back yet. From the id alone, which survives
// hibernation, a resume after a restart and a crew slot's restart.
export const hashTone = (id: string): AgentTone =>
  HASH_TONES[fnv1a(id) % HASH_TONES.length] as AgentTone;

// The hue a new agent takes, from those its Deck's other agents already show: the first one in
// the list nobody shows, else the least shown (the first of those on a tie).
export function nextTone(taken: readonly string[]): AgentTone {
  const uses = (tone: AgentTone) => taken.filter((t) => t === tone).length;
  return AGENT_TONES.reduce((best, tone) => (uses(tone) < uses(best) ? tone : best));
}
