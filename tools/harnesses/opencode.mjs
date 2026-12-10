import { code, PLUGIN, SKILLS } from "../plugin.mjs";

export const MODEL_SHEET_JS = `${PLUGIN}/lib/model-sheet.mjs`;

export const roleSkills = (models) => [...new Set(models.roles.map((r) => r.skill))].sort();

const GIT_PREPARE_SCRIPTS = ["postinstall", "build", "preinstall", "install", "prepack", "prepare"];

export function validateOpenCodePackage(manifest, { pathExists }) {
  const entry = "./plugins/pstack/opencode/index.js";
  if (manifest.exports?.["./server"] !== entry) throw new Error(`package.json: exports["./server"] must be ${entry}`);
  if (!pathExists(entry.slice(2))) throw new Error(`package.json: ${entry} does not exist`);
  // OpenCode 2's single-file binary embeds pacote, which triggers git dep
  // preparation (spawning process.execPath with npm flags) whenever a Git
  // package declares workspaces or any of these lifecycle/build script names.
  if (manifest.workspaces) throw new Error("package.json: workspaces triggers broken git dep preparation in opencode plugin add");
  for (const name of GIT_PREPARE_SCRIPTS) {
    if (manifest.scripts && Object.hasOwn(manifest.scripts, name)) {
      throw new Error(`package.json: scripts.${name} triggers broken git dep preparation in opencode plugin add; rename it (e.g. "compile")`);
    }
  }
}

export function openCodeModelNamesSection(models) {
  return (
    "Claude Code model aliases are not OpenCode model IDs. Select a configured chat model only when the user explicitly " +
    "asks for a model or variant; otherwise let the subagent inherit its model. OpenCode accepts " +
    "`providerID/modelID` or `providerID/modelID#variant` in the `subagent` tool's `model` field. " +
    "Look up the ID and variant with `tools.opencode.models` in Code Mode or `opencode_models` when tools are listed directly; do not guess.\n\n" +
    "- The model sheet is `.opencode/pstack-models.md` (project override) or `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md` " +
    "(global default). The plugin reads, validates against configured chat models, and injects active role overrides and the `session hook` setting automatically (no manual `instructions` entry required).\n" +
    `- For role-model skills (${roleSkills(models).map(code).join(", ")}), treat a saved user choice as an explicit ` +
    "instruction only when it identifies a configured model. The `subagent` input has no separate effort field; " +
    "use a listed `#variant` when requested. Omit `model` for `inherit-parent` or `auto`.\n" +
    "- For diverse-model panels, use different available providers only when the user requests those models. " +
    "Otherwise inherit and state that model diversity was not established.\n\n" +
    "Use `opencode models` in the shell to list configured model IDs before writing the sheet."
  );
}

const opencode = {
  id: "opencode",
  name: "OpenCode 2",
  routing: "module",
  envOptOut: "sheet-only",
  mapping: "opencode-tools.md",
  tools: `${SKILLS}/poteto-mode/references/opencode-tools.md`,
  notesHeader: "| Skill | On OpenCode 2 |",
  preamble:
    "On OpenCode 2, read the [platform mapping](../poteto-mode/references/opencode-tools.md), " +
    "including its per-skill notes, before following this skill.",
  modelNames: openCodeModelNamesSection,
  skillPreambles: true,
  windowsHook: { form: "module", file: "opencode/index.js" },
  sheetReaders: [{ file: `${PLUGIN}/opencode/index.js`, through: [MODEL_SHEET_JS], cases: "tests/opencode.test.mjs" }],
  reflect: {
    folder: ".opencode/skills/<skill>/",
    stated: "Put an edited copy in `.opencode/skills/<skill>/` for the project",
  },
  sessionHookOff: { form: "silent", cases: "tests/opencode.test.mjs" },
  wakeUp: [
    {
      when: "a session with `schedule_create` alone",
      answer: "unknown",
      why: "nothing shows that a `schedule_create` run returns to the session",
      stated: "with that tool alone count the session as unable to wake itself",
    },
    {
      when: "a local session",
      answer: "able",
      stated: "Count a local session as able to wake itself while the OpenCode server runs and automations are on",
    },
  ],
  manifest: "package.json",
  validate: ({ manifest, pathExists }) => validateOpenCodePackage(manifest, { pathExists }),
  hookSources: (manifest) => [manifest.exports["./server"].replace(/^\.\//, "").replace(`${PLUGIN}/`, "")],
};

export default opencode;
