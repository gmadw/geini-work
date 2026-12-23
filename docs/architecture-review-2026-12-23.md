# geini work 架构评审、目标架构与优化可行性调研

> **P0 落地记录（2026-12-23 追加）**：本报告的 P0 已落地——① `scripts/arch-check.mjs` 上线（分层方向 / core 纯净性 / 零外部依赖 / 依赖环 / 文件行数棘轮，`npm run arch`，并以 4 条用例接入 `test/verify.js`）；② `core/tui/duration.js` 提取 `formatDuration`，`core/tui/frame.js` 保留兼容转出，`core/tui/progress.js` 改从叶子模块导入，全仓 **0 环**；③ `AGENTS.md:32` 的清单仍待维护者手动刷新（智能体按约定不写该文件，`node scripts/arch-check.mjs --report` 给出逐项对照）。落地后基线：`npm run verify` **739 + 53 = 792 通过 / 0 失败**；`arch-check`：280 文件 / 690 条本地依赖边 / 0 违规 / 0 环。下文 §3–§5 保留评审当时的快照（如「1 个环」「735 用例」）作为判断依据，不再逐条回改。

> **P1 落地记录（2026-12-23 追加）**：P1 三项已落地且行为不变——④ O3 新增 `src/tool-registry.js`（78 行），`createToolRegistry()` 给每个 runtime 独立工具表并保留全局回退，`runtime` / `extensions` / `permissions` / `worker-tools` / `agent` / `assistant*` / Web `/api/state` 均接入 `registry`，同名不同定义在实例内冲突抛错、跨实例互不覆盖；⑤ O4 抽出 `src/agent/turn-gates.js`（185 行，轮次准入与三道拒绝闸/钩子/目标预算）与 `src/agent/request-runner.js`（123 行，流式请求/重试/配额与上下文溢出处理），`src/agent.js` 从 4,614 行降到 4,365 行，并在 `test/verify.js` 补 4 条 characterization 用例锁定账本顺序与拒绝路径；⑥ O5 新增 `src/web-router.js`（67 行）与 `src/web-routes/` 9 个按域路由模块（config / voice / models / cron / agents / sessions / extensions / workspace / tasks，最大 326 行），`src/web-server.js` 从 3,227 行降到 1,692 行、清掉 63 个失效导入，保留 `/health`、59 条精确 method+path、2 条动态正则路由以及鉴权 / 静态资源 / SSE / 任务表；routes 按 handler 原文迁移并经脚本逐条比对（唯一预期差异为 O3 的 `toolDefinitions(api.activeRuntime?.registry)` 与相对导入路径修正）。落地后基线：`npm run verify` **745 + 53 = 798 通过 / 0 失败**；`arch-check`：293 文件 / 747 条本地依赖边 / 0 违规 / 0 环；`workload`：`tui_ms 92 / tools_ms 487`；`docs/dependency-health.md` 已刷新。下文 §3–§5 保留评审当时的快照（如「1 个环」「735 用例」）作为判断依据，不再逐条回改。

> **P2 落地记录（2026-12-23 追加）**：P2 四项按「先证据、保留回退、不改主路径」落地——⑦ O7：`core/memory.js` 以行尾 HTML 注释 `<!-- geini-meta {...} -->` 追加 `importance`（1–5）/`invalidAt`/`supersededBy` 字段并保持旧行解析、压缩与冷层合并兼容；`core/insights/memory-rank.js` 新增 BM25（k1=1.2、b=0.75、中文保持二元组并按空白/标点断词、相关性封顶 3）+ 重要性 + 失效过滤，`selectMemory` 默认 `mode:'bm25'`、可用 `mode:'legacy'` 回退，配置新增 `memoryRankingMode`（默认 `bm25`，支持 `GEINI_MEMORY_RANKING` 覆盖）；新增 `scripts/memory-eval.mjs`、`test/fixtures/memory-eval.json` 与 `npm run memory:eval`，合成 18 条 / 6 查询上 legacy hit@1=4/6、hit@3=5/6、MRR=0.7833，BM25 hit@1=5/6、hit@3=6/6、MRR=0.8889，失效泄漏均为 0，40 条量级 `selectMemory` 约 0.10ms、增量 +0.0021ms（真实脱敏记忆评测仍未覆盖，H4 只完成合成难例部分）；⑧ O8：`Agent.runToolBatch` 每完成一个工具即追加 `{type:'checkpoint', turn, round, completedToolUseIds, result, messagesVersion}`（失败不拖垮主循环），`src/session.js` 恢复时取最近 200 条交给 `core/session/repair.js`，已有 `tool_result` 优先、检查点补齐已完成工具、未完成才标「执行中断」；不做未完成工具自动重放（避免副作用工具绕过权限），并以中途崩溃/部分结果/真实 mock Agent 三条故障注入用例验证「不重跑已完成工具」；代价是同一工具结果会在会话文件中保留检查点副本，后续如会话膨胀可加压实；⑨ O9：新增纯函数 `core/trace-export.js`，把账本事件映射为 OTLP/JSON（`resourceSpans → scopeSpans → invoke_agent → chat → execute_tool` 与子代理 span，确定性 trace/span id、OTLP 属性/状态/纳秒时间戳），`src/ledger.js` 新增 `buildReport(format:'otlp')`，CLI 新增 `geini why --format otlp [--out file]`，零运行时依赖、不改主路径，并有映射单测与失败状态断言；⑩ O10：按报告 §6.1 先抽出 `test/harness.mjs`（`parseFilter`/`matchesFilter`/`createChecker`），`test/verify.js` 入口保持 `node test/verify.js`，新增 `--filter` / `--grep` / `GEINI_VERIFY_FILTER`（子串、`|` 或 `/regex/`）与跳过计数，全量运行输出与用例数不变；整文件按域拆分因大量顺序共享 `root/ctx` fixture 留待后续按域逐步迁移（H7 部分验证）。落地后基线：`npm run verify` **751 + 53 = 804 通过 / 0 失败**；`arch-check`：295 文件 / 750 条本地依赖边 / 0 违规 / 0 环；`workload`：`tui_ms 112 / tools_ms 580`；`docs/dependency-health.md` 已刷新（304 个 JS 文件、core 117 个文件 0 个 `node:` 直接导入）；`AGENTS.md` 超限清单仍待维护者刷新（31 处差异，智能体不改）。下文 §3–§5 保留评审当时的快照，作为判断依据不再逐条回改。

- 日期：2026-12-23（Asia/Shanghai）
- 评审对象：`D:\AI\geini-work`（`package.json` 版本 `1.0.0`，git HEAD `6ecf744`，Node v22.23.2，Windows）
- 方法依据：`architecture-designer`（需求 → 分层/边界/扩展点 → 备选对比 → ADR → 风险）、`technical-research-poc-validation`（候选方案 → 适用条件/成本/风险/依据 → 验证方式 → 推荐路线与待验证假设）
- 外部参考：《智能体设计参考项目集》（v1.0，2026-12-22 快照，31 项目 / 68 模式；下文简称「参考集」，引用其第八章模式编号）
- 证据口径：本报告区分 **已执行**（本次实跑或跑过原型）、**仅静态分析**（读码/扫描得出）、**未覆盖**（未实测）。文中行号为 2026-12-23 工作区快照。

---

## 0. 结论摘要

**总评：架构主线健康，不需要更换技术路线；真正要做的是「把已经长出来的复杂度关进结构约束里」。**

- 三个基础判断已被实测支撑：**零运行时依赖保持**（`dependencies` 为空，286 个 JS 文件）、**`core/` 平台无关保持**（114 个文件 0 个 `node:` 导入、0 个 `core → src/web` 反向依赖，并有 `test/verify.js:11135/11163` 机器校验）、**验证闭环可用**（主套件 735 通过 / 0 失败 + 7 个专项 53 通过 / 0 失败 = **788 通过 / 0 失败**）。
- 主要架构矛盾集中在四处：
  1. **巨型单元**：`src/agent.js` 4,614 行（95 个方法，`send()` 单方法 846 行、触及 78 个 `this.` 成员、串起 19 类账本事件）；`src/web-server.js` 3,227 行（`if (pathname === …)` 路由 60 个分支，占 1548–3146 行）；`web/app.js` 4,886 行（203 个顶层函数、单一 `state`）；`test/verify.js` 26,068 行、单跑 65 秒。
  2. **一处循环依赖**：`core/tui/frame.js ↔ core/tui/progress.js`（全仓 681 条 import 边里唯一的环）。
  3. **一处全局可变状态**：工具注册表 `TOOL_BY_NAME` 是模块级 `Map`，由 `createRuntime` / `ExtensionRegistry` / `installAssistantTools` 直接增删；已用原型复现「同名不同定义直接抛错」，限制了同进程多 runtime / 多工作区 / 测试隔离。
  4. **约束文档漂移**：`AGENTS.md:32` 的超限文件行数表已过期（如 `agent.js` 写 1038、实际 4614；`web-server.js` 写 1835、实际 3227），且新的超限文件（`web/app.js`、`web/panel.js`、`src/cron.js` 等）未列入；同时缺少「层边界 / 无环 / 文件规模」这类机器守卫。

**推荐路线（不改选型、不引框架/引擎）：**

| 阶段 | 内容 | 预估 | 风险 |
|---|---|---|---|
| P0（可立即做） | ① 结构守卫（架构测试 + 规模棘轮）② 消除 `frame↔progress` 循环 ③ 刷新约束文档清单（由人改 `AGENTS.md`） | 0.5–1 人日 | 极低 |
| P1（下一个迭代） | ④ 工具注册表 runtime 实例化 ⑤ `Agent.send()` 按阶段抽取（先纯函数/私有方法，再协作者）⑥ Web 宿主路由表化（56 条 method+path 可机械映射） | 3–5 人日 | 中低（有 788 用例兜底，但需补 characterization 用例） |
| P2（先 PoC 再决定） | ⑦ 记忆检索升级 BM25 + 重要性 + 失效标记（原型已显示区分度收益）⑧ 轮次级检查点/重放（借参考集 B1/B4 思想，不引引擎）⑨ 可选 trace 导出适配 ⑩ `test/verify.js` 按域拆分 | 2–4 人日 + 评测 | 中 |
| 不建议现在做 | 重写为 CodeAct / 引入 LangGraph、Temporal 类 durable 引擎 / 引入向量库或图数据库 / 前端框架重写 / 运行时依赖 OTel SDK | — | 与零依赖、离线、审计流水线冲突或收益不足 |

**待确认约束（会影响方案，见 §6.3）**：Android 交付路线（`docs/android.md` 的 Capacitor 壳 + 本机 Node 宿主，与既有「拒绝 Capacitor 壳、要求 Termux 独立运行」约束冲突）；「≤350 行」是硬约束还是指导值；是否以同进程多 runtime/多工作区为目标；`node:sqlite`（`src/db-tools.js` 已用）在 Android/Termux 的可接受度；记忆格式升级的兼容要求。

---

## 1. 需求与约束（Requirements Summary）

### 1.1 功能性需求（从代码、README、docs/features 归纳）

| 能力域 | 现状载体 | 关键事实（证据） |
|---|---|---|
| 多宿主交互 | `bin/geini.js`、`src/cli.js`（1315 行）、`src/repl.js`（1195）、`src/tui.js`（1237）、`src/web-server.js`（3227）+ `web/`、`src/assistant*.js`、`src/cron*.js`、`src/acp*.js` | REPL/TUI、`-p` 单次、Web/PWA、助理 Router、定时任务、ACP 服务端与客户端共用同一个 `Agent` |
| 主执行循环 | `src/agent.js` 的 `Agent.send()`（3722–4567） | 流式模型请求、工具批处理、压缩、目标/预算、护栏、账本、粘性恢复 |
| 工具与权限 | `src/tools.js`（733）、`core/tool-pipeline.js`、`core/permissions.js`、`src/permissions.js`（注入 `readOnly` 元数据） | 工具调用两段决策点（ADR 0012）；4 种模式；无人值守宿主闸门；`unattendedGrant` 逐层传递 |
| 上下文治理 | `src/compact.js`（1 行 shim → `core/compact.js` 292）、`core/goal.js`、`core/budget.js`、`src/agent.js` 压缩与 `wrapUp` | F002 的 G01–G22 已落地：锚定摘要、分区模板、投机压缩、尾部 token 预算、`ToolSearch` 索引形态、预算收尾、大结果归档 |
| 会话与恢复 | `src/session.js`（423）、`core/session/{events,format,repair}.js` | append-only JSONL；`repairInterruptedToolUses` 把中断的 `tool_use` 补成 `is_error` 结果；压缩 checkpoint 挂在消息数组不可枚举属性上 |
| 记忆与档案 | `src/memory.js`（349）、`core/insights/*`（14 文件 1875 行）、`src/user-profile*.js` | 项目/全局 + cold 分层；`memory-rank.js` 确定性打分（词重叠 + 时间衰减 + tag 加权）；`memory-conflict.js` 极性冲突候选 |
| 扩展体系 | `src/runtime.js`、`src/extensions.js`、`src/plugins.js`、`src/hooks.js`、`src/skills.js`、`src/mcp.js`、`mcp/*.mjs` | 技能/MCP/插件默认关闭，点名开启；MCP 三层覆盖；5 类钩子事件；项目内置 MCP 服务器 12 个文件 |
| 委派与协作 | `src/subagent.js`、`src/agent.js` 子代理段、`src/advisor*.js`、`src/acp*.js`、`src/assistant.js` | Task 子代理同步/后台；Route 编排；只读 Verify；Advisor 独立模型 |
| 可观测/审计 | `core/ledger.js`（475）、`core/ledger-render.js`（400）、`src/insights.js`、`src/usage-meter.js` | 会话内 `ledger` 事件（`turn_start` / `model_request` / `model_response` / `tool_call` / `tool_result` / `compaction` / `turn_end` / `subagent_*` …）；`insights` 生成效率/失败/习惯报告 |
| 多端能力 | `src/voice.js`（669）、`web/voice.js`、`src/media.js`、`src/digest.js`、`src/worktree.js` | 录音/转写/朗读；媒体附件；大文件消化；Worktree |

### 1.2 非功能需求与硬约束（AGENTS.md / package.json / ADR 0001）

| 约束 | 现状是否满足（实测） |
|---|---|
| 零运行时依赖，仅 `node:` 内置模块，纯 ESM，Node ≥ 22 | ✅ `dependencies` 为空；`dep-health` 扫描 286 文件、Node 内置 17 种共 251 处 import |
| `core/**/*.js` 平台无关：不得 import `node:*`、不得出现 `process`、不得 `require(` | ✅ 114 个 core 文件 0 违反；`test/verify.js:11135` 有专门用例 |
| `src/*` 兼容 shim 与 `core/` 导出同一实现 | ✅ 16 个 1 行 shim；`test/verify.js:11163` 校验 |
| 默认只监听 `127.0.0.1`，非 loopback 必须带 token | ✅ `src/web-server.js` 启动校验（本报告未复核攻击面细节） |
| 无人值守宿主拒绝 `acceptEdits` / `bypassPermissions`，授权沿 宿主→Agent→子代理 传递并留痕 | ✅ 专门用例组 `permissions: …`（517 行附近起多处）；`test/verify.js:21737` 枚举所有宿主 |
| 工具调用 deny 终态、来源可追溯（`guard` / `hook` / `permission`） | ✅ ADR 0012 + `core/tool-pipeline.js` |
| 不把密钥写入日志/会话/记忆 | ✅ `redactConfig` 等；本次未做全量脱敏审计 |
| 文件规模：新增 ≤350 行（既有超限文件仅涉及才拆） | ⚠️ 文档清单过期（见 §3 R4）；大量既有文件 400–4,886 行 |
| 每次改动跑 `node test/verify.js`，新增能力补用例 | ✅ 基线 735/0；另有 7 个专项 53/0；总耗时约 72 秒 |
| 可选加速产物（`vendor/rg`、`dist/`）不算依赖 | ✅ `vendor/rg/rg.exe` 存在，`src/ripgrep.js` 优先捆绑路径 |
| 文本文件统一 LF | ⚠️ 本次 git 输出提示 `CHANGELOG.md`/`package.json` 工作副本 CRLF 将被替换（非本轮引入） |

### 1.3 需求侧的已知边界（README「当前边界」）

- `Task` 子代理（同步形态）不是完整后台任务系统；`Verify` 的只读限制是合作式门禁，不是 OS 沙箱。
- Responses 协议只覆盖 function calling；ACP stdio 未实现全部宿主扩展方法；单文件可执行产物不内嵌 `web/`。
- 压缩后的「原文留档 + `Recall` 回取」已具备（F002），但**没有**轮次/工具批次级的崩溃重放（只有中断修复，见 §2.3）。

---

## 2. 现状架构

### 2.1 分层总图（现状）

```mermaid
flowchart TB
  subgraph Hosts["宿主层（Node，bin/ + src/）"]
    CLI["bin/geini.js → src/cli.js<br/>REPL / TUI / -p / digest / cron"]
    WEB["src/web-server.js（3227 行）<br/>HTTP 路由 60 分支 + 任务表 ≤4 + SSE"]
    ASSIST["src/assistant*.js<br/>Router / Route / 版本回退"]
    ACPH["src/acp.js + acp-stdio.js<br/>ACP 服务端 / 客户端"]
  end
  subgraph App["应用层（src/，允许 IO）"]
    AGENT["src/agent.js（4614 行，95 方法）<br/>Agent 主循环 send()、子代理、压缩、账本"]
    RUNTIME["src/runtime.js<br/>createRuntime / ExtensionRegistry / hooks 合并"]
    TOOLS["src/tools.js（733 行）<br/>TOOL_BY_NAME（模块级 Map）"]
    STORE["session.js · memory.js · cron.js · config.js · ledger.js"]
    SVC["advisor · compact · voice · media · digest · worktree · web-tools"]
  end
  subgraph Core["平台无关内核（core/，114 文件，0 个 node: 导入）"]
    GOV["permissions · tool-pipeline · question · protocol · sandbox"]
    ENG["compact · goal · budget · breaker · progress · ledger · insights/*"]
    PROV["client · providers/（anthropic/openai/responses/dashscope/zai-agent）· sse"]
    VIEW["tui/* · mermaid/* · text/width · highlight/* · session/*"]
  end
  subgraph Browser["浏览器（web/，原生 ESM，无构建）"]
    PWA["index.html + app.js(4886) + view.js + panel.js + style.css"]
  end
  subgraph Disk["持久化"]
    HOME["~/.geini<br/>config.json · sessions/*.jsonl · memory.md · memory.cold.md · cron.json · plugins/ · skills/"]
    PROJ["<workspace>/.geini<br/>state.json · memory.md · artifacts/"]
    WS["工作区文件 / Git / Shell / MCP 进程 / ACP runner"]
  end
  CLI --> AGENT
  WEB --> AGENT
  ASSIST --> AGENT
  ACPH --> AGENT
  WEB <-->|"/api/*（JSON）+ /api/events（SSE：18 类 WEB_EVENTS）"| PWA
  PWA -->|"只 import /core/*"| Core
  AGENT --> TOOLS
  AGENT --> RUNTIME
  AGENT --> STORE
  AGENT --> SVC
  AGENT --> PROV
  RUNTIME --> TOOLS
  TOOLS --> WS
  STORE --> HOME
  STORE --> PROJ
```

分层规则在实测中**零违规**：`core/` 无任何对 `src/` 或 `web/` 的 import；`src/` 不 import `web/`；`web/` 不 import `src/`；`src/` 引用 `core/` 为单向。模块级依赖图共 279 个文件、681 条本地 import 边，唯一环见 §3 R2。

### 2.2 模块职责与规模（按目录，实测行数）

| 目录 | 文件数 / 行数 | 职责 | 说明 |
|---|---:|---|---|
| `bin/` | 入口 1 | 启动参数分发 | 首行无 shebang（有测试） |
| `src/` | 122 / 31,687 | Node 适配层：宿主、工具、存储、扩展、服务装配 | 巨型文件集中区（前 10 大文件约占 src 48%） |
| `core/` | 114 / 17,163 | 纯逻辑内核：协议、权限、压缩、目标/预算、账本、渲染、解析 | 平台无关；shim 与 src 同名 |
| `web/` | 34 / 18,834 | 浏览器工作台（PWA）：UI、渲染、API 调用 | 非构建原生 ESM；`app.js` 单文件 4,886 行 |
| `mcp/` | 12 / 2,708 | 项目级只读内置 MCP 服务器 + `_lib` 共享库 | 默认关闭、按名发现 |
| `test/` | 23 / 28,879 | 主套件 `verify.js`（26,068 行、735 用例）+ 7 个专项 + fixtures | 单文件顺序执行 65s |
| `scripts/` | 6 / 804 | 构建、版本、依赖体检、洞察报告、长任务质量 | 零依赖脚本 |

**关键扇入（谁最被依赖）**：`src/config.js` 34、`core/text/width.js` 19、`src/session.js` 13、`core/insights/memory-rank.js` 12、`core/tui/palette.js` 12、`web/view.js` 12、`core/ledger.js` 11、`src/version.js` 11。
**关键扇出（谁最依赖别人）**：`src/web-server.js` 42、`src/agent.js` 37、`src/cli.js` 34、`src/repl.js` 29、`src/assistant.js` 24、`src/tui.js` 22。

**超过 350 行且值得关注的文件（实测）**：
`test/verify.js` 26,068；`web/style.css` 5,068；`web/app.js` 4,886；`src/agent.js` 4,614；`src/web-server.js` 3,227；`src/cli.js` 1,315；`web/panel.js` 1,251；`src/tui.js` 1,237；`src/repl.js` 1,195；`web/index.html` 1,012；`src/mcp.js` 767；`web/view.js` 740；`src/tools.js` 733；`src/cron.js` 720；`src/voice.js` 669；`src/web.js` 645；`src/assistant.js` 555；`src/acp.js` 515；`web/provider.js` 514；`web/cron-modal.js` 506；`mcp/_lib/sessions.mjs` 485；`core/ledger.js` 475；`core/advisor.js` 456；`src/extensions.js` 404；`core/goal.js` 400；`core/ledger-render.js` 400；`src/acp-stdio.js` 388。

### 2.3 核心数据流

**① 一轮对话（所有宿主共用 `Agent.send()`，`src/agent.js:3722–4567`，846 行 / 100 条顶层语句）**

```mermaid
sequenceDiagram
  participant H as 宿主（CLI/TUI/Web/Assistant/Cron）
  participant A as Agent
  participant P as Provider/模型
  participant T as 工具流水线
  participant S as Session(JSONL)/账本
  H->>A: send(text, {media, contextBlock})
  A->>A: 前置闸门：abort / 熔断暂停 / 配额恢复 / 目标预算
  A->>A: UserPromptSubmit 内置钩子 + 外部钩子 → 记忆写入/阻断/上下文注入
  A->>A: 点名扩展 → syncSystem(true) 重建系统提示
  A->>S: ledger: turn_start
  loop 轮次循环（round）
    A->>A: maybeCompact()（阈值/投机压缩/溢出强压）
    A->>P: createMessageStream(requestMessages)
    P-->>A: text / reasoning / tool_use 流
    A->>S: ledger: model_request / model_response
    alt 有 tool_use
      A->>T: runToolBatch()（只读并行，写操作串行/受控）
      T-->>A: tool_result（大结果归档→路径+摘要）
      A->>S: appendMessage(tool_result) + ledger: tool_call / tool_result
    end
    A->>A: 预算提醒 / 收尾 wrapUp / 目标结算 / 后台子代理通知
  end
  A->>S: appendMessage + ledger: turn_end（用量/费用/endReason）
  A-->>H: 返回本轮结果与 endReason
```

**② 工具调用边界（ADR 0012 落地形态）**
`内置守卫/policy` + `外部 PreToolUse 钩子` → `core/tool-pipeline.mergePreDecisions()`（`deny > ask > allow`，带来源）→ `src/permissions.authorize()`（模式/只读元数据/`ask`）→ `executeTool(name,input,ctx)` 查 `TOOL_BY_NAME` → 大结果 `archiveToolResult` → `PostToolUse` 钩子（`block` / `replaceOutput`）→ `tool_result` 回灌上下文。`caller` 与 `guard` 的判定是纯函数，`src/permissions.js` 以依赖注入方式把 registry 的 `readOnly` 喂给 `core/permissions.js`。

**③ 扩展装配（`src/runtime.js:25` `createRuntime`）**
插件加载 → 三层 MCP 合并（项目内置 `<` 插件 `<` `~/.geini/mcp.json`，后层可覆盖或墓碑禁用）→ `createExtensionRegistry`（只建目录清单，**不读 SKILL.md 正文、不拉起 MCP 进程**；技能与 MCP 默认全关）→ `ExtensionRegistry.bindTools(extraTools)` 把 `Skill` / 扩展元工具 `registerTool` 进全局表 → hooks 合并（共享 `<` 本地 `<` 插件）→ 装载记忆。运行时关闭 `shutdownRuntime()` 关闭 MCP 客户端并从 `TOOL_BY_NAME` 按对象身份移除自己注册的工具。

**④ Web 宿主与前端协议**
浏览器只依赖 `/api/*` 与 SSE（事件名唯一来源 `core/protocol.js` 的 `WEB_EVENTS`，共 18 类）。`web-server.js` 在 `state.tasks` 里维护每个会话的运行任务（`MAX_RUNNING_TASKS = 4`），每个任务一个 `Agent`；SSE 订阅与任务生命周期解耦（切页不杀任务）。`web/` 侧目前 34 个原生 ES 模块中 `app.js` 是单页状态机（`state` 对象 + 203 个顶层函数 + DOM 事件绑定），`index.html` 以 `<script type="module" src="/app.js">` 加载。

**⑤ 持久化与审计**
`~/.geini/`（全局配置、跨项目记忆、会话、cron、插件/技能目录）与 `<workspace>/.geini/`（项目状态、项目记忆、产物）。会话是 append-only JSONL；每轮 `ledger` 事件与消息同文件追加（`Session.append`）。`insights` 从账本聚合效率/失败/习惯报告（只含计数、工具名、相对路径、归一化错误签名）。子代理没有自己的会话，向父会话账本写 `subagent_start/end`（含 trace / usage / endReason / cost）。

### 2.4 接口边界（契约载体与评价）

| # | 边界 | 契约载体 | 现状评价 | 风险点 |
|---|---|---|---|---|
| B1 | 宿主 ↔ `Agent` | 构造函数选项（`config/cwd/output/ask/askChoice/session/mode/runtime/allowedTools/events/signal/unattended/unattendedGrant/budgetLedger/sandbox…`，构造体 187 行）+ `send()/abort()/interject()/setGoal()` 等 | 选项已达 24 个，隐式依赖多；但有 788 用例覆盖、所有宿主走同一入口 | 新增能力继续加构造参数 → 构造器膨胀；`send()` 夹带宿主相关分支 |
| B2 | `core/` ↔ `src/` | `export *` shim + 逐文件显式导入；`core` 禁止 `node:*`/`process` | **有机器校验**，实测零违规；唯一循环在 core/tui 内部 | 例外少但存在：`src/permissions.js` 注入 registry 元数据是正确范例，其他新能力应照此注入而非让 core 反向 import |
| B3 | `src/` ↔ `web/` | HTTP `/api/*` JSON + SSE `WEB_EVENTS`（`core/protocol.js`）+ `/core/*` 静态文件 | 事件名集中冻结；无版本号；token 通过 `Authorization: Bearer` 或 `?token=` | 56 条 method+path 路由写在 60 个 `if` 分支里（1548–3146 行），最长单块 93 行；契约散落，缺少路由表/OpenAPI 之类清单 |
| B4 | `runtime` ↔ 工具 | `TOOL_BY_NAME`（模块级 `Map`）、`registerTool()`（同名不同定义抛错）、`toolDefinitions()` / `toolIndexForm()` | 全局可变单例；`shutdownRuntime` / `ExtensionRegistry.removeTool` 靠身份检查避免误删 | 同进程两个 runtime 想注册同名不同定义的工具会抛错（已复现）；测试需手工清理 |
| B5 | `Agent` ↔ 模型协议 | `core/client.js` + `core/providers/*`（5 协议）+ `src/llm.js` 包一层媒体预处理 | 纯请求/响应变换在 core；网络与媒体缓存在 src；用注入的 `client` 支持 mock | `requestMessages()` / 压缩 overhead 估算与 provider 细节有耦合（同文件内） |
| B6 | 扩展面 | 技能目录 + MCP 三层配置 + 插件（hooks / commands / mcpServers / extraSkillDirs）+ 5 类钩子 + `allowedTools` | 分层优先级清楚；默认关闭 + 点名开启有 ledger `injection` 快照可审计 | 注册进全局工具表（见 B4）；扩展启停/重扫依赖 `activeRuntime` 单例（`web-server.js`） |
| B7 | ACP | `src/acp.js`（服务端）+ `src/acp-stdio.js` + `src/acp-stdio-client.js` + `acp-runners.js` | 闸门明确：ACP 不提供高权限授权 | 长内容落盘摘要与主循环边界未在本轮复核 |
| B8 | 持久化格式 | `core/session/format.js`、`core/session/events.js`、`LEDGER_FEATURES`、`memory-rank` 文本格式、`cron.json`、`state.json` | 有版本/兼容处理（`compactCheckpointProblem`、`LEDGER_FEATURES` 特性探测） | 账本/会话 schema 演进靠特性探测而非显式版本迁移；升级记忆格式需兼容旧数据 |

### 2.5 扩展点清单

| 扩展点 | 机制 | 默认 | 新增一个要改哪里 |
|---|---|---|---|
| 工具 | `registerTool(def)` + `TOOL_BY_NAME`；`readOnly` 元数据参与权限判定 | 内置常驻 | 新模块导出 `create*Tool()`，在 `src/runtime.js` 或宿主注册；注意全局表冲突 |
| 技能 | `<cwd>/skills`（若存在）→ `~/.geini/skills` → `~/.agents/skills` → 插件附加目录；索引常驻 + 按需展开 | **关**，点名/开关开启 | 放 `SKILL.md` 即可；`extensions` 注册表管理启停 |
| MCP | 项目 `mcp/*.mjs` < 插件 `mcpServers` < `~/.geini/mcp.json`；`null`/`disabled` 墓碑 | **关**，点名/开关开启 | 放 `mcp/<name>.mjs`（`_` 前缀不被发现）或写 `mcp.json` |
| 插件 | `~/.geini/plugins/*/plugin.json`（hooks、commands、mcpServers、extraSkillDirs） | 启动加载定义，能力默认关 | 新建插件目录 |
| 钩子 | 5 事件：`SessionStart` / `UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `Stop`；支持 `block` / `context` / `replaceOutput` / `enableMcp` / `enableSkills` | 按配置 | 写 hooks 配置或插件 hooks |
| 模型协议 | `core/client.js` 按 `config.provider` 分发到 `core/providers/{anthropic,openai,responses,dashscope,zai-agent}.js` | — | 新增 provider 文件 + 注册 + `PROVIDERS` 列表 |
| 子代理画像 / 助理 | `core/assistant/registry.js`、`assistant-config.js`、`resolveSubagentProfile` | — | 改配置/注册表 |
| ACP runner | `acp-runners.js` 读取配置，`acp` / `verify` 工具使用 | 按配置 | 加 runner 配置 |
| 定时任务 | `src/cron*.js`；每 job 可配 `unattendedApproval` | — | 创建 job（CLI/工具/Web） |
| 命令/斜杠命令 | 插件 commands + `core/commands.js` 元数据 | — | 注册命令定义 |
| 观察/审计消费者 | `ledgerSink`（函数注入）+ 会话 JSONL `ledger` 事件 + `insights` | 默认写会话 | 宿主注入 `ledgerSink`（子代理即用此法） |

**不是扩展点（有意固定）**：`Agent.send()` 的循环骨架与压缩/目标/预算顺序、工具两段决策点、权限模式集合、`core/protocol.js` 事件名。这些是行为的语义所在，改动应走设计而非插件。

### 2.6 非目标（Non-goals）

来自 README「当前边界」、ADR 0001、AGENTS.md 与本次评审：

1. 不引入任何运行时第三方依赖（含 OTel SDK、图编排框架、向量库客户端、前端框架）。
2. 不做多租户云平台/集中式服务端；`geini web` 是本地或单机远端的宿主适配器，不是 SaaS。
3. 不提供 OS 级沙箱：权限门与 `Verify` 只读是合作式门禁，严格隔离靠副本/容器/低权限账号（参考集 H2「如实声明信任边界」）。
4. 不重写为 CodeAct/REPL 行动范式；现有 JSON 工具调用 + 工具索引 + 前缀缓存稳定，重写会破坏权限流水线与审计证据链。
5. 不在近期做「每超步持久化 + pending writes 重放」的全量 durable 执行引擎；仅在确认真实崩溃恢复需求后做轮次/工具批次级检查点。
6. 不做云端记忆图谱/嵌入检索；记忆检索保持确定性、离线、可解释。
7. 不为 `web/` 引入构建链和组件框架；保持原生 ESM。
8. 不把 `AGENTS.md` 交给智能体自动改写（其维护权在人）。

---

## 3. 评审发现（证据与分级）

### 3.1 值得保持的资产（不要动）

1. **双端 core + 注入式适配**（ADR 0001）：`core` 0 个 `node:` 导入、0 个反向依赖；16 个 shim 由测试保证与 core 同实现。
2. **权限与无人值守闸门**：宿主表 + `assertModeForHost` + `unattendedGrant` 逐层传递 + 账本留痕，并有「枚举所有 `new Agent(` 宿主」的守卫用例——这是同类项目（参考集 C1/C2、H1/H2）里少见的完整度。
3. **上下文治理**：F002 的 G01–G22 已落地，压缩摘要分区模板 + 账本确定性产物 + 锚定迭代 + 投机压缩 + 尾部 token 预算 + `ToolSearch` 索引形态，直接对应参考集 F1/F2/F4、E10。
4. **append-only 会话 + 账本 + insights 数据飞轮**：参考集 I 组（可观测）里强调的 run 级追踪，本项目以本地 JSONL 形式自洽实现，且子代理 trace/usage/cost 已归因（F002 G02/G03）。
5. **零依赖 + 可复现基准**：`node test/bench.mjs` 启动 61–71 ms；`dep-health` 可重复。

### 3.2 问题与风险清单

| ID | 级别 | 问题 | 证据（实测/静态） | 影响 |
|---|---|---|---|---|
| R1 | P0 | **巨型单元**：Agent / Web 宿主 / 前端单页 / 测试单片 | `agent.js` 4614 行 95 方法，`send()` 846 行、触及 78 个成员、19 类 ledger 事件；`web-server.js` 3227 行、60 个路由 if、最长块 93 行；`web/app.js` 4886 行、203 顶层函数；`test/verify.js` 26068 行 / 65s | 改动冲突、评审难、单点回归面大、上下文成本高 |
| R2 | P0 | **唯一循环依赖** | `core/tui/frame.js:12` 引 `progress.js`；`core/tui/progress.js:5` 引 `frame.js` 的 `formatDuration`（定义在 `frame.js:37`）；全图 681 边仅此 1 环 | 破坏「core 依赖为 DAG」的隐含假设；E11y 之外也会阻碍把 TUI 渲染子集单独抽出 |
| R3 | P1 | **全局可变工具注册表** | `src/tools.js:692` `export const TOOL_BY_NAME = new Map(...)`；`registerTool`（694）同名不同定义抛错；`runtime.js:58`、`extensions.js:57/52`、`assistant.js:62` 直接写入；`shutdownRuntime`（86）按名删除。PoC：注册 `__poc_tool` 后第二次注册直接抛 `Tool already registered with a different definition` | 同进程多 runtime/多工作区/并行测试隔离受限；当前 Web 单共享 runtime 所以未爆 |
| R4 | P1 | **约束文档漂移 + 缺结构守卫** | `AGENTS.md:32`：`agent.js 1038`（实际 4614）、`web-server.js 1835`（3227）、`cli 779`（1315）、`tui 659`（1237）、`repl 813`（1195）、`tools 514`（733）、`mcp 643`（767）、`acp 409`（515）、`ledger-render 351`（400）；`extensions 404`（404，未变）、`acp-stdio 367`（388）；另有一批新超限文件未列。现有守卫只覆盖 core 纯净性、shim 等价、权限宿主 | 新人和智能体会按过期清单判断「既有超限」；规模与边界继续腐化无人报警 |
| R5 | P1 | **Android/Termux 路线冲突** | `docs/android.md:11–30` 推荐「WebView + 本机/局域网 Node 宿主（Capacitor 壳）」；既有产品约束是「拒绝 Capacitor WebView 壳 + 本机/局域网 Node 宿主，要求打包部署到 Android Termux 独立运行」 | 影响 `web/` 静态资源加载方式、宿主启动路径、`node:sqlite` 等内置模块可用性；两条路线不能同时当默认 |
| R6 | P2 | **记忆检索语义上限** | `core/insights/memory-rank.js` `scoreEntry`：`3×queryOverlap + 0.8×recency + lesson/pin 加权`，无 IDF、无文档长度归一、无写入重要性、无实体、无失效时间线。合成 PoC：短条目 #0 与冗长条目 #1 同分 1.532；BM25 原型给出 0.865 vs 0.482 | 长而泛的旧笔记可能与短而准的约束同权；仅影响记忆注入质量，不影响正确性 |
| R7 | P2 | **观测性缺标准出口** | 账本是自研 JSONL + `insights` 聚合；无 span/run_id 关联导出到 OTel 兼容格式 | 外部评估/可视化需二次适配；本地审计闭环本身已够用 |
| R8 | P2 | **Web 路由与前端域不可独立定位** | 56 个 method+path 路由在 60 个分支里顺序匹配；无重复 `(method, path)`，4 个特殊分支（`/`、`/index.html`、`/timeline`、`/core/*`）；前端 `state` 为模块内单例，203 个顶层函数共享 | 新端点/新面板需在大文件里插入，冲突率高；但协议层 `WEB_EVENTS` 已解耦，机械拆分可行 |
| R9 | P2 | **测试单片** | `verify.js` 26,068 行、1.17 MB，`check()` 仅 20 行定义在 376 行；无过滤参数，单跑 65s；多个域共用一个临时 `root` 与顺序状态 | 小改动也要等全量；难以按域并行/分派；新手读测试成本高 |
| R10 | P2 | **恢复粒度只到「中断修复」** | `core/session/repair.js` 把未完成的 `tool_use` 补成 `is_error: "执行中断"`；无工具批次重放/幂等续跑 | 崩溃/中断后需要重跑未完成工具；当前属可接受折中，是否升级取决于场景（待确认） |

### 3.3 参考集模式对照（只列差异最大的）

| 参考模式 | 本项目现状 | 结论 |
|---|---|---|
| F1 结构化摘要、F4 大结果转文件 | 已有（F002 G06/G07、`archiveToolResult`） | 保持，不重复投入 |
| A4 预算制优雅降级 | 已有（`wrapUp`、`budgetBreaker`、`budgetLedger`、`turnTokenBudget/turnTimeBudget`） | 保持 |
| C2 工具级 `requires_approval` 字段 | 部分：靠 `readOnly` 元数据 + 会话 mode + `allowedTools`；无单工具审批声明 | 暂不需要；如需要，扩展 `Tool` 定义并进 `tool-pipeline` 即可 |
| E5 去重、E1 三因子 | 部分：去重已有；三因子只有「词重叠 + 时间衰减」两项且无重要性分 | 见 O7（BM25 + 重要性 + 失效） |
| E3/E4 双时间轴与矛盾失效 | 仅 `memory-conflict.js` 极性冲突候选（人工裁决），无 `valid_at/invalid_at/superseded_by` | 可作为 O7 的第二阶段，需格式兼容评估 |
| B1/B4 检查点每步落盘 + partial checkpoint | 无重放；会话 append-only 提供「轨迹落盘」（B5）；压缩 checkpoint 仅元数据 | 见 O8（先确认需求） |
| I1/I2 OTel 原生、类型化 span | 自研账本；无标准导出 | 见 O9（可选适配器） |
| D5 能力包 | 已有 ExtensionRegistry（技能/MCP/插件开关），但工具注册是全局单例 | 用「runtime 实例注册表」补齐边界（O3） |

---

## 4. 目标架构设计

### 4.1 设计原则

1. **保留双端 core，不做重写**：`core/` 平台无关 + `src/` 适配 + `web/` 只读 `/core/*` 是已经证明可持续的主干（788 用例、零依赖、Android 可移植前提）。
2. **把隐式端口显式化**：Agent 需要的五类依赖（模型、工具、审批、事件/账本、存储）以对象注入，先在文档和类型注释层面命名端口，再逐步在构造器里收口，而不是一次性大改。
3. **宿主轻薄、组合根唯一**：每个宿主只做参数解析、宿主闸门、`createRuntime` 装配、把 `Agent` 事件映射为本地输出（终端/SSE/ACP JSON-RPC）。
4. **默认关闭、最小权限、可审计**：扩展默认关；无人值守默认收紧；每个决策带来源进账本。
5. **结构可验证**：把「不许反向依赖 / 不许成环 / 文件规模只减不增 / 文档数字与代码一致」写成机器检查，替代口头约定。

### 4.2 目标分层图

```mermaid
flowchart LR
  subgraph H["宿主适配器（src/hosts 或现有宿主文件，保持薄）"]
    CLI["cli / repl / tui"]
    WEBH["web-server（HTTP 外壳 + 路由表 src/web-routes/*）"]
    OTHERS["assistant / cron / acp / digest"]
  end
  subgraph P["端口（显式契约，文档 + 工厂函数）"]
    MP["ModelPort<br/>createClient"]
    TP["ToolRegistry<br/>defs / execute / register"]
    AP["ApprovalPort<br/>ask / askChoice / authorize"]
    EP["EventPort<br/>events / ledgerSink / WEB_EVENTS"]
    SP["StorePort<br/>Session / memory / cron / config"]
  end
  subgraph APP["应用内核（src/agent* 拆分后 + 现有服务）"]
    A1["Agent 编排器（保留 send 入口）"]
    A2["turn-gates · prompt-builder · request-runner"]
    A3["tool-turn（runTool/Batch/archive）· context-compactor"]
    A4["subagent-coordinator · goal-coordinator · advisor-coordinator"]
    RT["runtime（每次 createRuntime 返回独立 ToolRegistry）"]
  end
  subgraph C["core/ 纯内核（无 IO，DAG 无环）"]
    C1["permissions · tool-pipeline · protocol · question"]
    C2["compact · goal · budget · ledger · insights · memory-rank"]
    C3["providers · sse · tui/* · mermaid/* · text/*"]
  end
  subgraph W["web/ 原生 ESM（按域拆模块：state / api / voice / cron / panel / provider / timeline）"]
  end
  subgraph G["结构守卫（scripts/arch-check.mjs + test/arch.test）"]
  end
  CLI --> A1
  WEBH --> A1
  OTHERS --> A1
  WEBH <-->|"/api/* + SSE"| W
  A1 --> MP & TP & AP & EP & SP
  A2 --> C2
  RT --> TP
  A3 --> C1
  MP --> C3
  G -.校验.-> H & APP & C & W
```

### 4.3 目标模块职责划分

| 目标单元 | 现状来源 | 目标职责 | 边界规则 |
|---|---|---|---|
| `core/*` | 114 文件 | 不变：纯函数、纯数据变换、协议常量、渲染/解析/评分 | 不得 import `node:*` / `src` / `web`；**无环**；新文件 ≤350 行 |
| `src/agent.js`（编排器） | 现有 4614 行 | 仅保留 `Agent` 状态、`send()` 主流程编排、对外接口（`send/abort/interject/setGoal`） | 阶段实现下沉到协作者；构造器选项收敛为 `ports` 对象（向后兼容旧字段） |
| `src/agent/turn-gates.js`（或 `agent-gates.js`） | `send()` 前 120 行 + `checkBreakerPause/checkUsageRecovery/checkGoalBudget` | 轮前准入判定（纯判定 + 注入依赖） | 不碰工具/模型；返回拒绝原因或 null |
| `src/agent/request-runner.js` | `send()` 内模型请求/流式/重试/溢出兜底段 + `createBoundedStream` | 单次模型请求生命周期、流式事件、usage 记账钩子 | 只依赖 ModelPort + EventPort |
| `src/agent/tool-turn.js` | `runTool` / `runToolWithPreview` / `runToolBatch` / `archiveToolResult`（约 600 行） | 工具批次调度（只读并行上限）、权限/钩子流水线调用、大结果归档 | 只依赖 ToolRegistry + ApprovalPort + 归档器 |
| `src/agent/context-compactor.js` | `maybeCompact` / `startSpeculativeCompaction` / `adoptSpeculativeCompaction` / `applyCompaction` / `summarizeOlder` / `decorateSummary`（约 420 行） | 压缩计划、投机缓存、摘要锚定、checkpoint 元数据 | 纯决策在 `core/compact.js`，本模块只做 IO 编排 |
| `src/agent/subagent-coordinator.js` | `spawnSubAgent` / `appendSubAgent` / `startBackground*` / `manageSubagents` / `persist/restore`（约 700 行） | 子代理生命周期、预算树、trace 汇总 | 只通过 `createSubagentAgent` 工厂建子 Agent |
| `src/agent/goal-coordinator.js` | `setGoal/createGoal/proposeGoalPatch/.../settleGoalTurn`（约 160 行） | 目标状态机与账本落盘 | 依赖 StorePort |
| `src/web-routes/*.js` + `web-server.js` | 现有 3227 行 | `web-server.js` 保留 listen/auth/static/task 表/SSE；路由表 `{ method, path, handler }` 按域分组（config、model、voice、cron、acp、session、extensions、fs、chat、task） | 路由 handler 只接收 `(ctx, req, res, params)`；不得直接 `new Agent`（走 task 工厂） |
| `src/tool-registry.js` | `tools.js` 的 `TOOL_BY_NAME`/`registerTool` | `createToolRegistry()` 实例：`register/remove/get/definitions/indexForm`；`createRuntime` 返回自己的 registry；内置表作为默认 registry | 全局 `TOOL_BY_NAME` 保留为向后兼容只读视图（或标记 deprecated），不再被 runtime 写入 |
| `web/<domain>.js` | `web/app.js` 4886 行 | 保留 `app.js` 为装配入口；按域拆 `voice.js`（已存在）、`cron-pane.js`（已存在）、`dock`、`timeline-view.js` 等已有半独立模块，共享状态放 `state.js` | 每模块显式 import；不引入打包器 |
| `scripts/arch-check.mjs` | 新增 | 生成/校验依赖图：分层违规、环、新增文件行数、超限清单与 `AGENTS.md` 对照、shim 覆盖率 | 退出码可用于 CI；`--json` 输出供人看 |
| `test/harness.mjs` + `test/suites/*.js` | `test/verify.js` | 抽出 20 行 `check()` 与临时根，按域拆套件，聚合入口保持 `node test/verify.js` 行为不变 | 不改变测试语义与总量 |

### 4.4 接口边界契约（显式端口）

| 端口 | 契约（现状对应） | 目标收口动作 |
|---|---|---|
| ModelPort | `createClient(config)` → `{ createMessage, createMessageStream, mock }`（`core/client.js` + `src/llm.js` 媒体包装） | 文档化为 `ports.model`；请求构造/流解析留在 core；`request-runner` 不直接读 `config.provider` |
| ToolRegistry | `toolDefinitions()/executeTool()/registerTool()` + `TOOL_BY_NAME` | 改为实例：`createToolRegistry()`；`ctx.registry` 传递；`permissions` 的 `isReadOnlyTool` 从 registry 注入（沿用现有做法） |
| ApprovalPort | `ask` / `askChoice` 回调 + `core/permissions.authorize` + 宿主 `assertModeForHost` | 保持；新增「工具声明字段」时直接进 `tool-pipeline` 的 pre 决策输入 |
| EventPort | `events` 回调（Web 的 18 类 `WEB_EVENTS`）+ `ledgerSink` + `Session.append({type:'ledger'})` | 统一为 `emit(event, data)` + `ledger(event, data)` 两通道；为 OTel 导出留适配器（见 O9） |
| StorePort | `Session`（load/append/appendMessage/resumeWithProduced）、`memory.js`、`cron.js`、`config.js`、`artifacts.js` | 以现有函数为契约；只把「Agent 内部直接读写文件的地方」收敛进 StorePort，禁止在 `src/agent/*` 子模块里再直接 `node:fs`（除归档器） |

### 4.5 备选架构对比

| 方案 | 做法 | 满足零依赖/离线/Android | 改动风险 | 收益 | 周期（估） | 结论 |
|---|---|---|---|---|---|---|
| **A 现状巩固（基线）** | 保持现有分层，只加结构守卫、清循环、刷新文档、局部抽取 | ✅ | 极低 | 中（阻止腐化、恢复约束可信度） | 0.5–1 人日 | **立即采纳**（P0） |
| **B 六边形/端口化渐进版** | 在 A 之上：显式 5 个端口、ToolRegistry 实例化、Agent 阶段协作者、Web 路由表 | ✅ | 中（分步、每步 788 用例回归） | 高（可测性、多 runtime、独立演进宿主/前端） | 3–5 人日 | **推荐主路线**（P1） |
| C 图编排/durable 引擎自研（LangGraph/Pydantic 风格） | 把 `send()` 改成超步图 + 每步检查点 + interrupt 重放 | ✅（自研也可零依赖）但复杂度高 | 高（重写主循环，权限/压缩/目标顺序语义需重建） | 中高（崩溃恢复、人审中断跨会话） | 2–4 周 | **暂不**；只借 B1/B4 的检查点语义做轮次级增量（O8） |
| D 插件微内核 / capability 包 | 把工具、提示段、钩子打包成可装卸能力单元（参考集 D5） | ✅ | 中高 | 中（扩展现已够用） | 1–2 周 | 暂不；用 ExtensionRegistry 现状 + 端口化即可覆盖 |
| E 平台化/服务端拆分/前端框架 | Web 服务拆服务 + React/Vue + 构建链 | ❌ 与零依赖、离线、Termux 冲突 | 高 | 低（当前单机场景无收益） | — | 否决 |

**取舍依据**：A+B 直接命中本次实测到的 4 个 P0/P1 问题（R1–R4），且每一步都能用现有 788 用例与结构守卫验证；C 的价值（跨进程断点续跑）当前没有被确认为真实需求（R10 已标注待确认），投入产出比不成立；E 违反硬约束。

### 4.6 建议 ADR（提议，待确认后落 `docs/decisions/`）

**ADR-A：维持双端 `core/`+`src/` 分层，不引入图编排/持久化引擎**
- 背景：`send()` 单体大、恢复粒度浅，但 788 用例与零依赖约束稳定。
- 决策：保留现有分层与主循环骨架；用端口化与阶段协作者改善可维护性；不引入 LangGraph/Temporal 类引擎。
- 备选：现状不动（腐化）；图编排重写（风险高、需求未证）。
- 后果：崩溃恢复仅到「中断修复」；如后续确认需要重放，只增量加轮次 checkpoint 事件，不改外部接口。
- 验证：`node test/verify.js` 全绿；`scripts/arch-check.mjs` 无违规。

**ADR-B：工具注册表从模块单例改为 runtime 实例**
- 背景：`TOOL_BY_NAME` 被 4 处写入（runtime/extensions/assistant/tools 自身），同名不同定义冲突已复现。
- 决策：`createToolRegistry()` 实例经 `ctx.registry` 传给 `executeTool`、`permissions` 适配器与 `Agent`；`createRuntime` 返回独立 registry；全局表仅服务旧导入。
- 备选：现状 + 加锁/命名空间前缀（治标）；每 runtime 独立进程（部署重）。
- 后果：短期需改 `executeTool` 调用点与测试夹具；长期同进程多工作区成为可能。

**ADR-C：结构守卫进测试**
- 背景：只有一个环、一处全局单例、一份过期清单都是「没守卫」的结果。
- 决策：新增 `scripts/arch-check.mjs`（或直接并入 `test/verify.js` 的 3 条用例）：core 纯净性（已有）+ 分层反向依赖 0 + 环 0 + 文件规模棘轮（超限文件只允许变小，新增 ≤350）+ 超限表与 `AGENTS.md` 一致性提示（仅告警，改文档由人做）。
- 后果：每次改结构都在 `verify` 里可见；不会自动修改 `AGENTS.md`。

**ADR-D：记忆检索升级为 BM25 + 重要性 + 失效标记（先 PoC 后启用）**
- 背景：`scoreEntry` 无 IDF/长度归一（PoC 同分 1.532 vs BM25 0.865/0.482）。
- 决策：先做离线评测与格式兼容验证；通过后默认在 `core/insights/memory-rank.js` 提供 `mode` 开关，旧打分保留回退。
- 后果：中文二元组分词保持不变；需要真实/合成评测集与回滚开关。

### 4.7 风险与缓解

| 风险 | 触发条件 | 缓解 |
|---|---|---|
| 抽取 `send()` 时改变边界行为（压缩时机、目标预算、钩子顺序） | 一次挪动过多语句 | 先抽「无状态纯 helper」与「以显式参数返回」的阶段函数，每次只搬一段；每段前后跑 788 用例；补齐 characterization 用例（详见 §5 H2） |
| 工具注册表实例化破坏权限注入 | 忘记把 registry 传给 `isReadOnlyTool` | `permissions` 适配器保持注入方式；新增用例「registry 隔离」+ 「readOnly 元数据来自本 registry」 |
| Web 路由表化改变匹配顺序/鉴权 | 顺序匹配语义被表覆盖 | 路由键唯一性已实测无重复；保留 4 个特殊分支；用现有 `web:` 54+32 条用例回归 |
| 记忆打分变更导致旧行为回退 | 无评测集 | `mode` 开关 + 离线 fixture；不删旧实现 |
| `AGENTS.md` 过期清单误导后续智能体 | 无人更新 | 报告与 `arch-check --json` 输出给维护者；遵守「智能体不改 AGENTS.md」约定 |
| Android 路线摇摆 | 两条路线混用 | 在 §6.3 列为待确认；确认前不基于 Capacitor 假设新增耦合 |

---

## 5. 优化空间调研（候选方案、成本风险、依据、验证方式）

**调研问题**：在保持「零运行时依赖、Node ≥ 22 纯 ESM、`core/` 平台无关、788 个现有用例全绿」的前提下，geini-work 还有哪些值得做的优化，如何低风险落地？

### 5.1 候选清单总表

| ID | 优化项 | 适用条件 | 成本（估） | 风险 | 资料依据（参考集 / 本项目证据） | 验证方式 | 结论 |
|---|---|---|---|---|---|---|---|
| O1 | 结构守卫 + 文档同步 | 任何时候 | 0.5 人日 | 极低 | 参考集无对应（工程治理）；本项目：R2/R4 实测 | `node scripts/arch-check.mjs` 退出码 0；加入 `npm run verify` | **P0 推荐** |
| O2 | 消除 `frame↔progress` 循环 | 无前提 | 0.2 人日 | 极低 | 实测 681 边唯一环；`progress.js:5` 只取 `formatDuration` | **已执行原型**（临时拷贝 core 改动后 115 文件 0 环，导入与导出正常）+ `node test/verify.js` | **P0 推荐** |
| O3 | 工具注册表 runtime 实例化 | 若目标含同进程多 runtime/多工作区 | 1–1.5 人日 | 中 | R3 PoC：同名不同定义抛错、全局 Map；参考集 D5（能力包可装卸） | 新增用例「两个 registry 互不影响」「shutdown 不移除别人工具」；`verify` 全绿 | **P1 推荐**（若单 runtime 是永久定位可降级） |
| O4 | `Agent.send()` 阶段抽取 | 长期维护诉求 | 1.5–2.5 人日 | 中 | `send` 846 行 / 78 成员；参考集 A2（三节点固定图）、B5（轨迹落盘已有） | 每步 `verify` 全绿；新增 characterization 用例（mock 模型脚本断言事件顺序） | **P1 推荐（分步）** |
| O5 | Web 路由表化 | 继续加端点 | 1 人日 | 中低 | 56 条 method+path 路由 / 44 路径、键无重复、4 个特殊分支（实测） | 现有 `web:` 用例回归 + 路由清单快照测试 | **P1 推荐** |
| O6 | `web/app.js` 按域拆模块 | 前端继续演进 | 1–2 人日 | 中（无单测覆盖 UI） | 4886 行 / 203 顶层函数 / 已有 `type="module"`；已有 `web/voice.js`、`web/cron-pane.js` 等先例 | `installDom` 夹具 + 手测关键流程（发消息/语音/定时/面板） | **P1 备选（低优先）** |
| O7 | 记忆检索 BM25 + 重要性 + 失效 | 记忆条数增长、误召回有反馈 | 0.5 人日 PoC + 1 人日实现 | 中 | R6；参考集 E1（三因子）、E7（三信号+explain）、E3/E4（时间线）；**已执行 BM25 合成 PoC**（区分长短条目） | 合成 fixture + 真实会话记忆离线评测（待补）；`mode` 开关可回退；`verify` 全绿 | **P2：先评测** |
| O8 | 轮次/工具批次级检查点与重放 | 确有崩溃恢复/长任务续跑需求 | 2–3 人日 | 中高 | 参考集 B1/B4；现状 `repairInterruptedToolUses` 只做中断标注 | 设计事件格式（session 追加 `checkpoint`）+ 故障注入测试（杀进程后 resume 不重跑已完成工具） | **P2：待确认需求** |
| O9 | 账本 → OTel 兼容 trace 导出适配 | 有外部观测/评估接入 | 1 人日 | 低 | 参考集 I1/I2/I6；R7 | 导出 JSONL→OTLP/JSON 映射单测；不改主路径 | **暂缓** |
| O10 | `test/verify.js` 按域拆分 + 过滤 | 测试继续增长 | 1 人日 | 低中 | R9：26068 行 / 65s / 单 `check()`；735 条用例、129 个不同前缀（tui 74、web ui 54、assistant 39、agent 37…） | 拆后总用例数与结果不变；`node test/verify.js` 入口兼容 | **P2** |
| — | CodeAct/REPL 重写（D1/D2） | 工具组合爆炸到 50+ | 数周 | 高 | 参考集 D1/D2 适用于高频组合；本项目工具以文件/命令为主且审计/权限流水线依赖 JSON 工具调用 | — | **不采纳** |
| — | 引入外部 durable/图引擎（B2） | 需要跨进程恢复 | 高 | 高 | 违反零依赖；参考集 B2 明确适配企业引擎的场景 | — | **不采纳** |
| — | 向量/图记忆库（E7 语义、LightRAG/Graphiti 整套） | 需要语义召回 | 高 | 高 | 离线零依赖不可行；参考集 7.2 场景 4/5 也建议按数据形态选型 | — | **不采纳** |
| — | 前端框架/构建链 | — | 高 | 高 | 违反零依赖与离线/Android 路线 | — | **不采纳** |
| — | 运行时依赖 OTel SDK | — | 中 | 高 | 违反零依赖；以 O9 适配器替代 | — | **不采纳** |

### 5.2 重点候选的可行性细节

**O2 消除循环依赖（已执行原型）**
- 事实：`core/tui/progress.js:5` `import { formatDuration } from './frame.js'`；`core/tui/frame.js:12` 从 `progress.js` 导入 3 个渲染函数；`formatDuration` 定义在 `frame.js:37`。
- 原型（在 `%TEMP%` 复制 `core/`，未改仓库）：把 `formatDuration` 原函数体移到 `core/tui/duration.js`，`frame.js` 改为 `import { formatDuration } from './duration.js'; export { formatDuration }`（保留旧导出），`progress.js` 改从 `./duration.js` 导入。
- 结果：临时 core 115 个文件 **0 环**；`frame.js` 仍能导出 `formatDuration(1234) === '1s'`；`progress.js` 4 个既有导出全部正常。回滚成本：改 3 行。

**O3 工具注册表隔离（已执行复现）**
- 事实：`src/tools.js:692` 导出模块级 `Map`；`registerTool`（694–702）对同名不同定义抛 `Tool already registered with a different definition: <name>`；`runtime.js:58`、`extensions.js:57`（`addTool` 52–60）、`assistant.js:62` 直接写入。
- 复现：注册 `__poc_tool` 定义 A，再注册定义 B → 抛错，表内仍为 A，表为模块级 `Map`（size 26）。
- 影响范围（静态）：当前 Web 宿主只持有一个共享 runtime（`web-server.js:655–661` `activeRuntime`），所以尚未暴露；一旦引入「每工作区一个 runtime」或多会话各自扩展，即触发冲突。
- 设计选项：a) 只加引用计数（治标）；b) `createToolRegistry()` 实例 + `ctx.registry`（推荐，改动集中在 `tools.js`、`runtime.js`、`extensions.js`、`permissions.js`、`agent.js` 的 5 处查找点）；c) 每 runtime 独立子进程（部署重，不取）。

**O4 `Agent.send()` 分阶段（仅静态可行性分析）**
- 量化：`send` 846 行、顶层语句 100 条、`this.` 成员 78 个、账本事件 19 类（`turn_start` / `memory_auto_write` / `sandbox_verdict` / `resume_restate` / `injection` / `breaker_remind` / `round_window_continue` / `model_request` / `context_overflow` / `model_response` / `resume_restate_done` / `completion_gate` / `router_round_budget` / `no_progress` / `workspace_snapshot_degraded` / `workspace_stall` / `goal_restate` / `memory_compact` / `turn_end` 等）。
- 可行边界（低耦合→高耦合）：a) 前置准入判定（熔断/配额/目标预算，纯判定）；b) 系统提示/请求消息组装；c) 模型请求与流式消费；d) 工具批次（已独立为 `runTool`/`runToolBatch`，可整段搬为协作者）；e) 压缩（已独立为 `maybeCompact` 等 7 个方法，合计约 420 行）；f) 目标结算（160 行）。
- 验证缺口：目前 788 用例多在各子系统层，缺「`send()` 事件顺序/拒绝顺序」的 characterization 用例快照。建议先补 3–5 条断言 `turn_start → model_request → model_response → tool_call → tool_result → turn_end` 顺序与「拒绝路径不产生 turn_start」的用例，再动刀。
- 结论：可行、但按「一次只抽一个阶段 + 每步全量回归」推进；不要一次性重排语句。

**O7 记忆检索 BM25 原型（已执行，合成数据）**
- 现状打分（`core/insights/memory-rank.js:74`）：`3×queryOverlap + 0.8×recency + lesson/pin 加权`；`queryOverlap` 以查询 token 数归一，**不惩罚文档长度、不区分 token 稀有度**。
- 合成 4 条记忆、查询「换行 LF 警告 怎么处理」（now=2026-12-23）：
  - 现状：`#3:2.097 #0:1.532 #1:1.532 #2:0.675`（短条目 #0 与含大段赘述的 #1 **同分**）
  - BM25 PoC（`tokenize` 复用、k1=1.2、b=0.75）：`#3:3.519 #0:0.865 #1:0.482 #2:0`（短而准的 #0 高于冗长的 #1）
- 局限：仅 4 条合成样本，不等于真实召回提升；需用真实会话记忆（脱敏）或构造评测集验证；中文分词仍用二元组，BM25 的代价与 `tokenize` 一致（O(n)）。
- 风险控制：保留 `mode` 开关与旧 `scoreEntry`；新增字段（如 `importance`、`superseded_by`）只能追加、不能破坏 `parseMemory` 既有行格式。

**O5 路由表化（静态可判定）**
- 实测：`if (pathname === '…' && method === '…')` 精确路由 56 条、覆盖 44 个路径、`(method, path)` 键无重复；另外 4 个分支是 `/core/*` 静态、`/`+`/index.html`、`/timeline`。最长块 `/api/config POST` 93 行、`/api/session GET` 90 行、`/api/resume POST` 87 行、`/api/extensions GET` 86 行。
- 迁移方法：先写路由表（同一顺序），把每段 `if` 体包成 handler，最后删除原分支；顺序保留即行为等价。`emit(task, E.*)` 已使用 18 类协议常量，无需改前端。

**O8 检查点（仅设计，未实现）**
- 参考集 B1/B4 语义：每完成一个工具批次就追加 `{type:'checkpoint', turn, round, completedToolUseIds, messagesVersion}`；`resumeWithProduced` 时如果最后一条 assistant 消息含 `tool_use`，对已完成 id 直接填既有 `tool_result`，只对未完成者按现有 `repairInterruptedToolUses` 标「执行中断」或按开关重放。
- 代价：会话格式新增事件类型（追加式，旧版本可忽略未知事件）；需要故障注入测试。**待确认是否需要**（见 §6.3）。

---

## 6. 推荐路线、待验证假设与待确认约束

### 6.1 推荐路线（按阶段）

**Phase 0 — 结构化基线（0.5–1 人日，立即可做）**
1. 新增 `scripts/arch-check.mjs`：扫描 import 图，断言 `core` 0 个 `node:`/反向依赖、全图 0 环、新增文件 ≤350 行、既有超限文件只减不增、shim 与 core 同名导出一致；`--report` 打印超限清单对照 `AGENTS.md:32`（**只报告，不自动改 AGENTS.md**）。
2. 落地 O2：`core/tui/duration.js` 提取 `formatDuration`，`frame.js` 重导出保持兼容，`progress.js` 改导入。
3. 将 arch-check 接入 `npm run verify`（或作为 `test/verify.js` 的 3 条 `check`）；由维护者刷新 `AGENTS.md` 文件规模清单与 `docs/performance.md` 基准说明。

**Phase 1 — 边界收口（3–5 人日）**
4. O3：`createToolRegistry()` + `ctx.registry`；`createRuntime` 返回实例注册表；`permissions` 的 `isReadOnlyTool` 改用传入 registry；保留全局表兼容。
5. O5：`web-server.js` 路由表化（先按现有顺序无损抽取，不改任何 handler 逻辑）。
6. O4 第一、二步：抽取 `turn-gates` 与 `request-runner` 两段；先补 3–5 条 `send()` 事件顺序 characterization 用例。
7. 每合并一步跑 `node test/verify.js` + 7 个专项 + `node scripts/arch-check.mjs`。

**Phase 2 — 按证据决策（2–4 人日）**
8. O7：用脱敏的真实记忆条目 + 合成难例做离线评测（指标：命中率@k、人工偏好、注入 token 数）；达标才加 `mode: 'bm25'` 并默认启用，保留回退。
9. O8：向维护者确认崩溃恢复场景；确认则先做检查点事件 + 故障注入用例，不做全量 durable 引擎。
10. O6 / O9 / O10：只在被触摸时顺手做（按 AGENTS.md「不为拆而拆」原则）；其中 O10 可先抽 `check()` 到 `test/harness.mjs` 降低后续拆分成本。

### 6.2 待验证假设（Hypotheses）

| # | 假设 | 验证方式 | 判定标准 | 当前状态 |
|---|---|---|---|---|
| H1 | 把 `formatDuration` 下沉到叶子模块可消除全仓唯一环且不改变行为 | 临时拷贝 core 改动 + 依赖图重扫 + 导入测试 | 0 环；`frame`/`progress` 导出与行为不变；`verify` 全绿 | **已执行原型通过**（临时目录），仓库未改 |
| H2 | `send()` 可按阶段抽成私有方法/协作者，外部接口与事件顺序不变 | 先补 characterization 用例（mock 流式脚本断言 ledger 事件顺序与拒绝路径），逐阶段抽取后回归 | 788 用例 + 新增顺序用例全绿；`send` 长度与 `this.` 触达面下降 | 仅静态分析；需先补用例 |
| H3 | 全局工具注册表在同进程多 runtime 下会冲突 | 已复现同名不同定义抛错；再以双 `createRuntime` 场景复现 | 双 runtime 同名工具第二个注册抛错 | **已复现注册冲突**；双 runtime 端到端未测 |
| H4 | BM25 + 长度归一在真实记忆上优于当前打分，且成本可忽略 | 脱敏真实记忆 + 难例评测集；记录命中率与耗时 | 命中率提升且单次 `selectMemory` 耗时增量 < 1 ms（几十条量级） | 仅合成 PoC 显示方向；真实评测**未覆盖** |
| H5 | 56 条精确路由可无损表化，且 4 个特殊分支保持在外层 | 抽取路由键表、去重校验、`web:` 用例回归 | 路由清单逐项一致；用例全绿 | 静态可判定（键无重复），未改码 |
| H6 | 前端 `app.js` 可按已有半独立模块（voice/cron/panel/provider/timeline）拆分而不引入构建链 | 先拆 1 个域 + `installDom` 夹具/手测 | 页面行为不变，无新增依赖 | 未验证；需手测成本 |
| H7 | `test/verify.js` 可拆成 harness + 域套件，入口兼容 | 抽 `check()` 到 `test/harness.mjs`，迁移 1 个子域 | 用例数/通过数不变，单跑时间可分段 | 未验证 |

### 6.3 需要补充确认的约束

1. **Android 交付路线究竟是哪条？** `docs/android.md` 默认写的是 Capacitor WebView + 本机 Node 宿主，而既有约束是「拒绝 Capacitor 壳 + 本机/局域网 Node 宿主，要求 Termux 独立运行」。这决定 `web/` 是否要支持相对路径/内嵌资源、`src/` 依赖的 `node:sqlite` 与子进程工具在 Termux 的可用性，以及是否保留 `docs/android.md` 现有推荐。**确认前不建议基于任一假设加耦合。**
2. **「文件 ≤350 行」的执行力度**：是硬约束（arch-check 强制：既有超限只减不增）还是指导值？`AGENTS.md` 的超限清单由谁维护、可否由维护者刷新？
3. **是否以「同进程多 runtime / 多工作区」为目标**：决定 O3（工具注册表实例化）是 P1 必做还是可延后（当前 Web 共享单 runtime）。
4. **`node:sqlite`（`src/db-tools.js`）是否允许长期使用**：它是 `node:` 内置但属于实验性 API，且与 Android/Termux 的 Node 版本绑定；是否需要备选方案（JSON 文件 / SQLite CLI）。
5. **记忆数据格式升级的兼容要求**：是否允许追加 `importance` / `superseded_by` 等字段、是否需要迁移工具、是否接受「默认 BM25 + 可回退」。
6. **Web 非 loopback + token 是否正式支持面**：若用于远程访问，需要把鉴权/CSRF/路径穿越/审计纳入架构约束与测试（本次未做安全审计）。
7. **崩溃恢复/续跑是否为真实需求**：决定 O8 是否进入排期；若只是「跑长任务时偶尔断网」，现有中断修复 + 重试可能已够。
8. **测试拆分容忍度**：`test/verify.js` 是否允许搬迁成 harness + 多文件（对外仍是一条 `node test/verify.js` 命令），或保持单文件只加过滤参数。

---

## 7. 参考集的证据与自有证据索引

### 7.1 本报告使用的参考集条目（《智能体设计参考项目集》v1.0）

- 第八章模式：A2（三节点固定 agent 图）、A3（exit 终止哨兵）、A4（预算制优雅降级）、B1（检查点每超步落盘 + pending writes 重放）、B4（partial 结果原子 checkpoint）、B5（轨迹逐步落盘）、C2（工具级人审标记）、D1/D2（CodeAct / REPL，**不采纳**）、D5（能力包）、E1/E2（三因子检索 / 写入重要性）、E3/E4（双时间轴与矛盾失效）、E5（去重）、E7（三信号融合 + explain）、F1/F2/F4（结构化摘要 / 分级截断 / 大结果转文件）、G1/G2/G5/G7、H1/H2、I1/I2/I6、J1、L2。
- 第七章选型：7.2 场景 1（LangGraph 检查点，仅借语义）、场景 9（Cline/OpenHands 的 HITL/平台化边界）、7.3 组合建议（记忆按数据形态组合、检查点三路互补）。

### 7.2 本次实测数据（2026-12-23，本机）

| 项目 | 结果 |
|---|---|
| `node --version` | v22.23.2 |
| `node test/verify.js` | **735 passed, 0 failed**，耗时 64,975 ms |
| 7 个专项脚本 | context-overflow 4/0、assistant-routing 11/0、round-continuation 13/0、long-task-p0 4/0、long-task-p1 12/0、shell-compat 5/0、model-provider-keys 4/0（合计 53/0） |
| `node scripts/dep-health.mjs` | 扫描 286 个 JS 文件；运行时依赖 0；Node 内置 17 种 / 251 处 import；core 114 文件，直接依赖 `node:` 0 |
| 依赖图扫描 | 279 文件、681 条本地 import 边；环 1 个（`core/tui/frame.js → core/tui/progress.js → core/tui/frame.js`）；core 反向依赖 0；src↔web 互引 0 |
| `node test/bench.mjs` | `startup_ms: 68,64,61,67,71`；`grep_ms: 169`（result_chars 390） |
| `node test/workload.mjs` | `tui_ms: 109`，`tools_ms: 523`（环境与历史记录不同，仅作当前快照） |
| 结构测量 | `src/agent.js` 4614 行 / 95 方法 / `send()` 846 行 / 78 个 `this.` 成员 / 19 类 ledger 事件；`web-server.js` 3227 行 / 60 个 pathname if / 56 条精确路由 / 44 路径；`web/app.js` 4886 行 / 203 顶层函数；`test/verify.js` 26068 行 |
| 原型 1（循环） | 临时 core 拷贝：提取 `formatDuration` 后 115 文件 0 环；导出/行为正常 |
| 原型 2（注册表） | 同名不同定义二次注册抛 `Tool already registered with a different definition: __poc_tool` |
| 原型 3（BM25） | 合成 4 条：现状 `#3:2.097 #0:1.532 #1:1.532 #2:0.675`；BM25 `#3:3.519 #0:0.865 #1:0.482 #2:0` |

### 7.3 未覆盖与局限（诚实边界）

- **未做**真实模型/真实网络请求的长任务回归、真实崩溃/杀进程恢复测试、Android/Termux 实机运行、Linux/macOS 回归；本机为 Windows + Node 22。
- **未做** Web 安全审计（鉴权、CSRF、路径穿越、上传、SSE 资源释放）与脱敏全量审计。
- **未做** 真实记忆样本上的 BM25 评测；合成 PoC 只证明「现状会忽略长度差」这一机制，不足以直接上线。
- 评审阶段未改仓库源码：所有原型均在 `%TEMP%` 临时目录执行并已清理；后续 P0 落地改动见文首「P0 落地记录」。
- 行号/大小均为 2026-12-23 工作区快照，后续提交可能使数字变化；结构守卫（O1）正是为防止继续漂移。

### 7.4 复现命令

```bash
cd D:\AI\geini-work
node test/verify.js                      # 735 passed, 0 failed（约 65s）
npm run verify                           # 主套件 + 7 个专项（788 passed）
node scripts/dep-health.mjs              # 零依赖 / core 纯净性 / Node API 清单
node test/bench.mjs                      # 启动与 Grep 基准
node test/workload.mjs                   # TUI / 工具工作负载
```