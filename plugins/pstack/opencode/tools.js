import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseModelRef } from "../lib/model-sheet.mjs";
function canonicalDir(dir) {
    try {
        return realpathSync(dir);
    }
    catch {
        return resolve(dir);
    }
}
function isSameOrInside(parent, child) {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
function truncateText(text, maxChars) {
    if (text.length <= maxChars)
        return text;
    return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`;
}
function summarizeMessage(message, maxChars) {
    const id = typeof message.id === "string" ? message.id : undefined;
    const type = typeof message.type === "string" ? message.type : "unknown";
    const time = message.time;
    const base = { id, type, created: time?.created };
    if (type === "user" || type === "synthetic" || type === "system") {
        const text = typeof message.text === "string" ? message.text : "";
        return { ...base, text: truncateText(text, maxChars) };
    }
    if (type === "compaction") {
        const summary = typeof message.summary === "string" ? message.summary : "";
        return { ...base, summary: truncateText(summary, maxChars) };
    }
    if (type === "skill") {
        return { ...base, skillID: message.skillID ?? message.id };
    }
    if (type === "assistant") {
        const parts = Array.isArray(message.content) ? message.content : [];
        const texts = [];
        const tools = [];
        for (const part of parts) {
            if (!part || typeof part !== "object")
                continue;
            const rec = part;
            if (rec.type === "text" && typeof rec.text === "string")
                texts.push(rec.text);
            else if (rec.type === "tool" && typeof rec.name === "string")
                tools.push(rec.name);
        }
        return {
            ...base,
            text: truncateText(texts.join("\n\n"), maxChars),
            ...(tools.length ? { tools } : {}),
        };
    }
    return base;
}
async function listAllProjectSessions(ctx, projectID) {
    const all = [];
    const seenCursors = new Set();
    let cursor;
    for (let page = 0; page < 50; page += 1) {
        const response = await ctx.session.list(cursor ? { cursor, limit: 100 } : { project: projectID, limit: 100 });
        const items = Array.isArray(response?.data) ? response.data : [];
        for (const item of items) {
            if (item.projectID === projectID)
                all.push(item);
        }
        const next = response?.cursor?.next ?? undefined;
        if (!next || seenCursors.has(next))
            break;
        seenCursors.add(next);
        cursor = next;
    }
    return all;
}
export async function registerPstackTools(ctx, skillsDir) {
    if (typeof ctx.tool?.transform !== "function")
        return;
    await ctx.tool.transform((editor) => {
        editor.namespace({
            name: "pstack",
            description: "Deterministic OpenCode orchestration tools for pstack workflows: atomic worktree subagent launch, scoped session history export, and project worktree/descendant status.",
        });
        // 1. Atomic worktree worker spawner (replaces the 4-step launch -> move -> verify -> write ritual).
        editor.add({
            name: "spawn_worktree_worker",
            description: "Create (or reuse) a Git worktree, spawn a child subagent session, move it into that worktree before sending the prompt, optionally deny edits to the parent checkout, and dispatch the task brief atomically.",
            options: { namespace: "pstack", codemode: true },
            input: {
                type: "object",
                properties: {
                    name: { type: "string", description: "Worktree name to create when directory is not provided." },
                    directory: { type: "string", description: "Existing worktree directory to reuse instead of creating a new one." },
                    branch: { type: "string", description: "Optional starting branch or ref when creating a new worktree." },
                    agent: { type: "string", description: "Registered subagent ID (e.g. 'pstack:poteto-agent')." },
                    description: { type: "string", description: "Short 3-5 word label for the worker session." },
                    prompt: { type: "string", description: "Complete task brief for the worker." },
                    model: { type: "string", description: "Optional 'providerID/modelID' or 'providerID/modelID#variant' override." },
                    denyParentWrites: {
                        type: "boolean",
                        description: "When true (default), adds a session rule denying edits to the parent checkout directory.",
                    },
                },
                required: ["agent", "description", "prompt"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    sessionID: { type: "string" },
                    directory: { type: "string" },
                    agent: { type: "string" },
                    createdWorktree: { type: "boolean" },
                    status: { type: "string" },
                },
                required: ["sessionID", "directory", "agent", "createdWorktree", "status"],
            },
            async execute(rawInput, toolCtx) {
                const input = rawInput;
                const agentRes = await ctx.agent.get({ agentID: input.agent });
                const agentInfo = agentRes?.data;
                if (!agentInfo)
                    throw new Error(`Unknown agent: ${input.agent}`);
                if (agentInfo.mode === "primary")
                    throw new Error(`Agent ${input.agent} cannot run as a subagent`);
                await ctx.permission.assert({
                    sessionID: toolCtx.sessionID,
                    agent: toolCtx.agent,
                    source: { type: "tool", messageID: toolCtx.messageID, id: toolCtx.id },
                    action: "subagent",
                    resources: [input.agent],
                    save: [input.agent],
                });
                let targetDir;
                let createdWorktree = false;
                if (input.directory) {
                    targetDir = canonicalDir(input.directory);
                    if (!existsSync(targetDir))
                        throw new Error(`Worktree directory does not exist: ${targetDir}`);
                }
                else {
                    if (!input.name?.trim())
                        throw new Error("Either `name` (to create a worktree) or `directory` (to reuse one) is required.");
                    const projectID = ctx.location?.project?.id;
                    if (!projectID)
                        throw new Error("Active project ID is unavailable; cannot create worktree.");
                    await toolCtx.progress({ status: `creating worktree ${input.name}` });
                    const created = await ctx.worktree.create({
                        projectID,
                        name: input.name.trim(),
                        ...(input.branch ? { branch: input.branch } : {}),
                    });
                    targetDir = canonicalDir(created.directory);
                    createdWorktree = true;
                }
                const parsedModel = input.model ? parseModelRef(input.model) : undefined;
                if (input.model && !parsedModel) {
                    throw new Error(`Invalid model override "${input.model}": expected "providerID/modelID" or "providerID/modelID#variant".`);
                }
                const parentSession = await ctx.session.get({ sessionID: toolCtx.sessionID });
                const model = parsedModel ?? agentInfo.model ?? parentSession.model;
                const parentDir = parentSession.location?.directory ?? ctx.location?.directory;
                const denyParent = input.denyParentWrites !== false;
                const permissions = denyParent && parentDir && canonicalDir(parentDir) !== targetDir
                    ? [{ action: "edit", resource: `${canonicalDir(parentDir).replaceAll(sep, "/")}/**`, effect: "deny" }]
                    : undefined;
                await toolCtx.progress({ status: `spawning ${input.agent} in ${targetDir}` });
                const child = await ctx.session.create({
                    parentID: toolCtx.sessionID,
                    title: input.description,
                    agent: input.agent,
                    ...(model ? { model } : {}),
                    ...(permissions ? { permissions } : {}),
                });
                try {
                    await ctx.session.move({ sessionID: child.id, directory: targetDir });
                    const potetoDir = `${skillsDir}/poteto-mode`;
                    const fullPrompt = [
                        `Read ${potetoDir}/worker.md before anything else.`,
                        `Assigned isolated worktree: ${targetDir}`,
                        "",
                        input.prompt,
                    ].join("\n");
                    await ctx.session.prompt({ sessionID: child.id, text: fullPrompt });
                }
                catch (error) {
                    try {
                        await ctx.session.remove({ sessionID: child.id });
                    }
                    catch {
                        // Best-effort cleanup if move or prompt fails.
                    }
                    throw error;
                }
                const output = {
                    sessionID: child.id,
                    directory: targetDir,
                    agent: input.agent,
                    createdWorktree,
                    status: "running",
                };
                return {
                    output,
                    content: [
                        `Spawned ${input.agent} in isolated worktree ${targetDir} (sessionID: ${child.id}).`,
                        'It is running in the background and will report back with a `<background-result kind="subagent">` message when idle.',
                        "Do not sleep or poll; continue non-overlapping work or end your turn.",
                    ].join("\n"),
                    metadata: output,
                };
            },
        });
        // 2. Scoped session history reader (replaces CLI export + temp file choreography for reflect & recall).
        editor.add({
            name: "session_history",
            description: "Inspect active or project-scoped OpenCode session history without temporary export files. Supports `current` (for reflect), `list` (scoped to workspace/worktree & time window for recall), and `read` (specific verified sessionID).",
            options: { namespace: "pstack", codemode: true },
            input: {
                type: "object",
                properties: {
                    mode: {
                        type: "string",
                        enum: ["current", "list", "read"],
                        description: "`current` reads the calling session; `list` lists scoped sessions in this project; `read` loads a verified sessionID.",
                    },
                    sessionID: { type: "string", description: "Target session ID when mode is `read`." },
                    directory: { type: "string", description: "Workspace or worktree directory scope (defaults to current location)." },
                    sinceDays: { type: "number", description: "Time window in days for `list` mode (default 7)." },
                    search: { type: "string", description: "Optional case-insensitive title substring filter for `list` mode." },
                    excludeCurrent: { type: "boolean", description: "Exclude calling session from `list` results (default true)." },
                    limit: { type: "number", description: "Max sessions (`list`, default 20) or max messages (`current`/`read`, default 100)." },
                    maxCharsPerMessage: { type: "number", description: "Max characters kept per message (default 2000)." },
                },
                required: ["mode"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                additionalProperties: true,
            },
            async execute(rawInput, toolCtx) {
                const input = rawInput;
                const scopeDir = canonicalDir(input.directory || ctx.location?.directory || process.cwd());
                const maxChars = Math.max(200, Math.min(20_000, input.maxCharsPerMessage ?? 2000));
                if (input.mode === "current") {
                    const messages = await ctx.session.context({ sessionID: toolCtx.sessionID });
                    const cap = Math.max(1, Math.min(500, input.limit ?? 100));
                    const sliced = messages.slice(-cap).map((m) => summarizeMessage(m, maxChars));
                    const output = {
                        sessionID: toolCtx.sessionID,
                        totalMessages: messages.length,
                        returnedMessages: sliced.length,
                        messages: sliced,
                    };
                    return { output, content: JSON.stringify(output, null, 2), metadata: { sessionID: toolCtx.sessionID, count: sliced.length } };
                }
                const projectID = ctx.location?.project?.id;
                if (!projectID)
                    throw new Error("Active project ID is unavailable; cannot query scoped session history.");
                if (input.mode === "read") {
                    if (!input.sessionID)
                        throw new Error("`sessionID` is required when mode is `read`.");
                    const info = await ctx.session.get({ sessionID: input.sessionID });
                    if (info.projectID !== projectID) {
                        throw new Error(`Session ${input.sessionID} belongs to a different project and cannot be read.`);
                    }
                    const sessionDir = info.location?.directory ? canonicalDir(info.location.directory) : undefined;
                    if (!sessionDir || !isSameOrInside(scopeDir, sessionDir)) {
                        throw new Error(`Session ${input.sessionID} (${sessionDir ?? "unknown"}) is outside requested scope ${scopeDir}.`);
                    }
                    const messages = await ctx.session.context({ sessionID: input.sessionID });
                    const cap = Math.max(1, Math.min(500, input.limit ?? 100));
                    const sliced = messages.slice(-cap).map((m) => summarizeMessage(m, maxChars));
                    const output = {
                        sessionID: info.id,
                        title: info.title,
                        directory: sessionDir,
                        updated: info.time?.updated,
                        totalMessages: messages.length,
                        returnedMessages: sliced.length,
                        messages: sliced,
                    };
                    return { output, content: JSON.stringify(output, null, 2), metadata: { sessionID: info.id, count: sliced.length } };
                }
                // mode === "list"
                const all = await listAllProjectSessions(ctx, projectID);
                const sinceDays = input.sinceDays ?? 7;
                const cutoffMs = sinceDays > 0 ? Date.now() - sinceDays * 86_400_000 : 0;
                const searchLower = input.search?.trim().toLowerCase();
                const excludeCurrent = input.excludeCurrent !== false;
                const cap = Math.max(1, Math.min(200, input.limit ?? 20));
                const matched = all
                    .filter((session) => {
                    if (session.parentID)
                        return false; // top-level sessions only
                    if (excludeCurrent && session.id === toolCtx.sessionID)
                        return false;
                    const dir = session.location?.directory ? canonicalDir(session.location.directory) : undefined;
                    if (!dir || !isSameOrInside(scopeDir, dir))
                        return false;
                    const updated = session.time?.updated ?? 0;
                    if (cutoffMs && updated < cutoffMs)
                        return false;
                    if (searchLower && !(session.title ?? "").toLowerCase().includes(searchLower))
                        return false;
                    return true;
                })
                    .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0));
                const items = matched.slice(0, cap).map((s) => ({
                    id: s.id,
                    title: s.title,
                    directory: s.location?.directory,
                    updated: s.time?.updated,
                    archived: Boolean(s.time?.archived),
                }));
                const output = {
                    scopeDirectory: scopeDir,
                    sinceDays,
                    totalMatched: matched.length,
                    truncated: matched.length > items.length,
                    sessions: items,
                };
                return { output, content: JSON.stringify(output, null, 2), metadata: { count: items.length, totalMatched: matched.length } };
            },
        });
        // 3. Project worktree & descendant writer inventory (replaces manual server API paging).
        editor.add({
            name: "worktree_status",
            description: "Inspect all recorded worktrees in this project, map every session sitting at or under each worktree, and list descendant subagent sessions of the current (or specified) session.",
            options: { namespace: "pstack", codemode: true },
            input: {
                type: "object",
                properties: {
                    includeDescendantsOf: {
                        type: "string",
                        description: "Session ID whose child/descendant tree to inspect (defaults to the calling session).",
                    },
                },
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    projectID: { type: "string" },
                    worktrees: { type: "array" },
                    descendantsOf: { type: "string" },
                    descendants: { type: "array" },
                },
                required: ["projectID", "worktrees", "descendantsOf", "descendants"],
            },
            async execute(rawInput, toolCtx) {
                const input = rawInput;
                const projectID = ctx.location?.project?.id;
                if (!projectID)
                    throw new Error("Active project ID is unavailable; cannot inspect project worktrees.");
                const [worktrees, sessions] = await Promise.all([
                    ctx.worktree.list({ projectID }),
                    listAllProjectSessions(ctx, projectID),
                ]);
                const byWorktree = new Map();
                const canonicalWorktrees = worktrees.map((wt) => {
                    const canon = canonicalDir(wt.directory);
                    byWorktree.set(canon, []);
                    return { directory: wt.directory, canonical: canon, strategy: wt.strategy };
                });
                for (const session of sessions) {
                    const rawDir = session.location?.directory;
                    if (!rawDir)
                        continue;
                    let dir = canonicalDir(rawDir);
                    while (true) {
                        const bucket = byWorktree.get(dir);
                        if (bucket) {
                            bucket.push({
                                id: session.id,
                                ...(session.parentID ? { parentID: session.parentID } : {}),
                                title: session.title,
                                directory: rawDir,
                                updated: session.time?.updated,
                            });
                        }
                        const parent = dirname(dir);
                        if (parent === dir)
                            break;
                        dir = parent;
                    }
                }
                // BFS descendants of rootId
                const rootId = input.includeDescendantsOf || toolCtx.sessionID;
                const childrenByParent = new Map();
                for (const session of sessions) {
                    if (!session.parentID)
                        continue;
                    const list = childrenByParent.get(session.parentID) ?? [];
                    list.push(session);
                    childrenByParent.set(session.parentID, list);
                }
                const descendants = [];
                const queue = [rootId];
                const visited = new Set([rootId]);
                while (queue.length) {
                    const current = queue.shift();
                    for (const child of childrenByParent.get(current) ?? []) {
                        if (visited.has(child.id))
                            continue;
                        visited.add(child.id);
                        descendants.push({
                            id: child.id,
                            parentID: current,
                            agent: child.agent,
                            title: child.title,
                            directory: child.location?.directory,
                            updated: child.time?.updated,
                        });
                        queue.push(child.id);
                    }
                }
                const output = {
                    projectID,
                    worktrees: canonicalWorktrees.map((wt) => ({
                        directory: wt.directory,
                        strategy: wt.strategy,
                        sessions: (byWorktree.get(wt.canonical) ?? []).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)),
                    })),
                    descendantsOf: rootId,
                    descendants,
                };
                return {
                    output,
                    content: JSON.stringify(output, null, 2),
                    metadata: { worktreeCount: output.worktrees.length, descendantCount: descendants.length },
                };
            },
        });
    });
}
