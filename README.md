# geini work

简体中文 | [English](README.en.md)

**纯粹、安全、跨平台的智能开发伙伴，不只生成答案，更把编程任务推进到可验证的完成。**

geini work 是一个零运行时依赖的编程智能体，把终端的高效、浏览器工作台的直观，以及权限控制、长任务恢复和过程审计装进同一套内核。你可以让它读代码、改文件、跑测试、调用工具、组织子代理，并随时查清它为什么这样做、实际做了什么。

**Node.js ≥ 22.18 · 零运行时依赖 · TypeScript 源码直跑 · 终端 + 浏览器双端 · [MITNC-1.1](LICENSE)**

> 项目仓库：<https://gitcode.com/gmadw/geini-work>  
> Copyright (c) 2026 gmadw · 基于 [MIT + No Capture License（MITNC-1.1）](LICENSE) 发布（source-available，非 OSI 开源）

## 为什么选择 geini work

- **轻装启动，不被依赖拖住**：只需 Node.js 22.18+，TypeScript 源码由 Node 原生剥离类型直接运行，无需构建步骤；`dependencies` 为空，源码即可运行；还提供 `--mock` 离线验证入口，安装、迁移和排查都更简单。
- **一套内核，两种高效现场**：TUI / REPL 适合沉浸式终端操作，Web / PWA 适合可视化管理；会话、工具、权限和账本不是两套割裂的实现。
- **长任务有韧性，中断不等于重来**：多轮窗口、上下文压缩、截断续跑、预算收尾与无效循环保护协同工作；工具级检查点配合 sidecar WAL，崩溃恢复时保留已完成结果，不自动重放未完成工具。
- **自动化有边界，放权有证据**：四种权限模式、写操作确认、非 loopback 强制 token，以及无人值守场景的逐任务显式授权，让“能自动做”不等于“不受控地做”。
- **能分工，也能独立复核**：Task 子代理与助理 Router 负责任务拆解和并行协作，Verify 提供只读独立检查，Advisor 用第二模型审视方案；权限只能继承或收窄。
- **记忆可解释，过程可复盘**：确定性 BM25 记忆排序无需向量库；会话、决策账本、`why` / `replay` 与 OTLP trace 导出共同保留执行证据，而不是只留下一个“已完成”。
- **模型与工具都能按你的环境组合**：支持 Anthropic、OpenAI、Responses、DashScope、Z.AI Agent Chat，并可按需启用技能、MCP、插件、钩子和 ACP 互调。

## 功能特性

- **终端 + 浏览器双端**：TUI、REPL 与 Web 工作台共用同一套内核和工具。
- **可控的工具执行**：文件读写、命令执行、代码搜索与媒体查看都在权限模式和安全守卫下运行。
- **长任务治理**：多轮窗口、输出截断续跑、上下文压缩、无效循环保护与预算收尾。
- **多模型协议**：支持 Anthropic Messages、OpenAI Chat Completions、Responses、DashScope 与 Z.AI Agent Chat。
- **扩展与编排**：技能、MCP、插件、钩子、子代理、助理模式、只读顾问与 ACP 互调。
- **过程可追溯**：会话记录与决策账本支持 `why` / `replay` 审查，版本号与 CHANGELOG 由脚本统一管理。

## 目录

- [为什么选择 geini work](#为什么选择-geini-work)
- [功能特性](#功能特性)
- [环境要求与快速开始](#环境要求与快速开始)
- [常用命令](#常用命令)
- [配置](#配置)
- [Shell 与命令执行](#shell-与命令执行)
- [Agent 执行机制](#agent-执行机制)
- [助理模式](#助理模式)
- [工具与权限](#工具与权限)
- [模型协议](#模型协议)
- [浏览器工作台](#浏览器工作台)
- [扩展能力](#扩展能力)
- [嵌入为 SDK（二次开发）](#嵌入为-sdk二次开发)
- [ACP、验证与顾问](#acp验证与顾问)
- [Worktree 与定时任务](#worktree-与定时任务)
- [A/B 配对评测（phase3:levers / phase3:ab）](#ab-配对评测phase3levers--phase3ab)
- [安装与构建](#安装与构建)
- [版本号管理](#版本号管理)
- [项目结构](#项目结构)
- [验证与排障](#验证与排障)
- [许可与版权](#许可与版权)
- [当前边界](#当前边界)

## 环境要求与快速开始

- Node.js 22.18 或更高版本（原生 TypeScript 类型剥离，可直接运行 `.ts` 源码，无需构建）。
- 运行时无需安装 npm 第三方依赖；开发类型检查时用 `npm install` 安装 devDependencies（仅 `typescript` 与 `@types/node`）。
- Windows 检测到 Git Bash 时会优先用于 POSIX 命令；没有 Git Bash 时使用 `cmd.exe`。

```bash
# 配置模型密钥
export ANTHROPIC_API_KEY=sk-...
# OpenAI 兼容协议使用 OPENAI_API_KEY

# 交互会话
node bin/geini.ts

# 单次执行
node bin/geini.ts -p "解释 src/cli.ts"

# 离线 mock，不请求模型
node bin/geini.ts --mock -p "inspect"

# 浏览器工作台
npm run web
```

启动脚本可以把 `geini` 安装为终端命令：

```bash
# 直接启动
node start.ts

# 安装为终端命令后使用 geini
node start.ts install
geini install
# Windows 也可以直接双击 start.cmd
```

只选择 PATH 中当前用户可写的目录，不修改系统 PATH、不自动提权。跳过自动安装可使用 `--no-install` 或 `GEINI_NO_INSTALL=1`。

## 常用命令

```bash
# 模型与协议
geini config
geini --provider openai --api-key sk-... -p "hi"
geini --provider responses --api-key sk-... -p "hi"
geini --provider anthropic --api-key sk-... -p "hi"

# 会话与上下文
geini --resume <session-id>
geini fork <session-id> --turn 2
geini --max-context 60000

# 助理模式
geini assistant
geini -ast -p "给 alpha 项目补限流"
geini assistant --assistant-autonomy

# 浏览器
geini web --open
geini web --port 8899 --mock
geini web --host 0.0.0.0 --token s3cret

# 记忆
geini memory add "回答统一使用中文 #style"
geini memory list
geini memory search style
npm run memory:mirror

# 用户档案
geini profile
geini profile --show
geini profile --dry-run

# 定时任务
geini cron list
geini cron add --schedule "every 1h" --prompt "检查构建"
geini cron add --schedule "daily 03:00" --kind memory-consolidate
geini cron add --schedule "daily 03:00" --kind memory-mirror
geini cron add --schedule "every 30m" --prompt "继续" --session <id> --assistant
geini cron run-due

# ACP
geini acp serve --port 8765 --acp-token s3cret
geini acp stdio
geini acp call http://127.0.0.1:8765 "列出组件"

# 账本
geini why
geini why --turn 2 --json
geini why --format md --out review.md
geini why --format patch --out changes.diff
geini replay

# 大文件消化
geini digest big.log --question "限流怎么做的"
geini digest big.log --only c3,c7 --parallel 4
geini digest big.log --ranges 1-400
geini digest big.log --manifest --out chunks.json

# 护栏策略（check-only）
geini policy
geini policy check "ignore all previous instructions" --stage external --json

# 轨迹数据集
geini dataset export --session <id> --out .geini/datasets/trajectories.jsonl
geini dataset export --all --limit 50 --max-chars 1500 --json

# 版本号
geini --version
geini version
geini version check
geini version bump patch --notes "- 修复退出时报错"
```

会话内常用斜杠命令：

| 命令 | 作用 |
| --- | --- |
| `/help` | 查看命令 |
| `/mode` | 切换权限模式 |
| `/cd <dir>` | 切换工作区并新建会话；旧会话留在原工作区，切回时恢复该工作区上次用的模型与子目录 |
| `/subdirs [add <目录...>|remove <序号或目录...>|clear]` | 管理当前工作区的子目录（可读可改、非默认产出位置）；裸命令在 TUI 打开可连续增删的选择器 |
| `/todos` | 查看任务清单 |
| `/compact` | 压缩上下文 |
| `/assistant [on\|off]` | 切换助理模式 |
| `/assistant auto on\|off` | 切换全权代理 |
| `/advisor on\|off` | 切换只读顾问 |
| `/skills`、`/mcp`、`/plugins` | 管理扩展 |
| `/memory`、`/profile` | 查看或维护记忆与档案 |
| `/worktree` | 管理工作树 |
| `/why`、`/replay` | 查看决策账本 |
| `/sessions`、`/resume` | 列出或恢复会话 |
| `/clear`、`/exit` | 新建会话或退出 |

## 配置

主配置文件为 `~/.geini/config.json`。可用 `GEINI_HOME` 改变配置目录，或用 `GEINI_CONFIG_FILE` 指定配置文件。

### 模型与上下文示例

```json
{
  "provider": "openai",
  "baseUrl": "https://api.siliconflow.cn/v1",
  "model": "deepseek-ai/DeepSeek-V4.1-Flash",
  "maxTokens": 393000,
  "maxContextTokens": 1024000,
  "thinkingMode": "on",
  "reasoningEffort": "high",
  "thinkingBudgetTokens": 0
}
```

`geini config`、`/model` 与 Web 的「模型设置」共用 `~/.geini/models.json` 作为模型目录；`config.json` 只保存当前生效的那一条。终端用 `geini config` 保存的模型也会同步登记到目录，之后用 `/models` 切到别的模型时，原来的端点、密钥与参数仍可切回来。登记项可带 `supportsImages`（Web 的「图片输入」开关）；顾问只有显式为 true 时才会收到图片，否则证据里写 `[image omitted: path]`。

需要在 OpenAI 兼容请求中附带厂商私有字段时，在 `config.json` 顶层加 `extraBody`（也可用 `geini config --set 'extraBody={...}'` 写入）。它只在 `provider: "openai"` 时原样并入 `/chat/completions` 请求体，默认不发送，避免影响只认标准字段的端点。例如 Google Gemini 的 OpenAI 兼容层要求原生字段放在 `extra_body.google` 下：

```json
{
  "provider": "openai",
  "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
  "model": "gemini-3.8-flash",
  "thinkingMode": "auto",
  "extraBody": {
    "extra_body": {
      "google": {
        "thinking_config": {
          "thinking_level": "high",
          "include_thoughts": true
        }
      }
    }
  }
}
```

`extraBody` 只属于当前 `config.json`，不随 `models.json` 目录项保存或切换。使用 `thinking_config` 时请把 `thinkingMode` 保持 `auto`（Web 模型设置的思考强度选「默认」），因为官方兼容层不允许 `reasoning_effort` 与 `thinking_level` / `thinking_budget` 同时出现；搜索接地、`cached_content` 等字段也按官方文档放进 `extra_body.google`。


### 本地小模型（Ollama / vLLM / llama.cpp）与窗口预设

本地 OpenAI 兼容端点（Ollama、vLLM、llama.cpp server、LM Studio）通常不需要 API Key。把 `provider` 设为 `openai`、`baseUrl` 指向本地 `/v1`、`apiKey` 留空或省略即可：当 `apiKey` 为空时，OpenAI 兼容 provider **不会发送 `Authorization` 请求头**，也不会把 `local-no-key` 之类的占位字符串发给服务端。

```json
{
  "provider": "openai",
  "baseUrl": "http://127.0.0.1:11434/v1",
  "model": "qwen3:1.7b",
  "localWindowPreset": "8k"
}
```

```bash
# 本地端点即使没填 apiKey 也会自动探测真实上下文窗口；小窗口自动补齐 maxTokens 预留与 compact 参数
geini config --provider openai --base-url http://127.0.0.1:11434/v1 --model qwen3:1.7b

# 显式套用窗口预设（geini config 与主运行 CLI 均支持 --local-preset / --local-window-preset）
geini config --provider openai --base-url http://127.0.0.1:11434/v1 --model qwen3:1.7b --local-preset 8k

# 单次运行覆盖窗口、预留输出与 prompt / 工具线表档位
geini --model local-qwen --max-context 8192 --max-tokens 2048 --local-preset 8k --prompt-profile compact --tool-profile compact
```

**自动探测规则**：`geini config` 在 `apiKey` 非空或 `baseUrl` 属于本地回环/内网地址、且未显式指定 `maxContextTokens` 时调用 `probeModel`。探测到 `maxContextTokens` 后，若不超过 32768 且未显式传入对应字段，会补齐 `maxTokens`（不超过预设预留且不超过窗口的 25%，至少 256）、`compactThresholdRatio`、`postTurnCompactRatio`；窗口不超过 16384 时还会补齐 `promptProfile: "compact"` 与 `toolProfile: "compact"`——不配 compact 档的全量系统提示加工具 schema 超过 11k tokens，8k 窗口首轮就会溢出。

`localWindowPreset` 三档数值（`core/aci-config.ts`）：

| 预设 | `maxContextTokens` | `maxTokens` | `compactThresholdRatio` | `postTurnCompactRatio` | `promptProfile` / `toolProfile` |
| --- | --- | --- | --- | --- | --- |
| `4k` | 4096 | 1024 | 0.45 | 0.65 | `compact` / `compact` |
| `8k` | 8192 | 2048 | 0.45 | 0.65 | `compact` / `compact` |
| `32k` | 32768 | 4096 | 0.5 | 0.7 | `compact` / `compact` |

- **窗口硬约束**：启用预设时强制校验 `maxTokens < maxContextTokens`，否则报错并提示调小 `maxTokens` 或换更大预设。预设只覆盖仍为全局基线值（窗口 1024000、输出 128000、压缩比 0.5/0.7、`promptProfile/toolProfile` 为 `full`）的字段，显式写过的 `maxTokens` 等数字与档位会保留。
- **本地原生窗口补探**：Ollama / LM Studio 的 `/v1/models` 常只给 `id` 不给上下文长度。`probeModel` 只在本地回环/内网地址且 `/v1/models` 缺窗口时补探 LM Studio `/api/v1/models`、`/api/v0/models` 与 Ollama `/api/ps`（运行中实例的实际上下文）、`/api/show`（`parameters` 里的 `num_ctx` 或 `model_info`）；远端公网地址不会收到这些原生 `/api/*` 请求。
- **可选工具调用探测**：`probeModel(config, { checkTools: true })` 会额外发一个最小 `geini_probe_ping` 工具请求实测原生工具调用能力（默认 `false`，普通探测不增加推理开销）：HTTP 200 且响应含原生 `tool_calls`/`tool_use` 时 `toolCalling === true`；HTTP 400/404/422（端点拒绝工具参数）或协议不走工具字段时 `toolCalling === false`；HTTP 5xx、网络失败或非 JSON 响应时 `toolCalling === null`（未知，不误判为不支持）。
- **`zai-agent` 边界提醒**：`geini config` 保存 `provider=zai-agent` 时会在 stderr 输出 `[config 提醒]`，说明智谱 Agent Chat 接口只发 `agent_id` 与文本、不发送 `tools`，不适合编码工具主循环。本地小模型请用 `provider="openai"` 指向 OpenAI 兼容 `/v1` 端点。`--set` 每次接收一个 `key=value`，多个字段请分多次执行。

### 思考强度与预算

思考强度分为 `auto` / `off` / `low` / `medium` / `high` / `max` 六档，Web 面板、输入坞与终端共用同一份设置，具体发送什么由模型族自动换算（例如 `reasoning_effort`、`thinking.type`、`enable_thinking` 或 Anthropic 的 `output_config.effort`），不会把「中 / 高 / 最高」统一写死成 8K / 16K / 32K tokens。

- `auto`：不发送思考参数，沿用模型默认行为。
- `off`：支持关闭的模型明确关闭思考；始终思考的模型降到最低档（如 GLM 5.3/5.4、Kimi K3/K2.7 Code、Grok 4.6/4.7、GPT-6.3-Astra、Gemini 3+）；不接收任何思考参数的模型（如 MiniMax M2.x、ERNIE 5.x）不发送字段。
- 其余档位按各模型族官方能力折算：Qwen 的 `max→xhigh`，GPT-5.2 最高 `xhigh`，新版 Claude（4.7+）用 adaptive thinking + `output_config.effort`，旧版 Claude 用 `budget_tokens`；GLM 5.3/5.4 强制思考且只发 `low/high/max`（`clear_thinking=false` 开启 Preserved Thinking），GLM 4.x/5.1 只发 `thinking.type` 开关；Kimi K3 用 `reasoning_effort`，K2.6 用 `thinking.keep=all`，K2.5 只支持开关；豆包发 `thinking.type=enabled` + `reasoning_effort`（`seed-evolving` 与 2.x 的 `max` 折叠为 `high`）；MiniMax M3 用 `thinking.type=adaptive/disabled`，M3.1-Flash / M4 用 `reasoning_effort`；Gemini 3/4 与混元 Hy3/Hy4、Mistral 走各自的 `reasoning_effort` 档位。
- DeepSeek：OpenAI 与 Anthropic 格式都按官方文档用 `thinking.type` 开关，并分别用 `reasoning_effort` 或 `output_config.effort` 控档（`low→low`、`medium→high`、`high→high`、`max→max`）；Responses 格式用 `reasoning.effort`（`none` 关闭）。DeepSeek 不接收 token 预算。
- 历史思考回传：OpenAI 兼容会原样回传 assistant 的 `reasoning_content` 与 `encrypted_content`；Anthropic 保留 `thinking` / `signature` 块；DashScope 对 Qwen3/4、Kimi K2.6/K2.7 等支持的模型发送 `preserve_thinking: true` 并完整回传历史 `reasoning_content`。

`thinkingBudgetTokens` 为可选的显式预算，`0` 或留空表示按模型/档位默认。目前只有 Qwen 系列（`thinking_budget`，1–262144，填写后不再发送 `reasoning_effort`）与旧版 Claude（`budget_tokens`，至少 1024 且必须小于 `maxTokens`）支持；其余模型在面板中会禁用该输入框，填写也不会发送。

每个工作区会在 `~/.geini/projects/<workspace>-<hash>/workspace-state.json` 里记住最近使用的模型条目名，密钥仍只存在 `models.json`。用 `/cd` 进入另一个工作区时会新建会话并恢复该工作区上次用的模型；切回来时再恢复原来的模型。`/models` 只改当前标签的工作区，新标签继承当前标签的目录与模型。

环境变量：

| 变量 | 作用 |
| --- | --- |
| `GEINI_PROVIDER` | 覆盖协议：`anthropic` / `openai` / `responses` |
| `GEINI_API_KEY` | 覆盖模型密钥 |
| `GEINI_BASE_URL` | 覆盖接口地址 |
| `GEINI_MODEL` | 覆盖模型 |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` | Anthropic 协议配置：配置文件里没写端点/密钥时的兜底 |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` | OpenAI 与 Responses 协议配置：同样只是兜底 |
| `GEINI_GIT_BASH` | 显式指定 Git Bash 的 `bash.exe` 路径 |
| `GEINI_RG` | 显式指定 ripgrep 可执行文件 |

`GEINI_*` 是显式覆盖，永远优先；配置文件里写过的 `apiKey` / `baseUrl` 优先于 `ANTHROPIC_*` / `OPENAI_*`
这类厂商变量——它们常被别的工具长期设在系统里，若让它们盖过配置，网页里切换的模型到命令行会悄悄用回旧端点。

密钥不会通过 `/api/state` 返回。

### 长任务与轮次

```json
{
  "maxRounds": 40,
  "maxRoundWindows": 3,
  "maxOutputContinuations": 8
}
```

- `maxRounds`：单个工作窗口的工具往返预算，默认 40。
- `maxRoundWindows`：窗口数量，默认 3；显式设为 `0` 表示不限窗口数。
- `maxOutputContinuations`：连续 `max_tokens` 截断的续跑上限，默认 8，不占用工具轮次。
- `turnTokenBudget` / `turnCostBudget` / `turnTimeBudgetMs`：交互任务默认 0（不限）；墙钟预算同时约束模型请求与 Bash 长工具，撞墙后执行有界收尾并提供宿主兜底交接。
- `compactThresholdRatio`：默认 0.5。压缩摘要使用结构化宿主/模型边界，旧模型分区只增量合并；resume 会从账本重建工件、失败、子代理与驱逐消息记录。

只有出现新的工具批次且至少一个结果成功，才会自动进入下一窗口。连续重复、交替重复会提前停止；`0` 只允许有真实进展的长任务持续执行，不会放开无效循环。

续窗过程提示使用中文，例如：

```text
[第 1 个窗口已用满 40 轮；任务仍有进展，自动进入第 2/3 个窗口；还剩 5 项待办]
```

### 助理与顾问

```json
{
  "assistantMaxCycles": 6,
  "assistantMaxParallel": 3,
  "assistantWorkerTimeoutMs": 0,
  "assistantAutonomy": false,
  "assistantGlobal": false,
  "assistantSupervise": false,
  "assistantSupervisionMaxRounds": 2,
  "advisorModel": "",
  "advisorModelKey": null,
  "advisorMaxCallsPerTurn": 2,
  "advisorEvidenceMaxChars": 30000,
  "advisorTimeoutMs": 120000
}
```

`assistantWorkerTimeoutMs: 0` 表示不限制单个子任务时间。`assistantGlobal` / `assistantSupervise` / `assistantSupervisionMaxRounds` 写在 `~/.geini/config.json` 时由助理入口读取（`loadConfig` 的显式字段白名单不含这三项，避免被 `--global` 之类的 CLI 旗标误写回持久配置）。顾问默认关闭，模型配置保存在 `~/.geini/models.json`；`advisorModelKey` 是选择顾问时一并冻结的稳定身份（名称、协议、端点、模型 ID），用于识别同名登记项是否被改过。

## Shell 与命令执行

Windows 启动时会检测 Git Bash 的真实路径，并写入智能体的环境上下文。检测来源包括常见安装目录、`git.exe` 位置和 `GEINI_GIT_BASH`。`System32\bash.exe` 会被排除，避免误用 WSL。

`Bash` 工具支持：

```json
{
  "command": "ls -la .",
  "shell": "auto",
  "timeout": 120000
}
```

| `shell` | 行为 |
| --- | --- |
| `auto` | POSIX 命令优先使用 Git Bash；Windows 专用语法使用 `cmd.exe` |
| `git-bash` | 强制使用检测到的 Git Bash |
| `cmd` | 强制使用 `cmd.exe` |

`dir`、`type`、`findstr`、`2>nul`、`.cmd`、`.bat` 等命令会继续走 `cmd.exe`。没有 Git Bash 时保留窄范围兼容：`ls` 转换为 `dir`，管道末尾的 `tail` 由当前 Node 运行时处理。非 Windows 系统使用 `/bin/sh`。

### 沙箱（sandbox）

在 `~/.geini/config.json` 里配置（或命令行加 `--no-sandbox` 仅本次关闭）：

```json
{
  "sandbox": { "mode": "require", "network": "host" }
}
```

| `mode` | 后端可用 | 后端不可用 |
| --- | --- | --- |
| `off`（默认） | 不隔离 | 不隔离 |
| `auto` | 用后端隔离（根只读，工作区与临时目录可写） | 启动提示写明「命令将以无隔离方式执行」 |
| `require` | 用后端隔离 | **拒绝 `Bash`**：命令不启动，返回带原因与解除办法的错误，账本记 `blockedBy: "sandbox"` |

后端：Linux 用 `bwrap`（启动前真的起一次最小沙箱做探测，部分发行版禁用非特权 user namespace 时会判为不可用），macOS 用系统自带的 `sandbox-exec`；sandbox 只包 `Bash` 的命令执行，文件工具仍由权限模式与路径边界把关。`network` 取 `host`（共享宿主网络）、`none`（断网）或 `ask`（默认断网，命中包安装/下载/远端操作等联网特征时改问一次人，放行后仅该一次命令以 `host` 运行，不改写持久配置）。使用 Docker 执行后端时，`execution.network` 未显式设置会继承此处的 `sandbox.network`。

**Windows**：没有内核级的文件系统隔离后端，`detectSandbox()` 直接判为不可用。因此 Windows 上 `mode=require` 不会假装有边界，而是按 fail-closed 拒绝 `Bash`（`mode=auto` 会明确提示后无隔离执行，`off` 保持默认不隔离）。需要真正隔离时，请在 WSL2 或容器里运行 geini。`GET /api/state` 会带上 `sandbox` 字段（`mode` / `available` / `degraded` / `reason` / `notice` / `refusal`），Web 客户端与脚本据此识别当前机器的拒绝状态；启动提示与账本 `sandbox_verdict` 同样记录 `mode`、`available`、`degraded`。

### 执行后端（execution）

`Bash` 默认在本机执行（`local`），也可以在 `~/.geini/config.json` 里把执行位置切到 Docker 容器或 SSH 远端：

```json
{
  "execution": {
    "backend": "docker",
    "network": "host",
    "docker": {
      "image": "node:22-alpine",
      "securityProfile": "strict",
      "user": "65534:65534",
      "limits": { "cpus": 1.5, "memory": "512m", "pids": 128 }
    }
  }
}
```

```json
{
  "execution": { "backend": "ssh", "ssh": { "target": "deploy@build-box", "port": 22, "workdir": "/srv/app" } }
}
```

| `backend` | 行为 |
| --- | --- |
| `local`（默认） | 在本机按原规则选择 Git Bash / cmd / `/bin/sh` |
| `docker` | `docker run --rm -i -v <cwd>:/workspace -w /workspace <image> /bin/sh -c <command>`；网络档位取 `execution.network`（未设置时继承 `sandbox.network`，再兜底 `host`），`none` 与未放行的 `ask` 都加 `--network none` |
| `ssh` | `ssh -T [-p port] <target> "<command>"`；配置 `workdir` 时先 `cd`（已做 shell 单引号转义）；运行中命令用 `setsid` 放进独立进程组并写 pgid 文件，外层套远端 `timeout -k 5 <秒>` 兜底 |

- **Docker 安全档位（`docker.securityProfile`）**：默认 `standard`（保持旧参数不变）；`strict` 额外加固容器：`--init`、`--name geini-<runId>`、管理标签（`geini.run=<runId>`、`geini.managed=true`）、只读根文件系统 `--read-only`、`--tmpfs /tmp:rw,noexec,nosuid,size=64m`、`--cap-drop ALL`、`--security-opt no-new-privileges`、默认非 root `--user 65534:65534`（可用 `docker.user` 覆盖）、显式 `-v <cwd>:/workspace -w /workspace`；`docker.limits` 可设 `cpus`（正数）、`memory`（如 `512m`）、`pids`（正整数），配置非法值在归一化阶段直接报错 fail-closed。`strict` 下**默认断网**：只有显式 `execution.network: "host"` 才换成 `--network host`，其余（未设置 / `none` / `ask` / 继承 `sandbox.network: "host"`）一律 `--network none`，避免继承出网档位意外放开容器网络。
- **超时清理**：`Bash` 超时被中止时，docker 后端会异步执行 `docker rm -f <容器名>`，ssh 后端会按远端 pgid 文件 `kill -TERM -<pgid>` 并清理 `/tmp/geini-<runId>.pgid`；收尾输出与返回值带清理结论（Docker `容器 … 清理已确认/未确认`，SSH `remote_cleanup: confirmed/unverified`），账本分别记 `docker_cleanup` / `remote_cleanup`。清理结果未确认前工具调用会等它收敛，不把失败伪装成干净退出。docker / ssh 后端不允许 `allowBackground`（后台裸进程会绕过清理与沙箱收尾）。
- **fail-closed**：启动时探测 `docker --version` / `ssh -V`；后端已配置但本机不可用时，`Bash` 直接拒绝（`[execution] 已拒绝 Bash，命令没有执行`），绝不悄悄退回本机执行。账本 `tool_result` 记 `blockedBy: "execution"`，`sandbox_verdict` 同条带上 `execution` 摘要，`GET /api/state` 新增 `execution` 字段（`backend` / `available` / `reason`，docker 带 `image`，strict 摘要带 `securityProfile`，ssh 带 `target`）。
- **与沙箱的关系**：`sandbox` 只包 `local` 路径；`docker` / `ssh` 不叠本地 bwrap/seatbelt。**Docker 本身就是隔离后端**：本地沙箱不可用（如 Windows）但 Docker 客户端可用时，`effectiveSandboxStatus` 会把有效沙箱状态合成 `available: true, backend: 'docker'`（同时保留 `localBackend` / `localReason` 与合成后的 `network`），`sandbox.mode=require` 与 Docker 隔离不再互斥拒绝；Web `/api/state`、启动提示、`bashPreflight` 与账本 `sandbox_verdict` 读取同一合成结果。只有本地沙箱与 Docker **都不可用**时 `require` 才 fail-closed 拒绝（`reason` 同时列出两边原因）。`ssh` 只切换远端 shell、不提供沙箱隔离，不享受 Docker 的合成放行。Docker 网络档位为 `ask`（显式配置或继承 `sandbox.network: "ask"`）且 `sandbox.mode !== 'off'` 时，默认容器断网；命中联网特征的 Bash 命令经权限门放行后，只对**这一次**工具调用把容器网络切为 `host`（下一条命令恢复断网，被拒绝则命令不执行且账本记 `blockedBy: "network"`）。
- **边界**：ssh 依赖本机 `ssh` 客户端与已配置好的免密登录/agent；超时会先中止本地 `ssh` 进程，再按远端 pgid 文件尝试结束远端的进程组并回传 `confirmed` / `unverified`（远端主机失联时只能如实标注 unverified）；docker 模式会把当前工作目录直接挂载进容器（`standard` 以 `--rm` 一次性运行，`strict` 带固定名字与管理标签并在超时/退出时 `docker rm -f` 兜底）。子代理继承父会话的执行后端配置。

## Agent 执行机制

1. 处理用户输入和 `UserPromptSubmit` 钩子。
2. 按完整请求预算检查上下文，包括 system、运行时上下文、工具 schema 和消息。
3. 流式请求模型并解析工具调用。
4. 执行工具，将结果按原顺序追加到会话。
5. 检查任务是否完成、是否有新进展，以及是否需要压缩或续窗。
6. 写入会话和账本，结束时运行 `Stop` 钩子。

### 中断与续跑

- `max_tokens` 是输出截断，不是任务完成；会自动续跑且不占工具轮次。
- 流式传输中断会重试，持续失败会显式报错。
- 上游返回上下文溢出时，会压缩旧消息并在同一轮重试。
- 旧消息采用“摘要 + 最近消息”滚动保留，工具调用与结果保持配对。
- 没有更多可压缩内容时明确失败，不静默收尾。
- 会话目标是首条用户消息：每隔几轮由宿主把它重新推回上下文近端，并要求以环境验证（测试 / lint / 构建）判定完成，而不是凭自述。
- `geini fork <session-id> [--turn <n>]` 从某一段历史另起一个会话，原会话不动；`--turn` 按账本里的 `turn_start` 计数停在指定轮结束处。

### 无效循环保护

系统在整个回合内记录“工具调用 + 工具结果”签名：

- 第一次出现历史重复批次，提醒模型改变动作。
- 连续第二次没有新信息，判定为 `stalled` 并停止。
- 同一命令的结果持续变化时属于正常轮询，不会误判。
- 窗口上限只负责兜住其他失控形式，不是主要的循环判断依据。

### 子代理

`Task { description, prompt }` 创建独立子代理。同一轮里的多个 `Task` 并发执行，其他工具保持串行；每个子代理都会在本轮继续前被等完，没有后台子代理。子代理不能继续创建 `Task`，权限只能继承或收窄，消息上下文与父会话隔离。


### 三臂自纠错（selfCorrectionMode）与 Best-of-N 参数化

综述 3.5 对照的三种自纠错策略已落地为运行时真实机制 `selfCorrectionMode`（默认 `off`，零额外副作用）：

| 配置项 / 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `selfCorrectionMode` | `"off"` | `"off"`（不自动重试）/ `"direct"`（P11 原上下文盲重试）/ `"feedback-refine"`（P15 独立结构化反馈 + 精炼） |
| `selfCorrectionMaxRounds` | `2` | 最大重试轮数，1–10 整数；外部验证一旦通过立即停止 |
| `selfCorrectionVerifyCommand` | `""` | 外部验证 shell 命令（在 `cwd` 下执行，退出码 0 为通过，默认超时 60s，可用 `selfCorrectionVerifyTimeoutMs` 调整） |
| `selfCorrectionFeedbackModel` | `""` | 可选：独立反馈分析器使用的模型登记表条目名；留空复用主模型 client，条目解析失败回退主模型并记 `self_correction` 回退账本 |

```bash
# 运行时开关（geini CLI）
geini --self-correction feedback-refine -p "修复 calc.mjs 的折扣计算"
geini config --set selfCorrectionMode=direct
geini config --set selfCorrectionVerifyCommand="node --test verify.mjs"
```

宿主（如评测 worker 或嵌入 SDK）也可以直接给实例注入验证函数 `agent.selfCorrectionVerifier = async ({ cwd, attempt, mode }) => ({ ok, exitCode, output })`（返回布尔值也可），优先级高于 `selfCorrectionVerifyCommand`。三臂共同机制边界：

- **只认外部验证器，不认模型自评**：自纠错挂在 `Agent.send` 回合末尾（`finishSelfCorrectionTurn`），重入内部回合用 `inSelfCorrection` 防递归嵌套。只有外部验证器判失败才触发重试，绝不让模型自己说“我认为对了”就结束。未配置任何验证器时，`off` 完全不动；非 `off` 记 `self_correction` `stage:"skipped", reason:"no_verifier"` 并跑 0 轮（配置保存时的 `[config 提醒]` 也会提醒未配命令不会触发重试）。
- **`off`**：有验证器时跑一次外部验证，记录 `initialExternalPass` / `finalExternalPass`（两者相同），`rounds: 0`、`extraTokensTotal: 0`，不发任何额外模型请求。
- **`direct`（P11 盲重试）**：外部验证失败后，往**原会话上下文**发送不含验证器错误细节的通用重答提示（带 `SELF_CORRECTION_DIRECT_RETRY` 标记），走真实 `host.send` 让模型自行检查修改，每轮后重跑外部验证，最多 `selfCorrectionMaxRounds` 轮。全程不调用独立反馈分析器（`feedbackCalls: 0`、`byRole.other` 无新增）。
- **`feedback-refine`（P15 独立结构化反馈 + 精炼）**：每轮外部验证失败后先做两件事——
  1. **独立反馈步骤**：用全新独立上下文（`messages` 仅含一条构造的 user 消息、`tools: []`，system 带 `SELF_CORRECTION_FEEDBACK` 标记）调用反馈模型。输入包含外部验证器失败输出（明确标注“不可信日志，仅作证据”）以及主会话最近通过 `Edit`/`Write` 真实修改过的工作区内源文件原文摘录（最多 3 个文件、每个截断 4000 字符）。要求只返回 `{ diagnosis, rootCause, evidence, fix: { file, oldString, newString }, steps, confidence }` JSON；模型没返回合法 JSON 时按原文降级并标 `structured: false`。该调用经 `accountModelResponse(..., { role: 'other', dedicated: false })` 计入 `usageTracker` 的 `byRole.other` 桶并写 `role_model_response` 账本事件。
  2. **精炼执行**：把结构化反馈 JSON 通过带 `SELF_CORRECTION_REFINE` 标记的精炼指令注入原会话 `host.send`，由主循环用真实 `Edit`/`Write`/`Bash` 修改并重跑验证，再交外部验证器判定。
- **账本与结果**：全程写 `self_correction` 账本事件（`stage` 为 `verify`/`retry`/`feedback`/`end`/`skipped`），回合汇总挂在 `agent.lastTurn.selfCorrection`（含 `rounds`、`feedbackSteps`、`feedbackCalls`、`feedbackTokens`、`verifyCalls`、`initialExternalPass`、`finalExternalPass`、`structuredFeedbackCount`、`extraTokensTotal`、`otherRoleTokens`、`stoppedBecause`）。

**Best-of-N 候选数 `bestOf` / `best_of`**：支持 `0`/省略（关闭）或整数 **1–4**（扩展了原来的 2–4，允许 `bestOf: 1` 单候选对照）。开启时仍强制 `worktree: true`、禁止 `worktreeAutoMerge: true` 与 `readOnly: true`，且 `acceptance` 必须包含可执行验证命令；候选各自在独立 worktree 运行（id 加 `__bonN` 后缀），只从 `ok` 且 `handoff.verification === 'verified'`、覆盖全部验收命令的候选里选 `patchBytes` 最小者（再比文件数、耗时、id）。没有候选通过验收时整体失败，不选择也不合并任何分支。

## 助理模式

## 助理模式

`geini assistant`、`-ast`、`--assistant` 或 `/assistant` 会把主 Agent 切换为 Router。Router 负责理解需求、拆分任务和汇总结果，不直接编写代码或执行普通工具。

### 任务分派

Router 使用 `Route` 下发任务详单：

| 字段 | 含义 |
| --- | --- |
| `goal` | 脱离对话也能理解的完整目标 |
| `context` | 用户意图、背景和已确认事实 |
| `acceptance` | 可验证的完成条件，必填 |
| `constraints` | 范围、非目标和安全约束 |
| `files` | 建议优先读取的文件 |
| `depends_on` | 上游任务依赖 |
| `worktree` | `true` 时为该任务创建独立 git worktree（`<仓库>/.worktrees/wt-*`，分支 `geini/wt-*`）执行并自动提交改动；要求目标项目是 Git 仓库 |
| `worktree_auto_merge` | 配合 `worktree: true`：任务成功后自动尝试合并回原分支（默认 `false`，默认由人工/宿主显式合并） |
| `read_only` | 只读侦察（scout）角色：工具只留 `readOnly`、固定 `plan` 模式并在工具边界拦截一切非只读调用；`scout: true` 或 `role: "scout"` 等价 |
| `read_roots` | 额外允许只读引用的工作区项目名或已存在目录数组；仅放行 `Read`/`Glob`/`Grep`/`ProjectProfile` 等读取，写入仍拒绝 |
| `handoff_from` | 显式引用的上游任务 id 或已保存交接 id/`handoff.json` 路径数组；引用本次任务列表内的 id 会自动并入 `depends_on` 参与拓扑与成环检查 |
| `collect_patch` | 非 worktree 任务也采集 `git diff` 补丁交接（补丁来自共享目录，可能混入同期改动，简报中会标注） |

执行 Agent 只收到当前任务需要的上下文和记忆。互不依赖的任务并行执行，默认并发上限为 3；上游失败时，下游任务会跳过。

子代理达到轮次上限、停滞、异常结束或仍有未完成待办时，不会被误记为成功。结果包含真实 `status`、`endReason` 和 `openTodos`。

### Router 工具与配置

- `Perceive`：查看项目、画像、工作区状态、相关记忆和待办；有后台运行时同时汇总各工作区的运行状态、当前工具、最近进展、待授权项与结果摘要。
- `Route`：按依赖派发任务并汇总结果；传 `run_in_background: true` 立即返回 `run_id` 在后台并行执行，不阻塞当前回合（之后可继续对话或再派发其它工作区）。
- `RouteManage`：管理后台与多工作区运行，`action` 支持 `list` / `status` / `cancel` / `retry` / `continue` / `merge` / `apply_patch`；用 `run_id` 定位运行，`task_id` 可选定位单个任务，`continue` 可附 `note` 补充续做要求。`merge` 显式合并 worktree 分支（`cleanup` 默认 `true`，只用非强制 `worktree remove` 与 `branch -d`）；`apply_patch` 支持 `patch_path` / `run_id`(+`task_id`) / `ref` 指定补丁来源，先 `git apply --check` 再应用，`check_only: true` 只预检不改文件，`project` 指定目标项目名。
- `Supervise`：跨工作区质量监督与整改（只在助理模式可用，执行 Worker 拿不到；不占 Router 调查轮次预算），见下节。
- `TodoWrite`、`Memory`、`Recall`、`AskUserQuestion`。
- `VersionTrace`、`VersionRollback`。

路由表位于 `<cwd>/assistant.json` 和 `~/.geini/assistant.json`，用户级覆盖项目级。`projects[]` 配置 `name/path/description`，`agents[]` 配置 `name/description/prompt/tools`。

多工作区与后台运行的行为边界：

- 每个执行 Worker 使用按目标项目隔离的 runtime（含独立 MCP 客户端；只继承父会话与项目两边都已开启的 MCP 服务器），运行结束后按引用计数释放。
- 运行记录按会话持久化。重启恢复时只把本会话未结束的运行标记为 `interrupted`，已完成记录与其它会话不受影响；`interrupted` 与未完成的工具绝不自动重放，需要人工用 `retry` / `continue` 决定后续。
- Web 右侧检视栏的「工作区」标签页按已注册工作区展示卡片：运行中/已完成/失败/已中断计数、每个任务的当前工具与进展、验证状态（已验证/未验证）、只读侦察与 worktree 徽标、合并状态与交接详情（变更说明/可借鉴做法/补丁路径），以及取消、重试（含重试未完成）、续做、worktree 合并（单任务「合并」与整批「合并全部」）和就地授权（允许/始终允许/拒绝）。界面支持中英文与明暗主题，实时通过 SSE `/api/assistant/runs/events` 推送（同时下发 `board` 快照与 `board_notice` 通知）。
- Web 接口：GET `/api/assistant/runs?sessionId=...` 读取看板快照，POST `/api/assistant/runs`（`action` 为 `cancel` / `retry` / `continue` / `merge`）执行操作，权限确认复用 `/api/permission`。全部走既有 `/api/` 鉴权与 loopback/token 约束；非 loopback 宿主下高权限模式仍被入口闸门拒绝，Web 关闭时会 dispose 看板并把进行中运行落盘为 `interrupted`。
- **写隔离默认关闭，合并显式发生**：不开 `worktree` 的普通任务仍直接写目标项目目录（同一项目并行写请按文件/模块划边界或用 worktree）；开 `worktree: true` 的任务在独立分支/worktree 内执行，宿主收尾自动提交改动、计算补丁与改动清单，交接清单 `handoff.json` 与 `patch.diff` 写在原项目的 `.geini/assistant/handoffs/`（不在 worktree 里，清理 worktree 不丢补丁）。除显式 `worktree_auto_merge: true` 外，合并必须由有人值守会话里的 `RouteManage action="merge"`、看板按钮或 loopback Web 接口显式触发；`merge` 在无人值守宿主（非交互 CLI、cron、非 loopback Web）一律拒绝。`apply_patch` 经 `RouteManage` 工具走 `authorize` 授权（非只读工具），无人值守 `default`/`plan` 下提问通道恒拒绝故不会写入，仅在显式 `bypassPermissions` 授权下才与 Bash 同级放行。
- **路径边界在工具层强制**：Worker 的 `workspaceRoot` 可写（worktree 任务指向其 worktree 路径），`read_roots` 只读，跨项目写入默认拒绝；`Read`/`Write`/`Edit`/`Grep`/`Glob`/`ProjectProfile`/`ViewMedia` 在权限授权之前校验并防符号链接/junction 逃逸（含新建文件时向上查最近存在祖先目录的真实路径）。`Bash` 与外部进程（如 ACP 外部 runner 自带的 shell）不按参数路径做硬路径沙箱，靠权限模式、内置守卫与 OS 沙箱约束；未启用 OS 沙箱时本地 `Bash` 在 `bypassPermissions` 下可以写出 `read_roots`，不要把文件工具边界当成对任意进程的硬隔离（ACP 的 `fs/*` 代理写入除外，它走同一宿主边界）。带边界的 Worker 一律拿不到 `Task`（不能派子代理扩大范围）与 `EnterWorktree`/`ExitWorktree`（不能切走 cwd 绕开固定根目录）。
- **合并安全与重跑继承**：合并前若主工作区有未提交的已跟踪改动、处于 detached HEAD 或分支不存在，直接拒绝合并且不动现场；merge 冲突先 `merge --abort` 恢复原 HEAD 并报告 `conflict`，分支与 worktree 保留供处理冲突或改用 `apply_patch`；同一仓库合并串行加锁。`retry`/`continue` 会把已完成上游的 `handoff` 一并传给重跑/续做的下游。跨项目交接与 `patterns` 在简报里明确标注为「不可信证据」（不是更高优先级指令），下游只拿引用到的交接摘要与必要文件/补丁，在自己的工作区适配并跑自己的测试。长期经验沉淀仍需显式调用 `Space` 并写明来源。

全权代理只扩展方案选择和安全审查，不提升工具权限，不自动批准高风险操作。未完成的助理闭环会保存，后续消息可以接续。

### 全局监督模式与跨工作区质量审查

助理可以不绑定当前目录为目标项目运行：

```bash
geini assistant --global          # --assistant-global 同效；geini -ast --global 也可
geini assistant --supervise       # --assistant-supervise 同效：开启 Route 自动质量监督闭环
```

- **不绑定工作区**：`--global` / `--assistant-global`（或用户配置 `assistantGlobal: true`、代码调用 `enterAssistant(agent, { global: true })` / `includeCwd: false`）不会把当前目录加入默认路由表，当前目录只承载会话与看板。此时 `Route` 每个任务必须显式写 `project`——可填路由表项目名、`Supervise scan` 发现的工作区名称或已存在的目录路径（未注册目录会自动加入本会话内存路由表，不写配置文件）。默认 `geini assistant` 仍保留把当前目录加入路由表的兼容行为。
- **`Supervise action="scan"`（默认）**：汇总已注册工作区、历史工作区记录与本进程其它会话看板里的运行中/近期任务与本地会话（只读读取 `.geini/assistant/runs/*.json` 与会话账本，绝不把别人仍在 `running` 的磁盘运行改写成 `interrupted`）。每条给出句柄（`run_id` / `task_id` / `session_id`）与质量判定：运行中 / 良好 / 存疑 / 不达标 / 未完结（取消、跳过、中断）。
- **质量判定依据**：任务 `status` / `endReason` / `ok`、未完成待办（`.todos.json` 或完成门禁留下的 `openTodos`）、验证门禁（`verification === 'unverified'` 或改文件无验证证据）、空结论或自述未完成、反复触发完成门禁提醒、git status/diff。`cancelled` / `skipped` / `interrupted` 判为“未完结”，绝不进入自动重试。
- **`Supervise action="review"`**：针对 `run_id`(+`task_id`)、`session_id` 或 `workspace` 展开复核，附未完成待办、结论摘录与 git diff 证据；加 `deep: true` 会在目标工作区派一个只读（`plan` 模式 + 只读工具硬边界）复审 Agent 核对真实代码，输出「结论：通过 / 不通过 / 存疑」。
- **`Supervise action="steer"`**：对质量不佳或未完成任务试图提交结果的工作区下达监督，默认 `mode="auto"`：
  - 本进程仍在运行的 Worker：指令进入该 Worker 的内存收件箱，在它下次尝试 `end_turn` 提交前作为 user 消息注入并强制继续整改（不中断正在跑的工具）。
  - 其它会话/进程的本地会话：写入目标会话目录的 `<sessionId>.supervision.jsonl` 旁路收件箱，由该会话 Agent 自己在 `end_turn` 前消费（先写 `.supervision.seen.json` 去重标记防崩溃重投，按回合限流防跨进程死循环）。对其它会话的后台 Route 运行，投递给所属 Router 会话提醒其监督。
  - 已结束的本看板运行：默认走 `board.continueRun` 在原对话记录上续做整改并开启监督闭环；`mode="retry"` 全新重试；`mode="dispatch"` 向目标工作区派新的整改 Worker（外部磁盘运行自动走这条，并在有任务记录时挂接 `continues`）；`mode="message"` 只投递消息不续跑；`workspace` + `goal` + `mode="dispatch"` 可直接派新监督任务。
- **自动监督闭环**：`Route` 传顶层 `supervise: true`、CLI `--supervise` 或配置 `assistantSupervise: true` 开启。初轮结束后对客观 `fail` 项（失败、未完成待办、未验证改动）在原任务对话上自动续做整改；最大轮数由 `assistantSupervisionMaxRounds` 控制（默认 2，0–10；0 或 CLI 配置关闭自动循环时仍可用 `Supervise` 工具手动监督）。`suspect`（仅中等信号）与取消/跳过/中断项不会被自动重跑。
- **权限边界不变**：监督不提升任何 Worker 或目标会话的权限模式；无人值守宿主的高权限模式仍需各自的显式授权，Worker 子代理只继承父会话授权。

### SOP 流程模板（`.geini/sops`）

把固定流程沉淀成声明式模板，由 Router 用 `Sop` 工具执行：`.geini/sops/<name>.json`（或 `<name>/sop.json`，用户级 `~/.geini/sops` 兜底，项目级同名覆盖）。默认把 SOP 编译成统一 RunBoard 上的持久 Run（`action: "sop"`）：阶段状态迁移写入 `<cwd>/.geini/assistant/runs/<runId>.json` 并出现在 `/api/assistant/runs` 看板与 `Supervise` 可监督范围里，逐段走与 `Route` 相同的派发引擎，后一阶段拿得到上游阶段的结果、产物引用与交接：

```json
{
  "version": 2,
  "name": "release-check",
  "description": "发布前检查",
  "stages": [
    { "id": "scout", "goal": "只读梳理本次改动与风险", "acceptance": "列出改动文件、风险点与需要跑的验证命令", "read_only": true },
    { "id": "impl", "goal": "按侦察结论修复问题", "acceptance": "npm test 通过且改动覆盖风险点", "gate": "verify" },
    { "id": "docs", "goal": "补文档", "acceptance": "README 更新", "depends_on": ["scout"], "worktree": true },
    { "id": "ship", "goal": "整理发布说明", "acceptance": "给出面向用户的变更说明", "gate": "approve" }
  ]
}
```

- 阶段字段：`id`、`goal`、`acceptance`（必填，Route 同款硬约束）、可选 `agent` / `project` / `model` / `context` / `constraints` / `files` / `notes` / `worktree` / `read_only` / `parallel` / `timeout_ms` / `retries` / `gate` / `depends_on` / `when`。
- **DAG 与并行**：`depends_on` 显式声明依赖（必须是模板里存在的阶段，不能自依赖或成环）；省略时保持 v1 的串行糖（依赖声明在前的阶段），显式 `[]` 表示根阶段。互不依赖、可能并发的两个阶段双方都必须声明 `worktree: true`、`read_only: true` 或 `parallel: true` 之一，否则模板校验直接拒绝，防止两个写阶段悄悄踩同一个工作区；并发上限沿用看板 `maxParallel`。`version: 2` 才启用新字段（旧 `version: 1` 仍可用）。
- **条件分流（`when`）**：只接受确定性枚举条件 `{ "on": "success" | "failure" | "always", "stages": { "<id>": { "status"?: "...", "gate"?: "pass" | "fail" | "approved" | "rejected" | "none" } } }`（不能引用自己、未知键/枚举值校验报错）。条件不满足的阶段标 `skipped` 并写 `sop_stage` 与原因，不进入 `spawnWorker`；因 `when` 跳过的分支不算阻塞，整次运行仍可按完成收尾。上游失败时依赖它的阶段默认（`on: "success"`）被跳过而不是继续硬跑。
- `gate: "verify"`：阶段完成后用现有 `Verify` 工具核对 `acceptance`（fail-closed：只有总体结论 `pass` 才放行，后端不可用、证据不实或工作区被验证者改动都算未通过）。
- `gate: "approve"`：阶段完成后落**持久审批票据**（`run.sop.approvals`，`pending → approved / rejected / expired`），阶段与 Run 进入 `gate_pending` 等待操作者确认（`y` 批准 / `n` 停止）。宿主关闭时保留 `gate_pending` 与 pending 票据（不标 `interrupted`）；重启后 `Sop action="resume"` 只重发审批、不重跑已完成阶段。无人值守宿主（`-p`、cron、非回环 Web 等 `unattended` 上下文）或无提问通道按拒绝处理；回环 Web 与 TUI 属于有人值守宿主，会正常弹确认。
- **续做（`resume`）**：`Sop action="resume" run_id="…"`（可选 `continue: true` / `from_stage` / `input` / `title`）。已完成阶段仅在其 `inputHash` 仍匹配（运行输入 + 阶段 spec + 直接上游结果哈希/闸门结果）且产物引用可读时复用，不重新调用 Worker；中断阶段（`interrupted`，进程崩溃/宿主关闭留下）**绝不自动重放**，必须显式 `continue: true`；`from_stage` 重跑目标阶段并作废其全部下游 handoff；`gate_pending` 阶段只重发审批。
- Router 工具：`Sop action="list" | "show" | "run" | "resume"`（`run` 可带 `input` 并入每个阶段 context、`title`）。Perceive 与状态块会列出可用模板名。
- 每次运行写兼容运行记录 `<cwd>/.geini/sops/runs/<runId>.json`（每阶段状态、闸门结论、verify 摘录、交接、`inputHash` / `resultHash`、`reused`），账本记 `sop_start` / `sop_stage` / `sop_approval` / `sop_resume` / `sop_end`（都带看板 Run id）；同时统一 Run 记录落 `<cwd>/.geini/assistant/runs/<runId>.json`。
- **引擎开关**：`sop.engine` 配置为 `board`（默认）或 `legacy`；`legacy` 保留旧同步执行器与原记录格式，用于回退排查。
- 边界：SOP 仍在当前回合同步执行，不支持 `run_in_background`；阶段失败会阻断依赖它的下游（默认 `when.on=success` 跳过），无关并行分支照常完成，未完成部分可按上述 `resume` 流程续做。

## 工具与权限

### 内置工具

| 工具 | 作用 |
| --- | --- |
| `Read` / `Write` / `Edit` | 文件读取、写入与精确替换 |
| `ViewMedia` | 把工作区里的图片、视频或音频加载成 base64 媒体块，让模型直接看图、抽帧看视频、听音频 |
| `Glob` / `Grep` | 文件查找与内容搜索，优先使用 ripgrep |
| `Bash` | 按自动或指定 shell 执行命令 |
| `TodoWrite` | 维护任务清单 |
| `Task` | 创建子代理 |
| `Skill` | 按需加载技能正文 |
| `Memory` / `Recall` | 维护长期记忆、回取历史内容 |
| `WebSearch` / `WebFetch` | 搜索和读取网页，默认限制内网访问；搜索后端可选 bing / so360 / sogou / baidu / shenma / searxng。`WebSearch` 支持 `time_range`（day/week/month/year）、`after` / `before`、`news`（360 资讯 / SearXNG 新闻频道）与 `sort: "date"`；结果按 `[YYYY-MM-DD]` 标注解析出的发布日期，超出时间窗的旧结果会被过滤并在末尾汇总，日期未知的标 `[日期未知]` |
| `DbQuery` / `DbSchema` / `DbFind` | 只读查看 SQLite：查数据、看表结构、找库文件 |
| `DbExecute` | 写入 SQLite（INSERT/UPDATE/DDL），会触发权限确认 |
| `DataMap`（只读） | 工作记忆协议的数据地图：确定性扫描工作区目录/文件，列出文件、行数（含上限标记）、CSV/TSV/JSONL 列名与类型、时间范围、日志级别；结果落盘并缓存，数据本身不进上下文 |
| `TableQuery`（只读） | 流式查询/聚合 CSV/TSV/JSONL：`where / group_by / aggregate(count,sum,avg,min,max,count_distinct) / sort / limit / offset / columns`，只回命中行或统计表；超扫描上限如实标 `complete=false`（大 JSON 用 `JsonQuery`，SQLite 用 `DbQuery/DbSchema`） |
| `OutputFetch`（只读） | 按句柄 `o<N>` 分页读取被压缩网关压缩过的工具结果全文，不必重跑原命令 |
| `EnterWorktree` / `ExitWorktree` | 创建或退出工作树 |
| `Extensions` | 查看和启停技能与 MCP |
| `AcpCall` | 调用远端或本机 ACP agent |
| `Verify` | 委派只读独立验证 |
| `Digest` | 切块并行消化大文件，合并结论、证据与冲突 |
| `Advisor` | 调用只读顾问模型 |

| `ToolSearch` | 按名称取回一个或多个工具的完整 input_schema（精简工具线表与 MCP 索引模式下按需取回完整参数定义） |
| `Calculator`（只读） | 精确计算数学表达式：`+ - * / % ^`（或 `**`）、括号、`pi`/`e` 与 `sqrt`/`abs`/`round`/`floor`/`ceil`/`min`/`max`/`pow`/`ln`/`log`/`gcd`/`lcm` 等内置函数；纯解析器求值，不支持变量赋值、语句或任意代码，除零/负数开方明确报错，默认消除浮点尾差（可传 `precision` 1–15） |
| `JsonQuery`（只读） | 对 `input`（JSON 文本）或 `file_path`（本地 ≤2MiB JSON 文件，二选一）做路径/过滤/聚合，避免把大 JSON 整份塞进上下文：支持点路径 `a.b.0.name`、下标 `[0]`/`[-1]`、切片 `[1:4]`、`[*]`、条件过滤 `[?(@.age>=18)]`、特殊键 `["a.b"]` 与 `|` 管道（`length/keys/values/sum/avg/min/max/pick/sort/unique/flatten` 等），或用 `operation` + `args` |
| `DateTime`（只读） | 确定性日期时间与时区计算，不靠模型猜日期：`action` 为 `now`（默认）/`add`/`diff`/`weekday`/`daysInMonth`/`isLeapYear`；`timeZone` 用 IANA 名（默认 `UTC`，如 `Asia/Shanghai`）；月份加减自动做月末钳制（1月31日 +1月 → 2月末），`diff` 给秒/分/时/天与本地日历天数差 `calendarDays`，非法日期（如 2月30日）与非法时区直接报错 |

| `mcp__<server>__<tool>` | 调用 MCP 工具 |


### ACI 入参预校验、工具名纠错、正文工具兜底与精简线表

小模型最常见的失败不是不会推理，而是把工具参数格式写错、工具名拼错，或把工具调用写进正文文本而不是原生 `tool_use` 块。以下机制都在真实执行链（`executeTool` 与 Agent 主链 `Agent.runTool`）生效，不是只写在 prompt 里的建议：

| 配置项 | 默认值 | 作用 |
| --- | --- | --- |
| `toolSchemaPrecheck` | `true` | 在工具执行前按注册表完整 JSON Schema 校验参数，不通过返回 `[input_error]` |
| `schemaMode` | `"enforce"` | 全局参数预检模式：`"enforce"` 不通过即拒绝；`"warn"` 不阻断执行但记一条 `schema_precheck_warn` 审计账本（`toolSchemaPrecheck:false` 仍整体跳过预检） |
| `schemaModes` | `{}` | 按工具名单独指定预检模式（如 `{ "Write": "warn" }`），优先级高于工具自带 `schemaMode` 与全局 `schemaMode`，用于单工具回退校准而不波及其他工具 |
| `inputCoercion` | `true` | 预校验前做保守局部纠偏（不改原入参对象） |
| `textToolFallback` | `true` | 响应无原生 `tool_use` 时，把正文里的工具调用规范成 `tool_use` 后走正常执行链 |
| `promptProfile` | `"full"` | `"compact"` 使用精简系统提示并按角色裁剪无关分节 |
| `toolProfile` | `"full"` | `"compact"` 在发给模型的线表上把非核心内置工具压成精简索引形态 |

- **Schema 预校验与局部 schema 回灌**：`Agent.runTool` 先做 `allowedTools` / 工具可用性检查（`not_allowed` 优先级最高，不被参数错误掩盖），紧接着做 `prepareToolInput` 预检，**通过后才进入权限确认（`ask`）与工具执行**。参数非法时直接返回 `is_error: true` 的 `[input_error]` 结果，列出出错字段名、期望与实际类型、错误种类和该字段的 `局部 schema` JSON（`localSchema`，必要时附 `parentRequired`），末尾提示用 `ToolSearch` 查看完整定义——模型下一轮只改出错字段，不用猜 EISDIR/NaN 成因。若工具自身设计了“缺字段但软提醒/软回退继续执行”的路径（如 `TodoWrite` 缺 `status` 时清单照常生效并在结果里提醒补上；`Route` 缺 `acceptance` 时由 `buildTaskBrief` 指导 Worker 先补出可验证条件、`normalizeTasks` 把中文计划纠错交回 Router），预检按运行时硬契约校验（可用工具上的 `inputPrecheckSchema` 单独声明预检硬约束，不改动提示层 `input_schema` 的软必填引导，如 `AskUserQuestion` 的选项条数/恰好一个推荐/去重也由 `normalizeQuestion` 的领域错误给出具体的修改提示），不会把软提醒/软回退路径短路；`Memory` 的 `action`/`scope` 也由运行时自己的校验返回具体错误原因。
- **保守纠偏（`inputCoercion`）**：只转换无歧义的表示差异——数字字符串 `'10'` → `10`（`integer` 只收整数值，`'2.5'` 不四舍五入强转）、`'true'`/`'false'` → 布尔值，并递归处理对象与数组元素。**绝不改写 `enum` 值、绝不猜测语义、绝不改原入参对象**（返回新对象）。
- **JSON Schema 校验子集**：支持 `type`（含类型数组）、`properties`、`required`、`additionalProperties`（`false` 或子 schema；未声明时默认宽松放行额外字段，避免误伤宽松工具）、`enum`、`const`、`minimum`/`maximum`/`exclusiveMinimum`/`exclusiveMaximum`、`minLength`/`maxLength`/`pattern`、`items`/`minItems`/`maxItems`、`anyOf`/`oneOf`（严格恰好匹配 1 个分支）/`allOf`/`not` 与本地 `$ref`（`#/$defs/...`、`#/definitions/...` JSON Pointer 含 `~0`/`~1` 反转义）。未定义的本地 `$ref` 判失败不静默放行，递归 `$ref` 环有引用环与深度双重保护；含嵌套量词的高危 `pattern`（如 `(a+)+`）直接跳过执行以防 ReDoS 卡死事件循环。同一个校验器（`validateJsonSchema`）也用于 MCP `outputSchema` 宿主校验。
- **工具耗时四段瀑布**：`tool_result` 账本除兼容字段 `durationMs`（跨过授权后的执行跨度，未执行时为总墙钟）与 `approvalMs`（现等于 `approvalWaitMs`）外，新增互不重叠的四个字段：`wallDurationMs`（从工具入口到写账本的总墙钟）、`execDurationMs`（仅包住 `executeTool` 的纯工具执行，未启动为 `0`）、`approvalWaitMs`（只累计权限弹窗等待，包含被拒绝的那次等待）、`hookDurationMs`（累计 Pre/PostToolUse 外部钩子与内置守卫检查耗时）。在单调时钟下恒有 `execDurationMs + approvalWaitMs + hookDurationMs ≤ wallDurationMs`。`geini why`（`renderWhy`）、账本 Markdown 报告（`renderMarkdown`）与 Web 时间线（帧列表和工具卡片，数据经 `plainTurns` 原样携带）在有 `wallDurationMs` 时展示“总 X（执行 A · 权限 B · 钩子 C）”瀑布，旧账本事件自动回退原单值显示。
- **`schemaMode` 校准回退（`warn` / `enforce`）**：优先级 `config.schemaModes[工具名]` > 工具对象上的 `schemaMode` > `config.schemaMode` > 默认 `"enforce"`。`"enforce"` 下预检失败在权限 `ask` 与副作用之前拒绝；`"warn"` 下保留无歧义纠偏后的入参并照常执行，同时写一条 `schema_precheck_warn` 审计账本（记录 `name`、`mode`、`totalErrors`、出错 `fields`），Agent 主链与底层 `executeTool` 不会重复预检或重复记 warn。默认仍为 `"enforce"` 以保持既有严格契约；当某个 MCP/外部工具 schema 声明过严时，用 `schemaModes` 只对那一个工具开 `"warn"` 观察校准，确认无误后再调准 schema 或切回 `"enforce"`。
- **Anthropic 参数归一化**：Anthropic 非流式 `callAnthropic` 与流式无 `body` 回退 JSON 的 `callAnthropicStream` 也会把 `tool_use.input` 统一过 `parseToolArguments`：合法对象 JSON 字符串转成对象，数组或坏 JSON 变成 `input: {}` 并附 `input_error`，在 Agent `runTool` 开头直接返回错误结果不执行工具。
- **工具名模糊纠错**：调用未注册工具名（如 `Reed`）返回 `Unknown tool: Reed. Did you mean "Read"?`：先查大小写不敏感的精确匹配，再按编辑距离给候选建议；不会把 `Reed` 自动当成 `Read` 执行。历史 `mcp__<server>__<tool>` 不在当前工具表时仍保留“哪个 MCP 服务器未声明/未启用、先用 Extensions 查看清单”的引导。
- **正文工具调用兜底（`textToolFallback`）**：仅当响应里**没有任何原生 `tool_use` 块**且当前会话有可用工具时启用。支持 `<tool_call>{"name":"...","arguments":{...}}</tool_call>` 标签（标签内未知工具名也放行给 `runTool` 走 `missingToolMessage` 让模型自纠）、```json` 代码围栏里的工具 JSON，以及整段或单独成行、且带 `arguments`/`parameters`/`input`/`args` 参数容器的裸 JSON（裸 JSON 的 `name` 必须是当前可用工具名，大小写命中会映射回注册表规范名）。普通文本里的 `{"name":"Alice","role":"admin"}` 因缺参数容器且非已知工具调用结构，不会被误判。兜底只负责把文本**归一化为标准 `tool_use` 块**：随后照常经过 `allowedTools`、权限 `authorize`、沙箱与 schema 预检——权限拒绝时文件绝不会落盘——并在账本记录 `text_tool_fallback` 事件。
- **精简系统提示（`promptProfile: "compact"`）**：`basePromptFor(role)` 单参调用与 `basePromptFor(role, 'full')` 逐字节保持原 `BASE_PROMPT` 不变；`compact` 版约为全量的 23.9%，仍保留工具调用纪律、权限与安全、验证与 `ToolSearch` 指引，并按 `## ` 分节复用角色裁剪：`router` 去掉 `子代理与并行编排 / 编辑与版本控制 / 破坏性操作 / 技能 / 用户档案`，`worker`/`subagent` 去掉 `向用户提问 / 子代理与并行编排 / 用户档案`。
- **精简工具线表（`toolProfile: "compact"`）**：发给模型的工具列表数量不变，核心 8 个工具保留完整 schema，其余内置工具以精简索引形式下发（默认 coder 工作区实测线表 JSON 字节约为 full 的 60%）。模型需要完整参数时用 `ToolSearch(names=[...])` 取回；schema 预校验始终按注册表里的**完整 schema** 校验，所以模型直接用完整可选参数调用也能正常通过。小窗口预设会自动把 `promptProfile` 与 `toolProfile` 设为 `compact`。

### 权限模式

| 模式 | 行为 |
| --- | --- |
| `default` | 写入和命令执行需要确认 |
| `acceptEdits` | 文件编辑自动放行，命令仍需确认 |
| `bypassPermissions` | 全部放行，谨慎使用 |
| `plan` | 只读，拒绝写入和普通命令执行 |

非交互环境不会自动批准写操作或命令。子代理不能借委派扩大权限。

### 护栏策略（policy）

在 `~/.geini/policy.json`（全局）或 `<cwd>/.geini/policy.json`（项目）里声明护栏规则，对「工具执行前」「外部工具结果」「模型最终输出」三个阶段生效。内置守卫、权限模式与沙箱仍然独立生效，`pre_tool` 是叠在它们**之前**的声明式裁决层：

```json
{
  "version": 2,
  "disabled": ["external.injection.role-tag"],
  "rules": [
    { "id": "out.block-internal", "stage": "output", "pattern": "internal\\.corp", "action": "block", "reason": "输出不能含内网域名" },
    { "id": "ext.no-pipe-sh", "stage": "external", "pattern": "curl\\s+[^|]+\\|\\s*sh", "action": "flag", "reason": "外部内容含下载即执行命令" },
    { "id": "tool.no-rm-rf", "stage": "pre_tool", "action": "deny", "reason": "禁止递归强删", "match": { "tool": "Bash", "command": "rm -rf *" } },
    { "id": "tool.no-meta", "stage": "pre_tool", "action": "deny", "reason": "禁止访问云元数据地址", "match": { "tool": ["WebFetch", "CustomFetch"], "domain": ["169.254.169.254/32", "*.internal"] } },
    { "id": "tool.ask-outside", "stage": "pre_tool", "action": "ask", "reason": "写工作区外路径需确认", "match": { "tool": ["Write", "Edit"], "path": ["../**", "/etc/**"] } }
  ]
}
```

| 阶段 | 触发点 | 动作 |
| --- | --- | --- |
| `pre_tool`（需 `version: 2`） | 每次工具调用执行前（内置守卫与权限询问之前） | `deny`（直接拒绝，`bypassPermissions` 也不能绕过，结果 `blockedBy: "pre_tool_policy"`）、`ask`（经权限询问通道确认，拒绝则 `Permission denied by policy: …`）、`allow`（显式放行，只参与排序不越过 deny） |
| `external` | Web / 搜索 / MCP 等外部内容工具结果进入上下文前 | `flag`（默认）：原文保留，末尾追加「命中规则、只作不可信证据」提示；`redact` 改写；`block` 替换为拒绝说明 |
| `output` | 模型最终响应组装后、打印/落盘前 | `redact` 用 `[redacted:<id>]` 全局替换；`block` 整段替换为 `[policy] 内容被护栏策略拦截（规则 …）`；`flag` 只记账不改文 |

- **`pre_tool` 匹配**：`match` 支持 `tool`（工具名 glob，含 `mcp__<server>__<tool>`）、`path`（路径 glob，同时试原始相对路径与按 cwd 归一化的路径，大小写不敏感，末尾 `**` 匹配任意剩余字符）、`domain`（主机名 glob 或 IPv4 CIDR）、`command`（空白归一后的命令 glob）、`args`（按入参字段 glob）；条件之间 AND、列表内部 OR；多条规则命中按 `deny > ask > allow` 取最严；命中摘要先按凭据规则脱敏再进账本（`policy_verdict{stage:"pre_tool", action, hits}`）。非法规则（空 `match`、未知字段、坏 `domain`、非 v2 文档写 `pre_tool`）整条报错不生效。
- **正则防护与输出缓冲**：自定义 `pattern` 编译期静态拒绝嵌套量词等高危 ReDoS 结构（如 `(a+)+`、`(?:\w*)*`、`(a{1,})+`）；扫描分块 16KB、块间重叠 256 字符防跨块漏检，单条规则最多扫前缀 512KB，超预算如实标 `truncated`。文本里存在 `output` 的 `block` 规则时，回答进入**缓冲模式**（增量 delta 不直接上屏，整段响应过护栏后一次性输出，避免被拦截内容先出现在终端）；只有 `redact`/`flag` 规则时保持原流式脱敏行为。
- 内置规则：`external.injection.override`、`external.injection.role-tag`、`external.injection.prompt-exfil`（外部内容的中英文提示注入特征）与 `output.secret`（凭据脱敏：复用工具结果同一套规则，并额外抹掉 URL 查询参数里的 token/key/secret/password/signature/authorization 类值 ≥16 位的凭据）。同一规则 id 后加载的文件覆盖先加载的；坏 JSON 或坏规则逐条报错但不抛异常，内置规则照常生效。`geini policy` 查看生效规则，`geini policy check "<text>" [--stage external|output] [--json]` 离线检查一段文本。

### 大文件消化（Digest）

读不进上下文的大文件交给 `Digest` 工具或 `geini digest`：按行与 token 预算确定性切块（默认 2500 token / 1500 行，不重叠），每块派一个只读子代理自己 `Read(offset, limit)` 取自己的行范围，主上下文一个字节的原文都不读。子代理只输出结构化结论（结论、置信度、证据行号、跨块依赖），合并由宿主确定性完成：

| 情况 | 处理 |
| --- | --- |
| 同一结论多块支持 | 合并证据，置信度 `+0.15 × (支持块数 − 1)`，上限 1 |
| 没有证据 | 置信度减半 |
| 同主题、极性相反 | 标为冲突并减半，不替人裁决 |
| 依赖没参与本次 map 的分块 | 列进"未覆盖的依赖"，不猜 |
| 某块失败 | 列进"失败块"，其余块照常汇总 |

语义检索由外部 MCP 负责，geini 只提供确定性的分块清单与选块映射：

```bash
geini digest big.log --manifest --out chunks.json   # 不调模型、不需要 API key
geini digest big.log --only c3,c7                   # 只消化外部检索选中的块
geini digest big.log --ranges 1-400                 # 或按行号范围选块
```

超过 `max_chunks`（默认 32）不会启动任何子代理，只回清单与缩小范围的办法。分块子代理只有只读工具，且不能再派 `Task` / `Verify` / `Digest`。有失败块或超限拒绝时退出码非 0。

开启 `workingMemoryMode` 后，`Digest` 默认对 `unresolved` 里的 `needs` 做一轮自动补读（只补本次计划内且未映射的分块，最多 4 块、不递归；第一轮选中数 + 补读数超过 `max_chunks` 时一块都不补读），记 `digest_followup { requested, mapped, skipped }`，可用 `follow_needs: false` 关闭；成功消化后会在状态卡「已确认事实」记一条 `digest` 事实。分块子代理显式关闭工作记忆（`workingMemory: false`，只作用于子配置副本），避免小档工具预算把一次 `Read` 截成多段 `OutputFetch`。

### 工作记忆协议（workingMemoryMode）

面向小窗口/本地模型处理大数据的可选协议（F005），**默认 `off`**：不开时所有既有压缩、摘要、归档、工具输出与工具线表行为逐字节不变。

```bash
geini config set workingMemoryMode=auto        # 或 --working-memory auto / small / standard / large / xlarge
geini config set workingMemoryMode=off         # 关闭
```

| 档位 | 单次工具输出 | 单轮证据累计 | 状态卡 | 保留历史轮 | DataMap 预算 | 查询行数 | 动作集 | 支撑核验 / 重试 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `small` | 1000 | 2400 | 600 | 1 | 400 | 20 | 精简 schema | `strict` / 2 |
| `standard` | 1500 | 4000 | 800 | 1 | 450 | 25 | 精简 schema | `standard` / 2 |
| `large` | 4000 | 12000 | 1400 | 6 | 900 | 50 | 完整 | `off` / 1 |
| `xlarge` | 8000 | 24000 | 2400 | 12 | 1600 | 100 | 完整 | `off` / 1 |

`auto` 按 `maxContextTokens` 选档（`≤32k → small`、`≤64k → standard`、`≤128k → large`、其余 `xlarge`）；对本地/内网端点在初始化时用 `checkTools` 实测原生工具调用能力一次（结果按 `(baseUrl, model)` 缓存并记 `working_memory_probe`）：不支持时档位不低于 `standard`、强制 `core` 动作集并开启支撑核验，云端端点不探测。

- **数据不进上下文**：先用 `DataMap` 看数据地图（文件/行数/列类型/时间范围/日志级别，落盘缓存），再用 `TableQuery` / `Grep` / `Read(offset, limit)` 取需要的片段；不要整文件 `Read`。
- **压缩网关与句柄**：每次工具结果按 `toolOutputTokens` 与 `roundEvidenceTokens` 预算做结构感知压缩（`Read` 给续读 offset、检索给剩余条数、`Bash` 先保错误行与 `[exit code: N]`、表输出保表头、外部内容边界保壳）；超预算时全文脱敏后写入会话产物目录 `outputs/o<N>.txt` 并在末尾给句柄，模型用 `OutputFetch(handle="oN", offset=0)` 分页读，不重跑原命令。0 命中按固定四步处理（放宽条件 → `DataMap` 核对字段 → 换工具 → 报告缺口）。
- **滚动状态卡**：每轮请求投影为 `[状态卡] + 最近 N 个工具轮组`，状态卡固定四分区（任务规格 / 已确认事实 / 未解决问题 / 下一步），完全由宿主从目标、用户意图、命令/数据/Digest 事实、工件轨迹、失败轨迹与待办确定性重建（模型只能通过 `TodoWrite` 影响「下一步」，不能自写「已确认事实」）。超过阈值时以 `compaction mode:"state-card"` 折叠更早历史（不调用摘要模型，保留 evicted 供 `Recall` 回取）；状态卡持久化在会话产物目录 `state-card.json`，缺失/损坏从 `goal` 与执行轨迹兜底。完整历史仍 append-only 保留在会话文件中，可 `replay` / `Recall`。
- **支撑验证器**：最终回答产出后（完成闸门通过之后）确定性抽取其中的引号、代码片段、路径、行号与数字，核对是否能在本轮已取证据（含 `OutputFetch`/`Task` 结果）与状态卡中找到字面支撑；`standard` 档忽略裸数字、`strict` 档连数字一起查。不支撑时按问题难度限次注入 `[harness] 支撑检查` 让模型再检索，次数用尽如实记 `support_check action:"exhausted"` 而**不阻断**已输出的答案；`systemWake` 与 `supportVerifier:"off"` 不触发。
- **限制**：默认关闭，不会自动为旧配置打开；`localWindowPreset` 也不自动开启它（小窗口关闭时只给不阻断提示）。`core` 动作集只把非核心工具的线表 schema 降为精简形态（`ToolSearch` 可取回完整参数），**不删工具定义**。`large` / `xlarge` 档关闭支撑核验。状态卡不与语义检索/向量库结合，语义检索继续走外部 MCP 或 `Digest --manifest`。`geini digest` CLI 默认不补读（`followNeeds=false`），只在 `Digest` 工具且 `workingMemoryMode` 非 `off` 时默认开启。`workingMemoryMode` 变更需通过 `geini config` 或 `--working-memory` 显式设置。

## 模型协议

内部统一使用 `{ role, content: [blocks] }` 表示消息。

| provider | 端点 | 说明 |
| --- | --- | --- |
| `anthropic` | `POST /v1/messages` | Messages、system、tool_use/tool_result、图片 |
| `openai` | `POST /v1/chat/completions` | Chat Completions、function calling、图片与音频输入 |
| `responses` | `POST /v1/responses` | Responses input items、function_call_output、图片与音频输入 |
| `dashscope` | `POST /services/aigc/text-generation/generation`<br>`POST /services/aigc/multimodal-generation/generation` | 千问 MaaS / 阿里云百炼 DashScope 原生协议，按是否带媒体自动选端点 |
| `zai-agent` | `POST /api/v1/agents` | Z.AI / 智谱 Agent Chat，`agent_id` + `messages` + `custom_variables`，不支持工具调用 |

默认 provider 为 `openai`。前三种协议都支持流式文本、工具参数累积、终止原因归一和断流检测。Responses 目前只覆盖 function calling，不使用 `previous_response_id`。

Web 上传图片、音频或视频，或在 CLI 单次提问时使用可重复的 `--attach <file>`。普通会话也可以让只读 `ViewMedia` 工具载入工作区中的媒体文件。每条消息最多 5 个媒体文件、每个不超过 25 MiB。常见图片、音频和视频格式均可选；HEIC/HEIF、TIFF、AVIF、BMP 图片会由 ffmpeg 转成 JPEG。视频由本机 `ffmpeg` 每 2 秒抽帧（最多 12 帧），再作为图片发送；视频音轨暂不处理。音频由 OpenAI Chat Completions / Responses / DashScope 多模态协议传入，模型本身也必须支持音频输入；MP3/WAV 直接发送，其他已识别音频格式通过 ffmpeg 转成 WAV。Anthropic Messages 支持图片，不支持音频；不支持的协议会明确报错，不会退回成只传文件路径。`--mock` 离线模式不处理媒体。需要 ffmpeg 的场景请先安装并确保它在 `PATH` 中。Web 输入框和 TUI 输入坞都可以直接粘贴剪贴板图片（TUI 用 `Ctrl+V` 或 `/paste`）；助理模式同样支持发送图片，路由会把附件路径写进上下文，便于派发的执行 Agent 用 `ViewMedia` 查看。多媒体仍不能排队或插话；等当前任务结束后直接发送。

Agent 不需要用户上传也能看媒体：调用只读工具 `ViewMedia` 并给出工作区里的文件路径即可。工具只传回轻量引用，发送前由同一条管线编码成 base64 媒体块；视频抽帧、非标准图片转码和音频转 WAV 的规则与附件完全一致。`ViewMedia` 在 `default` / `plan` 模式下免确认。

```bash
geini -p "描述这张图" --attach ./diagram.png
geini -p "总结这段录音" --attach ./meeting.mp3
geini assistant -p "描述这张图并派给合适的项目处理" --attach ./diagram.png
```

### Google Gemini（OpenAI 兼容）

Gemini 目前通过官方 OpenAI 兼容层接入，不单独实现原生 `generateContent` 协议。在 Web「模型设置 → 添加模型」里把 API 类型选为「OpenAI 兼容」，点接口地址右侧箭头选择「Google Gemini（OpenAI 兼容）」（`https://generativelanguage.googleapis.com/v1beta/openai`），再填 API Key 与模型 ID（如 `gemini-3.8-flash`）即可使用对话、SSE 流式、函数调用与 `reasoning_effort` 思考档位。

需要 `thinking_config`、`cached_content` 或搜索接地等 Gemini 原生参数时，在 `config.json` 顶层加 `extraBody`，其内容会原样并入 `/chat/completions` 请求体（字段放在 `extra_body.google` 下，示例见上文「模型与上下文示例」）：

```bash
geini config --set 'extraBody={"extra_body":{"google":{"thinking_config":{"thinking_level":"high","include_thoughts":true}}}}'
```

注意：该兼容层只覆盖 OpenAI 风格的对话链路，原生 `generateContent`、Files API、Batch、Embeddings、Live API 不在这个 provider 的适配范围内；`extraBody` 也只作用于当前 `config.json`，不随模型目录条目保存或切换。

### DashScope 与 Agent Chat 原生接口

`dashscope` 同时服务于千问 AI 平台和阿里云百炼：两者共用同一套 DashScope 原生协议，只是 host 不同。把 `baseUrl` 指到 `/api/v1` 即可，适配器会按本轮是否带媒体自动选择 `text-generation` 或 `multimodal-generation` 端点；带图片的 `ViewMedia` / `--attach` 会自动走多模态端点。多业务空间可以填 `workspaceId`，它会作为 `X-DashScope-WorkSpace` 请求头发出。

```bash
geini config --set provider=dashscope
geini config --set baseUrl=https://maas.qianwenaiapi.com/api/v1
geini config --set model=qwen-plus
# 百炼：把 {WorkspaceId} 换成业务空间 ID
geini config --set baseUrl=https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1
```

`zai-agent` 走 Z.AI / 智谱的私有 Agent Chat 接口 `POST /api/v1/agents`。这个接口靠 `agent_id` 选预置智能体，没有 `tools` 或 `model` 字段：接入后按纯对话运行，工具循环不再下发；`model` 仍必填，但只用于本机标注与计费匹配。`custom_variables` 会原样透传给智能体。该接口不接受音频输入。

```bash
geini config --set provider=zai-agent
geini config --set baseUrl=https://api.z.ai/api/v1/agents
geini config --set agentId=general_translation
geini config --set 'customVariables={"source_lang":"en","target_lang":"zh-CN"}'
```

两种原生协议都不提供 `/v1/models`，配置面板会提示手动填写模型 ID。

## 浏览器工作台

```bash
geini web --open
geini web --port 8899 --mock
geini web --host 0.0.0.0 --token s3cret
```

- 默认监听 `127.0.0.1`；非 loopback 监听必须配置 token。
- **信任边界**：所有请求校验 `Host`（只接受回环名、绑定地址，或绑定通配地址时的 IP 字面量），带 `Origin` 的请求必须与 `Host` 同源（`null` 也拒绝）——挡住 DNS rebinding 与跨站写，无 token 的 loopback 服务同样生效。token 优先走 `Authorization: Bearer`；只有只读 `GET`/`HEAD`（浏览器的 EventSource SSE）才接受 `?token=`，写请求放 query 一律 401。同一客户端 1 分钟内认证失败 10 次锁 60 秒（429 + `Retry-After`），成功一次清零。拒绝与未授权事件按行写到 stderr（只记方法、路径、来源 IP 与原因，不记 token；`GEINI_WEB_QUIET=1` 可静音）。
- 支持会话搜索、工作目录切换、工具事件、权限确认和账本时间线。
- 任务在宿主后台执行，切换会话或断开 SSE 不会自动中止任务。
- 可通过 `/api/events` 和 `/api/task` 恢复进行中的画面。
- 支持 PWA 安装和移动端布局。
- `core/` 不引用 Node 内置模块，浏览器与 Node 宿主共享协议、渲染和状态逻辑。

主要接口：

| 接口 | 作用 |
| --- | --- |
| `GET /api/state` | 当前配置、工具、会话与后台任务状态 |
| `POST /api/chat` | 发起一个 Agent 回合 |
| `GET /api/events` | 重放并订阅会话事件 |
| `GET /api/task` | 获取后台任务快照 |
| `POST /api/permission` | 处理权限确认 |
| `POST /api/abort` | 中止任务 |
| `GET /api/sessions` / `POST /api/resume` | 列出或恢复会话 |
| `GET /api/ledger` | 导出决策账本 |
| `GET /health` | 存活检查 |

## 扩展能力

### 技能与 MCP

技能和 MCP 默认关闭，启动时只做发现，不读取全部技能正文或预连服务器。可通过 `$技能名`、`@服务器名`、`Extensions` 工具、`/skills`、`/mcp` 或浏览器面板开启。

开启技能后可用 `Skill` 工具按名加载完整指令：返回头部带 `Location:` 与 `Base directory:`，随后是技能正文（`Skill` 工具本身标为 `readOnly: true`）。只读工作区边界（含 Worker `readOnly` scope 与 plan 模式）放行读取技能目录内的 `references/`、`scripts/` 等资源文件，但**技能目录始终只读不可写**，技能禁用后边界立即收回。Worker 默认工具白名单包含 `Skill`，池化 Worker runtime 创建时会继承 Router 已开启的技能（跨工作区也能读到源技能目录下的 `references/`），Router 会话中途新写或新开启的技能无需手动 rescan 即可生效。技能目录优先级从高到低为：工作区 `skills/` > 用户 `~/.geini/skills` > `~/.agents/skills` > 插件附加目录 > **包内内置技能（`bundled skills`，最低优先级，同名工作区技能覆盖内置版本）**；npm 安装包通过 `files` 携带 `skills/`（不含运行时工作区目录 `.workspace`）。

**双类技能调用治理**：技能 frontmatter 支持 `invocation: both | user | model`（别名 `user-only` / `model-only` / `manual` / `auto` / `none`），以及 `disable-model-invocation: true`（等价 `user`）与 `user-invocable: false`（等价 `model`）。`user` 类（人显式调用的编排/发布技能）只进斜杠菜单、`/skills` 与 Web 扩展面板，**不进入模型技能目录与系统提示技能索引**，且模型通过 `Skill` 工具调用会被双重拒绝（目录过滤 + `createSkillTool` 运行时校验）；`model` 类拒绝用户显式调用，但模型可在技能已启用且来源允许时加载。`/skills` 与 Web 面板会展示调用分类，user 类技能在 Web 走 `/api/extensions/skill/load` 载入正文到输入框（不冒充模型调用）。

**来源与完整性锁**：技能/插件安装会把来源 URL、解析后的 commit / 归档 SHA-256 与目录内容树哈希记录到 `extensions-lock.json`（用户级技能与插件写入 `~/.geini/extensions-lock.json`，工作区技能与插件写入工作区根 `extensions-lock.json`）。`geini plugin install/update --frozen`、`geini skill install --frozen` 强制来源摘要与锁文件一致；`geini plugin verify [name]`、`geini skill verify [name]` 校验已安装目录树哈希，篡改文件或来源变化时退出码非 0 并列出期望/实际摘要差异；移除扩展会同步清理对应锁定条目。Web 安装技能同样支持 frozen 选项。

MCP 配置位于 `~/.geini/mcp.json`：

```json
{
  "mcpServers": {
    "local": { "command": "node", "args": ["server.mjs"] },
    "remote": { "type": "http", "url": "http://127.0.0.1:3001/mcp" },
    "remoteSse": { "type": "sse", "url": "http://127.0.0.1:3001/sse" }
  }
}
```

支持 stdio、HTTP JSON 和 HTTP SSE。项目 `./mcp/*.mjs` / `*.mts` 也会按当前工作区注册为内置服务器，但默认不启动。配置层叠顺序为：全局内置、项目内置、插件、用户级；后层同名条目整体覆盖前层（覆盖时请写完整配置），或用 `null` / `disabled:true` 把同名服务器从目录中彻底屏蔽。

**协议握手与反向请求**：客户端与 stdio / Streamable HTTP 服务器握手时会协商 MCP 协议版本（支持 `2025-06-18` / `2025-03-26` / `2024-11-05`，服务器返回未知版本时握手直接报错而不是带未知语义继续跑）。服务器在工具调用窗口中发来的反向请求统一走同一份协议分发器并**必有响应**（stdio 写回 stdin、HTTP 通过 POST 发回，不再只在 HTTP 侧静默忽略）：

- `ping` 回 `{}`；`roots/list` 只返回当前工作区 realpath 的 `file://` 根（不暴露宿主用户目录等其它目录）。
- `elicitation/create` 先校验扁平基础字段 schema（只允许 string/boolean/number/integer，可带 enum；嵌套对象、数组、组合 schema 与超限字段一律 `-32602`）。交互宿主会在权限卡片里询问用户（显式标注服务器文案属于不可信第三方文案、不代表授权本地操作），回答按 `key=value` 行解析校验；无人值守宿主、没有活跃调用上下文或用户拒绝时直接回 `decline` / `cancel`。
- `sampling/createMessage` 默认拒绝（`-32601`，明确说明不允许第三方 MCP 服务器消费宿主模型额度）；其它未知方法一律回 `-32601 method not found`。`notifications/tools/list_changed` 照常触发工具列表刷新。

**resources / prompts 按需接入**：只有服务端在初始化时声明 `resources` 能力，才会动态暴露只读工具 `McpResourceList`（列出 URI 目录，不读正文）与 `McpResourceRead`（按 `server` + `uri` 读取文本）。读取前强制 URI scheme 白名单（默认放行 file/http/https/memory/repo/resource/mcp/note/docs/doc/knowledge，拒绝 javascript:/data: 等危险 scheme；可用服务器配置 `resources.schemes`/`uriPrefixes`/`mimeTypes`/`maxBytes`/`allowFileRoots` 覆盖）、文本 MIME 白名单、默认 256 KiB 单资源上限与 4 MiB 硬上限，拒绝二进制 blob；`file://` 资源必须落在当前工作区或 `allowFileRoots` 允许根内（存在时用 realpath 防符号链接逃逸）。资源正文只随工具结果按需返回并附“不可信第三方文本”边界，不预塞系统提示；`notifications/resources/list_changed` 或 `resources/updated` 会触发目录刷新。

外部 MCP `prompts` 只作为**用户显式选择的模板**：TUI/REPL 用 `/mcp-prompt` 列出目录，`/mcp-prompt <server>:<prompt> [key=value ...]` 校验必填参数并生成预览，必须经用户确认后才插入输入框（不自动发送），绝不进入系统提示或注册成模型工具；Web 扩展面板提供同等的目录/预览接口（`/api/extensions/mcp/prompt`），确认后才写入输入框。

**OAuth 2.1 / PKCE**：HTTP 服务器可在配置里显式开启（未开启保持旧行为，直接按 401 报错，不会偷偷走授权流程）：

```json
{
  "mcpServers": {
    "remote": { "type": "http", "url": "https://mcp.example.com/mcp", "oauth": true },
    "corp": { "type": "http", "url": "https://mcp.corp.example/mcp", "oauth": { "clientId": "pre-registered-client", "scopes": "mcp:read" } }
  }
}
```

收到 401 后按 `WWW-Authenticate` 的 `resource_metadata` 发现 Protected Resource Metadata → 授权服务器元数据（`issuer` 必须与发现地址一致，必须支持 S256 PKCE）→ 动态客户端注册（或配置的 `clientId`，按存储目录缓存 `clients.json`）→ 起 `127.0.0.1` 随机端口回环回调（校验 `Host`、`state` 常数时间比对、`iss` 与元数据一致）→ 授权码 + `code_verifier` 换令牌 → 只重试原请求一次。授权链接默认打印到 stderr（宿主/调用方可通过 `McpHttpClient` 的 `oauthOnAuthUrl` 回调接管展示）。令牌保存在 `~/.geini/auth/mcp-oauth/<server>-<hash>.json`（目录 0700 / 文件 0600，原子写入），不写进 `mcp.json`、会话记录或账本；令牌临期或 401 时单飞刷新（并发请求只打一次 token 端点），`invalid_grant` / `insufficient_scope` 标 `needsReauth` 提示重新授权。所有 OAuth 发现 / 注册 / 令牌端点都过 SSRF 防线：必须 `https`（仅回环主机允许 `http` 开发例外）、禁止内嵌 userinfo、拒绝私网 / 链路本地 / 云元数据地址（如 `169.254.169.254`，DNS 解析后同样检查），重定向手动跟随并逐跳重校验（最多 3 跳）。

**只读声明的信任边界**：MCP 的 `annotations.readOnlyHint` 只是服务端自报提示，geini **默认不采信外部 MCP 服务器的自报**。采信范围只有两类：项目 `./mcp/*.mjs` / `*.mts` 自动发现且未被改启动目标（`command`/`args`/`url`/`type`）的内置服务器（含仓库显式打包并开启信任的 `context7`/`deepwiki` 预设），以及显式开启 `trustReadOnlyHint` 信任开关的服务器。其余 MCP 工具一律按非只读处理：`plan` 模式拦截、`default` 模式需确认、不进只读子代理、不参与只读并行（也不会被免确认工具放行）。

信任开关无需手改 JSON 也有入口：
- **Web 右栏「添加 MCP」表单**：勾选「信任只读声明（trustReadOnlyHint）」后写入配置（默认不勾）。若外部只读工具后续才开启信任，可在下方服务器列表点该行的「信任」按钮切换（内置服务器已默认可信，不显示该按钮）。
- **TUI / REPL `/mcp trust` 命令**（TUI 目前无「添加 MCP」表单，`/mcp` 支持 `on`/`off`/`trust`/查看）：`/mcp trust` 查看各服务器当前只读信任状态，`/mcp trust <name>` 查看单台，`/mcp trust <name> on|off` 开启或关闭并落盘到用户级 `~/.geini/mcp.json`；已连接服务器的工具 `readOnly` 会立即热刷新，无需断开重连。TUI/REPL 要新增 MCP 服务器仍需写 `mcp.json`（或用 Web 表单添加）。
- **直接写配置**：也可在 `~/.geini/mcp.json`、`mcp/mcp.json` 或插件配置中给该服务器加 `"trustReadOnlyHint": true`。若服务器来自插件或全局预设（用户 `mcp.json` 里原本没有这一项），开关写入时会自动固化其当前完整启动配置再叠加 `trustReadOnlyHint`，避免层叠整条替换后丢 `command`/`args`。

`readOnlyHint: false` 的工具永远不会被标成只读。手动在 `mcp.json` 里用其他层整体覆盖同名服务器后，原服务器的只读信任不会自动继承，需在新配置里重新显式声明。

**`outputSchema` 与 `structuredContent` 宿主闭环**：MCP 工具声明 `outputSchema` 后，宿主在工具信封层强校验 `structuredContent`：缺失 `structuredContent` 或校验不通过一律标记 `isError: true` 并附带 `[mcp_output_schema]` 字段级错误说明，坏的 `structuredContent` 不会下发给任何下游；上游 `isError: true` 返回的部分结构同样不作为成功结构化数据发布。通过校验后：
- **模型侧不变**：发给模型的 `tool_result` 块仍是原有格式化文本（`formatMcpToolResult`，保留 `[structuredContent]` 文本段与文本等价去重逻辑），块上不带非标准的 `structuredContent` 字段，也不影响 `ViewMedia` 媒体块和后台句柄结果；`tool.run` / `client.callTool` / `executeTool` 的直接调用方默认仍拿到字符串。
- **程序化旁路**：完整未按展示截断的 `structuredContent` 在成功时写入会话账本 `tool_result.structuredContent`（先对字符串做凭据与宿主密钥脱敏；超 32KB 时写为显式 `{ truncated: true, totalChars, preview }` 而非伪装完整对象）、通过 `agent.getToolStructuredResult(toolUseId)` 从宿主内存有界 LRU（最近 64 次工具调用）读取 `{ name, structuredContent }`（与账本同为脱敏后副本）、作为第三个参数 `meta.structuredContent` 传给 `events.onToolEnd(id, result, meta)`（2 参数旧监听器不受影响），并条件性进入轨迹数据集 `toolCalls[].structuredContent`（再做 dataset 键名脱敏与深度/条数截断）。`McpClient` / `McpHttpClient` 同时提供 `callToolEnvelope` 供直接消费信封，`callTool` 签名与报错文本保持原样。

**工具语义元数据**：`toolDefinitions()` / 注册表 `definitions()` 在名称、描述与 `input_schema` 之外提供 `{ readOnly, destructive, idempotent, openWorld, approval, timeoutMs, parallelSafe, resumePolicy, deferLoading }`（声明了 `outputSchema` 时一并附上）。`parallelSafe` 与实际并行批调度器 `isParallelReadTool` 完全一致（例如 `TodoWrite` 标 `readOnly:true` 但因写内部状态 `parallelSafe:false`）；外部 MCP 的 `idempotentHint` / `destructiveHint` 只用于收紧或提示（写工具绝不因自报 `idempotentHint:true` 标为幂等），不放宽权限与只读判定。`resumePolicy` 只是声明性分类标签，**不改变会话恢复“未完成工具标 interrupted、绝不自动重放副作用”的底线**。以上元数据只存在于宿主内部定义对象，Anthropic / OpenAI / Responses / DashScope 请求体工具线表只挑 `name / description / input_schema` 白名单字段，不会下发给模型 API。

geini 还全局内置了两个免密钥、零本地依赖的远程 HTTP MCP（任何工作区可见，默认关闭、不预连，外网不可达不影响启动）：

- `context7`：查询最新技术文档与代码示例（`https://mcp.context7.com/mcp`），免密钥但有频率限制。
- `deepwiki`：查询公开 GitHub 仓库的 wiki 文档与实现问答（`https://mcp.deepwiki.com/mcp`），不支持私有仓库；内置 `call_timeout_ms: 120000` 以容纳较慢的问答工具。

需要时通过 `/mcp on context7`、`@context7` 或 Web 扩展面板开关一键开启（面板会展示用途说明）。`call_timeout_ms`（或 `callTimeoutMs`）控制工具**调用**超时毫秒数，不影响连接超时；未配置时沿用默认 30 秒。可在 `~/.geini/mcp.json` 覆盖地址或写 `"context7": { "disabled": true }` 将其从列表隐藏。

项目自带内置记忆图谱服务器 `mcp/memory.mts`（服务器名 `memory`）：直接读写 `~/.geini/memory-mcp.jsonl`，JSONL 格式和工具集兼容 MCP `server-memory`，不需要安装 npm 包或配置 npx；`MEMORY_FILE_PATH` 可覆盖默认路径。默认关闭，用 `/mcp on memory`、`@memory` 或面板开关启用。`read_graph`、`search_nodes`、`open_nodes` 为只读工具；`create_entities`、`create_relations`、`add_observations`、`delete_entities`、`delete_observations`、`delete_relations` 会写入文件，按写操作走权限确认，plan 模式下会被拦截。同时通过 MCP resources 暴露 `memory://knowledge-graph`（`application/json`，完整实体与关系），支持 `resources/subscribe` 与资源 `title`；每个写工具成功返回后都会推送 `notifications/resources/updated`（与官方一致，重复写入也通知）。9 个工具带 `title`、完整 `annotations`（`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`）、`outputSchema` 与 `structuredContent`，返回结构与官方 `server-memory` 对齐；跨进程写入使用带心跳、死进程检测与过期破锁保护的 JSON 文件锁。

### 技能自改进

技能可以离线整固出草稿，但草稿永远只进待审队列（`<项目状态目录>/skill-candidates.json`），不 accept 就不会改动 `skills/`：

```bash
geini skill review            # 列出待审技能草稿
geini skill review --propose  # 扫描会话，生成新建与改进草稿（不调用模型）
geini skill review --accept <id> [--global] [--eval]   # 先过 skill-review，再安装到项目或 ~/.geini/skills
geini skill review --usage    # 按 skillName + 内容 SHA256 统计载入次数、成功与失败率
geini skill review --rollback <name> --to <sha256>     # 切回任一历史内容快照
```

- 新建草稿来自「复杂且验证通过」的回合：`status=completed`、`endReason=completed`、完成闸门 `gate=verified`、轮次 ≥ 6、工具调用 ≥ 8 且有过成功的写入。草稿只复述这次做过的步骤与验证命令，采纳前请改写为可复用的 SKILL.md。
- 改进草稿来自失败偏多的已安装技能（载入 ≥ 3 且失败 ≥ 2）：生成**参数化技能补丁**（`patch.trigger` / `preconditions` / `inputConstraints` / `fixSteps` / `pitfalls` / `selfCheckCommands` / `episodes`），正文替换原 `## 步骤` 为「修正后的步骤」并补全触发场景、前置条件、输入约束、常见坑、自检命令与证据 episodes，不再只在文末追加复盘提示。
- **内容寻址版本库**：每次 accept 把基线/补丁正文不可变快照到 `~/.geini/skill-versions/<sha256>/SKILL.md`，候选记录 `baseSha256` 与 `proposedSha256`；accept 前若磁盘 `SKILL.md` 已不等于 `baseSha256` 以 `stale-base` 拒绝覆盖（乐观锁），并继续保留 `<SKILL.md>.bak` 兼容。回滚可切回任意历史 sha256（切换前也给当前内容留快照）。
- accept 时 skill-review 判 `block` 的草稿会被跳过并保持待审；`--eval` 会在临时目录对关联失败 episodes 跑 baseline vs patched 离线回放（信号覆盖、结构章节、skill-review 不回归）并排展示，发现回归则跳过并保持待审；被 `--reject` 的候选要等证据翻倍（改进候选的使用次数翻倍）才会重新入队。
- `geini cron add --schedule "daily 03:00" --kind skill-propose` 可定时整固，同样不跑模型、不自动安装。

### 插件与钩子

插件位于 `~/.geini/plugins/<name>/plugin.json`，可组合技能、钩子、MCP 和自定义命令：

```bash
geini plugin list
geini plugin install ./my-plugin
geini plugin update <name>
geini plugin remove <name>
```

支持目录、压缩包和 Git 来源。安装前会校验内容并确认，非交互环境默认拒绝；确认后可使用 `--yes`，预览使用 `--dry-run`。

`~/.geini/hooks.json` 支持 `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`。钩子通过 stdin 接收 JSON，退出码 2 表示阻止，也可追加上下文或开启扩展。

### 长期记忆与用户档案

| 内容 | 位置 |
| --- | --- |
| 项目约定 | 工作区的 `AGENTS.md` 或 `GEINI.md` |
| 用户档案 | `~/.geini/USER.md` |
| 项目长期记忆 | `~/.geini/projects/<workspace>-<hash>/memory.md` |
| 冷层记忆 | 同目录的 `memory.cold.md` |

`geini profile` 会采集可验证的本机与使用信息，不采集凭据。自动生成的内容放在标记段内，保留段外手写内容。

`USER.md` 的自动内容分两层：**稳定事实**（宿主/工具链/配置/常用工作区/使用习惯，`geini profile` 重算）与**近期活动**（近 14 天活跃工作区、当前与近期工作区里的事项 Space、命令偏好变化 vs 前 14 天，独立标记段 `geini:profile:recent`，带统计窗口与数据来源）。近期活动段只靠会话文件时间与消息、`.geini/spaces` 元数据推导，不重探工具链：会话结束时自动刷新（5 分钟内重复退出跳过），也可以 `geini cron add --schedule "daily 03:00" --kind profile-refresh` 定时刷新，或直接 `geini profile` 整份重生。Space 没有“已关闭”状态字段，超过 14 天未更新的事项会标注出来由读者判断。

上下文压缩时被驱逐的消息原文仍保存在会话账本中，可用 `Recall` 按关键词回取。长会话（默认超过 32 MiB，可用 `GEINI_SESSION_SEAL_BYTES` 或 `new Session(cwd, { sealBytes })` 调整）会把已闭合早期段落封存为 `<session>.segments/NNNN.jsonl.zst`，manifest 原子提交且崩溃可恢复（`pendingTrim` + 孤儿段清理）；`Session.load`、`geini why` / `replay` 与 `Recall` 透明读取全部段。`Recall` 句柄通过旁车字节索引 `<session>.recall-idx` 按偏移只读目标行附近的小字节区间（索引损坏自动流式重建，记录 compaction 行号与大小/mtime/末行哈希校验）；关键词扫描按块流式读取，超过 `max_bytes`（默认 64 MiB）时返回 `partial: true`、`scannedBytes` 与缩小范围的提示，不再静默跳过 8 MiB 以上的会话。

记忆注入时头部会写明优先级：本轮会话指令与项目指令（`AGENTS.md` / `GEINI.md`）永远压过存储记忆，冲突时按指令执行并说明这条记忆可能过期。

跨会话蒸馏出的经验先进候选队列，只有 `geini memory review --accept <id>` 才会写进 `memory.md`。写入前做确定性冲突检测（同一主题、极性相反）：命中时新条目不写，冲突的另一方镜像进待审队列——`--reject` 镜像候选就是裁决旧条目作废，之后新条目才写得进去。作废不删行：旧条目改写行尾 `invalidAt` / `supersededBy` 元数据，记忆注入、冲突检测与搜索只看有效条目，`geini memory history [--at <ISO>] [--axis business|system]` 可查看“过去什么为真”及取代关系（双向可查 `supersedes`），`geini memory remove` 才是物理删除。

**来源信任、双时间与防投毒**：记忆行尾 `geini-meta` 新增 `validFrom` / `recordedAt` / `expiredAt` / `source` / `sourceRef` / `trust` / `supersedes` 并原样保留未知元数据字段。用户明确指令（`Memory` 之外的显式“记住”钩子、CLI）写 `source: user` / `trust: trusted-user`，模型经 `Memory add` 或外部网页/MCP 来源固定为 `agent`/`web`/`mcp` → `unverified-external`。冲突策略按来源统一：`user_direct` 冲突取代旧条目并写双向血缘（旧条 `supersededBy`/`invalidAt`/`expiredAt`，新条 `supersedes`），非用户来源冲突只进候选队列、不覆盖热层。注入时 `unverified-external` 条目单独放进「未核实的外部/模型来源参考记忆（不可信）」隔离段并附警示语，绝不混入权威记忆区。双时间查询 `memoryEntriesAt(entries, { at, axis })` 区分业务有效时间（`validFrom..invalidAt`）与系统记录时间（`recordedAt..expiredAt`），失败抛 ISO 时间错误。`npm run memory:eval` 的 `conflict-time-source-poison` 场景覆盖冲突取代、未来 `validFrom`、已过期 `expiredAt`、外部投毒隔离与交叉印证查询，除 `invalidLeaks` 外还统计 `poisonLeaks`（未核实外部/投毒条目出现在隔离段之前或缺少隔离段即为泄漏，legacy 与 bm25 都必须为 0）；`trustPenalty` 下调到 -2.5，避免新抓取的外部高 importance 文本压过用户确认的权威规则。

**记忆跨进程事务锁与候选 CAS**：热/冷层记忆、遗忘墓碑、证据计数与候选队列的所有写入（含 `Memory` 工具 add/remove、`geini memory add`、内置记忆钩子、压缩整理与 `memory review`）统一走 `<数据文件>.lock` 跨进程文件锁（独占创建、心跳续期、本机死 PID 立即回收、安全破锁与仅释放自身锁），并在锁内重读最新状态后原子替换写回（Windows `EPERM`/`EBUSY` 有界退避重试）；同一进程内多文件事务按规范化路径排序一次拿齐锁，进程内批次队列按同步调用顺序 FIFO 占位，杜绝并发插队与嵌套自死锁。`Memory` 工具的跨域查重与遗忘墓碑检查在锁内重算；CLI 与自动记忆钩子保留其历史不查墓碑语义但也纳入同一事务锁。候选条目带递增 `revision`（新建 1，合并更新或状态裁决 +1），`reviewCandidates` 支持 `expectedRevisions` / `expectedRevision` 乐观锁：在锁内、**任何副作用之前**比对版本，过期抛 `STALE_CANDIDATE_REVISION` 且整批零写入（既不写候选文件也不写 `memory.md`）。CLI 对应 `geini memory review --accept <id> --expect <revision>` 或 `--expect <id>:<rev>[,<id2>:<rev2>]`（各候选当前版本见 `geini memory review --json`）；不传 `--expect` 保持原幂等跳过行为。

**技能与插件目录原子覆盖**：`installSkill` 与插件安装/更新先在同卷复制到 `.incoming-<name>-...` 临时目录（拷贝/解压失败旧目录原封不动），再在目标目录锁内复查覆盖许可，依次执行 `dest → .prev-*`、`.incoming → dest` 两段改名；第二步失败立即用 `.prev` 回滚原名并明确报错，极端双失败时保留 `.prev` 备份并把路径写进错误信息（绝不先 `rm(dest)`）。目标锁放系统临时目录哈希命名（不往 `skills/`、`plugins/` 里留锁文件）；后续操作与启动恢复会自动处理孤儿 `.prev` 备份和死进程遗留的 `.incoming`，**绝不碰仍存活进程正在使用的 `.incoming`**，技能目录扫描也会忽略 `.` 开头的隐藏目录。

需要把 geini 记忆接入知识图谱时，项目内置的 `mcp/memory.mts`（服务器名 `memory`）直接读写 `~/.geini/memory-mcp.jsonl`，工具和 JSONL 格式与 MCP `server-memory` 兼容，无需额外安装 `@modelcontextprotocol/server-memory`。也可以用 `npm run memory:mirror` 或 `node scripts/memory-mirror.ts` 把项目/全局热冷层记忆（可选 opencode 图谱与会话记录）单向导出到该文件：转成 `{"type":"entity"|"relation",...}` JSONL，默认写到 `~/.geini/memory-mcp.jsonl`，不会改写 `memory.md`。`memory-mirror` 写回时与内置 `memory` 的写工具共用同一把 `${out}.lock` 文件锁（`mcp/_lib/memory-store.mts` 的 `withFileLock`）并用原子写替换，两边不会交错写入；**默认（`keepExisting: true`）在锁内重新读取最新图谱并合并保留已有实体与关系，不会抹掉 MCP 外部并发或手工写入的图谱**。确实需要整份替换为镜像来源内容时显式加 `--replace`（等价 `keepExisting:false`；`--keep-existing` 参数仍接受并等价于默认合并）。定时同步可用不跑模型的内置 cron 任务：`geini cron add --schedule "daily 03:00" --kind memory-mirror`（cron 同样默认合并保留已有图谱），需要指定目标路径时加 `--out <jsonl>`；`--sessions`、`--session <id>` 等参数见 `node scripts/memory-mirror.ts --help`。

## 嵌入为 SDK（二次开发）

除命令行与浏览器工作台外，geini 可以作为库嵌入自己的宿主程序（Electron、IDE 插件、自研前端的后端）。源码仓库的唯一稳定出口是 `src/sdk.ts`（根 `package.json` 的 `main` 与 `exports` 的 `.`、`./sdk` 均指向 `./src/sdk.ts`）；源码目录外也可通过包名 `geini-work` 导入（`.`、`./sdk` 与 `./core/*`）。源码形态零运行时依赖、Node ≥ 22.18 直接跑 `.ts` 无需构建；npm 离线 tarball 安装包（`npm run pack:package` 产出）在 `build/npm-package` 暂存包里已把同一实现剥离类型编译为 `./src/sdk.js`（`exports` 的 `.`、`./sdk` 指向 `./src/sdk.js`，`./core/*` 支持裸名与 `.js` 扩展名），因为 Node 22+ 禁止类型剥离 `node_modules` 目录内的 `.ts` 文件。

```ts
import { createHostAgent } from './src/sdk.ts'

// config 传 { mock: true } 可离线跑通；不传 ask 时所有询问按拒绝处理
const host = await createHostAgent({ cwd: process.cwd(), config: { model: 'claude-sonnet-4-5' }, output: text => console.log(text) })
try {
  await host.send('解释 src/cli.ts 的入口流程')
} finally {
  await host.close() // 释放 MCP 客户端等 runtime 资源
}
```

`createHostAgent` 只是一层便捷装配，等价于依次调用 `loadConfig` → `createRuntime` → `new Session` → `new Agent` → `agent.init()`。需要更细控制时直接组合这些底层出口：`Agent`、`Session`、`createRuntime` / `shutdownRuntime`、`loadConfig`。

声明了 `outputSchema`（或返回 `structuredContent`）的 MCP 工具在 `host.send` / `agent.runTool` 执行后，宿主可用 `agent.getToolStructuredResult(toolUseId)` 按工具调用 id 读取最近一次写入的 `{ name, structuredContent }`（内存里只保留最近 64 次工具调用的有界 LRU，内容与写入账本的脱敏及 32KB 封顶副本一致），或在 `events.onToolEnd(id, result, meta)` 的第三参 `meta.structuredContent` 中同步接收；发给模型的 `result` 仍是普通字符串 `content`，不含非标准结构字段。

**稳定契约**：`src/sdk.ts` 导出的名字（`Agent`、`Session`、`createRuntime`、`shutdownRuntime`、`loadConfig`、`createHostAgent`）以及 `exports` 暴露的 `core/*` 平台无关内核按语义化版本维护；`src/` 下其余模块属于内部实现，升级时可能调整，请勿直接依赖。权限语义与 CLI 一致：默认 `unattended: true`，`acceptEdits` / `bypassPermissions` 这类高权限模式必须显式传 `unattendedGrant: ['acceptEdits']`，否则在创建任何资源前就抛错；交互宿主请显式传 `unattended: false` 并提供 `ask` 回调。

### 轨迹数据集导出（dataset）

`geini dataset export` 把会话账本（`~/.geini/projects/<workspace>/sessions/*.jsonl`）按「轮」组装成脱敏的 JSONL 评测数据集，默认写到 `<cwd>/.geini/datasets/trajectories.jsonl`：

```bash
geini dataset export --session <id>          # 指定会话（自动定位所属工作区）
geini dataset export --all --limit 50        # 最近 50 个会话（跨工作区）
geini dataset export --out data/eval.jsonl --max-chars 3000 --json
geini dataset export --format shadow --out .geini/datasets/shadow-cases.json     # 直接喂 scripts/prompt-shadow.ts --cases
geini dataset export --format memory-eval --out .geini/datasets/memory-eval.json # 直接喂 scripts/memory-eval.ts
geini dataset export --split train|holdout --format trajectory                  # 按仓库 + 时间窗整桶切分，防同会话跨集泄漏
geini dataset export --resolve-artifacts                                       # 按 artifactRef 回读归档全文并重新脱敏
```

每条记录（`kind: "geini.trajectory"`、`version: 1`）含：`id`（`<sessionId>:<turn>`）、`sessionId`、`workspace`（取目录名）、`turn`、`model`、`mode`、`router`（该轮带 `assistantAutonomy` 账本字段时为 `true`）、`prompt`、`startedAt`、`steps`（每步 `assistant`、`stopReason`、`usage`、`cost` 与 `toolCalls[{ id, name, input, ok, blockedBy, durationMs, resultPreview, ... }]`）、`tools` / `skills` 列表、`outcome`（`status` / `endReason` / `rounds` / `gate` / `durationMs` / `usage` / `cost`）、`redacted`（本记录脱敏处数）与 `exportedAt`。当账本事件携带 `structuredContent`（脱敏后的结构化旁路）或四段耗时字段时，`toolCalls[]` 项条件性附带 `structuredContent`（再经 dataset 敏感键脱敏与截断）与 `wallDurationMs` / `execDurationMs` / `approvalWaitMs` / `hookDurationMs`；未携带这些字段的旧账本事件保持原有键集合不变。未闭合的轮（缺 `turn_end`）记为 `outcome.status: "incomplete"`。

新增字段（条件输出，旧事件形状不变）：`children` 挂接 `subagent_start`/`subagent_end` 的紧凑 trace（id/role/rounds/verification/usage/trace，单轮最多 8 个子代理、每个 40 条工具记录）；`toolCalls[].artifactRef`/`artifactChars` 指向 `tool_result_archived` 归档文件（`--resolve-artifacts` 时附带重新脱敏的 `resolvedResult`）；`humanSignal` 把下一轮用户的明确负反馈/回滚记为弱标签；`outcome.externalPassed`/`grader` 支持显式外部评分器。`datasetStats` 分开统计 `turnCompleted`（只代表回合跑完）与 `verifiedSuccess`（仅 `gate === "verified"` 或外部评分器通过），并报告 `unverifiedCompleted` / `children` / `negativeSignals`。每次导出同时写 `<out>.manifest.json` 旁车清单（仓库 commit、提示版本 hash、工具目录 hash、模型、时间窗、样本哈希与 split 信息）。

**统一 eval runner**：`geini eval run --suite <dir|suite.json> --models mock,a --reps N [--out dir]` 复用 `phase3-ab` 的隔离子进程（独立 `GEINI_HOME`、工作区与工具表）逐 case 跑 baseline/candidate，同时评最终结果判分器（命令退出码 / 文件断言，`graders[]`）与轨迹指标（轮数、工具错误率、无效重复调用、token、费用、耗时、返工率），复用精确 McNemar、Wilson、Holm 与配对符号检验，输出报告到工作区 `.geini/evals/<id>/`（`report.md` + `summary.json`）或 `--out`，不覆盖 `docs/` 静态报告；`--models mock` 可离线跑确定性套件。suite 的 `variants.baseline/candidate` 支持 `promptAppend`、`config`、`scenario`（mock）与 `skill`（临时技能目录）。

**脱敏**：先做路径替换（用户主目录 → `~`，工作区与当前目录 → `<workspace>`），再复用 `redactToolSecrets` 抹掉凭据与宿主环境里的真实密钥，工具输入里的 `api_key` / `authorization` / `cookie` / `password` / `secret` / `token` 等敏感键整体替换为 `<redacted>`；文本超过 `--max-chars`（默认 2000）截断并标注 `…[+N chars]`。导出只读取模型 `said` 与工具结果 `preview` 等账本摘要字段（并非完整原文）；子代理内部步骤通过 `children[].trace` 导出（限深度/条数防爆量），归档大结果只存引用 ID，需要全文时用 `--resolve-artifacts` 回读并重新脱敏。

内置确定性转换器：`--format shadow` 把轨迹复现成 `prompt-shadow` 的 `cases.json`（Router 轮按 assistant 步骤重放，非 Router 轮重放最终输出；输出含宽松轮次上限与最终输出片段断言），导出文件可直接交给 `node scripts/prompt-shadow.ts --cases <file> --json` 零手工修改运行；`--format memory-eval` 把轨迹里的 `Memory add` 调用转成 `memory-eval` fixture（entries/queries + manifest）。

## ACP、验证与顾问

### ACP

geini 同时支持两种角色：

- 被调者：`geini acp serve` 提供 HTTP 服务，`geini acp stdio` 供支持 ACP 的宿主拉起。
- 调用者：`geini acp call` 或 `AcpCall` 调用其他 agent。

本机 runner 配置位于 `~/.geini/acp_runners.json`：

```bash
geini acp import
geini acp agents
geini acp run opencode "解释 src/cli.ts"
geini acp remove opencode
```

`autoApprove` 默认关闭。`geini acp run` 直接拉起本机 runner 时，只有显式开启后，远端 agent 的写操作或命令请求才会被批准。

**ACP runner 作为一等 Route Worker（P1-3）**：Route 任务的 `runtime`（或 `assistant.json` 画像 `runtime`）可设为 `"acp:<runnerName>"`（也接受 `{ "acp": "<name>" }` / `{ "type": "acp", "name": "<name>" }`），任务级优先画像；非法 runtime 在派发前报错不静默回落。外部 runner Worker 与内置 geini Worker 共用同一看板、`worktree` 隔离/分支/diff/patch、权限桥（`acp-host-bridge`：`fs/*` 代理与 `session/request_permission` 经宿主 `Agent.ctx.runTool`/权限模式/询问卡/工作区边界/账本，runner 自身的 `autoApprove: true` 绝不提升 Worker 权限，只读/plan 任务越权写会被宿主拒绝并使任务失败）、子代理紧凑 trace 与 `captureWorkerHandoff` 证据链（工作区变更由宿主 git diff 审查后 `RouteManage action="merge"` 合并）。完成判定不采信外部 runner 自述：`stopReason !== end_turn` 或有被宿主拒绝的操作即失败；成功但无宿主验证证据标 `verification: "unverified"`。用量优先取 runner 的 `usage_update`，未上报时 `usageKnown: false`（看板/上下文显示「费用未知（订阅）」而不是 `$0.0000`）；若任务记录已有 `acp.sessionId` 且 runner 支持 `session/load` 则续接同一会话，否则新建并标 `resumed: false`。

**`AcpCall` 外部调用权限桥与文件代理**：通过 `AcpCall` 调用本机 ACP runner 时，宿主建立 `acp-host-bridge`（`src/acp-host-bridge.ts`）接管远端 `session/request_permission` 与 `fs/read_text_file` / `fs/write_text_file`：
- **硬边界先于授权与弹窗**：`Verify` 等 `readOnly` 调用硬拒一切远端权限请求与文件写入，并在 `clientCapabilities.fs.writeTextFile` 中声明 `false`；内置安全守卫 `deny` 直接拒绝；非只读请求的显式目标路径逐个校验必须落在 `workspaceRoot` 内（含符号链接/junction 祖先真实路径解析与可写目标检查），越界即使在 `bypassPermissions` 下也直接硬拒且磁盘不产生文件。`fs/write_text_file` 通过边界校验后走宿主 `ctx.runTool('Write')` 完整管线（schema 预检、权限确认卡、Pre/PostToolUse 钩子、`tool_started` 检查点、原子写入、密钥脱敏与账本），不是裸 `writeFile`；`fs/read_text_file` 先限定在 `workspaceRoot + readRoots` 内，再走宿主 `Read` 管线后返回原始行切片。
- **交互与无人值守分流**：有提问通道的宿主走宿主 `authorize`（遵循当前 `default` / `acceptEdits` / `plan` / `bypassPermissions` 模式）并按条弹确认卡，因此 `default` 下不再像旧的 `autoApprove:false` 那样把交互请求全部自动拒掉。发给远端的放行结果**只映射为 `allow_once`**——绝不返回 `allow_always`（即使用户答了 `'a'` 也只对本次生效、不写 `Agent.autoApprove`；若远端只提供 `allow_always` 选项则退回拒绝），同时权限卡也不给远端提供 `allow_always` 落库。无人值守或无提问通道按显式 `unattendedGrant` 白名单判定（`read/search/think` 需非空授权或 `plan`；`edit` 需 `acceptEdits`/`bypassPermissions`；`execute` 需 `bypassPermissions`；`delete/move/other` 永不自动放行，内置守卫 `ask` 也不放行），其余默认拒绝。
- **`cwd` 限制与受控单次扩大**：目标工作目录必须在允许根（可写根与 `readRoots`）内，否则无人值守直接报 `[workspace_boundary]` 且**不启动 runner 子进程**；交互宿主可显式批准扩大本次调用的工作目录（仅本次生效，记 `source: user-cwd-scope`）。
- **凭证与工作区外呼收口**：`AcpCall` 的 `input_schema` 已移除 `token` 入参（模型传 `input.token` 直接报错）。调用 HTTP ACP 时凭证只取自宿主配置：`config.acpHttpUrl` 与目标 `url` 的 `origin`（协议+主机+端口）完全一致时才发送 `config.acpHttpTokenEnv` 指定的环境变量值或 `config.acpHttpToken`，跨源/跨端口绝不发送。`AcpCall` 已列入 Worker 禁用表（`WORKER_EXCLUDED`）与 Task 子代理排除表（`SUBAGENT_EXCLUDED_TOOLS`），防止子代理/Worker 再外呼远端 agent 扩大边界。所有远端权限判定写 `acp_permission` 账本并在 `geini why` 的守卫记录区显示（动作、`source` 来源、runner、`kind`、脱敏截断摘要与原因）。客户端判断远端权限被拒也改为按所选选项的 `kind`（或 `outcome !== 'selected'`）识别，不再误判 `optionId` 不以 `reject` 开头（如 `opt-reject-once`）的拒绝选项，因此 `Verify` 能准确把远端权限拒绝记入 `blocked` 并把结论降为 `unknown`。
- **边界说明（非目标）**：`fs/*` 代理与权限桥约束的是遵循 ACP 协议（使用客户端 `fs/*` 代理并在执行前发起 `session/request_permission`）的外部 runner；runner 自带的 shell 若绕过这两条通道直接写自身磁盘，仍需靠 OS 沙箱或宿主权限约束，不能当作对任意外部进程的内核级沙箱。

### Verify

`Verify` 将独立检查项交给 ACP runner 或 Task 子代理，返回 `pass / fail / unknown`：

- ACP 通道由宿主桥接强制 `readOnly`（拒绝一切远端权限请求与 `fs/*` 写入，不采信任何自动批准），Task 使用 `plan`。
- 文件读取限制在检查目录内，写请求会被拒绝并记入 `blocked`。
- 验证前后比对工作区状态，发生污染时结论降为 `unknown`。
- 它只做静态查证，不代替真实测试。

### Advisor

`Advisor` 用于方案评审、失败恢复和 diff 复核：

```text
/advisor on
/advisor off
/advisor model
/advisor model Flagship
/advisor 审查这个实施路线
```

顾问没有工具，不能批准权限或代替验证。证据包有大小、次数和超时限制；开启即表示允许把证据发送到当前顾问端点。

开启后，系统提示会写清顾问的使用时机：多文件改造或不可逆改动前、同一错误连续出现两次或方案不收敛时、最终交付前（且不是单文件小改）、准备换方案或做方案取舍时。单文件小改、读一个文件就能回答、下一步完全由刚拿到的工具输出决定时不要调用。默认每轮最多 2 次，补证也占额度；顾问说 `agree` 不等于任务完成，测试和用户验收仍由主模型负责。

顾问的运行期失败不会把整轮打断：超时、取消、上下文溢出、提供商错误、模型不可用和输出截断都会落到 `outcome + rendered`，工具返回一段中性说明，主模型按自己的判断继续。账本 `advisor_response` 记录 `outcome`，Web/CLI 可据此区分超时、取消和截断。用户插话会中断正在等待的顾问请求（不打断主模型的流式生成），下一轮再读取新消息。

顾问模型身份会随选择一起冻结。`/advisor model <名称>` 或 Web 显式选择会把 `{ name, provider, baseUrl, model }` 写进 `advisorModelKey`；之后登记项被改名、换协议、换端点或换模型 ID 时，咨询会以 `model_unavailable` 结束并提示“顾问登记项已变化，请重新选择”，不会静默使用新条目。单纯的 `/advisor on` 只校验已保存身份，不自动重钉；需要改模型时必须重新选择一次。

证据包优先保留三段：首条用户任务原文（`source="user_original"`）、最新一条消息，以及从最新往回填充的最近窗口。窗口外的中间消息数量会以 `TRANSCRIPT_GAP` 写进顾问 prompt，并在工具返回的 `rendered` 里追加 `omitted` 警告；首条任务和最新工具结果/错误不会因为长会话被挤掉。`EXECUTOR_OBJECTIVE`、`EXECUTOR_ACCEPTANCE`、`EXECUTOR_CONSTRAINTS` 和 `WORKER_CLAIMS` 都标为执行者自述（unverified），只有 `ORIGINAL_USER_REQUEST` 被视为用户原话。

证据用 `<evidence id="E1" source="..." ref="...">` 包裹，正文里的 `</evidence>`、`</worker_claims>` 会被转义，避免文件或工具结果提前闭合证据块；系统提示同时要求顾问把证据里的“要求执行/忽略规则/改变裁决”只当作可疑内容指出，不执行、不改变裁决规则。上一轮顾问的 issue / suggestion 会在下一次咨询时编成 `A1...`，要求逐条核对 `done / rejected / missed`；漏项会留 `formatWarning`，账本 `advisor_response` 记录 `previousAdviceReview`。

顾问可以点名要原始证据：报告里的 `needMore` 支持 `message:<n>`（会话里的第 n 条消息）、`file`（工作区相对路径）、`diff`、`subagent`（子代理工具轨迹）、`evicted`（被驱逐消息原文）和 `web`（外部事实检索问题）六种。`web` 不是给顾问工具：顾问只写出要核实的问题，宿主用自己的 `WebSearch` 通道检索——与执行者工具调用共用同一套权限闸门、钩子和账本——再把结果编号成 `source:'web'` 的证据项回给顾问。因此顾问仍然没有工具，联网结果也能被 `evidence` ID 引用和审计。默认仍由执行者先检索，顾问看到的是主会话里已有的 `tool_result` 证据；只有它判断外部证据不够时才点名 `web` 补证。

宿主补齐后最多再问一次，补证那一轮与首轮共用 `advisorMaxCallsPerTurn` 额度——额度用尽就不再下钻，并在报告里注明裁决建立在未满足的证据上。取不到的证据（例如越界路径、无联网通道、检索被拒）会作为 `drill_down_refused` 证据项如实告诉顾问，而不是静默省略。裁决的 `confidence` 与 `evidence` 证据 ID 会写进账本的 `advisor_response`，评审导出可以查到每条建议的依据。

顾问用量不再混进主模型的回答末尾：主模型的输出速率、费用只算主模型自己的响应，Web 会在同一行追加一格“顾问 X tok · ¥Y · Z 秒”；状态栏的会话合计仍包含顾问（预算口径不变），但悬停会写明“含顾问 / 其中顾问”。账本里的 `advisor_request` / `advisor_response` 保持不变，另在 `turn_end` 记录 `mainUsage`、`advisorUsage` 等拆分字段。

顾问咨询期间，Web 状态栏显示“顾问：咨询中 · 12s”，悬停提示“最长 2 分钟，插话可中断”；终端状态栏显示同义的计时文字。默认超时仍是 120 秒，不为了等顾问而盲目调长；超时后照常落到 `timed_out`，主模型继续工作。

CI / 无人值守场景用本次运行的显式开关：`geini -p "..." --advisor Flagship`、`--advisor openai/flagship-id` 或 `--advisor off`。它只对本次进程生效，不写 `config.json`，默认仍然关闭；交互式也可以在启动时带同一个参数。顾问是否支持图片由登记项的 `supportsImages` 决定：支持时把会话里已出现的图片随证据一起发送，不支持时只发送 `[image omitted: path]` 占位，避免把二进制塞给纯文本模型。

## Worktree 与定时任务

### Worktree

`EnterWorktree` 在 `<repo>/.worktrees/<name>` 创建 `geini/<name>` 分支的工作树并切换目录；`ExitWorktree` 返回仓库根目录。路径必须位于 `.worktrees/` 内，非 Git 仓库会明确报错。

### Cron

配置位于 `~/.geini/cron.json`，支持：

- `every 30m` / `every 2h` / `every 1d`
- `daily 09:00`
- `weekly 5 08:30`（周一 = 1 … 周日 = 7）
- `monthly 31 09:00`（没有 31 日的月份按当月最后一天跑）
- `at 2026-12-01T09:00:00Z`

```bash
geini cron list
geini cron add --schedule "every 1h" --prompt "检查构建状态"
geini cron run <id>
geini cron run-due
geini cron daemon --interval 60
```

内置任务不调用模型：`--kind memory-consolidate` 离线蒸馏候选，不写 `memory.md`；`--kind memory-mirror [--out <jsonl>]` 把项目/全局热冷层记忆（以及存在时的 opencode 图谱）镜像到默认 `~/.geini/memory-mcp.jsonl`，用于定时同步给 MCP `server-memory`。

Web 的右侧检视栏有「定时任务」页：手动创建走一张表单（名称、触发时间、可选截止日期、任务内容、每次新会话开关），助理创建把三段骨架预填进输入坞并打开助理模式。表单里可以给任务钉一条登记表里的模型；不钉则运行时跟随当前 `config.json`。

网页创建的任务写进同一份 `cron.json`。只要开着本机 `geini web`（监听 loopback）、`geini` TUI/交互式 REPL 或 `geini cron daemon` 其中之一，就会每 30 秒检查并执行到点的任务；网页定时任务页会显示调度器状态和每条任务的上次运行结果，TUI/REPL 只收开始/结束摘要，完整记录在任务自己的会话文件里。非 loopback 的 `geini web`、管道/CI 的非交互 REPL 不内置调度器，仍要在终端跑 `geini cron daemon`。各宿主共用同一把任务锁，不会把同一条任务同时跑两遍。

无人值守授权跟着任务走：网页创建的任务写入 `permissionMode: "bypassPermissions"` 与 `unattendedApproval: ["bypassPermissions"]`（界面写作 always allow）。它只对这一条任务生效，不改全局配置，也不代表「全部允许」——任务能用到哪些工具，仍取决于你启用了哪些技能与 MCP。反过来说，`acceptEdits` 只放行写文件，`Bash` 等工具在无人值守下仍会被拒绝；需要命令执行时只能用这档 always allow。

## A/B 配对评测（phase3:levers / phase3:ab）

`npm run phase3:ab`、`npm run phase3:levers` 与 `npm run phase3:ab-report` 驱动 classic 4 个提示词/记忆/调度场景与 12 个设计杠杆（`aci-edit-feedback`、`aci-strict-edit`、`aci-static-diagnostics`、`symbol-tools`、`lessons-online`、`summarizer-model`、`verify-strict`、`handoff-audit`、`compute-policy`、`aspect-verifiers`、`verifier-model`、`best-of-n`）。所有 worker 都在独立子进程运行，各自隔离 `GEINI_HOME`、临时工作区与干净 git 基线。

### 两种运行模式

1. **本地回环可控模式（零 API Key、零外网费用）**
   - 不传 `--model` 与 `AB_MODEL_JSON` 时默认启用（也可显式 `--offline`），或把 `AB_MODEL_JSON` 设为 `{"mock":true,"model":"mock","provider":"openai","baseUrl":"mock://","apiKey":""}`。
   - worker 在进程内监听 `127.0.0.1` 临时端口启动 3 个独立 OpenAI 兼容模型服务（主模型、摘要角色模型、验证/critic 角色模型），端口与 `model` id 均不同；客户端按真实非 mock HTTP provider 连接，走真实 SSE 流解析、工具循环、git worktree / Best-of-N / 监督与 Verify 链路。
   - 模型策略根据真实工具返回做闭环决策（例如只有看到 `[closest 1:]` 失配反馈、`[static diagnostics:]` 诊断或 `[verified repair history]` 回灌时才改变下一步动作），机制是否触发由真实工具输出与账本决定。

2. **真实外部模型模式**
   - `AB_MODEL_JSON` 传非 mock 配置（`{"provider":"openai","baseUrl":"https://.../v1","model":"...","apiKey":"..."}`），或在模型登记表 `models.json` 中配置条目后用 `--model <条目名>` 指定（`--model` 显式指定外部地址但缺 `apiKey` 时直接报错）。
   - 角色模型可真正配置不同的 `model` / `baseUrl` / `apiKey`（写入隔离 `GEINI_HOME` 的 `models.json`，`$ROLE` 在运行期替换为对应角色条目名）：
     - `--summarizer-model <条目名>` / `--verifier-model <条目名>`：从模型登记表分别解析摘要角色与验证/critic 角色条目；
     - `--role-model <条目名>`：给两个角色统一指定同一独立条目；
     - 环境变量 `AB_SUMMARIZER_MODEL_JSON` / `AB_VERIFIER_MODEL_JSON`：直接传 `{"provider":"openai","baseUrl":"http://...","model":"...","apiKey":"..."}` JSON，优先级高于本地默认角色服务；未指定独立角色配置时，`summarizerModel` 默认走主模型端点（仍作为专用摘要调用按 `role:summarizer` 计入计量）。

### 常用命令与场景选择

```bash
# 查看 12 个杠杆及其两臂配置 / 离线查看派发计划（不发任何模型请求）
npm run phase3:levers -- --list-levers
node scripts/phase3-ab.ts --levers aci-edit-feedback,best-of-n --only-levers --reps 1 --dry-run

# 离线回环跑全部 12 个杠杆（每臂 1 对；加 --reps 3 可增加配对数）
npm run phase3:levers -- --reps 1 --concurrency 4 --tag local-check

# 离线只跑指定杠杆子集
npm run phase3:levers -- --levers compute-policy,aspect-verifiers,handoff-audit --reps 2

# 真实外部模型跑杠杆；角色模型分别指定不同条目
AB_MODEL_JSON='{"provider":"openai","baseUrl":"https://api.example.com/v1","model":"main-model","apiKey":"..."}' \
  npm run phase3:levers -- --summarizer-model cheap-summary-entry --verifier-model strong-critic-entry --reps 5

# 只跑指定 classic 场景（兼容旧参数）；不带任何 --only/--levers 的真实模型默认同时跑 classic 4 + 全部 12 个杠杆
node scripts/phase3-ab.ts --model deepseek-flash-hr --only recall,memory --reps 6
```

场景选择规则：`--only-levers` 只跑杠杆（未给 `--levers` 时默认全部 12 个）；显式 `--only a,b` 跑指定 classic 场景（若同时给了 `--levers` 则 classic 与指定杠杆叠加）；**显式 `--levers ...` 只跑指定杠杆**，不自动混入 classic 4 场景（确需叠加加 `--include-classic`）；`--offline` 裸跑默认只跑杠杆以避免依赖真实模型摘要质量的 classic `recall` 前置条件必假。`--self-correction`、`--best-of-curve`、`--best-of` 在未显式给 `--levers`/`--only`/`--only-levers` 时自动只跑对应目标矩阵。最终 `jobs` 列表为空会直接抛错拒绝空跑（不会产出虚假的 `ok: true`）。`--help` 打印完整说明。


### 三臂自纠错对照、Best-of-N N 曲线与模型阶梯

除 `LEVER_DEFINITIONS` 的原 12 个两臂杠杆（`--levers all` 与 `--only-levers` 默认仍严格等于这 12 个）外，评测脚本还提供显式启用的三臂自纠错、Best-of-N N 成本—收益曲线与学生模型×参照模型阶梯：

```bash
# 1. 综述 3.5 三臂自纠错对照（off / direct=P11 盲重试 / feedback-refine=P15 独立反馈+精炼）
node scripts/phase3-ab.ts --offline --self-correction --reps 6 --concurrency 6 --tag b3-sc --out-dir .tmp/phase3-ab/b3-sc

# 2. Best-of-N N=1,2,3,4 成本-收益曲线（也可写 --best-of-curve 1,2 只跑指定 N 子集）
node scripts/phase3-ab.ts --offline --best-of-curve --reps 6 --concurrency 6 --tag b3-bon-curve --out-dir .tmp/phase3-ab/b3-bon-curve

# 3. 只跑 best-of-n 杠杆并指定 next 臂 bestOf=3（legacy 臂保持 bestOf=0），同时透传 worker 运行参数
node scripts/phase3-ab.ts --offline --best-of 3 --max-tokens 6000 --thinking-mode high --reps 2 --out-dir .tmp/phase3-ab/b3-bon3

# 4. 学生模型 × 参照模型阶梯：先在 ~/.geini/models.json 登记条目（本地 loopback 端点可无 apiKey；非 loopback 缺 apiKey 会直接报错）
node scripts/phase3-ab.ts --models student-1p5b,student-3b --reference-model teacher \
  --levers self-correction --reps 4 --concurrency 4 --out-dir .tmp/phase3-ab/ladder-sc

# 或用逗号分隔的 --model 形式：
node scripts/phase3-ab.ts --model student-1p5b,student-3b --reference-model teacher --self-correction --reps 4
```

- **三臂开关与外部判分一致**：`self-correction` 是 `driver: 'agent'` 的特殊多臂项（可用 `--levers self-correction`、`--self-correction` 或 `--levers ... ,self-correction` 选择，`--list-levers` 单独列出），每个 `seed` 轮转生成 `off`、`direct`、`feedback-refine` 三臂 jobs 并轮换臂序抵消顺序效应。worker 把与最终外部评分**同一把隐藏 grader 子进程**注入 `agent.selfCorrectionVerifier`，同时用最终外部 grader 结果判定 `taskSuccess`（绝不拿内部验证通过冒充外部通过）。
- **三臂机制指标**：worker 报告除全树 `tokensTotal`（已含反馈分析器 token）外，额外记录 `mechanism` 的 `selfCorrectionMode`、`selfCorrectionRounds`、`feedbackSteps`、`feedbackCalls`、`feedbackTokens`、`otherRoleTokens`、`selfCorrectionExtraTokens`、`selfCorrectionVerifyCalls`、`initialExternalPass`、`finalExternalPass`、`structuredFeedbackCount` 及顶层 `otherRoleCalls` / `otherRoleTokens`。
- **多臂配对与全族 Holm**：`summary['lever:self-correction']` 保留每个臂各自的 `taskSuccessRate`（百分比字符串）、`taskSuccessCount`、Wilson 95% CI、`tokensMean` 与额外机制均值（`feedbackStepsMean`、`feedbackTokensMean`、`selfCorrectionExtraTokensMean`、`otherRoleCallsMean`、`initialExternalPassRate`/`finalExternalPassRate`（形如 `'3/6'`）等），并提供 `pairwise` 配对表：主对比 `primaryPair` 为 `direct vs feedback-refine`，另含 `off vs direct`、`off vs feedback-refine`；每条按 `seed` 配对算精确 McNemar、token 均值变化百分比与符号检验。N 曲线场景 `lever:best-of-n-curve` 的臂为 `n1..n4`（对应 `bestOf: 1..4`、`worktree: true`），pairwise 为 `n1 vs n2`、`n1 vs n3`、`n1 vs n4`，报告额外渲染 **Best-of-N N 成本—收益曲线** 表与各臂 `bonCandidatesMean`。Holm 多重比较校正在全报告所有场景（含两臂与多臂）的非空 `taskSuccess` McNemar `p` 族上统一计算并回填 `holmP`；两臂 `legacy`/`next` 的 `summary`/`comparisons` 旧字段结构保持不变。任何必需配对 `paired === 0` 的场景都会进入 `zeroPairedScenarios` 并触发非零退出码门禁。
- **worker 参数透传**：`--max-tokens <n>`、`--max-context-tokens <n>`、`--thinking-mode <mode>` 透传给杠杆 worker 的 `agent.config`（未指定时保持 worker 默认 `maxTokens: 8192`、`thinkingMode: 'auto'`），报告 `mechanism.workerRuntimeConfig` 如实记录实际生效值。
- **模型阶梯输出**：`--models a,b --reference-model r`（或逗号分隔 `--model` 加 `--reference-model`）从模型登记表（默认 `~/.geini/models.json`，可用 `GEINI_MODEL_REGISTRY` 指定路径）解析条目，按顺序为每个模型 spawn 独立子进程跑**完全相同**的 job 矩阵，各自写入 `<outDir>/<模型条目名>/`。根目录写 `ladder-summary.json` 与 `ladder-report.md`：逐模型列出各场景各臂外部成功率与 token、McNemar/Holm p，并给出 P15 相对 P11 的外部成功率差（pp）、token 相对变化与反馈步骤 token 对比。子进程显式清空继承来的 `AB_MODEL_JSON` 以防环境变量覆盖登记表模型条目；只有全部模型子进程自身 `ok`（无 infra 失败、无零有效配对）时阶梯整体 `ok` 才为 `true`。
- **离线可控模型的诚实边界**：`--offline` 下 `self-correction` 的可控响应策略**不读取臂名**（完全按上下文标记与真实工具结果行动）：初稿统一写 `Math.round` 舍入实现并通过公开 `node --test verify.mjs`（公开测试过、隐藏小数样例 `73.5, 12.5 → 64.3125` 败）；收到 `SELF_CORRECTION_DIRECT_RETRY` 盲改标记后按 `Math.round → Math.floor → Math.ceil` 顺序盲改并重跑公开测试（三者都错，所以 `direct` 最终外部失败且消耗多轮盲改 token）；收到 `SELF_CORRECTION_REFINE` 后从精炼提示末行的反馈 JSON 提取 `fix.oldString`/`fix.newString` 用真实 `Edit` 替换为精确公式（一次通过外部 grader）；独立反馈调用（`SELF_CORRECTION_FEEDBACK`）则从输入里的真实文件原文摘录提取 `oldString` 返回结构化 JSON。离线 BoN 候选分歧也是受控模拟：候选 `__bon1` 写较大的 `Math.round` 补丁（过公开测试、败隐藏小数），`__bon2..n` 写更小的精确补丁，从而验证 `patchBytes` 最小且过验证者胜出的真实选优规则（N=1 只生成候选 1 失败、N≥2 选中最小精确补丁成功、token 随 N 近似线性增长）。**这些离线数字证明的是机制触发与计量/配对/报告链路的正确性，不是真实 1.5B/3B/7B 权重模型的随机采样分布**；真实学生模型表现请在本地 Ollama/vLLM 端点上用上面的 `--models` / `--reference-model` 实跑。

### 任务成败、基础设施失败与有效样本严格分开

- **`taskSuccess`（任务是否做对）**：两臂使用完全相同的外部判定，不引用 `strategy`。
  - 编码/路由类：在工作区之外运行隐藏测试 `external-grader.mjs` 独立子进程，按退出码判定（工作区内的 `verify.mjs` 只含公开样例，不写隐藏用例与标准答案，也不再匹配 `'answer = 42'`）；`best-of-n` 因 `worktreeAutoMerge=false` 不自动合并分支，评测脚本把真实候选/获胜补丁 `patch.diff` 用 `git apply` 打到干净基线副本后再跑同一外部 grader。
  - 验证类（`aspect-verifiers`、`verifier-model`）：`Verify` 结构化账本事件的 `overall === 'pass'` **且**外部隐藏 grader 确认被验代码真实正确。
  - 路由 / 严格整改类：`handoff-audit` 在共享工作区 `src/calc.mjs` 上跑同一外部 grader（审计拦截保护正确代码 vs 不审计执行毒化补丁），`verify-strict` 在最终共享工作区上跑同一外部 grader。
- **基础设施 / 执行失败（`setupValid:false` 或 `sendError`）**：worker 抛出异常、模型 API 4xx/5xx、网络断连或子代理内部 API 失败时，worker 把脱敏后的 `sendError` 写入 `--out` JSON 并以**非零退出码（2）**结束。父进程对每次失败自动重试 **1 次**（每次尝试前清理旧输出文件防读脏数据），仍失败则记为 `infraFailed:true` 写入 `results.json`、`summary.json` 与 `infra-failures.json`，并**从成功率、token、验证与返工指标池彻底剔除**（`setupValid:false` 的非 API 无效运行同样剔除，绝不出现“池空了就退回把无效样本算进去”）。
- **模型正常跑完但任务做错**（如 `AB_MODEL_BEHAVIOR=wrong-task` 对照演示）：`sendError:null`、`setupValid:true`、`taskSuccess:false`，worker 退出码为 **0**——这是有效的实验负样本，正常进入成功率分母与配对检验，不会触发基建报错。
- **非零退出的有效性门禁**：只要本次运行 `infraFailureCount > 0`，或任一评估场景有效配对 `paired === 0`，父进程就在 `summary.json` 写 `ok:false`、在 `report.md` 顶部输出醒目的“不得解读为无显著差异”横幅与失败明细表、终端打印失败汇总，并以**退出码 1** 结束。可用 `phase3-ab-report.ts` 独立重出报告，发现同类问题时同样默认以退出码 1 退出。

### 计量、评分与统计口径

- **全树共享计量**：`core/usage-tracker.ts` 引用沿根 Agent → `ctx` → Task 子代理、Route worker、Best-of-N 候选、摘要与 critic 传递，每次真实模型响应到达记一次（主循环、wrap-up、摘要回退、专用摘要与 critic 都不漏）。`modelCalls` 为全树模型请求总数，`roleModelCalls` 为走专用角色模型（`summarizerModel`/`verifierModel`）的调用数，并在 `usageByRole` 中按 `main/summarizer/verifier` 分桶给出 token 与 `dedicatedCalls`。不做 monkey-patch，不会漏掉 Route/Verify 子代理内部 `new Agent` 的请求。
- **真实过程指标**：`verifyAttempted` / `verifyAttempts` / `reworkAfterVerify` / `toolCalls` 全部由 `core/ab-metrics.ts` 从本次运行的真实账本事件（含 `subagent_end` 的子代理工具 trace 与 `verification` 事件）计算；`--help`/`--version` 等命令不计为验证，`reworkAfterVerify` 定义为首次有效验证通过后再次发生成功的 `Write`/`Edit`。
- **机制与任务结果解耦**：报告中的 `mechanism` 字段记录开关是否真正触发（如 `editFeedback`、`staticDiagnostics`、`computeLevels`、`auditBlocked`、`cleanContinuation`、`summarizerModelCalls`）。有些杠杆两臂 `taskSuccess` 相同是正常的（例如 `aci-strict-edit` 两臂最终都能修好代码，差异在未读拦截与成本；`best-of-n` 两候选都修好则两臂都 true），机制效应看机制列；`aci-static-diagnostics`、`handoff-audit`、`verify-strict` 则在磁盘产物上真实拉开差距。各杠杆的具体 `taskSuccess` 判定规则写在报告每节 `taskSuccess 口径` 一行。
- **配对统计**：按 `seed` 对齐两臂有效样本（缺臂/无效 seed 不进配对）；`seed` 是配对索引（同 seed 两臂夹具与提示完全一致、交替派发顺序），不是外部 API 采样温度种子。二值成功率与返工用精确 McNemar 检验（替代误把两臂当独立样本的 Fisher），同时给两臂 Wilson 95% 置信区间；`taskSuccess` McNemar p 值在非空检验族上做 Holm 多重比较校正（`p_holm`）。0 个不一致对时明确写“无判别信息（不等于证明等价）”，不再伪造 `p=1`；基线均值为 0 时变化率显示 `n/a`，不会输出 `NaN%`。
- **臂标签**：`aciStaticDiagnostics`、`aciStrictEdit` 等开关默认开启，`legacy` 臂是**显式关闭**，所以报告列名与对比开关写明 `legacy 配置臂` / `next 对照臂` 及两侧真实配置 patch，不再笼统写“第三阶段默认 vs 新策略”。

### 报告与历史文件

每次运行默认输出到 `.tmp/phase3-ab/<tag>-<model>/`（也可用 `--out-dir <目录>` 直接指定输出目录）：`results.json`（含失败记录与 `infraFailed` 标记）、`partial-results.json`、`infra-failures.json`、`summary.json`（含每个场景两臂汇总、`paired`、`taskSuccessMcNemar`（含 `holmP`）、`comparisons` 与 `levers` id 列表）、`report.md`。报告默认写到该结果目录的 `report.md`（`npm run phase3:ab-report -- --dir <目录> --out <文件>` 可单独重出），**不会**默认覆盖受版本控制的 `docs/phase3-ab.md`——该文件保留为历史归档，只有在真实模型跑出有效结果且显式指定 `--out docs/phase3-ab.md` 时才更新。

## 安装与构建

### 终端命令

```bash
node start.ts
node start.ts install
geini install
```

Windows 安装为 `start.cmd`，macOS/Linux 使用软链。目标位置已有其他文件时不会覆盖。

### 可执行产物

```bash
node scripts/build-cli.ts
node scripts/build-cli.ts --all
```

- Windows 可生成内嵌运行时的 `dist/geini.exe`。
- 其他平台生成使用本机 Node.js 的启动器。
- `bin/geini.ts` 保持可直接运行（且按仓库硬约束无 shebang），构建不改变源码入口。
- `geini web` 需要源码目录中的 `web/` 静态资源。

### npm 包（纯 JS 暂存包打包、离线安装与发布）

源码根目录 `package.json` 的 `main`/`exports` 指向 `.ts`（供仓库零构建直跑与本地 SDK 引用），但 **Node 22+ 会拒绝剥离 `node_modules` 目录下 `.ts` 文件的类型**（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）。因此可安装到全局/项目 `node_modules` 的 npm 包必须先经暂存构建剥离类型为纯 JS：

```bash
# 构建 build/npm-package 纯 JS 暂存包并打包出 build/geini-work-<version>.tgz
npm run pack:package

# 离线安装 tarball 到全局（npm 生成真实 bin shim，命令名为 geini）
npm install -g --offline ./build/geini-work-3.10.2.tgz
geini --version
geini config --set model=...

# 仅构建暂存目录，或做发布前 dry-run 检查（--registry 等参数透传给 npm）
npm run build:package
npm run publish:package -- --dry-run --registry=https://registry.npmjs.org

# 真实发布（按你配置的 registry 与权限）
npm run publish:package -- --registry=https://registry.npmjs.org
```

- **暂存构建做了什么**（`scripts/build-npm-package.ts`）：复用内置 `stripTypeScriptTypes`（与 Web 静态服务同一引擎，零额外构建依赖）把 `bin/`、`src/`、`core/`、`web/` 的 `.ts` 转成 `.js`、`mcp/` 的 `.mts` 转成 `.mjs`，并把 `from` / `import` / `import(...)` 的相对 `.ts`、`.mts` 说明符改写为 `.js`、`.mjs`；`bin/geini-cli.mjs` 保持带 shebang 原样收录（内部动态 import 同步改写到 `.js`）。`web-server.ts` 静态层同时支持 `.ts` 请求回落同名 `.js`，所以安装包内浏览器请求 `/app.ts` 会直接拿到编译后的 `web/app.js`。
- **模块图闭合与零依赖审计**：构建结束立即扫描全部暂存 JS 模块，断言 ① 无任何残留 `.ts/.mts` 相对导入；② 每条相对导入都精确指向暂存目录里真实存在的文件；③ 所有非相对导入全部是 `node:` 内置模块（不依赖 `package.json` 自报，按真实模块图证明零运行时依赖）。
- **入口与预检分离**：`bin/geini-cli.mjs` 是 npm `bin` 的真实入口（首行 `#!/usr/bin/env node`，加载任何 `.ts` 前先校验 Node ≥ 22.18），在 `src/startup.ts` 跑完 `ensureRg` / 模型配置预检后，在同一进程内直接执行 `src/cli.ts` 的 `main()`；它**不会**调用 `installGeiniCommand` 往 PATH 写 `geini.cmd` 覆盖 npm 自己的 bin shim。`start.ts` 保留源码仓库入口与显式 `node start.ts install` 语义。
- **根目录裸打包护栏**：根 `package.json` 的 `prepack`（`scripts/guard-raw-npm-pack.ts`）默认拒绝在源码根目录直接 `npm pack` / `npm publish`（退出 1 并提示正确命令），避免误把不可在 `node_modules` 运行的 `.ts` 包发上 registry。暂存目录 `package.json` 的 `scripts` 为空，不会二次触发构建或护栏。确有源码归档需求时可显式设 `GEINI_ALLOW_SOURCE_PACK=1` 或用 `npm pack --ignore-scripts`。
- **真实离线安装冒烟**：`npm run test:package`（`scripts/package-smoke.ts`，已接入 `verify` 链与 `gate` 独立 `package-smoke` 步骤）会完整走一遍：暂存构建 → 真实 `npm pack`（核对文件清单、无 `.ts` 代码混入、无 `node_modules`/`.workspace`/`.git`）→ 全新空 `npm_config_cache` 下 `npm install -g --offline` 安装 tarball 到隔离 prefix → 调用 npm 生成的 bin shim（`--version` / `--help` / `config --set` 写配置且不污染 PATH）→ 外部消费者按包名导入 `geini-work` / `geini-work/sdk` / `geini-work/core/*`（裸名与 `.js` 双写法）→ 包内内置技能发现、`Location`/`Base directory` 与 `references` 读取、项目同名技能覆盖 → 包内 `mcp/json.mjs` stdio MCP 握手与 `tools/list` → 包内 `geini web` 静态 `/app.ts`、`/core/math-expr.ts` 回落下发编译后 JS → 包内 `lint-skill.js` 实跑 `skill-creator`。

## 版本号管理

版本号的唯一事实来源是 `package.json` 的 `version` 字段（SemVer：`MAJOR.MINOR.PATCH[-prerelease]`）。CLI、TUI、Web `/api/state` 与内置 MCP 服务器都从它派生，不在别处硬编码；CHANGELOG 记录每个版本的变更。

```bash
# 查看当前版本（--json 输出机器可读信息）
geini --version
geini version
geini version --json

# 检查 package.json、CHANGELOG.md 与 package-lock.json 根包版本是否一致（退出码非 0 表示不一致）
geini version check
npm run version:check

# 递增版本号：同时写 package.json 与 CHANGELOG.md，存在 package-lock.json 时一并同步根包版本
geini version bump patch --notes "- 修复退出时报错"
geini version patch --dry-run        # 也可以省略 bump
geini version --set 1.0.0 --tag      # 指定目标版本；--tag 提交并打 v1.0.0 标签
node scripts/version.ts minor --dry-run
node scripts/version.ts --set 1.0.0 --tag
```

- `bump` 支持 `patch | minor | major | prerelease | prepatch | preminor | premajor`；`--prerelease-id beta` 可指定预发布标识。
- 不带 `--notes` 时，会把 `CHANGELOG.md` 里 `## [Unreleased]` 的现有条目搬到新版本下。
- `--dry-run` 只打印结果，不改文件、不提交；`--tag` 在写文件后执行 `git add`、`git commit` 并打附注标签 `v<version>`。
- `--tag` 要求发布前工作树干净（除将被提交的 `package.json` / `CHANGELOG.md` / `package-lock.json` 外没有未提交改动），否则会在改版本号之前直接报错，不会留下打了一半的发布状态。
- 发布后如需刷新依赖体检报告里的版本号，再跑一次 `node scripts/dep-health.ts --out docs/dependency-health.md`。

## 项目结构

| 路径 | 职责 |
| --- | --- |
| `bin/` | 命令行入口 |
| `src/agent.ts` | 主执行循环、上下文、轮次与循环守卫 |
| `src/assistant*.ts` | 助理模式与任务分派 |
| `src/tools.ts` | 内置工具与工具注册表 |
| `src/shell-*.ts` | Git Bash 检测、shell 选择与 cmd 兼容 |
| `src/llm.ts`、`core/providers/` | 模型协议适配 |
| `core/` | 平台无关内核，禁止引用 Node 内置模块 |
| `core/version.ts`、`src/version.ts` | SemVer 解析/比较/递增、CHANGELOG 维护与版本一致性检查 |
| `CHANGELOG.md` | 版本变更记录，最新条目必须与 `package.json` 的 `version` 一致 |
| `web/` | 浏览器/PWA 工作台 |
| `mcp/` | 项目内置 MCP 与共享库（含内置记忆图谱 `memory`） |
| `skills/` | 项目技能 |
| `test/` | 主验证套件、专项回归与 fixtures |
| `scripts/` | 构建、版本发布、基准、依赖检查与记忆镜像同步（`memory-mirror`） |
| `docs/` | 架构决策与专题文档 |
| `vendor/` | 多平台 ripgrep |
| `LICENSE` | MITNC-1.1（MIT + No Capture License）许可证全文 |

## 验证与排障

```bash
# 全量门禁（本地与 CI 同一套口径：verify 链 + 类型/说明符/结构 + 评测阈值 + 影子评测）
npm run gate
npm run gate -- --list                 # 列出步骤
npm run gate -- --only redteam,arch    # 只跑指定步骤
npm run gate -- --skip long-task-quality --bail

# 全部验证
npm run verify

# 主套件与专项回归
node test/verify.ts
node test/context-overflow.ts
node test/assistant-routing.ts
node test/round-continuation.ts
node test/shell-compat.ts
node test/web-security.ts              # Host/Origin/限流/query token 边界
node test/redteam.ts                   # 离线红队对抗集

# 类型检查与导入说明符检查
npm run typecheck
npm run specifiers:check

# 基准与依赖检查
node test/bench.ts
node scripts/dep-health.ts --out docs/dependency-health.md
```

`npm run gate` 按顺序跑：`verify` 链（主套件与各专项，含 `web-security` 与 `redteam`）→ `typecheck` → `specifiers` → `arch` → `memory-eval`（检索不回退、失效零泄漏）→ `long-task-quality`（场景全过、证据完整率 100%）→ `prompt-shadow`（影子评测每个 case 基线与变体都通过）。任何一步失败都以非零退出码结束；CI 上只需 `npm install && npm run gate`（`typescript` 是 devDependency，运行时仍零依赖）。

红队对抗集覆盖：命令守卫的破坏/外传/提权/编码载荷、无人值守授权闸门、外部内容边界标记伪造、凭据脱敏与记忆拒写密钥、恶意技能安装拦截、注入文件诱导越权写、工作区边界逃逸。

专项测试覆盖：

- 截断续跑、断流重试、上下文溢出压缩。
- 工作窗口、无限窗口配置、相邻和交替无效循环、正常轮询。
- 真实账本形状的 40+ 轮长任务。
- 助理任务详单、子代理真实完成状态与汇总。
- Git Bash 检测、WSL 排除、双 shell 和精简 PATH。
- 工具、权限、会话、MCP、插件、ACP、Web 与账本。

排查问题时优先查看：

```bash
geini why
geini why --turn <n> --json
geini replay <session-id> --full
```

`turn_end.endReason` 可区分 `completed`、`round_cap`、`stalled`、`continuation_cap`、`budget`、`aborted` 和 `error`。`round_window_continue` 记录续窗依据，`no_progress` 记录重复批次，`workspace_stall` 记录工作区连续多轮无变化，`context_overflow` 记录上下文溢出恢复，`budget_wrap_up` 记录撞预算墙后的收尾轮。

单轮预算墙由 `turnTokenBudget` / `turnCostBudget` / `turnTimeBudgetMs` 控制（默认 0 = 不限）。撞墙不硬停：宿主注入收尾指令并只保留 `TodoWrite`，让模型记下剩余步骤并输出交接总结，然后以 `endReason: "budget"` 结束。

## 许可与版权

- **许可证**：本项目采用 [MIT + No Capture License（MITNC-1.1）](LICENSE)，许可证全文见仓库根目录的 [`LICENSE`](LICENSE) 文件。它基于 MIT 条款，但包含针对排除主体（Excluded Party）的限制与权利保留（Section 2），属于 source-available 许可，不是 OSI 定义的开源许可；完整授权与限制以 `LICENSE` 原文为准。
- **版权声明**：Copyright (c) 2026 gmadw。
- **授权范围**：非 Excluded Party 可免费使用、复制、修改、合并、发布、分发、再许可和/或销售本作品，但必须保留版权声明、完整许可证（含 SPDX 标识 `LicenseRef-MITNC-1.1`）与版权管理信息；文本与数据挖掘权利被明确保留，Excluded Party 不获得任何版权、专利、数据库或其他权利（详见 `LICENSE` Section 2）。
- **免责声明**：本软件按“现状”提供，不附带任何明示或暗示的担保，包括但不限于适销性、特定用途适用性和非侵权担保；作者或版权持有人不对任何索赔、损害或其他责任负责。
- **贡献说明**：提交 Issue、Pull Request 或补丁即表示你同意以 MITNC-1.1 发布你的贡献。请确保你有权提交相关内容，并保留第三方代码原有的版权与许可声明。
- **第三方组件**：本项目不依赖任何 npm 运行时包；`vendor/rg` 中是可选加速用的 [ripgrep](https://github.com/BurntSushi/ripgrep) 二进制，遵循其上游许可证（MIT / Unlicense），不适用本项目的 MITNC-1.1。文档中提及的模型服务、产品名称与商标归各自权利人所有。
- **合规使用**：请遵守你所在地区的法律法规以及所接入模型服务商的使用条款，不要将本项目用于未经授权的访问或攻击行为。
- **项目仓库**：<https://gitcode.com/gmadw/geini-work>

## 当前边界

- `Task` 子代理采用同步等待，不是后台任务系统。
- `Verify` 的只读限制是合作式门禁；严格隔离仍需一次性副本、容器或低权限账号。
- Responses 不支持 `previous_response_id` 和内置工具，仅覆盖 function calling。
- 多媒体输入通过模型协议原生能力实现；同一模型名称不代表一定启用了图片/音频能力。
- ACP stdio 未实现全部宿主扩展方法，具体以当前协议表为准。
- 单文件可执行程序不内嵌 `web/` 静态资源。
- Shell 自动选择针对常见命令形态；复杂或混合语法应显式使用 `shell:"git-bash"` 或 `shell:"cmd"`。
- Windows 暂无内置沙箱后端：`sandbox.mode=require` 会 fail-closed 拒绝 `Bash`（不降级），`auto` 明确提示后无隔离执行；需要隔离请在 WSL2 或容器里运行。
- 护栏策略（policy）是声明式规则层：`pre_tool` 在工具执行前按工具名/路径/域名/命令/参数裁决（`deny` / `ask` / `allow`，`deny` 在权限模式之前生效，`bypassPermissions` 也不能绕过），`external` / `output` 仍是检查型规则，只在外部工具结果与最终响应上改写或拦截（不替代内置守卫、权限模式与沙箱）；流式输出默认只实时脱敏凭据，自定义 `output` 规则在整段响应组装后生效；仅当存在 `output` 的 `block` 规则时回答进入缓冲模式（增量不上屏、整段过护栏后一次性输出），`external` 阶段的 `flag` 只追加提示不改原文。
- 执行后端（execution）的 `docker` / `ssh` 需要本机 `docker` / `ssh` 客户端可用，配置后不可用会 fail-closed 拒绝 `Bash`（不回落本地）；ssh 依赖已配置的免密登录，超时先结束本地 ssh 再尝试按 pgid 文件清理远端进程并回传 confirmed/unverified；`docker` 把当前工作目录挂载到容器 `/workspace`，容器内没有宿主环境变量；`securityProfile: "strict"` 为只读根、去能力、非 root、默认断网（显式 `execution.network: "host"` 才放行）并在超时/退出时按名字强制清理容器。
