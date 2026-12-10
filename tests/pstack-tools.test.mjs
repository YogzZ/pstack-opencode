import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import plugin from "../plugins/pstack/opencode/index.js";

function createToolHarness({ projectID = "proj_1", directory, agents = new Map(), worktrees = [], sessions = [], contexts = new Map(), moveShouldFail = false } = {}) {
  const namespaces = [];
  const tools = new Map();
  const calls = {
    permissionAsserts: [],
    worktreeCreates: [],
    sessionCreates: [],
    sessionMoves: [],
    sessionPrompts: [],
    sessionRemoves: [],
  };
  let nextSession = 1;

  const ctx = {
    location: { directory, project: { id: projectID, directory, canonical: directory } },
    options: {},
    skill: {
      transform: async () => {},
      list: async () => ({ data: [] }),
    },
    agent: {
      transform: async () => {},
      get: async ({ agentID }) => ({ data: agents.get(agentID) }),
    },
    permission: {
      assert: async (req) => {
        calls.permissionAsserts.push(req);
      },
    },
    worktree: {
      create: async (input) => {
        calls.worktreeCreates.push(input);
        const dir = join(directory, ".wt", input.name);
        mkdirSync(dir, { recursive: true });
        worktrees.push({ directory: dir, strategy: "git" });
        return { directory: dir };
      },
      list: async () => worktrees,
    },
    session: {
      hook: async () => {},
      get: async ({ sessionID }) => {
        const found = sessions.find((s) => s.id === sessionID);
        if (!found) throw new Error(`Session not found: ${sessionID}`);
        return found;
      },
      list: async ({ cursor } = {}) => {
        if (!cursor) {
          const mid = Math.ceil(sessions.length / 2);
          return sessions.length > 2
            ? { data: sessions.slice(0, mid), cursor: { next: "page2" } }
            : { data: sessions, cursor: { next: null } };
        }
        const mid = Math.ceil(sessions.length / 2);
        return { data: sessions.slice(mid), cursor: { next: null } };
      },
      create: async (input) => {
        calls.sessionCreates.push(input);
        const created = {
          id: `ses_child_${nextSession++}`,
          parentID: input.parentID,
          projectID,
          title: input.title,
          agent: input.agent,
          model: input.model,
          location: { directory },
          time: { updated: Date.now() },
        };
        sessions.push(created);
        return created;
      },
      move: async (input) => {
        calls.sessionMoves.push(input);
        if (moveShouldFail) throw new Error("move failed");
        const target = sessions.find((s) => s.id === input.sessionID);
        if (target) target.location = { directory: input.directory };
      },
      prompt: async (input) => {
        calls.sessionPrompts.push(input);
      },
      remove: async (input) => {
        calls.sessionRemoves.push(input);
      },
      context: async ({ sessionID }) => contexts.get(sessionID) ?? [],
    },
    tool: {
      hook: async () => {},
      transform: async (apply) =>
        apply({
          namespace: (ns) => namespaces.push(ns),
          add: (tool) => tools.set(tool.name, tool),
        }),
    },
  };

  const toolCtx = {
    sessionID: "ses_parent",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
    progress: async () => {},
  };

  return { ctx, toolCtx, namespaces, tools, calls };
}

describe("pstack native Code Mode orchestration tools", () => {
  test("registers pstack namespace and all 3 Code Mode tools", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tools-reg-")));
    try {
      const { ctx, namespaces, tools } = createToolHarness({ directory: dir });
      await plugin.setup(ctx);
      assert.equal(namespaces.length, 1);
      assert.equal(namespaces[0].name, "pstack");
      assert.deepEqual([...tools.keys()].sort(), ["session_history", "spawn_worktree_worker", "worktree_status"]);
      for (const tool of tools.values()) {
        assert.equal(tool.options.namespace, "pstack");
        assert.equal(tool.options.codemode, true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spawn_worktree_worker atomically creates worktree, asserts subagent permission, denies parent edits, moves before prompting, and cleans up on failure", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tools-wt-")));
    try {
      const agents = new Map([
        ["pstack:poteto-agent", { id: "pstack:poteto-agent", mode: "subagent", model: { providerID: "anthropic", id: "claude-sonnet-5-5" } }],
        ["build", { id: "build", mode: "primary" }],
      ]);
      const sessions = [
        { id: "ses_parent", projectID: "proj_1", location: { directory: dir }, model: { providerID: "openai", id: "gpt-6.2-sol" } },
      ];
      const { ctx, toolCtx, tools, calls } = createToolHarness({ directory: dir, agents, sessions });
      await plugin.setup(ctx);
      const spawnTool = tools.get("spawn_worktree_worker");

      // Rejects primary agent
      await assert.rejects(
        () => spawnTool.execute({ name: "bad", agent: "build", description: "bad", prompt: "hi" }, toolCtx),
        /cannot run as a subagent/,
      );

      // Happy path: creates worktree, creates child with parent-edit deny rule, moves BEFORE prompting
      const res = await spawnTool.execute(
        {
          name: "fix-auth",
          branch: "main",
          agent: "pstack:poteto-agent",
          description: "Fix auth token refresh",
          prompt: "Fix the token refresh race condition.",
          model: "anthropic/claude-opus-5#xhigh",
        },
        toolCtx,
      );
      assert.equal(calls.permissionAsserts.length, 1);
      assert.equal(calls.permissionAsserts[0].action, "subagent");
      assert.deepEqual(calls.permissionAsserts[0].resources, ["pstack:poteto-agent"]);
      assert.equal(calls.worktreeCreates.length, 1);
      assert.equal(calls.worktreeCreates[0].branch, "main");
      assert.equal(calls.sessionCreates.length, 1);
      assert.deepEqual(calls.sessionCreates[0].model, { providerID: "anthropic", id: "claude-opus-5", variant: "xhigh" });
      assert.deepEqual(calls.sessionCreates[0].permissions, [
        { action: "edit", resource: `${dir}/**`, effect: "deny" },
      ]);
      assert.equal(calls.sessionMoves.length, 1);
      assert.equal(calls.sessionMoves[0].directory, res.output.directory);
      assert.equal(calls.sessionPrompts.length, 1);
      assert.ok(calls.sessionPrompts[0].text.includes("worker.md before anything else."));
      assert.ok(calls.sessionPrompts[0].text.includes(res.output.directory));
      assert.equal(res.output.createdWorktree, true);
      assert.equal(res.output.status, "running");

      // Rollback: if move fails, orphaned child session is removed
      const failHarness = createToolHarness({ directory: dir, agents, sessions: [...sessions], moveShouldFail: true });
      await plugin.setup(failHarness.ctx);
      await assert.rejects(
        () => failHarness.tools.get("spawn_worktree_worker").execute(
          { name: "broken", agent: "pstack:poteto-agent", description: "broken", prompt: "hi" },
          failHarness.toolCtx,
        ),
        /move failed/,
      );
      assert.equal(failHarness.calls.sessionRemoves.length, 1);
      assert.equal(failHarness.calls.sessionPrompts.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("session_history enforces strict project/directory scoping across current, list, and read modes", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tools-hist-")));
    const otherWorktree = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tools-other-")));
    try {
      const now = Date.now();
      const sessions = [
        { id: "ses_parent", projectID: "proj_1", title: "Current session", location: { directory: dir }, time: { updated: now } },
        { id: "ses_recent", projectID: "proj_1", title: "Auth bug investigation", location: { directory: join(dir, "sub") }, time: { updated: now - 1000 } },
        { id: "ses_child_ignored", parentID: "ses_recent", projectID: "proj_1", title: "Subagent", location: { directory: dir }, time: { updated: now - 500 } },
        { id: "ses_old", projectID: "proj_1", title: "Ancient work", location: { directory: dir }, time: { updated: now - 30 * 86_400_000 } },
        { id: "ses_other_wt", projectID: "proj_1", title: "Other worktree", location: { directory: otherWorktree }, time: { updated: now - 500 } },
        { id: "ses_other_proj", projectID: "proj_2", title: "Other project", location: { directory: dir }, time: { updated: now - 500 } },
      ];
      const contexts = new Map([
        [
          "ses_parent",
          [
            { id: "m1", type: "user", text: "Fix the cache bug", time: { created: now - 2000 } },
            { id: "m2", type: "assistant", content: [{ type: "text", text: "Fixed it." }, { type: "tool", name: "edit" }], time: { created: now - 1000 } },
          ],
        ],
        [
          "ses_recent",
          [
            { id: "r1", type: "compaction", summary: "Prior auth findings", time: { created: now - 3000 } },
            { id: "r2", type: "user", text: "Check refresh tokens", time: { created: now - 2000 } },
          ],
        ],
      ]);

      const { ctx, toolCtx, tools } = createToolHarness({ directory: dir, sessions, contexts });
      await plugin.setup(ctx);
      const historyTool = tools.get("session_history");

      // mode: current
      const cur = await historyTool.execute({ mode: "current" }, toolCtx);
      assert.equal(cur.output.sessionID, "ses_parent");
      assert.equal(cur.output.returnedMessages, 2);
      assert.deepEqual(cur.output.messages[1].tools, ["edit"]);

      // mode: list (excludes current, child sessions, old sessions, other worktrees, other projects)
      const list = await historyTool.execute({ mode: "list", sinceDays: 7 }, toolCtx);
      assert.deepEqual(list.output.sessions.map((s) => s.id), ["ses_recent"]);

      // mode: read (verified in-scope session)
      const readOk = await historyTool.execute({ mode: "read", sessionID: "ses_recent" }, toolCtx);
      assert.equal(readOk.output.sessionID, "ses_recent");
      assert.equal(readOk.output.messages[0].summary, "Prior auth findings");

      // mode: read refuses out-of-scope worktree and foreign project
      await assert.rejects(() => historyTool.execute({ mode: "read", sessionID: "ses_other_wt" }, toolCtx), /outside requested scope/);
      await assert.rejects(() => historyTool.execute({ mode: "read", sessionID: "ses_other_proj" }, toolCtx), /different project/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(otherWorktree, { recursive: true, force: true });
    }
  });

  test("worktree_status maps sessions to worktrees and walks nested descendants", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tools-status-")));
    const wtA = join(dir, "wt-a");
    const wtB = join(dir, "wt-b");
    mkdirSync(join(wtA, "pkg"), { recursive: true });
    mkdirSync(wtB, { recursive: true });
    try {
      const now = Date.now();
      const worktrees = [
        { directory: wtA, strategy: "git" },
        { directory: wtB, strategy: "git" },
      ];
      const sessions = [
        { id: "ses_parent", projectID: "proj_1", title: "Root", location: { directory: dir }, time: { updated: now } },
        { id: "ses_child", parentID: "ses_parent", projectID: "proj_1", agent: "pstack:poteto-agent", title: "Worker A", location: { directory: join(wtA, "pkg") }, time: { updated: now - 100 } },
        { id: "ses_grandchild", parentID: "ses_child", projectID: "proj_1", agent: "explore", title: "Explore", location: { directory: wtA }, time: { updated: now - 50 } },
      ];
      const { ctx, toolCtx, tools } = createToolHarness({ directory: dir, worktrees, sessions });
      await plugin.setup(ctx);
      const statusTool = tools.get("worktree_status");

      const res = await statusTool.execute({}, toolCtx);
      assert.equal(res.output.worktrees.length, 2);
      const a = res.output.worktrees.find((w) => w.directory === wtA);
      const b = res.output.worktrees.find((w) => w.directory === wtB);
      assert.deepEqual(a.sessions.map((s) => s.id), ["ses_grandchild", "ses_child"]);
      assert.deepEqual(b.sessions, []);
      assert.deepEqual(res.output.descendants.map((d) => d.id), ["ses_child", "ses_grandchild"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
