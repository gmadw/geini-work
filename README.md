# geini work

**纯粹、安全、跨平台的智能开发伙伴，不只生成答案，更把编程任务推进到可验证的完成。**

geini work 是一个零运行时依赖的编程智能体，把终端的高效、浏览器工作台的直观，以及权限控制、长任务恢复和过程审计装进同一套内核。你可以让它读代码、改文件、跑测试、调用工具、组织子代理，并随时查清它为什么这样做、实际做了什么。

**Node.js ≥ 22 · 零运行时依赖 · 终端 + 浏览器双端 · [MIT License](LICENSE)**

> 项目仓库：<https://gitcode.com/gmadw/geini-work>  
> Copyright (c) 2026 gmadw · 以 [MIT License](LICENSE) 开源

## 为什么选择 geini work

- **轻装启动，不被依赖拖住**：只需 Node.js 22+，`dependencies` 为空，源码即可运行；还提供 `--mock` 离线验证入口，安装、迁移和排查都更简单。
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
- [ACP、验证与顾问](#acp验证与顾问)
- [Worktree 与定时任务](#worktree-与定时任务)
- [安装与构建](#安装与构建)
- [版本号管理](#版本号管理)
- [项目结构](#项目结构)
- [验证与排障](#验证与排障)
- [开源许可与版权](#开源许可与版权)
- [当前边界](#当前边界)

## 环境要求与快速开始

- Node.js 22 或更高版本。
- 无需安装 npm 第三方依赖。
- Windows 检测到 Git Bash 时会优先用于 POSIX 命令；没有 Git Bash 时使用 `cmd.exe`。

```bash
# 配置模型密钥
export ANTHROPIC_API_KEY=sk-...
# OpenAI 兼容协议使用 OPENAI_API_KEY

# 交互会话
node bin/geini.js

# 单次执行
node bin/geini.js -p "解释 src/cli.js"

# 离线 mock，不请求模型
node bin/geini.js --mock -p "inspect"

# 浏览器工作台
npm run web
```

启动脚本可以把 `geini` 安装为终端命令：

```bash
# 直接启动
node start.js

# 安装为终端命令后使用 geini
node start.js install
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

# 用户档案
geini profile
geini profile --show
geini profile --dry-run

# 定时任务
geini cron list
geini cron add --schedule "every 1h" --prompt "检查构建"
geini cron add --schedule "daily 03:00" --kind memory-consolidate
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
| `/cd <dir>` | 切换工作区并新建会话；旧会话留在原工作区，切回时恢复该工作区上次用的模型 |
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
  "thinkingMode": "auto",
  "reasoningEffort": "medium"
}
```

`geini config`、`/model` 与 Web 的「模型设置」共用 `~/.geini/models.json` 作为模型目录；`config.json` 只保存当前生效的那一条。终端用 `geini config` 保存的模型也会同步登记到目录，之后用 `/models` 切到别的模型时，原来的端点、密钥与参数仍可切回来。登记项可带 `supportsImages`（Web 的「图片输入」开关）；顾问只有显式为 true 时才会收到图片，否则证据里写 `[image omitted: path]`。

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
  "advisorModel": "",
  "advisorModelKey": null,
  "advisorMaxCallsPerTurn": 2,
  "advisorEvidenceMaxChars": 30000,
  "advisorTimeoutMs": 120000
}
```

`assistantWorkerTimeoutMs: 0` 表示不限制单个子任务时间。顾问默认关闭，模型配置保存在 `~/.geini/models.json`；`advisorModelKey` 是选择顾问时一并冻结的稳定身份（名称、协议、端点、模型 ID），用于识别同名登记项是否被改过。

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

执行 Agent 只收到当前任务需要的上下文和记忆。互不依赖的任务并行执行，默认并发上限为 3；上游失败时，下游任务会跳过。

子代理达到轮次上限、停滞、异常结束或仍有未完成待办时，不会被误记为成功。结果包含真实 `status`、`endReason` 和 `openTodos`。

### Router 工具与配置

- `Perceive`：查看项目、画像、工作区状态、相关记忆和待办。
- `Route`：按依赖派发任务并汇总结果。
- `TodoWrite`、`Memory`、`Recall`、`AskUserQuestion`。
- `VersionTrace`、`VersionRollback`。

路由表位于 `<cwd>/assistant.json` 和 `~/.geini/assistant.json`，用户级覆盖项目级。`projects[]` 配置 `name/path/description`，`agents[]` 配置 `name/description/prompt/tools`。

全权代理只扩展方案选择和安全审查，不提升工具权限，不自动批准高风险操作。未完成的助理闭环会保存，后续消息可以接续。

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
| `EnterWorktree` / `ExitWorktree` | 创建或退出工作树 |
| `Extensions` | 查看和启停技能与 MCP |
| `AcpCall` | 调用远端或本机 ACP agent |
| `Verify` | 委派只读独立验证 |
| `Digest` | 切块并行消化大文件，合并结论、证据与冲突 |
| `Advisor` | 调用只读顾问模型 |
| `mcp__<server>__<tool>` | 调用 MCP 工具 |

### 权限模式

| 模式 | 行为 |
| --- | --- |
| `default` | 写入和命令执行需要确认 |
| `acceptEdits` | 文件编辑自动放行，命令仍需确认 |
| `bypassPermissions` | 全部放行，谨慎使用 |
| `plan` | 只读，拒绝写入和普通命令执行 |

非交互环境不会自动批准写操作或命令。子代理不能借委派扩大权限。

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

Web 上传图片、音频或视频，或在 CLI 单次提问时使用可重复的 `--attach <file>`。普通会话也可以让只读 `ViewMedia` 工具载入工作区中的媒体文件。每条消息最多 5 个媒体文件、每个不超过 25 MiB。常见图片、音频和视频格式均可选；HEIC/HEIF、TIFF、AVIF、BMP 图片会由 ffmpeg 转成 JPEG。视频由本机 `ffmpeg` 每 2 秒抽帧（最多 12 帧），再作为图片发送；视频音轨暂不处理。音频由 OpenAI Chat Completions / Responses / DashScope 多模态协议传入，模型本身也必须支持音频输入；MP3/WAV 直接发送，其他已识别音频格式通过 ffmpeg 转成 WAV。Anthropic Messages 支持图片，不支持音频；不支持的协议会明确报错，不会退回成只传文件路径。`--mock` 离线模式不处理媒体。需要 ffmpeg 的场景请先安装并确保它在 `PATH` 中。多媒体目前不能在 Web 助理路由模式下使用，也不能排队或插话；等当前任务结束后直接发送。

Agent 不需要用户上传也能看媒体：调用只读工具 `ViewMedia` 并给出工作区里的文件路径即可。工具只传回轻量引用，发送前由同一条管线编码成 base64 媒体块；视频抽帧、非标准图片转码和音频转 WAV 的规则与附件完全一致。`ViewMedia` 在 `default` / `plan` 模式下免确认。

```bash
geini -p "描述这张图" --attach ./diagram.png
geini -p "总结这段录音" --attach ./meeting.mp3
```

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

支持 stdio、HTTP JSON 和 HTTP SSE。项目 `./mcp/*.mjs` 也会注册为内置服务器，但默认不启动。配置层叠顺序为：项目内置、插件、用户级；后层可用 `null` 或 `disabled:true` 禁用同名服务器。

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

上下文压缩时被驱逐的消息原文仍保存在会话账本中，可用 `Recall` 按关键词回取。

记忆注入时头部会写明优先级：本轮会话指令与项目指令（`AGENTS.md` / `GEINI.md`）永远压过存储记忆，冲突时按指令执行并说明这条记忆可能过期。

跨会话蒸馏出的经验先进候选队列，只有 `geini memory review --accept <id>` 才会写进 `memory.md`。写入前做确定性冲突检测（同一主题、极性相反）：命中时新条目不写，冲突的另一方镜像进待审队列——`--reject` 镜像候选就是裁决旧条目作废，之后新条目才写得进去。

## ACP、验证与顾问

### ACP

geini 同时支持两种角色：

- 被调者：`geini acp serve` 提供 HTTP 服务，`geini acp stdio` 供支持 ACP 的宿主拉起。
- 调用者：`geini acp call` 或 `AcpCall` 调用其他 agent。

本机 runner 配置位于 `~/.geini/acp_runners.json`：

```bash
geini acp import
geini acp agents
geini acp run opencode "解释 src/cli.js"
geini acp remove opencode
```

`autoApprove` 默认关闭。只有显式开启后，远端 agent 的写操作或命令请求才会被批准。

### Verify

`Verify` 将独立检查项交给 ACP runner 或 Task 子代理，返回 `pass / fail / unknown`：

- ACP 通道强制 `autoApprove:false`，Task 使用 `plan`。
- 文件读取限制在检查目录内，写请求会被拒绝。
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

Web 的右侧检视栏有「定时任务」页：手动创建走一张表单（名称、触发时间、可选截止日期、任务内容、每次新会话开关），助理创建把三段骨架预填进输入坞并打开助理模式。表单里可以给任务钉一条登记表里的模型；不钉则运行时跟随当前 `config.json`。

网页创建的任务写进同一份 `cron.json`。只要开着本机 `geini web`（监听 loopback）、`geini` TUI/交互式 REPL 或 `geini cron daemon` 其中之一，就会每 30 秒检查并执行到点的任务；网页定时任务页会显示调度器状态和每条任务的上次运行结果，TUI/REPL 只收开始/结束摘要，完整记录在任务自己的会话文件里。非 loopback 的 `geini web`、管道/CI 的非交互 REPL 不内置调度器，仍要在终端跑 `geini cron daemon`。各宿主共用同一把任务锁，不会把同一条任务同时跑两遍。

无人值守授权跟着任务走：网页创建的任务写入 `permissionMode: "bypassPermissions"` 与 `unattendedApproval: ["bypassPermissions"]`（界面写作 always allow）。它只对这一条任务生效，不改全局配置，也不代表「全部允许」——任务能用到哪些工具，仍取决于你启用了哪些技能与 MCP。反过来说，`acceptEdits` 只放行写文件，`Bash` 等工具在无人值守下仍会被拒绝；需要命令执行时只能用这档 always allow。

## 安装与构建

### 终端命令

```bash
node start.js
node start.js install
geini install
```

Windows 安装为 `start.cmd`，macOS/Linux 使用软链。目标位置已有其他文件时不会覆盖。

### 可执行产物

```bash
node scripts/build-cli.mjs
node scripts/build-cli.mjs --all
```

- Windows 可生成内嵌运行时的 `dist/geini.exe`。
- 其他平台生成使用本机 Node.js 的启动器。
- `bin/geini.js` 保持可直接运行，构建不改变源码入口。
- `geini web` 需要源码目录中的 `web/` 静态资源。

## 版本号管理

版本号的唯一事实来源是 `package.json` 的 `version` 字段（SemVer：`MAJOR.MINOR.PATCH[-prerelease]`）。CLI、TUI、Web `/api/state` 与内置 MCP 服务器都从它派生，不在别处硬编码；CHANGELOG 记录每个版本的变更。

```bash
# 查看当前版本（--json 输出机器可读信息）
geini --version
geini version
geini version --json

# 检查 package.json 与 CHANGELOG.md 是否一致（退出码非 0 表示不一致）
geini version check
npm run version:check

# 递增版本号：同时写 package.json 与 CHANGELOG.md
geini version bump patch --notes "- 修复退出时报错"
geini version patch --dry-run        # 也可以省略 bump
geini version --set 1.0.0 --tag      # 指定目标版本；--tag 提交并打 v1.0.0 标签
node scripts/version.mjs minor --dry-run
node scripts/version.mjs --set 1.0.0 --tag
```

- `bump` 支持 `patch | minor | major | prerelease | prepatch | preminor | premajor`；`--prerelease-id beta` 可指定预发布标识。
- 不带 `--notes` 时，会把 `CHANGELOG.md` 里 `## [Unreleased]` 的现有条目搬到新版本下。
- `--dry-run` 只打印结果，不改文件、不提交；`--tag` 在写文件后执行 `git add`、`git commit` 并打附注标签 `v<version>`。
- `--tag` 要求发布前工作树干净（除将被提交的 `package.json` / `CHANGELOG.md` 外没有未提交改动），否则会在改版本号之前直接报错，不会留下打了一半的发布状态。
- 发布后如需刷新依赖体检报告里的版本号，再跑一次 `node scripts/dep-health.mjs --out docs/dependency-health.md`。

## 项目结构

| 路径 | 职责 |
| --- | --- |
| `bin/` | 命令行入口 |
| `src/agent.js` | 主执行循环、上下文、轮次与循环守卫 |
| `src/assistant*.js` | 助理模式与任务分派 |
| `src/tools.js` | 内置工具与工具注册表 |
| `src/shell-*.js` | Git Bash 检测、shell 选择与 cmd 兼容 |
| `src/llm.js`、`core/providers/` | 模型协议适配 |
| `core/` | 平台无关内核，禁止引用 Node 内置模块 |
| `core/version.js`、`src/version.js` | SemVer 解析/比较/递增、CHANGELOG 维护与版本一致性检查 |
| `CHANGELOG.md` | 版本变更记录，最新条目必须与 `package.json` 的 `version` 一致 |
| `web/` | 浏览器/PWA 工作台 |
| `mcp/` | 项目内置 MCP 与共享库 |
| `skills/` | 项目技能 |
| `test/` | 主验证套件、专项回归与 fixtures |
| `scripts/` | 构建、版本发布、基准与依赖检查 |
| `docs/` | 架构决策与专题文档 |
| `vendor/` | 多平台 ripgrep |
| `LICENSE` | MIT 开源许可证全文 |

## 验证与排障

```bash
# 全部验证
npm run verify

# 主套件与专项回归
node test/verify.js
node test/context-overflow.js
node test/assistant-routing.js
node test/round-continuation.js
node test/shell-compat.js

# 基准与依赖检查
node test/bench.mjs
node scripts/dep-health.mjs --out docs/dependency-health.md
```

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

## 开源许可与版权

- **许可证**：本项目基于 [MIT License](LICENSE) 开源，许可证全文见仓库根目录的 [`LICENSE`](LICENSE) 文件。
- **版权声明**：Copyright (c) 2026 gmadw。
- **授权范围**：你可以自由使用、复制、修改、合并、发布、分发、再许可和/或销售本软件的副本，只需在所有副本或重要部分中保留上述版权声明和许可声明。
- **免责声明**：本软件按“现状”提供，不附带任何明示或暗示的担保，包括但不限于适销性、特定用途适用性和非侵权担保；作者或版权持有人不对任何索赔、损害或其他责任负责。
- **贡献说明**：提交 Issue、Pull Request 或补丁即表示你同意以 MIT License 发布你的贡献。请确保你有权提交相关内容，并保留第三方代码原有的版权与许可声明。
- **第三方组件**：本项目不依赖任何 npm 运行时包；`vendor/rg` 中是可选加速用的 [ripgrep](https://github.com/BurntSushi/ripgrep) 二进制，遵循其上游许可证（MIT / Unlicense）。文档中提及的模型服务、产品名称与商标归各自权利人所有。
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
