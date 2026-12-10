// Four-tier visibility classification across all 69 pstack skills, inspired by
// pstack-agy's tri-state model and tailored to OpenCode 2's decoupled
// `ctx.command.transform` (slash menu) and `Skill.Info.autoinvoke` (<available_skills>).

export type VisibilityTier = "both" | "only-slash" | "only-model" | "leaf";

// 16 core entrypoints: visible in `/` menu AND advertised in `<available_skills>`.
export const BOTH_SKILLS: readonly string[] = [
  "poteto-mode",
  "tdd",
  "architect",
  "how",
  "why",
  "arena",
  "interrogate",
  "swarm",
  "teach",
  "recall",
  "reflect",
  "correct",
  "babysit",
  "blast-radius",
  "figure-it-out",
  "make-pr-easy-to-review",
];

// 17 explicit-only utility commands: visible in `/` menu, hidden from
// `<available_skills>` (`autoinvoke: false`) for zero ambient token cost and
// zero accidental triggers.
export const ONLY_SLASH_SKILLS: readonly string[] = [
  "setup-pstack",
  "poteto-help",
  "sharpen",
  "bro",
  "reframe",
  "in-your-own-words",
  "ketchup",
  "ketchup-video",
  "statechart",
  "no-prose",
  "thermos",
  "what-did-i-get-done",
  "automate-me",
  "create-verification-skill",
  "maintain-verification-skill",
  "create-formal-verification-skill",
  "maintain-formal-verification-skill",
];

// 12 internal sub-skills: hidden from `/` menu, advertised in `<available_skills>`
// so upper workflows (`poteto-mode`, `/babysit`, `/thermos`) or explicit naming
// in natural language can invoke them directly.
export const ONLY_MODEL_SKILLS: readonly string[] = [
  "benchmark-checklist",
  "typescript-best-practices",
  "unslop",
  "technical-writing",
  "thermo-nuclear-review",
  "thermo-nuclear-code-quality-review",
  "fix-ci",
  "fix-merge-conflicts",
  "get-pr-comments",
  "deslop",
  "no-comments",
  "show-me-your-work",
];

const BOTH_SET = new Set(BOTH_SKILLS);
const ONLY_SLASH_SET = new Set(ONLY_SLASH_SKILLS);
const ONLY_MODEL_SET = new Set(ONLY_MODEL_SKILLS);

export function skillVisibilityTier(name: string, metadata: Record<string, unknown> = {}): VisibilityTier {
  if (name.startsWith("principle-") || metadata["user-invocable"] === false) return "leaf";
  if (BOTH_SET.has(name)) return "both";
  if (ONLY_SLASH_SET.has(name)) return "only-slash";
  if (ONLY_MODEL_SET.has(name)) return "only-model";
  return "both";
}

export function isSlashExposed(tier: VisibilityTier): boolean {
  return tier === "both" || tier === "only-slash";
}

export function isModelAdvertised(tier: VisibilityTier, advertisePrinciples = false): boolean {
  if (tier === "both" || tier === "only-model") return true;
  if (tier === "leaf") return advertisePrinciples;
  return false;
}
