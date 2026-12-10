# pstack-for-opencode 使用指南

[English](USAGE.md) | [简体中文](USAGE.zh-CN.md)

`pstack-for-opencode` 是面向 **OpenCode 2** 原生定制的 `pstack` 插件包，包含全部 69 个 skill、playbook 工作流、工程原则、5 个权限加固子代理、33 个原生斜杠命令以及 3 个 Code Mode 确定性编排工具。

---

## 1. 安装与作用域

### 方式 A：全局启用（对所有项目生效）

在 `~/.config/opencode/opencode.json`（或 `opencode.jsonc`）的 `plugins` 中加入插件目录绝对路径：

```jsonc title="~/.config/opencode/opencode.jsonc"
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/absolute/path/to/pstack-for-opencode/plugins/pstack/opencode"
  ]
}
```

或从托管的 Git 仓库直接安装：

```bash
opencode plugin add 'github:YogzZ/pstack-opencode#main'
```

### 方式 B：仅在当前项目启用

在目标仓库根目录新建 `.opencode/opencode.jsonc`：

```jsonc title=".opencode/opencode.jsonc"
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/absolute/path/to/pstack-for-opencode/plugins/pstack/opencode"
  ]
}
```

### 生效与确认

OpenCode 2 监听配置文件变更并自动热加载（也可在 TUI 中执行 `/reload` 强制重载）。终端验证：

```bash
opencode api get /api/plugin
opencode api get /api/command
```

> 启用本插件时**不要**同时把 `plugins/pstack/skills` 软链到 `~/.agents/skills`，否则 OpenCode 会重复加载两份技能。

---

## 2. 初始化模型配置（`/setup-pstack`）

新开一个会话后输入：

```text
/setup-pstack
```

`/setup-pstack` 会完成三件事：

1. **探测本机真实模型**：通过 `tools.opencode.models` 或 `opencode models` 读取 OpenCode 当前真正配置好的 `providerID/modelID` 与 `#variant`（不会虚构 Claude 别名）。
2. **逐角色配置模型**：为单 worker 角色（`feature, refactoring`、`bug-fix`、`perf-issue`、`hillclimb`、`judgment and prose`、`strongest judgment`、`swarm workers`、`thermos reviewers`、`no-comments reviewer`）与多模型评审团角色（`arena runners`、`arena cross-judge pool`、`interrogate reviewers`）选定模型或 `inherit-parent` / `auto`。OpenCode 通过 `#variant` 指定推理档位，没有单独的 effort 参数。
3. **选择自动路由开关（`session hook`）**：
   - `session hook: on`（默认）：在根会话中自动注入 `poteto-mode` 路由指令（永不注入子会话），加载 `pstack-poteto-mode` 后自动收敛为 1 行轻量提醒。
   - `session hook: off`：关闭自动路由，手动调用技能时仍保留已校验的角色模型覆盖。

### 配置优先级与零配置生效

插件按以下优先级读取配置（前者覆盖后者）：

1. **项目级配置**：`<project>/.opencode/pstack-models.md`
2. **全局配置**：`${XDG_CONFIG_HOME:-~/.config}/opencode/pstack-models.md`
3. **插件选项**：`opencode.jsonc` 中的 `options.models` 与 `options.sessionHook`

**无需手动把 `pstack-models.md` 写进 `opencode.jsonc` 的 `instructions` 数组**。插件会自动：

- 通过轻量 `stat` 签名热感知文件更新；
- 调用 `ctx.model.list()` 校验每条 `providerID/modelID[#variant]`，过滤未配置、非法 variant 或非 chat 模型；
- 将校验通过的角色覆盖以 `<pstack_model_overrides>` 自动注入根会话上下文；
- 将单模型评审角色（`no-comments reviewer`、`thermos reviewers`、`judgment and prose`）直接绑定到对应内置审查子代理。

---

## 3. 四态可见性与触发机制

为避免 `/` 补全菜单过长，并将每轮 `<available_skills>` 常驻 Token 体积削减 **59%**（从 69 个精简到 **28 个**），全部 69 个 skill 严格分为四层：

| 分层 | 数量 | `/` 菜单可见 | `<available_skills>` 常驻 | 使用方式 |
| --- | :---: | :---: | :---: | --- |
| **`BOTH`（核心双触发入口）** | **16** | 是 | 是 (`autoinvoke: true`) | 既可直接敲 `/<name>` 触发，也可在对话中通过自然语言或自动路由触发。 |
| **`ONLY_SLASH`（按需工具命令）** | **17** | 是 | 否 (`autoinvoke: false`) | 占 **0** `<available_skills>` 常驻预算，日常编码绝不误触；输入 `/<name>`（或 `@pstack-<name>`）显式触发。 |
| **`ONLY_MODEL`（内部子技能）** | **12** | 否 | 是 (`autoinvoke: true`) | 不占 `/` 菜单位置，由上层工作流（`poteto-mode`、`/babysit`、`/thermos`）自动路由或对话中直接点名触发。 |
| **`LEAF`（24 条 `principle-*`）** | **24** | 否 | 默认否 (`autoinvoke: false`) | 由 `poteto-mode` 按路径读取或显式通过 `skill` 工具调用；如需普通对话直接点名，可设 `options.advertisePrinciples: true`。 |

> 如果希望所有斜杠命令统一带前缀（如 `/pstack-setup-pstack`），在插件 `options` 中设置 `"commandPrefix": "pstack-"` 即可。

---

## 4. 日常主力工作流（`/poteto-mode`）

面对任何非琐碎开发任务，给出**明确目标**与**可验证完成标准**即可：

```text
/poteto-mode <你的目标>。完成标准：<真实命令或产物验收通过>。
```

- **修 Bug：** `/poteto-mode <现象描述>。先稳定复现，定位根因后再修复并给出真实运行证明。`
- **加功能：** `/poteto-mode 新增 <行为>，并保证 <既有行为> 不退化，两项都实测验证。`
- **重构：** `/poteto-mode 收拢 <模块> 且零行为变化，先保留重构前输出再证明一致。`
- **性能优化：** `/poteto-mode <操作> 在 <样本> 耗时 <时间>，先定位瓶颈再给优化前后实测对比。`
- **同一会话切换新任务：** 开头写 `new task`（或“新任务”），让 `poteto-mode` 重新匹配 playbook。
- **不确定选哪个技能：** 运行 `/poteto-help <你的问题>` 获取技能推荐和可直接使用的 prompt。

---

## 5. 全部 69 个 Skill 速查

### 5.1 核心双触发入口（16 个 `BOTH`）

| 命令 | 说明 |
| --- | --- |
| `/poteto-mode` | 工程总控模式：自动匹配 playbook、拆解步骤、引用工程原则并要求真实产物验证。 |
| `/architect` | 跨文件改动前先定下核心数据结构、接口签名与模块边界。 |
| `/arena` | 并行拉起多个（可跨模型家族）候选实现，盲评打分后嫁接最优方案。 |
| `/swarm` | 并行分发 N 个独立 worker（分片推进或赛马），汇总为统一报告。 |
| `/interrogate` | 多模型对抗性排雷审查，只保留实际运行命令复现出的真实缺陷。 |
| `/tdd` | 存在快速本地测试路径时，严格执行先写失败测试再最小实现的 TDD 循环。 |
| `/how` | 只读梳理既有子系统的运行路径，判断改动应落在哪一层。 |
| `/why` | 从提交历史、PR 讨论与文档中还原设计决策与阈值来源。 |
| `/teach` | 结合 `how` 与 `why`，用清晰分步方式讲透系统机制。 |
| `/recall` | 通过 `tools.pstack.session_history` 与 git/PR 实时状态重建近期工作上下文。 |
| `/reflect` | 挖掘当前完整 OpenCode 会话记录，提炼可固化的技能改进建议。 |
| `/correct` | 将反复出现的错误按“架构 > 类型 > Lint > 测试 > 文档”最高层级根治。 |
| `/babysit` | 持续托管已开 PR：修 CI、解冲突、分类处理审阅意见直至可合并。 |
| `/blast-radius` | 针对看似微小的 diff 向下游排查潜在波及面并实跑证明安全前提。 |
| `/figure-it-out` | 为大型迁移或无标准模板的复杂任务设计可审计的多阶段执行剧本。 |
| `/make-pr-easy-to-review` | 不改行为的前提下整理提交历史、重写 PR 说明与审阅导读。 |

### 5.2 仅主动触发命令（17 个 `ONLY_SLASH`）

| 命令 | 说明 |
| --- | --- |
| `/setup-pstack` | 探测可用 OpenCode 模型并生成 `.opencode/pstack-models.md` 或 `~/.config/opencode/pstack-models.md`。 |
| `/poteto-help` | `pstack` 向导：推荐技能/playbook 并给出 prompt 模板（不改代码）。 |
| `/sharpen` | 把模糊需求做深（拆解方法、一手证据、独立验收标准）后重写 prompt。 |
| `/bro` | 把上一条回复翻译成零术语的大白话。 |
| `/reframe` | 将非正式描述转换为专业领域标准术语并精准重写。 |
| `/in-your-own-words` | 动手前先让 Agent 用自己的话复述目标与约束，提前暴露理解偏差。 |
| `/ketchup` | 总结自你上次发言以来本会话的所有变化及待你拍板的事项。 |
| `/ketchup-video` | 同 `/ketchup`，并渲染为带字幕的幻灯片短视频与决策清单。 |
| `/statechart` | 运行 TLA+（TLC）或 Lean 4 验证，并将反例/证明树画成 Mermaid 图。 |
| `/no-prose` | 审计 Agent 文档，将可落地的约束转为代码/Lint/测试并删减冗余文字。 |
| `/thermos` | 并行派发安全性/正确性与代码质量两路深度审查并汇总结论。 |
| `/what-did-i-get-done` | 按时间范围汇总你本人的 git 提交产出。 |
| `/automate-me` | 基于个人习惯与会话历史定制专属 `*-mode` 工作流 skill。 |
| `/create-verification-skill` | 为当前仓库生成驱动真实 UI/CLI/服务的项目级 `verify` 技能。 |
| `/maintain-verification-skill` | 根据源码变更同步维护 `verify` 技能并真机复跑验证。 |
| `/create-formal-verification-skill` | 为核心不变量生成形式化验证技能（TLA+ / Lean 4 / Kani 等）。 |
| `/maintain-formal-verification-skill` | 源码变更后同步更新形式化模型，区分模型漂移与真实代码 Bug。 |

### 5.3 内部子技能（12 个 `ONLY_MODEL`，已从 `/` 菜单隐藏）

`benchmark-checklist`、`typescript-best-practices`、`unslop`、`technical-writing`、`thermo-nuclear-review`、`thermo-nuclear-code-quality-review`、`fix-ci`、`fix-merge-conflicts`、`get-pr-comments`、`deslop`、`no-comments`、`show-me-your-work`。

### 5.4 24 条工程原则（`LEAF`，默认隐藏）

- **Core (10)**：`principle-laziness-protocol`、`principle-foundational-thinking`、`principle-redesign-from-first-principles`、`principle-attack-the-premise`、`principle-subtract-before-you-add`、`principle-minimize-reader-load`、`principle-outcome-oriented-execution`、`principle-experience-first`、`principle-exhaust-the-design-space`、`principle-build-the-lever`
- **Architecture (6)**：`principle-model-the-domain`、`principle-boundary-discipline`、`principle-type-system-discipline`、`principle-make-operations-idempotent`、`principle-migrate-callers-then-delete-legacy-apis`、`principle-separate-before-serializing-shared-state`
- **Verification (5)**：`principle-prove-it-works`、`principle-fix-root-causes`、`principle-sequence-verifiable-units`、`principle-test-behavior-not-implementation`、`principle-explain-the-number`
- **Delegation (2)**：`principle-guard-the-context-window`、`principle-never-block-on-the-human`
- **Meta (1)**：`principle-encode-lessons-in-structure`

---

## 6. 内置 Subagents 与原生 Code Mode 工具

### 5 个内置子代理

全部使用 `entry.instructions`（保留 OpenCode 默认基础系统提示词），并禁用 `question`：

| 子代理 ID | 权限策略 | 自动绑定的角色模型（单模型时） |
| --- | --- | --- |
| `pstack:poteto-agent` | 标准委派执行者（禁用 `question`），直接解析本插件 `poteto-mode/SKILL.md` 路径。 | — |
| `pstack:comment-sicko` | 标准注释清理执行者（禁用 `question`）。 | `no-comments reviewer` |
| `pstack:readonly-reviewer` | **严格默认拒绝**：仅放行 `read`（`.env` 询问）、`glob`、`grep`、`skill`，全面禁用 `edit`、`shell`、`execute`、`subagent`、`question` 与联网工具。 | `judgment and prose` |
| `pstack:thermo-nuclear-review-subagent` | **Diff 审查默认拒绝**：只读文件工具 + 只读 `git diff/log/status/show`、`gh pr view/diff`、`glab mr view/diff`。 | `thermos reviewers` |
| `pstack:thermo-nuclear-code-quality-review-subagent` | 同上 Diff 审查默认拒绝策略。 | `thermos reviewers` |

### 3 个原生 Code Mode 工具（`pstack` 命名空间）

1. **`tools.pstack.spawn_worktree_worker`**：一步原子完成建/复用 worktree、校验 `subagent` 权限、禁止写父目录（`denyParentWrites: true`）、先迁移子会话再派发任务，失败自动清理孤儿子会话。
2. **`tools.pstack.session_history`**：支持 `current`（`/reflect` 精确读取当前会话）、`list`（`/recall` 按项目与目录边界筛选顶层会话）和 `read`（校验范围后读取指定会话），零临时导出文件。
3. **`tools.pstack.worktree_status`**：汇总项目所有 worktree、映射各 worktree 下的活跃会话，并展开当前会话的完整后代子代理树。

---

## 7. 常见问题排查

* **自动路由未生效**：检查 `.opencode/pstack-models.md` 或 `~/.config/opencode/pstack-models.md` 是否写了 `session hook: off`，或 `opencode.jsonc` 是否设了 `options.sessionHook: false`；也可执行 `opencode api get /api/skill` 排查是否存在同名 `pstack-*` 冲突技能（冲突时插件会自动抑制路由）。
* **模型配置未生效**：运行 `opencode models` 核对 `providerID/modelID[#variant]` 是否为已启用的 chat 模型；无效配置会在 `~/.local/share/opencode/log/opencode.log` 中打印 `[pstack]` 警告并自动跳过。
* **本地全量校验**：
  ```bash
  npm run compile && npm run check && npm run validate-skills && npm test && npm run smoke
  ```
