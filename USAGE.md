# pstack-for-opencode User Guide

[English](USAGE.md) | [简体中文](USAGE.zh-CN.md)

`pstack-for-opencode` is a native OpenCode 2 plugin package for **pstack**, bundling all 69 skills, playbooks, engineering principles, 5 hardened subagents, 33 slash commands, and 3 deterministic Code Mode orchestration tools.

---

## 1. Installation & Scope

### Option A: Global installation (all projects)

Add the plugin directory path to `~/.config/opencode/opencode.json` (or `opencode.jsonc`):

```jsonc title="~/.config/opencode/opencode.jsonc"
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/absolute/path/to/pstack-for-opencode/plugins/pstack/opencode"
  ]
}
```

Or install from a hosted Git repository:

```bash
opencode plugin add 'github:YogzZ/pstack-opencode#main'
```

### Option B: Single project only

Create `.opencode/opencode.jsonc` at the repository root:

```jsonc title=".opencode/opencode.jsonc"
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/absolute/path/to/pstack-for-opencode/plugins/pstack/opencode"
  ]
}
```

### Applying & verifying

OpenCode 2 watches config files and hot-reloads plugins on save (run `/reload` in the TUI to force a full reload). Verify registration from the CLI:

```bash
opencode api get /api/plugin
opencode api get /api/command
```

> Do not also symlink `plugins/pstack/skills` into `~/.agents/skills`, because OpenCode loads both `~/.agents/skills` and plugin-registered skills.

---

## 2. Initial Model Configuration (`/setup-pstack`)

Start a fresh session and run:

```text
/setup-pstack
```

`/setup-pstack` guides you through three steps:

1. **Discover real configured models:** Reads available `providerID/modelID` and `#variant` entries via `tools.opencode.models` or `opencode models` (never invents Claude-only aliases).
2. **Map roles to models:** Assigns models (or `inherit-parent` / `auto`) to single-worker roles (`feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb`, `judgment and prose`, `strongest judgment`, `swarm workers`, `thermos reviewers`, `no-comments reviewer`) and multi-model panel roles (`arena runners`, `arena cross-judge pool`, `interrogate reviewers`). OpenCode expresses reasoning depth through `#variant` rather than a separate effort field.
3. **Toggle automatic routing (`session hook`):**
   - `session hook: on` (default): automatically injects the `poteto-mode` routing mandate into root sessions (never into child subagent sessions), then compacts to a 1-line reminder once `pstack-poteto-mode` is loaded.
   - `session hook: off`: disables automatic routing while keeping validated role model overrides active when you invoke skills manually.

### Precedence & zero-config loading

The plugin resolves overrides in this order (highest wins):

1. **Project sheet:** `<project>/.opencode/pstack-models.md`
2. **Global sheet:** `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`
3. **Plugin options:** `options.models` and `options.sessionHook` in `opencode.jsonc`

You **do not** need to add `pstack-models.md` to `opencode.jsonc`'s `instructions` array. The plugin:

- Detects file edits live via lightweight `stat` checks;
- Validates every `providerID/modelID[#variant]` against `ctx.model.list()` (dropping unconfigured IDs, invalid variants, and non-chat models with a warning);
- Injects validated overrides directly into root sessions as `<pstack_model_overrides>`;
- Binds single-model reviewer roles (`no-comments reviewer`, `thermos reviewers`, `judgment and prose`) directly onto the corresponding bundled subagents.

---

## 3. 4-Tier Visibility & Trigger Model

To keep the `/` autocomplete menu focused and reduce always-on `<available_skills>` token usage by **59%** (from 69 skills down to **28**), all 69 skills are partitioned into four tiers:

| Tier | Count | Visible in `/` Menu | Advertised in `<available_skills>` | How to Use |
| --- | :---: | :---: | :---: | --- |
| **`BOTH` (Core entrypoints)** | **16** | Yes | Yes (`autoinvoke: true`) | Invoke directly with `/<name>` or trigger naturally from conversation and root routing. |
| **`ONLY_SLASH` (Explicit utilities)** | **17** | Yes | No (`autoinvoke: false`) | Zero ambient `<available_skills>` token cost; never fires accidentally. Invoke explicitly with `/<name>` (or `@pstack-<name>`). |
| **`ONLY_MODEL` (Internal sub-skills)** | **12** | No | Yes (`autoinvoke: true`) | Omitted from `/` autocomplete. Triggered automatically by upper workflows (`poteto-mode`, `/babysit`, `/thermos`) or by naming the skill in your prompt. |
| **`LEAF` (`principle-*` rules)** | **24** | No | No by default (`autoinvoke: false`) | Read by path from `poteto-mode` or explicitly loaded via `skill({ id })`. Set `options.advertisePrinciples: true` to advertise them in `<available_skills>`. |

> Use `options.commandPrefix` (e.g., `"pstack-"`) in `opencode.jsonc` if you prefer prefixed commands like `/pstack-setup-pstack` instead of short names like `/setup-pstack`.

---

## 4. Daily Workflow (`/poteto-mode`) & OpenCode 2 Pairing

For any non-trivial engineering task, state the **goal** and a **verifiable done condition**:

```text
/poteto-mode <your goal>. Done when: <real command or artifact check passes>.
```

- **Bug fix:** `/poteto-mode <symptom>. Reproduce first, isolate the root cause, fix it, and prove it passes.`
- **Feature:** `/poteto-mode Add <behavior> while preserving <existing invariant>; verify both on real output.`
- **Refactor:** `/poteto-mode Consolidate <modules> with zero behavior change; capture before/after evidence.`
- **Performance:** `/poteto-mode <operation> takes <time> on <workload>; profile first, then show before/after numbers.`
- **PR babysitting / stack shipping:** `/poteto-mode babysit this pr` or `/poteto-mode land the stack`.
- **Switch task in the same chat:** Start your message with `new task` so `poteto-mode` matches a fresh playbook.
- **Unsure which skill fits:** Run `/poteto-help <your question>` for a recommendation and ready-to-send prompt.

### Pairing with OpenCode 2 built-ins

- **`/reload`:** Reloads plugins, commands, skills, and config immediately after edits.
- **`/models` & `opencode models`:** Lists exact `providerID/modelID[#variant]` strings accepted by `subagent` and `pstack-models.md`.
- **Background `subagent`:** All OpenCode subagents run asynchronously in the background and wake the parent with `<background-result kind="subagent">`. Never sleep or poll while waiting.
- **`question`:** Used by interactive workflows (`/setup-pstack`, `/architect`, ambiguity checks) for structured decisions; automatically denied on bundled background subagents so workers cannot stall.

---

## 5. Complete Reference of All 69 Skills

### 5.1 Dual-Trigger Core Entrypoints (16 `BOTH`)

Available in `/` autocomplete AND advertised in `<available_skills>`.

| Command | Purpose |
| --- | --- |
| `/poteto-mode` | Master engineering workflow: matches playbooks, tracks steps, cites principles, enforces real-artifact verification. |
| `/architect` | Designs data shapes, function signatures, and module boundaries before cross-file changes. |
| `/arena` | Spawns N parallel candidates (optionally cross-model) in isolated workspaces, cross-judges blind, and grafts the best solution. |
| `/swarm` | Fans out N parallel workers (partitioned slices or races), drains results, and returns one consolidated report. |
| `/interrogate` | Multi-model adversarial review where only findings proven by an actual failing run survive. |
| `/tdd` | Strict red-green-refactor loop when a fast local test path exists. |
| `/how` | Read-only subsystem trace explaining how existing code runs and where a change belongs. |
| `/why` | Archeology from git commits, PR discussions, and issues explaining design rationale and thresholds. |
| `/teach` | Combines `how` and `why` into a clear, structured walkthrough. |
| `/recall` | Rebuilds recent working context from scoped OpenCode session history (`tools.pstack.session_history`) and live git/PR state. |
| `/reflect` | Mines the active OpenCode session transcript for durable skill edits and proposes Accepted / Rejected / Backlog items. |
| `/correct` | Turns repeated agent mistakes into structural guardrails (architecture > types > lint > tests > prose). |
| `/babysit` | Monitors an open PR, fixes failing CI, resolves conflicts, triages review comments, and drives toward merge-readiness. |
| `/blast-radius` | Audits downstream callers and edge cases outside a small diff and verifies the key safety premise. |
| `/figure-it-out` | Designs an auditable, hypothesis-driven playbook for large migrations or non-standard multi-phase tasks. |
| `/make-pr-easy-to-review` | Cleans commit history, writes a clear PR summary, and adds review guidance without altering behavior. |

### 5.2 Slash-Only Utility Commands (17 `ONLY_SLASH`)

Available in `/` autocomplete; `autoinvoke: false` keeps them out of `<available_skills>`.

| Command | Purpose |
| --- | --- |
| `/setup-pstack` | Detects configured OpenCode models and writes `.opencode/pstack-models.md` or `~/.config/opencode/pstack-models.md`. |
| `/poteto-help` | Interactive guide recommending the right pstack skill/playbook and a prompt template without modifying code. |
| `/sharpen` | Rewrites a vague prompt deeper (methods, raw evidence, independent verification) without executing the task. |
| `/bro` | Rewrites the previous reply in plain, jargon-free language. |
| `/reframe` | Maps an informal description to standard domain terminology and rewrites it crisply. |
| `/in-your-own-words` | Has the agent restate your goal and constraints before starting so misunderstandings surface early. |
| `/ketchup` | Summarizes everything that changed since your last message in this chat plus pending decisions. |
| `/ketchup-video` | Same as `/ketchup`, rendered as a short narrated slide video with a decision checklist. |
| `/statechart` | Runs TLA+ (TLC) or Lean 4 verification and renders counterexamples or proof trees as Mermaid diagrams. |
| `/no-prose` | Audits agent-facing Markdown docs, converting enforceable rules into code/lint/tests and trimming redundant prose. |
| `/thermos` | Dispatches parallel `thermo-nuclear-review` and `thermo-nuclear-code-quality-review` audits and synthesizes findings. |
| `/what-did-i-get-done` | Summarizes your git commits over a requested time window into a concise progress report. |
| `/automate-me` | Builds or updates a personalized `*-mode` workflow skill from your habits and session history. |
| `/create-verification-skill` | Generates a project-local `verify` skill that drives the real UI/CLI/server end to end. |
| `/maintain-verification-skill` | Syncs a project `verify` skill with recent code changes and proves it against the real artifact. |
| `/create-formal-verification-skill` | Generates a formal verification skill (TLA+, Lean 4, Kani, etc.) for critical invariants. |
| `/maintain-formal-verification-skill` | Updates a formal model after code changes and distinguishes model drift from real bugs. |

### 5.3 Internal Model-Only Sub-Skills (12 `ONLY_MODEL`)

Hidden from `/` autocomplete; advertised in `<available_skills>` for upper workflows or direct naming.

| Skill Name | Purpose | Typical Caller |
| --- | --- | --- |
| `benchmark-checklist` | 7-point audit of performance claims (bottleneck, tuning, boundaries, errors, reproducibility, relevance, real work). | `poteto-mode` (`perf-issue`, `hillclimb`) |
| `typescript-best-practices` | Strict TypeScript rules (discriminated unions, branded primitives, boundary parsing, no unsafe assertions). | `principle-type-system-discipline` |
| `unslop` | Removes AI filler, throat-clearing, forced symmetry, and hollow phrasing from prose. | `poteto-mode`, `/teach`, `/recall`, `technical-writing` |
| `technical-writing` | Diátaxis structure, developer docs clarity, and crisp PR/commit prose. | `poteto-mode` |
| `thermo-nuclear-review` | Diff-scoped security, correctness, breaking-change, and feature-leak audit rubric. | `/thermos` |
| `thermo-nuclear-code-quality-review` | Strict maintainability audit targeting sprawl, ad-hoc branching, and leaky abstractions. | `/thermos` |
| `fix-ci` | Diagnoses failing PR CI checks from logs and applies minimal root-cause fixes. | `/babysit` |
| `fix-merge-conflicts` | Non-interactive merge conflict resolution with build and test verification. | `/babysit` |
| `get-pr-comments` | Fetches and groups active PR review comments and bot threads. | `/babysit` |
| `deslop` | Pre-commit cleanup of redundant defensive checks and AI-generated noise in the diff. | `poteto-mode` |
| `no-comments` | Dispatches `pstack:comment-sicko` to strip non-essential narration comments and flag refactor targets. | `poteto-mode` |
| `show-me-your-work` | Maintains an auditable TSV decision trail for long or unattended runs. | `poteto-mode`, `/figure-it-out` |

### 5.4 Engineering Principle Leaves (24 `LEAF`)

Omitted from `/` and hidden from `<available_skills>` by default (`autoinvoke: false`). Loaded by `poteto-mode` by path or explicitly via `skill({ id: "pstack-principle-..." })`.

- **Core (10):** `principle-laziness-protocol`, `principle-foundational-thinking`, `principle-redesign-from-first-principles`, `principle-attack-the-premise`, `principle-subtract-before-you-add`, `principle-minimize-reader-load`, `principle-outcome-oriented-execution`, `principle-experience-first`, `principle-exhaust-the-design-space`, `principle-build-the-lever`
- **Architecture (6):** `principle-model-the-domain`, `principle-boundary-discipline`, `principle-type-system-discipline`, `principle-make-operations-idempotent`, `principle-migrate-callers-then-delete-legacy-apis`, `principle-separate-before-serializing-shared-state`
- **Verification (5):** `principle-prove-it-works`, `principle-fix-root-causes`, `principle-sequence-verifiable-units`, `principle-test-behavior-not-implementation`, `principle-explain-the-number`
- **Delegation (2):** `principle-guard-the-context-window`, `principle-never-block-on-the-human`
- **Meta (1):** `principle-encode-lessons-in-structure`

---

## 6. Bundled Subagents & Native Code Mode Tools

### Bundled Subagents (5)

All 5 subagents use `entry.instructions` (preserving OpenCode's default harness prompt) and deny `question`:

| Subagent ID | Permission Profile | Bound Role (when single model in `pstack-models.md`) |
| --- | --- | --- |
| `pstack:poteto-agent` | Standard delegate (`question` denied); resolves local `poteto-mode/SKILL.md` directly. | — |
| `pstack:comment-sicko` | Standard delegate (`question` denied) for comment cleanup. | `no-comments reviewer` |
| `pstack:readonly-reviewer` | **Strict deny-by-default:** allows only `read` (`.env` asks), `glob`, `grep`, `skill`. Denies `edit`, `shell`, `execute`, `subagent`, `question`, web tools. | `judgment and prose` |
| `pstack:thermo-nuclear-review-subagent` | **Diff-review deny-by-default:** strict read-only tools + read-only `git diff/log/status/show`, `gh pr view/diff`, `glab mr view/diff`. | `thermos reviewers` |
| `pstack:thermo-nuclear-code-quality-review-subagent` | Same diff-review deny-by-default profile. | `thermos reviewers` |

### Native Code Mode Tools (`pstack` namespace)

Registered with `codemode: true` (accessible in `execute` under `tools.pstack.*`, or directly as `pstack_*` when Code Mode is disabled):

1. **`tools.pstack.spawn_worktree_worker`**: Creates (or reuses) a Git worktree, verifies agent mode and `subagent` permission, optionally denies edits to the parent checkout (`denyParentWrites: true`), moves the child session into the worktree before prompting, dispatches the brief, and removes the child session if setup fails.
2. **`tools.pstack.session_history`**: Reads active session turns (`mode: "current"` for `/reflect`), lists scoped top-level project sessions (`mode: "list"` for `/recall`), or reads a verified in-scope session (`mode: "read"`), with zero temporary export files and strict cross-project/cross-worktree isolation.
3. **`tools.pstack.worktree_status`**: Lists project worktrees, maps every session sitting at or under each worktree, and walks the descendant subagent tree of the current session.

---

## 7. Troubleshooting

- **Routing mandate is not injected:**
  1. Check `pstack-models.md` (project `.opencode/pstack-models.md` or `~/.config/opencode/pstack-models.md`) for `session hook: off`, and check `options.sessionHook` in `opencode.jsonc`.
  2. Run `opencode api get /api/skill` and verify no external skill overrides a `pstack-*` ID (the plugin automatically suppresses routing on any `pstack-*` collision).
- **A model line in `pstack-models.md` had no effect:**
  Run `opencode models` and confirm the exact `providerID/modelID` (and `#variant`) is an enabled chat model. Invalid IDs and non-chat models are ignored with a `[pstack]` warning in `~/.local/share/opencode/log/opencode.log`.
- **Slash command name collision:**
  Set `"commandPrefix": "pstack-"` in the plugin's `options` object in `opencode.jsonc` and run `/reload`.
- **Run full repository verification:**
  ```bash
  npm run compile && npm run check && npm run validate-skills && npm test && npm run smoke
  ```
