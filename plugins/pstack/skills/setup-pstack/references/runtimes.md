# Other runtimes

The role lines are the same everywhere. What differs is the sheet path, how the runtime loads it, and how you list models. Detect models with the runtime's own tool and never write a slug you have not seen listed. The `session hook` line applies to the OpenCode 2 plugin.

| Runtime | Sheet | Load | List models | Status |
| --- | --- | --- | --- | --- |
| OpenCode 2 | `.opencode/pstack-models.md` (project override) or `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md` (global) | read, validated against configured chat models, and injected automatically by the plugin (both role choices and `session hook`) | `opencode models` or `tools.opencode.models`; see [opencode-tools.md](../../poteto-mode/references/opencode-tools.md#model-names) | native skill activation, agent registration, automatic model-sheet injection, slash commands, and root-session routing verified on OpenCode 2.5 |

## OpenCode 2

- **Steps 3 and 5 (effort, validate).** The `subagent` tool has no effort field. Skip the effort questions in step 3 and effort validation in step 5, and omit the `default effort` line and `@<level>` suffixes. A variant the user asks for goes in the model ID as `providerID/modelID#variant`.
- **Step 4 (session hook).** The native plugin adds the mandate to root-session model requests. Write `session hook: off` to disable routing; OpenCode reads only the sheet (not `PSTACK_SESSION_HOOK`).
- **Step 7 (wire it in).** No `opencode.jsonc` `instructions` entry is required: the pstack OpenCode plugin reads `.opencode/pstack-models.md` (when present) or `${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`, validates model IDs against OpenCode's configured chat models, injects valid role overrides into root sessions, and binds single-model reviewer roles directly onto the bundled subagents.
