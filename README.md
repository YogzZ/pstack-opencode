# pstack-for-opencode

A standalone, OpenCode 2-native port of **pstack** — bundling all 69 workflow skills, playbooks, engineering principles, 5 hardened subagents, 33 native slash commands, and 3 deterministic Code Mode orchestration tools.

Ported and evolved for OpenCode 2.5+ from [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude) (original pstack by Lauren Tan / `poteto`).

> **User Guide:** See [USAGE.md](USAGE.md) (English) or [USAGE.zh-CN.md](USAGE.zh-CN.md) (简体中文) for installation scopes, `/setup-pstack` model configuration, the 4-tier visibility catalog across all 69 skills, subagent permissions, Code Mode tools, and troubleshooting.

## Key Design Highlights

- **Zero-dependency runtime, strict TypeScript source:** Written in TypeScript against `@opencode/plugin@2.5.1` (`import type` only) and compiled to plain ESM (`plugins/pstack/opencode/{index,tools,visibility}.js`). Works directly from a Git clone or `opencode plugin add` without running `npm install`.
- **4-tier skill visibility (69 → 28 advertised, 59% token reduction):**
  - **16 `BOTH`** core entrypoints: exposed in `/` menu AND advertised in `<available_skills>`.
  - **17 `ONLY_SLASH`** utility commands: exposed in `/` menu with `autoinvoke: false` (zero ambient context tokens, never auto-triggers accidentally).
  - **12 `ONLY_MODEL`** internal sub-skills: omitted from `/` menu, advertised in `<available_skills>` for upper workflows or direct naming.
  - **24 `LEAF` (`principle-*`)**: omitted from `/` menu and hidden with `autoinvoke: false` by default (`poteto-mode` reads them by path; set `options.advertisePrinciples: true` to advertise them).
- **33 native slash commands (`ctx.command.transform`):** Short, collision-free commands (`/poteto-mode`, `/setup-pstack`, `/swarm`, `/arena`, `/thermos`, `/reflect`, `/recall`, etc.) with optional `options.commandPrefix`.
- **5 hardened bundled subagents (`ctx.agent.transform`):** Registered via `instructions` (preserving OpenCode's default harness prompt). Strict read-only `pstack:readonly-reviewer` and diff-scoped `pstack:thermo-nuclear-*` reviewers enforce deny-by-default permissions while keeping `.env` read protection intact.
- **3 deterministic Code Mode orchestration tools (`pstack` namespace):**
  - `tools.pstack.spawn_worktree_worker`: atomically creates/reuses a worktree, checks `subagent` permission, denies parent-checkout edits, moves the child session before prompting, and cleans up on failure.
  - `tools.pstack.session_history`: inspects active (`current`), workspace-scoped (`list`), or verified (`read`) session history without temporary export files.
  - `tools.pstack.worktree_status`: maps project worktrees to active sessions and traverses the descendant subagent tree.
- **Unified, zero-config model overrides:** Reads `.opencode/pstack-models.md` (project) > `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md` (global) > `ctx.options.models`, validates every `providerID/modelID[#variant]` against `ctx.model.list()`, automatically injects `<pstack_model_overrides>` into root sessions (no manual `opencode.jsonc` `instructions` entry required), and binds single-model reviewer roles onto bundled subagents.
- **Resilient routing & skill ID normalization:** Root-only context injection, automatic compaction to a 1-line reminder once `pstack-poteto-mode` is loaded, conflict suppression when external skills override `pstack-*`, event-driven caching (`skill.updated` / `config.updated` / `model.updated`), and `tool.execute.before` normalization of `pstack:<name>` / bare IDs without hijacking user bare overrides.

## Directory Layout

```text
.
├── package.json                                  # Exports "./server": "./plugins/pstack/opencode/index.js"
├── tsconfig.json                                 # Strict TS config checking against @opencode/plugin
├── VERSION
├── README.md
├── USAGE.md / USAGE.zh-CN.md
├── plugins/pstack/
│   ├── opencode/{index,tools,visibility}.{ts,js} # Native OpenCode 2 server plugin, 3 Code Mode tools & 4-tier registry
│   ├── lib/model-sheet.{mjs,d.mts}               # Zero-dependency pstack-models.md decoder & validator
│   ├── hooks/session-start-opencode.md           # Root-session routing mandate
│   ├── agents/                                   # 5 bundled subagents (incl. pstack:readonly-reviewer)
│   ├── models.json                               # Single source of truth for role/tier defaults
│   └── skills/                                   # All 69 pstack skills + poteto-mode/references/opencode-tools.md
├── tools/
│   ├── generate.mjs                              # Stamps VERSION, models, preambles, and validates tree/contracts
│   ├── harnesses/opencode.mjs                    # OpenCode 2 adapter contract & model-names renderer
│   ├── validate-skills.mjs                       # Local Markdown link & prose-path validator
│   ├── runtime-schema-probe.mjs                  # Loopback probe against a real opencode 2.x binary
│   ├── runtime-schemas.mjs                       # Validates opencode-tools.md against probed tool schemas
│   └── runtime-schemas/{opencode,declared}.json  # Probed OpenCode 2.5.1 tool schema snapshot & guarded exceptions
└── tests/
    ├── opencode.test.mjs                         # Plugin, visibility, commands, model sheet, schema & contract tests
    ├── pstack-tools.test.mjs                     # Unit tests for the 3 pstack Code Mode orchestration tools
    ├── worktree-audit.test.mjs                   # OpenCode API integration tests for worktree-audit.mjs
    ├── session-hook-sheets.mjs                   # 30-case model-sheet encoding/line-ending/permission test matrix
    └── opencode-smoke.mjs                        # End-to-end loopback smoke test against real opencode 2.x
```

## Quick Install

### Local checkout (global or project)

Add the absolute path of `plugins/pstack/opencode` to `plugins` in `~/.config/opencode/opencode.json(c)` (global) or `.opencode/opencode.jsonc` (single project):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/pstack-for-opencode/plugins/pstack/opencode"
  ]
}
```

OpenCode 2 hot-reloads config changes on save (or run `/reload` in the TUI).

### Git package

Once hosted on Git, OpenCode 2 installs directly via `exports["./server"]`:

```bash
opencode plugin add 'github:YogzZ/pstack-opencode#main'
```

> Do not symlink `plugins/pstack/skills` into `~/.agents/skills` while the plugin is active, or OpenCode will load every skill twice.

### Plugin Options

Pass options using OpenCode's object plugin syntax:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/path/to/pstack-for-opencode/plugins/pstack/opencode",
      "options": {
        "commandPrefix": "",
        "advertisePrinciples": false,
        "sessionHook": true,
        "models": {
          "bug-fix": "anthropic/claude-opus-5#xhigh"
        }
      }
    }
  ]
}
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `commandPrefix` | `string` | `""` | Optional prefix prepended to all 33 slash commands (e.g., `"pstack-"`). |
| `advertisePrinciples` | `boolean` | `false` | When `true`, advertises all 24 `principle-*` skills in `<available_skills>`. |
| `sessionHook` | `boolean` | `true` | Set to `false` to disable automatic root-session routing. |
| `models` | `Record<string, string \| string[]>` | `{}` | Fallback per-role OpenCode model overrides (overridden by `pstack-models.md`). |

## Development & Verification

Requires Node.js 20+. Install `devDependencies` (`npm install`) for TypeScript typechecking; runtime tests and smoke tests run natively on Node 20+.

```bash
# Compile TypeScript plugin sources (plugins/pstack/opencode/*.ts -> *.js)
npm run compile

# Run strict typecheck + generator freshness check + OpenCode tool schema validation
npm run check

# Regenerate stamped sections from VERSION / models.json / opencode-tools.md
npm run generate

# Validate all local Markdown links and prose paths inside plugins/pstack/skills/
npm run validate-skills

# Run all 56 unit & integration tests
npm test

# Run end-to-end loopback smoke test against real opencode 2.x binary (zero API calls)
npm run smoke

# Re-probe local opencode 2.x binary to refresh tools/runtime-schemas/opencode.json
node tools/runtime-schema-probe.mjs > /tmp/opencode.json && mv /tmp/opencode.json tools/runtime-schemas/opencode.json
```

## License & Attribution

MIT License. See [LICENSE](LICENSE), [NOTICE.md](NOTICE.md), [LICENSE-cursor-team-kit](LICENSE-cursor-team-kit), and [LICENSE-thermos](LICENSE-thermos).

Ported from [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude). Original `pstack` by Lauren Tan (`poteto`).
