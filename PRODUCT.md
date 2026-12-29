# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- 首要用户：**本地深度编码开发者**。他们在本机仓库里推进长链路、多步骤的编码与验证任务，在终端 TUI / REPL 与浏览器工作台（Web / PWA）之间按场景切换，核心诉求是过程可控、中断可恢复、结果与权限操作可审计。
- 重要使用场景（非首要受众重排）：多工作区并行编排（在多个仓库/服务上并行派发与汇总任务）、定时或一次性无人值守自动化（`cron`、`-p`、digest）以及通过 ACP 接入的外部客户端。界面需要支撑这些场景的监控与人工接管，但在交互取舍上优先服务本地深度编码开发者。

## Product Purpose

`geini work` 是一个零运行时依赖的编程智能体：把终端的高效、浏览器工作台的直观，以及权限控制、长任务恢复和过程审计装进同一套内核。它不只想生成回答，而是把编程任务推进到**可验证的完成**。

成功的定义：

- 任务真正完成并通过验证证据支撑，而不是把“模型给了最终回复”当成“已完成”。
- 长任务遭遇压缩、截断、进程崩溃或宿主重启后可恢复；已完成结果被复用，未完成的副作用操作与中断任务不被静默重放。
- 用户随时能查清它为什么这样做、实际做了什么（会话记录、决策账本、`why` / `replay`、验证结果）。

## Positioning

相邻产品难以照搬的机制组合：

- **零依赖轻装内核**：Node ≥ 22、纯 ESM、`package.json` 的 `dependencies` 为空；`core/` 平台无关并与浏览器共享协议、渲染与状态逻辑。多平台 ripgrep 与原生单文件仅为可选构建产物，缺失时回退纯 JS 实现。
- **一套内核，两种现场**：TUI / REPL 与 Web / PWA 不是两套割裂实现，而是共享会话、工具、权限闸门与账本的同一内核；提供 `--mock` 离线场景脚本用于无模型验证。
- **放权有硬边界**：默认只监听 `127.0.0.1`；非 loopback 必须配 token；无人值守宿主默认拒绝 `acceptEdits` / `bypassPermissions`，授权必须按场景显式给出（单次 CLI flag 或 cron job 级），子代理只能继承不得扩大，ACP 与非 loopback Web 不提供高权限授权。
- **恢复不闯祸**：工具检查点写入 sidecar WAL，主会话配对提交后清理；中断运行标记为 `interrupted` 并等待人工 `retry` / `continue`，绝不自动重放。
- **证据链而非黑盒**：决策账本可导出为 OTLP/JSON trace（只读导出，不引入 OpenTelemetry SDK）；长期记忆用确定性 BM25 排序（无需向量库），记忆带重要性/失效元数据；`Verify` 提供只读独立复核，`Advisor` 用第二模型审视方案。
- **扩展与编排可组合**：多模型协议（Anthropic Messages、OpenAI Chat Completions / Responses、DashScope、Z.AI Agent Chat）、技能 / MCP / 插件 / 钩子、Task 子代理与助理 Router（`Route` 支持 `run_in_background` 后台派发，`RouteManage` 管理与 `Perceive` 实时进度）。

## Operating Context

- **运行环境**：Node.js ≥ 22；Windows（检测到 Git Bash 时优先用于 POSIX 命令，否则回退 `cmd.exe`）与 POSIX shell 环境；跨平台终端与本地浏览器。
- **终端现场**：`geini` 进入 REPL / TUI；`geini -p` 用于非交互一次性执行（无人值守高权限须本次 `--allow-unattended <mode>`）；`geini assistant` / `/assistant` 切换到 Router 模式。
- **浏览器现场**：`geini web --open`（开发调试 `npm run web` 或 `node bin/geini.js web`，可用 `--mock` 离线演示）；默认 `127.0.0.1`；远程访问须显式 `--host` 与 `--token`。支持 PWA 安装与移动端布局；任务在宿主后台执行，断开 SSE 或切换会话不中止任务，可通过 `/api/events` 与 `/api/task` 恢复画面。
- **工作流**：多轮会话与 `/compact`、子代理与助理多工作区派发（Web 右侧检视栏含「工作区」标签页做卡片总览、就地授权、取消/重试/续做）、大文件 `digest`、定时任务 `cron`、Git worktree 辅助工具、会话审计与回放。

## Capabilities and Constraints

**技术与架构硬约束（违反即视为未完成）**

- `dependencies` 必须保持为空；Node 适配层只能用 `node:` 内置模块；`core/**` 平台无关（不得 import `node:*`、不得出现 `process`、不得 `require(`）。
- ESM only；`bin/geini.js` 首行不能是 `#!`；`src/*` 兼容 shim 必须与 `core/` 导出完全相同的实现。
- 文件规模遵循 `scripts/arch-check.ts` 结构守卫：新增文件 ≤450 行（硬限制），既有超限文件仅告警不阻断；新能力必须补 `test/verify.ts` 用例并通过 `node test/verify.ts`（0 failed）。
- `AGENTS.md` 由维护者维护，智能体默认只读不写。

**安全与权限约束**

- 判定“有人在旁边”与“提问通道可用”统一使用 `isInteractiveHost()`（stdin 与 stdout 均为 TTY）。
- `default` / `plan` 在无人值守下提问通道恒为拒绝；`bypassPermissions` 覆盖 `acceptEdits`，反向不成立；授权不读 `config.json` 或环境变量。
- 授权生效须在 stderr 打印 `[unattended] …` 并写入账本（`turn_start` / `subagent_start` / `subagent_end`）。
- 不把密钥、token、Cookie 写入日志、会话记录或记忆文件；空 `catch` 必须写明可忽略原因；面向用户的错误信息写清“发生了什么 + 怎么改”。

**领域术语（中英双语需保持概念一致）**

- 宿主（host）、会话（session）、回合（turn）、决策账本（decision ledger）、权限模式（`default` / `plan` / `acceptEdits` / `bypassPermissions`）、无人值守授权（unattended grant）、执行 Agent / Worker（worker）、助理 / 路由器（assistant / Router）、运行（run）与任务（task）、工作区（workspace，路由表 `projects[]` 中的项目条目）、续做（continue）、重试（retry）、中断（interrupted，区别于用户主动取消 cancelled）。

**语言与文案策略（用户已确认）**

- 默认语言**跟随系统/用户设置，无偏序**（中文与英文都是一等母语体验，不设“中文优先、英文凑数”的偏序）。
- 新增界面文案、状态标签与错误提示必须同步维护全部词典（`core/i18n.js`、按域拆分的 `web/i18n*.js` 等），保证 zh / en 键与插值参数对齐，不在运行时残留未翻译的另一种语言。
- 文案口吻：直接、工程化、诚实；不把“执行中”“已跳过”“未验证”“已中断”粉饰成“已完成”。

**当前已知产品边界与待定项**

- 多工作区并行 Worker 支持显式 `worktree` 隔离、显式 `merge` 合并（或 `worktree_auto_merge` 开启成功后自动合并）、跨项目 `read_only` 侦察与 `read_roots` 只读范围、结构化补丁与经验交接（`handoff_from` 显式引用）。默认不开 worktree、默认手动合并；文件边界在工具层校验 `workspaceRoot`/`readRoots`，但 `Bash` 仍按权限模式与沙箱策略把关而非路径沙箱；合并遇目标脏树拒绝、遇冲突 abort 后保留分支现场。
- `Verify` 的只读限制是合作式门禁，非严格沙箱；`Task` 子代理为同步等待（区别于 `Route run_in_background` 的后台运行）；单文件可执行产物不内嵌 `web/` 静态资源。

## Brand Commitments

- **名称**：`geini work`（CLI 命令 `geini`，项目代号沿用 `geini`）。仓库：<https://gitcode.com/gmadw/geini-work>，MIT + No Capture License（MITNC-1.1，source-available，非 OSI 开源），Copyright (c) 2026 gmadw。
- **核心主张（README 既有表述）**：“纯粹、安全、跨平台的智能开发伙伴，不只生成答案，更把编程任务推进到可验证的完成。”
- **个性与承诺**：纯粹（零依赖、少魔法）、安全（权限与暴露面默认收紧）、跨平台（Windows / POSIX 一致体验）、诚实可审计（失败、中断、未验证如实呈现，不伪造成功或证据）。
- 本期 `init` 未指定任何强制色彩、字体或视觉风格约束；既有 Web 视觉世界以 `web/` 与 `web/style.css` 代码现状为准（后续可用 `/impeccable document` 单独沉淀为 DESIGN.md）。

## Evidence on Hand

- **产品说明与操作文案**：`README.md`（能力、权限、助理模式、Web 工作台、已知边界）、`AGENTS.md`（安全宿主表、硬约束、目录与工程约定）。
- **真实可运行界面与实现**：`web/`（Web / PWA 工作台与「工作区」看板，`index.html`、`app.js`、`panel.js`、`workspace-board*.js`、`style.css`）、`src/tui*.js` 与 `core/tui/`（TUI 渲染内核）。
- **预览图**：`docs/preview/`（含 TUI 预览图等仓库内已提交的预览资产，引用前需核对图片内容与时效性）。
- **报告与决策记录**：`docs/dependency-health.md`、`docs/insights.md`、`docs/long-task-quality.md`、`docs/phase3-ab.md`、`docs/architecture-review-2026-12-23.md`、`docs/decisions/`、`docs/features/`、`docs/discussions/`。
- **可复现测试夹具与基准**：`test/fixtures/`（本地 SSE / OpenAI / Responses / MCP HTTP 服务器 fixture 与 `replay/` 回放样本）、`test/bench.mjs`、`test/workload.mjs`、`scripts/long-task-quality.mjs`。
- **未来不得编造的证据**：没有外部客户证言、商业客户名单、付费定价体系、第三方评测排名或独立实验室背书；本地 benchmark 数值只能如实标注为本机实测参考，不得包装成行业对比结论。

## Product Principles

1. **完成必须有证据**：优先呈现真实状态、验证结论与产物差异，不用流畅的自然语言掩盖未完成、未验证或执行中断。
2. **放权显式且最小**：默认收紧（loopback、`default` 权限、内置 MCP 默认关闭、无人值守拒绝高权限）；每一次放权都要有明确作用域和可追查的账本痕迹。
3. **恢复优先于重来，安全优先于自动**：重启与恢复尽量复用已完成结果，但对任何可能重复产生副作用的动作（未完成工具、中断的后台任务）交还人工决定。
4. **一套内核，双端一致**：会话、工具、权限与状态语义在终端和浏览器之间保持一致；新增能力须考虑在双端（或明确记录为何仅限一端）可用且可理解。
5. **零负担默认体验**：不引入运行时 npm 依赖，默认离线可启动与 `--mock` 验证，可选加速件缺失时静默回退到可用实现，数据默认留在本地。

## Accessibility & Inclusion

用户已确认的硬性验收底线（后续所有 Web / 界面改动必须满足）：

- **键盘可操作与清晰焦点**：弹窗、标签页、权限确认、看板卡片操作均可纯键盘到达并触发；焦点样式清晰可见、切换后焦点不无故丢失（弹窗/动态重绘需妥善管理焦点）。
- **WCAG 2.1 AA 对比度**：明暗两套主题下，正文、状态徽标、错误/告警提示与按钮文字对比度均达到 AA（正文 ≥ 4.5:1，大字 ≥ 3:1）；状态区分不能只依赖颜色（保留文字标签/图标辅助）。
- **尊重 reduced-motion**：响应 `prefers-reduced-motion: reduce`，关闭非必要的过渡、滚动与脉冲动画；运行/待授权状态不依靠动画单独传达。
- **窄屏与移动端可用**：延续 Web PWA 移动端布局支持；窄检视面板（约 264–400px）与移动视口下，关键状态、任务信息与操作按钮不被裁切或遮挡（标签栏溢出时可横向滚动并保持选中项可见）。
- **语言包容性**：默认语言跟随系统或用户设置，中英文均提供母语级完整翻译，不让任一语种用户看到半中半英的残缺界面。
