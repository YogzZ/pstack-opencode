import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSessionHookOff, isValidOpenCodeEntry, parseModelRef, parseOpenCodeRoleSheet, readSheetText, renderOpenCodeOverrides, validateOpenCodeRoles, } from "../lib/model-sheet.mjs";
import { registerPstackTools } from "./tools.js";
import { isModelAdvertised, isSlashExposed, skillVisibilityTier } from "./visibility.js";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const skillsDir = join(root, "skills");
const agentsDir = join(root, "agents");
const ACTIVE_REMINDER = "pstack poteto-mode is active in this session; follow references/opencode-tools.md for OpenCode tool and model translations.";
const ENV_READ_PROTECTION = [
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "read", resource: "*.env.example", effect: "allow" },
];
const STRICT_READONLY_PERMISSIONS = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    ...ENV_READ_PROTECTION,
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "skill", resource: "*", effect: "allow" },
];
const DIFF_REVIEW_PERMISSIONS = [
    ...STRICT_READONLY_PERMISSIONS,
    { action: "shell", resource: "git diff *", effect: "allow" },
    { action: "shell", resource: "git log *", effect: "allow" },
    { action: "shell", resource: "git status *", effect: "allow" },
    { action: "shell", resource: "git show *", effect: "allow" },
    { action: "shell", resource: "gh pr view *", effect: "allow" },
    { action: "shell", resource: "gh pr diff *", effect: "allow" },
    { action: "shell", resource: "glab mr view *", effect: "allow" },
    { action: "shell", resource: "glab mr diff *", effect: "allow" },
];
const AGENT_PERMISSIONS = {
    "pstack:readonly-reviewer": STRICT_READONLY_PERMISSIONS,
    "pstack:thermo-nuclear-review-subagent": DIFF_REVIEW_PERMISSIONS,
    "pstack:thermo-nuclear-code-quality-review-subagent": DIFF_REVIEW_PERMISSIONS,
};
const ROLE_TO_AGENTS = [
    ["no-comments reviewer", ["pstack:comment-sicko"]],
    ["thermos reviewers", ["pstack:thermo-nuclear-review-subagent", "pstack:thermo-nuclear-code-quality-review-subagent"]],
    ["judgment and prose", ["pstack:readonly-reviewer"]],
];
function parseYaml(text) {
    if (typeof Bun !== "undefined" && Bun.YAML?.parse)
        return Bun.YAML.parse(text);
    const data = {};
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#"))
            continue;
        const colon = line.indexOf(":");
        if (colon === -1)
            continue;
        const key = line.slice(0, colon).trim();
        const raw = line.slice(colon + 1).trim();
        let value = raw;
        if (raw === "true")
            value = true;
        else if (raw === "false")
            value = false;
        else if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("[") && raw.endsWith("]"))) {
            value = JSON.parse(raw);
        }
        else if (raw.startsWith("'") && raw.endsWith("'")) {
            value = raw.slice(1, -1).replace(/''/g, "'");
        }
        data[key] = value;
    }
    return data;
}
function readFrontmatter(path) {
    const text = readFileSync(path, "utf8");
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match)
        throw new Error(`Missing frontmatter: ${path}`);
    return { metadata: parseYaml(match[1]), body: text.slice(match[0].length) };
}
function readKnownRoles() {
    const raw = JSON.parse(readFileSync(join(root, "models.json"), "utf8"));
    return raw.roles.map((r) => r.role);
}
function readSkills(advertisePrinciples = false) {
    return readdirSync(skillsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => {
        const path = join(skillsDir, entry.name, "SKILL.md");
        const { metadata, body } = readFrontmatter(path);
        const tier = skillVisibilityTier(entry.name, metadata);
        const autoinvoke = metadata["disable-model-invocation"] === true || !isModelAdvertised(tier, advertisePrinciples)
            ? false
            : undefined;
        return {
            rawName: entry.name,
            tier,
            id: `pstack-${entry.name}`,
            name: String(metadata.name),
            description: String(metadata.description ?? ""),
            path,
            content: body,
            ...(autoinvoke === false ? { autoinvoke } : {}),
        };
    });
}
function adaptAgentBody(name, body) {
    if (name === "poteto-agent") {
        const potetoSkillPath = join(skillsDir, "poteto-mode", "SKILL.md");
        return body.replace(/With no path, before any other work,[\s\S]*?stop and tell your parent\./, `With no path, read \`${potetoSkillPath}\` directly.`);
    }
    if (name === "thermo-nuclear-review-subagent") {
        return body.replace("`thermo-nuclear-review`", "`pstack-thermo-nuclear-review`");
    }
    if (name === "thermo-nuclear-code-quality-review-subagent") {
        return body.replace("`thermo-nuclear-code-quality-review`", "`pstack-thermo-nuclear-code-quality-review`");
    }
    return body;
}
// Each bundled agent keeps its Claude Code name, such as pstack:poteto-agent,
// so a skill's subagent_type names an OpenCode agent as written.
function readAgents() {
    return readdirSync(agentsDir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => {
        const { metadata, body } = readFrontmatter(join(agentsDir, name));
        const agentName = String(metadata.name);
        const id = `pstack:${agentName}`;
        return {
            id,
            description: String(metadata.description ?? ""),
            instructions: adaptAgentBody(agentName, body),
            permissions: AGENT_PERMISSIONS[id],
        };
    });
}
function parseOptionsRoles(options, knownRoles) {
    const result = new Map();
    const rawModels = options?.models;
    if (!rawModels || typeof rawModels !== "object" || Array.isArray(rawModels))
        return result;
    const known = new Set(knownRoles);
    for (const [role, rawVal] of Object.entries(rawModels)) {
        if (!known.has(role))
            continue;
        const entries = Array.isArray(rawVal)
            ? rawVal.map((v) => String(v).trim())
            : typeof rawVal === "string"
                ? rawVal.split(",").map((v) => v.trim())
                : [];
        if (entries.length && entries.every((entry) => isValidOpenCodeEntry(entry))) {
            result.set(role, entries);
        }
    }
    return result;
}
function activeSheetPath(projectDirectory) {
    if (projectDirectory) {
        const projectSheet = join(projectDirectory, ".opencode", "pstack-models.md");
        if (existsSync(projectSheet))
            return { path: projectSheet, scope: "project" };
    }
    const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    return { path: join(config, "opencode", "pstack-models.md"), scope: "global" };
}
function fileStamp(path) {
    try {
        const st = statSync(path);
        return st.isFile() ? `${path}:${st.mtimeMs}:${st.size}:${st.mode}` : `${path}:nonfile`;
    }
    catch {
        return `${path}:missing`;
    }
}
function computeAgentModels(validRoles) {
    const bindings = new Map();
    for (const [role, agentIds] of ROLE_TO_AGENTS) {
        const entries = validRoles.get(role);
        if (!entries || entries.length !== 1)
            continue;
        const ref = parseModelRef(entries[0]);
        if (!ref)
            continue;
        const modelRef = {
            providerID: ref.providerID,
            id: ref.id,
            ...(ref.variant ? { variant: ref.variant } : {}),
        };
        for (const agentId of agentIds)
            bindings.set(agentId, modelRef);
    }
    return bindings;
}
function isPotetoActive(messages) {
    if (!Array.isArray(messages))
        return false;
    for (const msg of messages) {
        const content = msg?.content;
        if (typeof content === "string") {
            if (content.includes('<skill_content name="poteto-mode">'))
                return true;
            continue;
        }
        if (!Array.isArray(content))
            continue;
        for (const part of content) {
            if (!part || typeof part !== "object")
                continue;
            const record = part;
            const text = typeof record.text === "string"
                ? record.text
                : typeof record.content === "string"
                    ? record.content
                    : typeof record.output === "string"
                        ? record.output
                        : undefined;
            if (text?.includes('<skill_content name="poteto-mode">'))
                return true;
            if (Array.isArray(record.content)) {
                for (const inner of record.content) {
                    if (inner && typeof inner === "object" && typeof inner.text === "string") {
                        if (inner.text.includes('<skill_content name="poteto-mode">'))
                            return true;
                    }
                }
            }
        }
    }
    return false;
}
const plugin = {
    id: "pstack",
    async setup(ctx) {
        const options = (ctx.options ?? {});
        const advertisePrinciples = options.advertisePrinciples === true;
        const commandPrefix = typeof options.commandPrefix === "string" ? options.commandPrefix : "";
        const skills = readSkills(advertisePrinciples);
        const skillIds = new Set(skills.map((skill) => skill.id));
        const knownRoles = readKnownRoles();
        const mandate = readFileSync(join(root, "hooks", "session-start-opencode.md"), "utf8");
        const optionRoles = parseOptionsRoles(options, knownRoles);
        const projectDirectory = ctx.location?.directory;
        const hasEventBus = typeof ctx.event?.subscribe === "function";
        // Event-invalidated caches (when running under the real OpenCode server).
        let cachedSkillState;
        let cachedModels; // null = failed/unavailable
        let cachedSheet;
        let modelsVersion = 0;
        let warnedKey = "";
        let resolvedAgentModels = new Map();
        async function loadSkillState() {
            if (hasEventBus && cachedSkillState)
                return cachedSkillState;
            const list = (await ctx.skill.list()).data;
            const byId = new Map(list.map((skill) => [skill.id, skill.path]));
            const state = {
                owned: !skills.some((skill) => byId.get(skill.id) !== skill.path),
                installedIds: new Set(byId.keys()),
            };
            if (hasEventBus)
                cachedSkillState = state;
            return state;
        }
        async function loadAvailableModels() {
            if (cachedModels !== undefined)
                return cachedModels ?? undefined;
            if (typeof ctx.model?.list !== "function") {
                cachedModels = null;
                return undefined;
            }
            try {
                const result = await ctx.model.list();
                cachedModels = Array.isArray(result?.data) ? result.data : null;
            }
            catch {
                cachedModels = null;
            }
            return cachedModels ?? undefined;
        }
        async function loadSheetSnapshot() {
            const target = activeSheetPath(projectDirectory);
            const stamp = fileStamp(target.path);
            if (cachedSheet && cachedSheet.stamp === stamp && cachedSheet.modelsVersion === modelsVersion) {
                return cachedSheet.snapshot;
            }
            const text = readSheetText(target.path);
            const optionDisabled = options.sessionHook === false;
            const sessionHookEnabled = !optionDisabled && !isSessionHookOff(text);
            const mergedRoles = new Map(optionRoles);
            for (const [role, entries] of parseOpenCodeRoleSheet(text, knownRoles)) {
                mergedRoles.set(role, entries);
            }
            const availableModels = mergedRoles.size > 0 ? await loadAvailableModels() : undefined;
            const { valid, invalid } = validateOpenCodeRoles(mergedRoles, availableModels);
            if (invalid.length > 0) {
                const key = `${stamp}:${modelsVersion}:${invalid.map((i) => `${i.role}=${i.value}`).join("|")}`;
                if (key !== warnedKey) {
                    warnedKey = key;
                    for (const item of invalid) {
                        console.warn(`[pstack] ignoring invalid model override for "${item.role}" (${item.value}): ${item.reason}`);
                    }
                }
            }
            const sourceLabel = text !== undefined ? `${target.scope}:${target.path}` : "plugin-options";
            const snapshot = {
                sourceLabel,
                sessionHookEnabled,
                validRoles: valid,
                overridesBlock: renderOpenCodeOverrides(valid, sourceLabel),
            };
            cachedSheet = { stamp, modelsVersion, snapshot };
            resolvedAgentModels = computeAgentModels(valid);
            return snapshot;
        }
        // Prime sheet & agent model bindings before registering transforms.
        await loadSheetSnapshot();
        await ctx.skill.transform((editor) => {
            for (const skill of skills) {
                if (editor.get(skill.id))
                    continue;
                editor.add({
                    id: skill.id,
                    name: skill.name,
                    description: skill.description,
                    path: skill.path,
                    content: skill.content,
                    ...(skill.autoinvoke === false ? { autoinvoke: false } : {}),
                });
            }
        });
        await ctx.session.hook("context", async (event) => {
            const session = await ctx.session.get({ sessionID: event.sessionID });
            if (session.parentID)
                return;
            const sheet = await loadSheetSnapshot();
            const { owned } = await loadSkillState();
            if (owned && sheet.sessionHookEnabled) {
                const active = isPotetoActive(event.messages);
                event.system.push({ type: "text", text: active ? ACTIVE_REMINDER : mandate });
            }
            if (owned && sheet.overridesBlock) {
                event.system.push({ type: "text", text: sheet.overridesBlock });
            }
        });
        // Normalize Claude-style `pstack:<name>` or bare bundled skill IDs on skill
        // tool calls so upstream wording does not fail with "Unable to load skill".
        // Never rewrite a bare ID that is registered on its own (e.g., a user's
        // edited copy in `.opencode/skills/<name>/` from `reflect`).
        await ctx.tool?.hook?.("execute.before", async (event) => {
            if (event.tool !== "skill" || !event.input || typeof event.input !== "object")
                return;
            const input = event.input;
            const rawId = input.id;
            if (typeof rawId !== "string" || !rawId || skillIds.has(rawId))
                return;
            if (rawId.startsWith("pstack:")) {
                const mapped = `pstack-${rawId.slice("pstack:".length)}`;
                if (skillIds.has(mapped))
                    event.input = { ...input, id: mapped };
                return;
            }
            const prefixed = `pstack-${rawId}`;
            if (!skillIds.has(prefixed))
                return;
            const { installedIds } = await loadSkillState();
            if (!installedIds.has(rawId))
                event.input = { ...input, id: prefixed };
        });
        // Register deterministic Code Mode orchestration tools (`pstack` namespace).
        await registerPstackTools(ctx, skillsDir);
        // Register native slash commands for all 33 user-facing entrypoints
        // (16 BOTH + 17 ONLY_SLASH), hiding 12 ONLY_MODEL sub-skills and 24
        // principle-* leaves from the `/` menu.
        await ctx.command?.transform((editor) => {
            for (const skill of skills) {
                if (!isSlashExposed(skill.tier))
                    continue;
                editor.add({
                    name: `${commandPrefix}${skill.rawName}`,
                    description: skill.description,
                    execute: async ({ sessionID, prompt, delivery }) => {
                        const userText = prompt.text.trim();
                        const text = userText
                            ? `Invoke the \`${skill.id}\` skill and apply it to this request:\n\n${userText}`
                            : `Invoke the \`${skill.id}\` skill and follow its instructions.`;
                        await ctx.session.prompt({
                            ...prompt,
                            sessionID,
                            text,
                            delivery,
                        });
                    },
                });
            }
        });
        // Last, so a failure here cannot cost the routing hook. The agent editor has
        // no add: update creates an agent it does not have yet, as a primary agent
        // with allow-all permissions. OpenCode applies opencode.json after plugins,
        // so a user's fields for the same ID override these. An agent another plugin
        // registered first stays as it is. Setting `instructions` (instead of
        // replacing `system`) preserves OpenCode's default harness prompt.
        const agents = readAgents();
        await ctx.agent?.transform((editor) => {
            for (const agent of agents) {
                if (editor.get(agent.id))
                    continue;
                editor.update(agent.id, (entry) => {
                    entry.mode = "subagent";
                    entry.description = agent.description;
                    entry.instructions = agent.instructions;
                    const boundModel = resolvedAgentModels.get(agent.id);
                    if (boundModel)
                        entry.model = { ...boundModel };
                    if (agent.permissions) {
                        entry.permissions.push(...agent.permissions.map((rule) => ({ ...rule })));
                    }
                    else {
                        entry.permissions.push({ action: "question", resource: "*", effect: "deny" });
                    }
                });
            }
        });
        if (!hasEventBus)
            return;
        const controller = new AbortController();
        void (async () => {
            try {
                for await (const evt of ctx.event.subscribe({
                    types: ["skill.updated", "config.updated", "model.updated"],
                    signal: controller.signal,
                })) {
                    if (evt.type === "skill.updated") {
                        cachedSkillState = undefined;
                    }
                    else {
                        cachedModels = undefined;
                        cachedSheet = undefined;
                        modelsVersion += 1;
                        const prevBindings = JSON.stringify([...resolvedAgentModels]);
                        await loadSheetSnapshot();
                        if (JSON.stringify([...resolvedAgentModels]) !== prevBindings) {
                            await ctx.agent?.reload?.();
                        }
                    }
                }
            }
            catch {
                // AbortError on plugin unload is expected.
            }
        })();
        return () => {
            controller.abort();
        };
    },
};
export default plugin;
