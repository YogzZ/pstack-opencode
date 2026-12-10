#!/usr/bin/env node
// Stamps OpenCode-focused facts from single sources of truth into committed
// copies and validates cross-file contracts.
//
//   node tools/generate.mjs          update generated regions in place
//   node tools/generate.mjs --check  verify nothing is stale (CI gate)
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import opencode, { openCodeModelNamesSection, validateOpenCodePackage } from "./harnesses/opencode.mjs";
import { code, codeList, isMain, PLUGIN, repoRelative, SKILLS } from "./plugin.mjs";
import { markdownFiles, validateProsePaths, validateSkillsTree, walk } from "./validate-skills.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

export const PORTABLE_ASSETS = [
  { source: "plugins/pstack/agents/comment-sicko.md", target: "poteto-mode/references/agents/comment-sicko.md" },
  { source: "LICENSE", target: "poteto-mode/references/licenses/LICENSE" },
  { source: "LICENSE-cursor-team-kit", target: "poteto-mode/references/licenses/LICENSE-cursor-team-kit" },
  { source: "LICENSE-thermos", target: "poteto-mode/references/licenses/LICENSE-thermos" },
  { source: "NOTICE-skills.md", target: "poteto-mode/references/licenses/NOTICE.md" },
];

const DRIVER_LINE = "Resolve the driver skill through [poteto-mode's Non-negotiables](../SKILL.md#non-negotiables).";
const DRIVER_PLAYBOOKS = ["autopilot-full", "multi-phase-plan", "refactoring", "shipping"];

const PLATFORM_ADAPTATION_OPEN = "These skills use Claude Code tool names";

export function platformAdaptation() {
  return (
    `${PLATFORM_ADAPTATION_OPEN} (the \`Skill\` tool, the \`Agent\` tool, \`AskUserQuestion\`) and the Claude model names ` +
    "the `Agent` tool accepts, as each Models section lists them. " +
    `On ${opencode.name}, read [\`references/${opencode.mapping}\`](references/${opencode.mapping}) ` +
    `for the ${opencode.name} equivalent of a Claude tool, model, or skill named by these workflows.`
  );
}

export function parseFrontmatter(text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!block) return { data: null, body: text };
  const data = {};
  for (const line of block[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    let value = line.slice(colon + 1).trim();
    if (value === "true") value = true;
    else if (value === "false") value = false;
    else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("[") && value.endsWith("]"))) {
      value = JSON.parse(value);
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/''/g, "'");
    }
    data[key] = value;
  }
  return { data, body: text.slice(block[0].length) };
}

export function loadModels(root = repo) {
  const raw = JSON.parse(readFileSync(join(root, `${PLUGIN}/models.json`), "utf8"));
  const resolveTier = (tier) => {
    const value = raw.tiers[tier];
    if (value === undefined) throw new Error(`models.json: unknown tier "${tier}"`);
    return Array.isArray(value) ? value : [value];
  };
  return {
    ...raw,
    roles: raw.roles.map((r) => ({ ...r, tier: r.models, models: resolveTier(r.models) })),
  };
}

export function agentSkills(skillsDir) {
  const skills = [];
  for (const entry of readdirSync(skillsDir).sort()) {
    const path = join(skillsDir, entry, "SKILL.md");
    if (!statSync(join(skillsDir, entry)).isDirectory() || !existsSync(path)) continue;
    const front = parseFrontmatter(readFileSync(path, "utf8")).data ?? {};
    const name = front.name;
    if (name !== entry) throw new Error(`${path}: frontmatter name "${name}" != directory "${entry}"`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) {
      throw new Error(`${path}: frontmatter name "${name}" is not a portable Agent Skills name`);
    }
    const description = front.description;
    if (typeof description !== "string" || !description) throw new Error(`${path}: skill has no description frontmatter`);
    if (description.length > 1024) throw new Error(`${path}: description exceeds 1024 characters`);
    if (front["disable-model-invocation"] === true) {
      throw new Error(`${path}: disable-model-invocation: true breaks model-initiated entry`);
    }
    const userInvocable = front["user-invocable"] !== false;
    if (name.startsWith("principle-") && userInvocable) {
      throw new Error(`${path}: principle leaves carry user-invocable: false`);
    }
    skills.push({ name, description, userInvocable });
  }
  return skills;
}

export function validatePluginLayout(pluginRoot) {
  const agents = readdirSync(join(pluginRoot, "agents"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => basename(name, ".md"));
  const bareDispatches = [];
  for (const file of markdownFiles(join(pluginRoot, "skills"))) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      for (const [, name] of line.matchAll(/(?:^|\W|\\[a-z])subagent_type[\s\\"'`*]*[:=][\s\\"'`*]*([a-z0-9-]+)(?![\w-]|\.\w)/g)) {
        if (agents.includes(name)) {
          bareDispatches.push(`${repoRelative(pluginRoot, file)}:${i + 1}: subagent_type: "${name}" (use "pstack:${name}")`);
        }
      }
    });
  }
  if (bareDispatches.length) throw new Error(`plugin agents are dispatched by their namespaced name:\n${bareDispatches.join("\n")}`);

  const markers = [];
  for (const file of walk(pluginRoot)) {
    if (!lstatSync(file).isFile()) continue;
    const raw = readFileSync(file);
    if (raw.includes(0)) continue;
    raw.toString("utf8").split("\n").forEach((line, i) => {
      if (/^(<{7}|\|{7}|={7}|>{7})( |$)/.test(line)) markers.push(`${repoRelative(pluginRoot, file)}:${i + 1}: ${line}`);
    });
  }
  if (markers.length) throw new Error(`unresolved conflict markers:\n${markers.join("\n")}`);
}

export const section = (title) => (lines) => {
  const start = lines.indexOf(`## ${title}`);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  return [start + 1, end];
};

export const tableRows = (header, rowPrefix) => (lines) => {
  const start = lines.indexOf(header);
  if (start === -1) return null;
  let end = start + 2;
  while (end < lines.length && lines[end].startsWith(rowPrefix)) end++;
  return [start + 2, end];
};

const lineStartingWith = (prefix) => (lines) => {
  const at = lines.findIndex((l) => l.startsWith(prefix));
  return at === -1 ? null : [at, at + 1];
};

const blankPadded = (body) => ["", ...body.split("\n"), ""];

export function noteSkills(runtime, markdown) {
  const lines = markdown.split("\n");
  const range = tableRows(runtime.notesHeader, "| ")(lines);
  if (!range) throw new Error(`${runtime.tools}: "${runtime.notesHeader}" table header not found`);
  return lines.slice(...range).map((row) => {
    const skill = row.match(/^\| `([a-z0-9-]+)` \|/)?.[1];
    if (!skill) throw new Error(`${runtime.tools}: Per-skill notes row does not start with a backticked skill: ${row}`);
    return skill;
  });
}

function modelsSection(roles) {
  return [
    "Role defaults, stamped from `plugins/pstack/models.json` (edit there, rerun `tools/generate.mjs`). A matching role line in the `pstack-models.md` override sheet overrides each at runtime; `/setup-pstack` writes it and lists its path per runtime.",
    "",
    ...roles.map((r) => `- ${r.role}: ${codeList(r.models)}`),
  ].join("\n");
}

function setupModelsSection(models) {
  return [
    "Stamped from `plugins/pstack/models.json` (edit there, rerun `tools/generate.mjs`).",
    "",
    `- Available Claude models: ${codeList(models.available)}`,
    `- Default panel: ${codeList(models.tiers.panel)}`,
    `- Reasoning effort levels: ${codeList(models.efforts)}`,
    `- Default reasoning effort: ${code(models.defaultEffort)}`,
    `- Single-role default: ${code(models.tiers.default)}`,
  ].join("\n");
}

// Strip any multi-harness platform mapping preambles and stamp only OpenCode's
// lead line where listed in opencode-tools.md's Per-skill notes table.
const FOREIGN_PREAMBLE = /^On (?:Codex|GitHub Copilot|Muse|Antigravity|Vibe|Freehand|Pi|MiniMax Code|OMP|Kimi Code CLI|Grok Build|DeepSeek Harness), read the \[platform mapping\]\(\.\.\/poteto-mode\/references\/[^)]+\)/;

export function stampSkillLead(text, leads) {
  const lines = text.split("\n");
  const bodyStart = lines[0] === "---" ? lines.indexOf("---", 1) + 1 : 0;
  const heading = lines.findIndex((l, i) => i >= bodyStart && /^#{1,6} /.test(l));
  if (heading === -1) return text;
  const remove = new Set([opencode.preamble, DRIVER_LINE]);
  const rest = [];
  lines.slice(heading + 1).forEach((line, i, below) => {
    if (remove.has(line) || FOREIGN_PREAMBLE.test(line)) {
      if (rest.at(-1) === "" && (!below[i + 1] || below[i + 1] === "")) rest.pop();
    } else {
      rest.push(line);
    }
  });
  while (rest[0] === "") rest.shift();
  const leadBlock = leads.length ? leads.flatMap((line) => ["", line]) : [];
  return [...lines.slice(0, heading + 1), ...leadBlock, ...(rest.length ? ["", ...rest] : [])].join("\n");
}

function stampVersion(text, version, file) {
  const fields = text.match(/"version"\s*:\s*"[^"]*"/g) ?? [];
  if (fields.length !== 1) throw new Error(`${file}: expected exactly 1 "version" field, found ${fields.length}`);
  return text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
}

function validateOpenCodeObligations(root) {
  const manifest = JSON.parse(readFileSync(join(root, opencode.manifest), "utf8"));
  validateOpenCodePackage(manifest, { pathExists: (p) => existsSync(join(root, p)) });

  const mapping = readFileSync(join(root, opencode.tools), "utf8");
  if (!mapping.includes(opencode.reflect.stated)) {
    throw new Error(`${opencode.tools}: missing reflect statement "${opencode.reflect.stated}"`);
  }
  for (const entry of opencode.wakeUp) {
    if (!mapping.includes(entry.stated)) {
      throw new Error(`${opencode.tools}: missing wake-up statement "${entry.stated}"`);
    }
  }
  for (const reader of opencode.sheetReaders) {
    if (!existsSync(join(root, reader.file))) throw new Error(`missing sheet reader: ${reader.file}`);
    const src = readFileSync(join(root, reader.file), "utf8");
    for (const helper of reader.through) {
      if (!existsSync(join(root, helper))) throw new Error(`missing sheet helper: ${helper}`);
      if (!src.includes(basename(helper))) throw new Error(`${reader.file} does not import ${basename(helper)}`);
    }
  }
}

export function generate({ root = repo, check = false } = {}) {
  const version = readFileSync(join(root, "VERSION"), "utf8").trim();
  const models = loadModels(root);
  const changed = [];

  const update = (relPath, nextText) => {
    const abs = join(root, relPath);
    const prev = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    if (prev === nextText) return;
    changed.push(relPath);
    if (!check) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, nextText);
    }
  };

  // 1. Stamp VERSION into package.json
  const pkgText = readFileSync(join(root, "package.json"), "utf8");
  update("package.json", stampVersion(pkgText, version, "package.json"));

  // 2. Copy portable assets into poteto-mode/references/
  for (const asset of PORTABLE_ASSETS) {
    update(`${SKILLS}/${asset.target}`, readFileSync(join(root, asset.source), "utf8"));
  }

  // 3. Stamp region-owned content (Models, Platform Adaptation, OpenCode Model names)
  const rolesBySkill = new Map();
  for (const r of models.roles) {
    if (!rolesBySkill.has(r.skill)) rolesBySkill.set(r.skill, []);
    rolesBySkill.get(r.skill).push(r);
  }
  const regionList = [
    ...[...rolesBySkill].map(([skill, roles]) => ({
      file: `${SKILLS}/${skill}/SKILL.md`,
      name: "Models section",
      locate: section("Models"),
      render: () => blankPadded(modelsSection(roles)),
    })),
    {
      file: `${SKILLS}/setup-pstack/SKILL.md`,
      name: "Models section",
      locate: section("Models"),
      render: () => blankPadded(setupModelsSection(models)),
    },
    {
      file: `${SKILLS}/poteto-mode/SKILL.md`,
      name: "Platform Adaptation sentence",
      locate: lineStartingWith(PLATFORM_ADAPTATION_OPEN),
      render: () => [platformAdaptation()],
    },
    {
      file: opencode.tools,
      name: "Model names section",
      locate: section("Model names"),
      render: () => blankPadded(openCodeModelNamesSection(models)),
    },
  ];

  const byFile = new Map();
  for (const region of regionList) {
    if (!byFile.has(region.file)) byFile.set(region.file, []);
    byFile.get(region.file).push(region);
  }
  for (const [relPath, fileRegions] of byFile) {
    const lines = readFileSync(join(root, relPath), "utf8").split("\n");
    for (const region of fileRegions) {
      const range = region.locate(lines);
      if (!range) throw new Error(`${relPath}: missing anchor for ${region.name}`);
      lines.splice(range[0], range[1] - range[0], ...region.render());
    }
    update(relPath, lines.join("\n"));
  }

  // 4. Stamp OpenCode preambles on skills listed in opencode-tools.md's Per-skill notes,
  //    and strip stale foreign-runtime preambles from every SKILL.md.
  const mapping = readFileSync(join(root, opencode.tools), "utf8");
  const noted = new Set(noteSkills(opencode, mapping));
  for (const skill of noted) {
    const file = `${SKILLS}/${skill}/SKILL.md`;
    if (!existsSync(join(root, file))) throw new Error(`${opencode.tools}: per-skill note for "${skill}", which has no SKILL.md`);
  }
  const skills = agentSkills(join(root, SKILLS));
  for (const { name } of skills) {
    const relPath = `${SKILLS}/${name}/SKILL.md`;
    const text = readFileSync(join(root, relPath), "utf8");
    const leads = noted.has(name) ? [opencode.preamble] : [];
    update(relPath, stampSkillLead(text, leads));
  }
  for (const playbook of DRIVER_PLAYBOOKS) {
    const relPath = `${SKILLS}/poteto-mode/playbooks/${playbook}.md`;
    const text = readFileSync(join(root, relPath), "utf8");
    update(relPath, stampSkillLead(text, [DRIVER_LINE]));
  }

  // 5. Validate layout, links, prose paths, and OpenCode obligations
  validatePluginLayout(join(root, PLUGIN));
  validateSkillsTree(join(root, SKILLS));
  validateProsePaths(join(root, SKILLS));
  validateOpenCodeObligations(root);

  return { changed, skillCount: skills.length };
}

if (isMain(import.meta.url)) {
  const check = process.argv.includes("--check");
  try {
    const { changed, skillCount } = generate({ check });
    if (check && changed.length) {
      console.error(`stale generated files:\n${changed.join("\n")}\nrun: node tools/generate.mjs`);
      process.exit(1);
    }
    console.log(
      check
        ? `ok: all ${skillCount} skills, package exports, and OpenCode mappings are up to date`
        : `generated: ${changed.length} file(s) updated (${skillCount} skills validated)`,
    );
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
}
