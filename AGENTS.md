# AGENTS.md

## 谁该读这份文件

**读者**：任何在本仓库工作的编码智能体——包括 `geini work` 自己（`src/system-prompt.ts` 的 `PROJECT_FILES = ['AGENTS.md', 'GEINI.md']` 会把本文件注入为 `# Project instructions`），以及其他按同名约定读取项目说明的宿主。

**维护权**：本文件由维护者维护；智能体默认只读不写，只有维护者明确要求修改时才更新。修改结构守卫规则后运行 `node scripts/arch-check.ts` 校验（`--report` 可看逐项明细）。

**事实来源优先级**：本文件 > `README.md`（用法与能力说明）> `docs/`（记录与报告）。`docs/` 里与本文件冲突的内容以本文件为准；`docs/SOP.md` 是外部模板，**不适用于本仓库**（见该文件顶部说明）。

## 项目定位

`geini work` 是一个零运行时依赖的本地编程智能体：Node ≥ 22.18、纯 ESM、TypeScript 源码直接运行（Node 原生类型剥离），无任何 npm 运行时依赖；提供终端 TUI / REPL 与浏览器 Web / PWA 双端，并通过 `src/sdk.ts` 提供可嵌入宿主程序的稳定 SDK 门面。支持助理 Router 编排（跨工作区运行看板、有界自动监督闭环、Best-of-N 候选、SOP）、显式开启的 cheap-first 计算策略（compute policy）与 Verify 分面验证（aspect verifiers）、面向本地小模型的 ACI 适配（schema 预校验与回灌、工具名纠错、正文工具调用兜底、compact 提示与工具线表、本地窗口预设、自纠错三臂），以及 F005 工作记忆协议（`workingMemoryMode`：数据地图 / 流式表查询 / 结构化压缩网关与输出句柄 / 宿主维护滚动状态卡 / 确定性支撑验证器 / Digest 补读）。

## 硬约束（可机器校验，违反即视为未完成）

| 约束                                                                                                                                                                                                  | 校验方式                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 不引入运行时依赖：`package.json` 的 `dependencies` 必须为空，只能用 `node:` 内置模块                                                                                                                                      | `node scripts/dep-health.ts` 报告"运行时依赖"与"Node 内置模块"清单                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `core/**/*.ts` 平台无关：不得 import `node:*`、不得出现 `process`、不得 `require(`                                                                                                                                 | `test/verify.ts` 用例 `core: platform-neutral modules never import node built-ins`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| TypeScript 源码直跑：只用可擦除语法（不用 enum / namespace / 参数属性），不引入构建步骤；`strict:false` 下 `tsc --noEmit` 必须 0 error                                                                                              | `npm run typecheck`（`tsc -p tsconfig.json --noEmit`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 相对导入说明符写 `.ts` / `.mts` 扩展名（`test/fixtures/*.mjs` 与外部技能脚本例外）                                                                                                                                        | `npm run specifiers:check`（`scripts/fix-specifiers.ts --check`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ESM only：只用 `import` / `export`                                                                                                                                                                     | `package.json` 的 `"type": "module"`；`test/verify.ts` 对 `mcp/*.mts` 断言无 `require(`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/*` 兼容 shim 必须逐个导出与 `core/` 完全相同的实现，不得各写一份                                                                                                                                                      | `test/verify.ts` 用例 `core: src shims re-export the exact same implementations`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `bin/geini.ts` 首行不能是 `#!`                                                                                                                                                                           | `test/verify.ts` 用例 `entry: bin/geini.ts has no shebang`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 默认只监听 `127.0.0.1`；监听非 loopback 地址必须同时给 token                                                                                                                                                        | `src/web-server.ts` 启动前校验，缺 token 直接抛错                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 无人值守宿主默认不得使用 `acceptEdits` / `bypassPermissions`，除非按场景显式 opt-in。**哪些宿主算无人值守，以"安全底线"的宿主清单为唯一事实来源**；清单外的新宿主必须显式表态                                                                                     | `test/verify.ts` 用例 `permissions: unattended hosts refuse elevated modes`、`permissions: unattended grant is explicit, per-mode and never implicit`、`permissions: every Agent host gates elevated modes or is explicitly exempt`、`permissions: grant travels host → agent → subagent`、`permissions: cron grant is per job, not per daemon`、`permissions: Task subagent inherits the parent grant but never widens it`、`permissions: acp never accepts an unattended grant`、`acp: server refuses to start with an elevated mode`、`cli: non-interactive -p refuses elevated modes from flag and config`、`cli: --allow-unattended opts in per invocation and announces itself` |
| 新增能力必须补 `test/verify.ts` 用例                                                                                                                                                                         | 由评审与 `node test/verify.ts` 的 0 failed 共同保证                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| SDK 门面稳定：`src/sdk.ts` 是唯一对外稳定出口（`package.json` 的 `main` 与 `exports` 指向它），导出的 `Agent` / `Session` / `createRuntime` / `shutdownRuntime` / `loadConfig` / `createHostAgent` 必须是同一实现；`src/` 其余模块属于内部实现 | `test/verify.ts` 用例 `sdk: exports 映射指向真实存在入口，门面导出齐全`、`sdk: createHostAgent 一次装配可跑 mock、账本留痕无人值守、可 close`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 结构守卫：`core/` 平台无关、无反向分层、无依赖环；新增文件 ≤450 行（硬限制），既有超限文件仅告警不阻断                                                                                                                                          | `npm run arch`（`scripts/arch-check.ts`）；`test/verify.ts` 的 `arch:` 用例                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

可选加速与开发产物是**允许的例外**：`node_modules/` 只装 devDependencies（`typescript`、`@types/node`，供 `npm run typecheck` 与 IDE 使用，缺失不影响运行）；多平台 ripgrep 二进制（`vendor/rg/`）与 `dist/` 里的原生单文件（`scripts/build-cli.ts` 用 bun 编译，`npm run build:cli`）属于可选构建物，不写进 `dependencies`；缺失时 CLI / Web 必须回退到纯 JS 实现。这些目录都被 `.gitignore` 排除，新克隆没有它们也应能直接从源码运行。

## 许可证

- 本项目采用 **MIT + No Capture License（MITNC-1.1）**，以根目录 [`LICENSE`](LICENSE) 原文为唯一事实来源。它基于 MIT 条款但包含 Section 2 的排除与权利保留，属于 source-available，**不是 OSI 开源许可或 FSF 自由软件**；文档与界面中不要写成 "MIT License" 或 "open source"。
- 改动许可相关元数据时同步更新：`LICENSE`、`package.json` 的 `license`（`SEE LICENSE IN LICENSE`）、`package-lock.json` 根包 `license`、`README.md` / `README.en.md` 的许可章节、`PRODUCT.md` 的 Brand Commitments。
- 第三方组件（如 `vendor/rg/` 里的 ripgrep，MIT / Unlicense）遵循各自上游许可证，不适用本项目的 MITNC-1.1。

## 约定（需要判断，不做机器校验）

- **文件规模**：新增文件严格 ≤450 行（200 行左右为宜），未登记的新超限文件会被直接拒绝。既有超限文件登记在 `scripts/arch-check.ts` 的 `OVERSIZE_BASELINE` 中，基线只用于报告当前规模与基线的差异（仅告警，不阻断），不再限制净增行数；这份数字清单只在脚本一处维护，不在本文件复制。修缺陷/加小功能该加几行就加几行，不要为凑行数压缩代码、拼接语句或删注释；成块新增逻辑仍优先拆成独立模块。**只在任务本身涉及该文件时**顺手拆分，不为拆而拆，也不把拆分混进无关任务。
- **计算策略（compute policy）**：`computePolicy` 默认 `false`（显式 opt-in）；开启后按 cheap-first 起步——`thinkingLevel(config)` 为 `off` 则保持 `off`，为显式档位则跟随该档位，仅 `auto` 时用 `computePolicyInitial`（默认 `low`，可选 `low / medium / high / max`）；`noteAgentComputeSignal()` 按真实失败信号（`input_error` / Edit 失败 / Bash 失败 / 其它失败 / 重复失败 / 改动文件数）累积升级档位，每轮模型请求前由 `prepareComputePolicy()` 仅在档位变化时 patch `agent.config` 并在账本记 `compute_policy` 事件，不替换 client，同一档位只应用一次（`core/compute-policy.ts`）。
- **分面验证（aspect verifiers）**：`aspectVerifiers` 默认 `false`（显式 opt-in）；开启后 Verify 工具在证据核验之外追加三个分面：`dynamic`（经宿主权限闸门 `ctx.runTool` 依次执行 `acceptance_commands` 里最多 4 条可执行测试/lint/构建命令，跨目录、无 `runTool` 或命令被拒按 `unknown`）、`contract`（git 改动文件不得超出 check 的 `files` 声明边界，越界即 `fail`）、`critic`（用 `verifierModel`、宿主 `spawnSubAgent` 的 plan/verifier 子代理或注入的 critic 做对抗核验）；聚合规则 `fail` 优先于 `unknown`，全部 `pass` 才 `pass`（`core/aspect-verifiers.ts` + `src/aspect-verifiers.ts` + `src/verifier-client.ts`）。
- **Best-of-N（Route 任务 `best_of` / 配置 `bestOf`）**：取值 `0`/省略（关闭）或 1–4 的整数（1 为单候选对照），必须显式 `worktree: true`、禁止 `worktree_auto_merge: true`、`read_only` 任务不可用，且 `acceptance` 必须包含可执行验收命令（与完成闸门共用 `isVerificationCommand`）；候选各自独立 worktree（id 加 `__bonN` 后缀、继承 `depends_on` / `dependsOn`、清空 `continues`），只从 `ok` 且 `handoff.verification === 'verified'`、**按规范化 argv 段精确覆盖**全部验收命令（`verificationCommandSegments`，不接受子串或追加参数蒙混）的候选中选 `patchBytes` 最小者（再比文件数、耗时、id）；没有候选通过时整体失败、不选择也不合并任何分支；获胜候选的 `handoff.taskId` 还原为原任务 id，其它候选不合并，后续合并必须显式执行（`core/best-of-n.ts` + `src/best-of-n.ts`）。
- **ACI 与小模型适配**：配置默认值/校验/本地窗口预设集中在 `core/aci-config.ts`（`promptProfile` / `toolProfile` 默认 `full`，`toolSchemaPrecheck` / `inputCoercion` / `textToolFallback` 默认 `true`，`localWindowPreset` 默认空，`selfCorrectionMode` 默认 `off`）。入参 schema 预校验在 `allowedTools` / 可用性检查之后、权限 `ask` 与执行之前，失败返回 `[input_error]` 并回灌出错字段与局部 schema；`inputCoercion` 只做无歧义类型转换（不改原入参对象、不改 `enum`）；工具名模糊纠错只给候选建议，不自动替换执行；正文工具调用兜底仅在响应无原生 `tool_use` 时把文本归一化为 `tool_use`，随后仍走允许列表、权限、沙箱与 schema 预检并记 `text_tool_fallback` 账本；`promptProfile=compact` 只改下发给模型的系统提示、`toolProfile=compact` 只改下发给模型的线表，均不修改工具注册表，预校验始终按完整 schema 校验（核心 8 工具保留完整 schema 线表，其余靠 `ToolSearch` 取回）。本地窗口预设 `4k` / `8k` / `32k` 会设置窗口、输出预留、压缩比与 compact 档，强制 `maxTokens < maxContextTokens`，且只覆盖仍为全局基线的字段；`geini config` 对本地回环/内网端点自动 `probeModel` 探测窗口（`checkTools` 可选探测工具调用能力，未知返回 `null`），`apiKey` 为空时 OpenAI 兼容 provider 不发 `Authorization` 头，`zai-agent` 不支持工具循环需给出配置警告。
- **工作记忆协议配置与能力档（`workingMemoryMode`，F005，一）**：取值 `off`（默认）/ `auto` / `small` / `standard` / `large` / `xlarge`，校验在 `core/aci-config.ts`（缺省填 `off`，非法值当场报错），能力档旋钮与解析在 `core/working-memory.ts`（冻结的 `WORKING_MEMORY_TIERS` 四档表：`toolOutputTokens / roundEvidenceTokens / stateCardTokens / historyRounds / dataMapTokens / queryRowLimit / actionSet / supportVerifier / maxSupportRetries`；`auto` 按 `maxContextTokens` 选档：≤32k `small`、≤64k `standard`、≤128k `large`、其余 `xlarge`，窗口缺失/≤0/非有限按 `large`）。仅 `auto` 且 `baseUrl` 为本地/内网端点在 `init()` 调用 `src/working-memory-probe.ts` 的 `checkTools` 探测一次并按 `(baseUrl, model)` 缓存（记 `working_memory_probe` 账本）：`toolCalling === false` 时档位不低于 `standard`、`actionSet` 收回 `core`、`supportVerifier` 不为 `off`；云端端点不探测。显式档位直接生效、不做静默降档，只用 `cappedByWindow` 如实标注"比窗口自动选档更宽"；`off` 且窗口 ≤32k（或 `localWindowPreset` 为 `4k`/`8k`）时 `providerCapabilityWarnings` 给一条不阻断提醒，`localWindowPreset` 不自动开启它。命令行用 `--working-memory <mode>`、`geini config --working-memory <mode>` 或 `geini config set workingMemoryMode=<mode>`。
- **工作记忆协议运行时（`workingMemoryMode`，F005，二）**：`off` 与 `role='router'` 时 `createWorkingMemoryRuntime` 返回 null，所有路径短路、旧行为逐字节不变；开启后（`src/agent/working-memory.ts` 协作者，成块逻辑禁止堆回 `src/agent.ts`）：① 数据地图 `DataMap`（`core/data-map.ts` + `src/data-map.ts` + `src/data-survey.ts`，确定性扫描 + 签名缓存 + 只回地图不回数据，结果写 `ctx.noteFact` 的 `data_map` 事实）、流式表查询 `TableQuery`（`core/tabular-query.ts` + `src/tabular-query.ts`，CSV/TSV/JSONL 的 where/group_by/aggregate/sort，超扫描上限如实标 `complete=false`）与 `OutputFetch` 均为只读工具并登记 `BUILTIN_TOOL_POLICY`；② 工具结果经 `src/retrieval-gateway.ts` 按 `toolOutputTokens / roundEvidenceTokens` 结构感知压缩（外部内容边界保壳、Bash 保错误行与 `[exit code: N]`），超预算时全文脱敏落 `<artifactsDir>/outputs/o<N>.txt` 并附句柄，`OutputFetch` 严格按 `^o\d+$` 句柄分页回取；③ 状态卡（`core/state-card.ts` + `src/state-card.ts`）固定四分区（任务规格/已确认事实/未解决问题/下一步）、空分区写 `- 无`，由宿主从 goal/userIntent/事实/artifactTrace/failureTrace/todos 确定性重建（模型只能经 `TodoWrite` 影响下一步，不能自写已确认事实），`requestMessages()` 投影为「状态卡 + 最近 `historyRounds+1` 个工具轮组」（不拆散 tool_use/tool_result），压缩改走 `compaction mode:'state-card'`（不调摘要模型、保留 evicted 供 `Recall` 回取、持久化 `state-card.json`，缺失/损坏从 goal 与执行轨迹兜底）；④ `actionSet='core'` 只把非核心工具线表降为精简 schema（`ToolSearch` 可还原完整参数），工具定义不增删；⑤ 支撑验证器（`core/support-verifier.ts`）只在完成闸门通过后核对最终回答的强证据 token（引号/代码/路径/行号/数字；`standard` 忽略裸数字、`strict` 连数字一起查）能否在本轮证据（`onToolResult` 统一记录模型可见文本，含 OutputFetch/Task）与状态卡中找到字面支撑，不支撑按 `questionDepth` / `supportRetryBudget` 限次注入 `[harness] 支撑检查` 再检索，次数用尽记 `support_check action:'exhausted'` 不阻断收尾，`systemWake` 与 `supportVerifier='off'` 不触发；⑥ `Digest` 分块子代理经 `spawnSubAgent({ workingMemory: false })` 在子配置副本上改 `workingMemoryMode:'off'`（绝不原地改父 config），工具层在 `workingMemoryMode` 非 `off` 时默认 `follow_needs=true`：对 `unresolved.needs` 指向且未映射的分块补读一轮（≤4 块、不递归、第一轮选中数+补读数超 `max_chunks` 时一块都不补读，记 `digest_followup { requested, mapped, skipped }`），成功后写 `digest` 事实。账本事件：`data_map / table_query / gateway_compress / gateway_output_fetch / state_card_update / support_check / digest_followup / working_memory_probe`。实现差异与验收见 `docs/features/F005-working-memory-large-data.md` §10 与 ADR `docs/decisions/0017-working-memory-protocol.md`。
- **三臂自纠错（`selfCorrectionMode`）**：`off` / `direct`（原上下文盲重试）/ `feedback-refine`（独立结构化反馈 + 精炼）；挂在 `Agent.send` 回合末尾 `finishSelfCorrectionTurn`，**只在外部验证器判失败后重试**（`agent.selfCorrectionVerifier` 优先于 `selfCorrectionVerifyCommand`，绝不让模型自评通过），`selfCorrectionMaxRounds` 1–10 默认 2；`feedback-refine` 用独立无历史、`tools: []` 的反馈步骤（可由 `selfCorrectionFeedbackModel` 指定，解析失败回退主模型并记账本）再注入精炼指令；全程写 `self_correction` 账本，汇总挂在 `agent.lastTurn.selfCorrection`（`src/self-correction.ts`）。
- **模型调用统一计量**：`core/usage-tracker.ts` 的共享 tracker 引用必须沿 root Agent → `ctx` → Task 子代理 / Route worker / Best-of-N 候选 / 摘要 / critic / 顾问传递；新增任何直接 `createMessage` 的角色调用（摘要、专用 critic、advisor、自纠错反馈等）必须走 `accountModelResponse()`（`src/model-call-accounting.ts`）记 usage 并写 `role_model_response` 账本，不得只 patch 根 client，也不得把角色调用记成 `model_response`（会干扰 `groupTurns` 对主回合的归并）。角色桶固定为 `main / advisor / summarizer / verifier / other`。
- **确定性只读小工具**：`Calculator`（`core/math-expr.ts`，手写词法+递归下降，禁用 `eval` / `Function`）、`JsonQuery`（`core/json-query.ts`，支持 `input` 或 ≤2MiB 本地 JSON 文件）、`DateTime`（`core/datetime.ts`，`nowMs` 由调用方显式传入，纯函数）均为只读工具，走统一权限与并行调度，不联网、无外部依赖（`src/aci-tools.ts`）。
- **评测脚本约定（phase3-ab / lever）**：`taskSuccess` 必须由工作区外的外部隐藏 grader 子进程退出码判定（`scripts/lever-worker-grade.ts`），不读模型自报、不用字符串包含猜答案或让 `verify.mjs` 内嵌答案；基础设施/API 失败（`sendError` / `setupValid:false`）与有效任务失败严格区分并从统计剔除，非零退出码门禁不得绕过；配对统计使用精确 McNemar、Wilson 95% CI 与全报告 Holm 校正（`core/ab-stats.ts`、`scripts/phase3-ab-pairwise.ts`），过程指标从真实账本事件计算（`core/ab-metrics.ts`）；`scripts/ab-model-server.ts` 是仅监听 `127.0.0.1` 的本地 OpenAI 兼容假模型服务（支持故障注入），`--offline` / 可控模型只证明机制与计量链路，不代表真实模型采样分布；评测报告默认写结果目录，不覆盖受版本控制的 `docs/phase3-ab.md`。
- 空 `catch` 必须写注释说明为什么可以忽略。
- 错误信息面向使用者，写清"发生了什么 + 怎么改"。
- 公共函数尽量可测试：把纯逻辑与 IO 分开。
- 注释解释"为什么"，不复述"是什么"，不要写入“AI 生成”之类无用的注释，过时的、错误的、飘移的注释及时修改或清理。

## 目录约定

```
bin/geini.ts          入口（首行无 shebang）
bin/geini-cli.mjs     npm 可执行入口（package.json 的 bin.geini）：加载任何 .ts 之前先拦 Node < 22.18、
                      跑共享启动预检，再在当前进程直接调 src/cli.ts 的 main()；必须保持纯 JS/MJS
core/*.ts             平台无关内核（宽度 / 渲染 / 会话 / 压缩 / provider / 协议 / 账本 / 权限 / 守卫 / 差异 / 进度 /
                      策略 guard / policy / 沙箱 / 数据集 / 记忆 / 模型登记与探测 / OTLP / 提问 / 分块 / 消化 reduce /
                      完成闸门 completion-gate / 计算策略 compute-policy / Best-of-N / 分面验证 aspect-verifiers /
                      静态诊断 / 符号导航 / 工具批次与管线 / 思维档案 / 预算 / 并行 / 工作区只读根 /
                      ACI 配置与预校验/纠错（aci-config / tool-schema / tool-aci / text-tool-fallback / tool-probe）/
                      只读小工具内核（math-expr / json-query / datetime）/ 共享计量 usage-tracker /
                      工作记忆协议（working-memory / retrieval-gateway / state-card / data-map / tabular-query / support-verifier）/
                      评测统计（ab-stats / ab-metrics / levers））
core/tui/*.ts         平台无关 TUI（document / frame / rows / segments / keys / mouse / hit / select / suggest / table /
                      palette / progress / wordmark / paste / tabs / question / welcome / duration / render / mermaid …）
core/mermaid/*.ts     Mermaid 解析与终端 / SVG 绘制（parse-* / draw-* / layout / palette）
core/providers/*.ts   模型协议适配：anthropic（Messages + tool_use 参数归一）/ openai（Chat Completions）/ responses /
                      dashscope / zai-agent / tool-args
core/session/*.ts     会话事件、压缩与工具检查点、中断修复（checkpoints / events / format / repair）
core/text/*.ts        宽度计算
core/highlight/*.ts   语法高亮
core/insights/*.ts    数据飞轮内核（度量 / 签名 / 蒸馏 / 记忆排序与冲突 / 候选队列 / 技能自改进 / 在线修复 / 渲染）
core/assistant/*.ts   助理（Router）内核（预算 / 上下文 / 派发计划 / 注册表 / 运行状态 / 时间线 / 版本回退 / SOP /
                      handoff 与审计 / 监督 / 静默 / 工作区 / 任务记录）
core/trace-export.ts  账本事件 → OTLP/JSON trace 适配（零依赖，只读导出）
src/*.ts              Node 适配层，一个模块一个主题（agent / tools / mcp / acp / web-server / cron / digest / plugins /
                      data-map / data-survey / tabular-query / data-tools / retrieval-gateway / state-card / working-memory-probe /
                      assistant-* 助理编排 / supervision-* 监督闭环 / workspace-* 与 unassigned-* 工作区边界与状态 /
                      memory-* 与 user-profile-* 记忆和画像 / voice-* 语音 / clipboard-* 剪贴板读取 /
                      best-of-n / aspect-verifiers / verifier-client / verify-evidence / aci-tools / self-correction /
                      model-call-accounting / sdk 嵌入出口 …）
src/agent/*.ts        Agent.send() 协作者（轮次准入 turn-gates / 模型请求 request-runner / 模式控制 mode-control /
                      工作记忆 working-memory）
src/sdk.ts            嵌入 SDK 稳定门面（package.json 的 main / exports 指向它，默认按无人值守宿主过闸门）
src/session-wal.ts    工具结果 sidecar WAL；主会话提交配对的 tool_result 后清理对应检查点
src/tool-registry.ts  runtime 工具注册表实例（同名不同定义冲突，全局表仅兼容回退）
src/web-router.ts     Web 路由表；src/web-routes/*.ts 按域拆分的 API handlers（agents / assistant-runs / branch /
                      config / cron / extensions / models / sessions / subdirs / tasks / voice / workspace）
src/tui-*.ts          TUI 协作者与兼容 shim（tui.ts / tui-paste / tui-branch / tui-touch；width/select/render/suggest/keys/tabs 为 core 的 shim）
src/repl-*.ts         REPL 协作者（repl-branch / repl-interrupt / repl-voice / repl.ts）
src/clipboard-*.ts    剪贴板文本与图片读取（clipboard / clipboard-image）
mcp/*.mts             项目级内置 MCP 服务器（零依赖、只读；fs-map / git / http / index / json / memory /
                      session-recall / sysinfo / text；`_lib` 子目录是共享库，不被发现）
mcp/mcp.json          项目级可选清单（不入库，缺省按目录名发现）：覆盖 / 禁用（"disabled": true）/ 新增内置服务器
web/*.ts              浏览器端模块化 UI（app / panel / view / provider / timeline / progress-view / status-bar /
                      paste-* / workspace-* / thread-bar / cron-* / i18n-* / request-gate / tool-pairing …）
web/                  index.html、style.css、timeline.html、PWA manifest 等静态资源（只依赖 `/core/*` 与 `/api/*`）
skills/               项目级技能（受版本控制：deep-research / skill-creator / skill-vetter）。geini work 会把
                      `<cwd>/skills` 作为第一优先级技能目录加载，改动会直接影响本仓库会话里可用的技能
test/verify.ts        主测试套件（支持 --filter/--grep，过滤只适合独立前缀）
test/*.ts             专项回归：context-overflow / assistant-routing / round-continuation / long-task-p0,p1 /
                      shell-compat / model-provider-keys / web-security / redteam / skill-candidates / session-replay
test/harness.ts       测试 harness（createChecker / parseFilter / matchesFilter）
test/shadow/cases.json  prompt-shadow 影子评测用例（gate 断言全部 pass）
test/bench.ts         性能基准
test/workload.ts      TUI / 工具工作负载
test/fixtures/        本地 fixture（SSE、OpenAI、Responses、MCP HTTP、Web、memory-eval.json、replay 等；*.mjs 夹具）
scripts/              build-cli、build-npm-package、guard-raw-npm-pack、package-smoke、arch-check、dep-health、
                      fix-specifiers、gate、insights-report、long-task-quality、
                      memory-eval、memory-mirror、prompt-shadow、version、ab-model-server、lever-*（fixtures /
                      model-scenario / runners / worker-grade）、phase3-ab*（worker / pairwise / report）
docs/                 架构评审、依赖体检、洞察报告、长任务质量、phase3-ab、TS 迁移计划、决策记录（decisions/）、
                      特性规格（features/）、讨论（discussions/）、预览图（preview/）
vendor/rg/            多平台 ripgrep 二进制（可选加速，不入库）
node_modules/         仅 devDependencies（typescript / @types/node），供 typecheck 与 IDE，运行时不用、不入库
dist/                 `npm run build:cli` 生成的单文件产物（需 Bun），可选、不入库
PRODUCT.md            产品上下文（用户 / 定位 / 边界 / 无障碍验收），受版本控制，供设计与评审参考
CHANGELOG.md          版本记录（Keep a Changelog 写法；版本号唯一事实来源是 package.json）
根启动器              geini（POSIX）、geini.cmd / geini-web.cmd / start.cmd（Windows）、start.ts
```

例外：`bin/geini-cli.mjs`（npm 入口，必须在加载任何 `.ts` 之前以纯 JS 运行）、`test/fixtures/*.mjs`（测试夹具）与 `skills/skill-creator/scripts/lint-skill.js` 保持 JS / MJS，不在 TS 迁移范围内。

### 不要当成项目代码的目录

以下目录是运行时状态或其他智能体/宿主的工作区数据，**不属于本项目源码**，不要读改、不要为它们补测试或文档：

- 已被 `.gitignore` 忽略的运行时状态与宿主数据：`.geini/`、`.worktrees/`、`.tmp/`、`.tmp-live/`、`.fast/`、`.impeccable/`、`.office-claw/`、`.qoder/`、`.qoder-input-images/`、`.workspace`（含 `skills/.workspace`）、`.backup/`、`.merkle-snapshot.json`、`agents/`、`coding_memory/`、`context/`、`memory/`、`messages/`、`todo/`、`.screenshots/`、`.agent_history/`
- 被 `.gitignore` 忽略的本机宿主/智能体文件：`AGENT.md`、`BACKLOG.md`、`HEARTBEAT.md`、`IDENTITY.md`、`SOUL.md`、`USER.md`（`PRODUCT.md` 不在此列，它受版本控制）
- 构建 / 依赖产物（被 `.gitignore` 忽略，可随时重装或重建）：`node_modules/`、`dist/`、`build/`、`out/`、`coverage/`、`vendor/rg/`

## 提示层、扩展与记忆

- **项目约定**：`AGENTS.md` 优先，其次 `GEINI.md`，取第一个存在的注入为 `# Project instructions`。
- **用户档案**：`~/.geini/USER.md`，跨工作区共享；工作区里的 `USER.md` 不读取。
- **长期记忆**：`~/.geini/projects/<workspace>-<hash>/memory.md` 是热层（进提示）；压缩时被挤出的过期/超上限条目移入同目录的 `memory.cold.md`（不进提示，仍可被 `Memory` 的 `recall` 检索）。被上下文压缩驱逐的消息原文保留在会话文件的 `compaction` 事件里，`Recall` 工具按关键词回取。会话记录在同目录的 `sessions/*.jsonl`。**仓库根的 `memory/` 与此无关。**
- **记忆元数据与排序**：记忆行尾可追加 `<!-- geini-meta {"importance":1-5,"invalidAt":"...","supersededBy":"..."} -->`（旧解析兼容，失效条目会被过滤）；`memoryRankingMode` 默认 `bm25`，必要时可设 `legacy` 回退，`GEINI_MEMORY_RANKING` 可覆盖。改动打分后运行 `npm run memory:eval` 并保留 `test/verify.ts` 用例。
- **MCP 分层**，优先级从低到高：全局内置（`context7` / `deepwiki`）< `<cwd>/mcp/*.mjs` 或 `*.mts`（项目内置，可用可选清单 `<cwd>/mcp/mcp.json` 覆盖 / 禁用 / 新增）< `~/.geini/plugins/*/plugin.json` < `~/.geini/mcp.json`。后层同名条目覆盖前层；写 `null` 或 `{ "disabled": true }` 是墓碑，会屏蔽前层的同名服务器。内置服务器同样**默认关闭**，发现阶段只读目录名，不 spawn 进程。
- **技能目录优先级**：`<cwd>/skills` > `~/.geini/skills` > `~/.agents/skills`（可用 `GEINI_AGENTS_HOME` 改）> 插件附加目录。
- **钩子事件**：`SessionStart` / `UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `Stop`。`SessionStart` 与 `UserPromptSubmit` 可通过 `hookSpecificOutput.enableMcp` / `enableSkills` 按名字开启扩展。共享钩子来自 `GEINI_AGENTS_HOME`（默认 `~/.agents`）下的 `hooks.json` / `settings.json` 与 `hooks/*` 脚本，优先级低于用户级 `~/.geini` 钩子与插件钩子。

## 会话恢复与审计

- 会话主文件是 append-only JSONL；工具检查点先写入旁边的 `.wal` 文件，配对的 `tool_result` 提交到主会话后才清理 WAL，不把暂存检查点混入正常事件流。
- Agent 每完成一个工具就记录检查点。恢复时合并主会话与 WAL：已完成工具复用原结果，未完成工具标记为“执行中断”，**不得自动重放**，避免副作用工具绕过权限或重复执行。
- 改动会话恢复逻辑必须覆盖“批次中途崩溃、部分结果已提交、正常提交后 WAL 清理”三类路径；真实进程崩溃回归在 `test/long-task-p1.ts`。
- 决策账本可导出为 OTLP/JSON trace：`geini why --format otlp --out trace.json`。导出只读账本，不引入 OpenTelemetry SDK 或运行时依赖。

## 验证要求

**每次改动必跑**：

```bash
node test/verify.ts     # 主套件全部用例，必须 0 failed
```

**全量门禁（CI、发版或改动面较大时）**：

```bash
npm run gate            # package.json 的 verify 链 + typecheck + specifiers:check + arch + memory-eval +
                        # long-task-quality + prompt-shadow；typecheck 需要先 npm install 安装 devDependencies
```

**按触发条件补跑**：

```bash
node test/bench.ts                                           # 改到 Grep、启动路径或热循环
node test/workload.ts                                        # 改到 core/tui、工具执行或进度渲染
node test/long-task-p1.ts                                     # 改到会话恢复 / checkpoint / sidecar WAL / 墙钟预算
node test/web-security.ts                                     # 改到 Web 鉴权、非 loopback 或信任边界
node test/redteam.ts                                          # 改到安全守卫 / 沙箱 / 策略护栏
npm run arch                                                  # 改到导入关系/新增模块/结构守卫（分层、环、新文件行数）
npm run memory:eval                                           # 改到记忆排序 / BM25 / 失效标记
node scripts/dep-health.ts --out docs/dependency-health.md   # 新增/移动模块或改依赖
node scripts/insights-report.ts --out docs/insights.md       # 改了账本字段、度量或经验规则
```

不允许宣称"完成"而没有测试输出。修 bug 先复现、再定位根因、最后修。

## 安全底线

- 默认只监听 `127.0.0.1`；对外暴露需显式指定 host 与 token。
- **宿主清单（唯一事实来源）**：谁算"有人在旁边"只认这张表。新增宿主必须在这里落一行，并在 `test/verify.ts` 里过闸门或进带理由的豁免名单。

| 宿主                                                    | 有人值守？              | 闸门与提问通道                                                                              |
| ----------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------ |
| `geini`（REPL / TUI，stdin 与 stdout 都是 TTY）             | 是                  | 不拦                                                                                   |
| `geini`（REPL，stdin 或 stdout 不是 TTY：管道 / CI / systemd） | **否**              | 入口 `assertModeForHost()`；提问通道恒为拒绝                                                    |
| `geini -p` / `--resume`                               | 否                  | 入口闸门，授权来自本次 `--allow-unattended`                                                     |
| `geini assistant -p`                                  | 否                  | 同上                                                                                   |
| `geini sdk`（`createHostAgent`，嵌入宿主）                 | 默认**否**（默认 `unattended: true`；显式传 `unattended: false` 才算有人值守） | 入口 `assertModeForHost()`；未传 `ask` 时提问通道恒为拒绝；授权来自调用参数 `unattendedGrant` |
| `geini digest`                                        | 取决于 TTY（同 REPL 规则） | 入口闸门，授权来自本次 `--allow-unattended`；提问通道恒为拒绝（分块子代理只有只读工具）；`--manifest` 路径不建 Agent，不需要授权 |
| `geini cron`                                          | 否                  | 每个 job 的 `unattendedApproval`                                                        |
| Task 子代理 / Route 执行 Agent                             | 继承父会话              | 只能继承父授权，不得扩大                                                                         |
| `geini acp`（HTTP）与 `geini acp stdio`                  | 否                  | **不提供授权**：高权限模式直接拒绝；stdio 侧 `session/new` 传入的 `modeId` 同样过闸                          |
| `geini web`（loopback）                                 | 是                  | 浏览器即操作者                                                                              |
| `geini web`（非 loopback + token）                       | **否**              | 启动闸门 + `/api/mode` 切换时再过一次；token 持有者不等于操作者                                           |
| `web-commands`（只跑斜杠命令）                                | —                  | 豁免：不经过工具授权，没有可放行的写操作                                                                 |

- `permissionMode` 为 `acceptEdits` 或 `bypassPermissions` 时会在**提问之前**直接放行，因此无人值守宿主默认拒绝这两种模式：`core/permissions.ts` 的 `assertModeForHost()` 在入口抛错。**判定"有人在旁边"与"提问通道能不能用"必须用同一个谓词**（`src/host-tty.ts` 的 `isInteractiveHost()`：stdin 与 stdout 都是 TTY）——否则会出现"闸门判无人值守、提问却阻塞等 stdin 并把提示写进管道"的矛盾。
- 无人值守 + `default` / `plan` 不是"半自动"：提问通道恒为拒绝，所以 `default` 下写操作必被拒、`plan` 下只有只读工具能过。想让无人值守任务真的写文件，只能显式授权。授权也要选对模式：`acceptEdits` 只放行 Write / Edit，无人值守下 `Bash`、`Task` 等仍会被拒；要跑命令或派子代理得授 `bypassPermissions`。
- **授权必须沿 宿主 → Agent → 子代理 逐层传递**：宿主把授权交给 `assertModeForHost()` 之后，还必须作为 `unattendedGrant` 传给 `new Agent(...)`，Task 子代理与 Route 执行 Agent 再从父 Agent 继承。漏传一层的后果是账本记成"未授权"，而且被授权的运行反而派不了子代理（子代理拿空授权过不了闸）。
- **无人值守自动批准必须显式 opt-in，且粒度跟着场景走**（`parseUnattendedGrant` / `allowsUnattendedMode`）：

| 场景                                 | 授权方式                                                               | 为什么不共用一个开关                               |
| ---------------------------------- | ------------------------------------------------------------------ | ---------------------------------------- |
| `-p` / `--resume` / `assistant -p` | 本次命令行 `--allow-unattended <mode>`                                  | 一次性，用完即失效，不会污染其他调用                       |
| `geini sdk`（`createHostAgent`）   | 调用参数 `unattendedGrant`（默认 `[]`）；交互宿主须显式 `unattended: false` 并传 `ask` | 嵌入宿主形态各异，默认按无人值守最安全                    |
| `geini digest`                     | 本次命令行 `--allow-unattended <mode>`                                  | 与 `-p` 同理：一次性，用完即失效；分块子代理只有只读工具，通常用不着高权限 |
| cron                               | 每个 job 的 `unattendedApproval`（`geini cron add --allow-unattended`） | daemon 会跑很多任务，全局开关等于把所有任务一起放行            |
| Task 子代理 / Route 执行 Agent          | 只能继承父会话的授权                                                         | 子代理不该比父会话权限更大                            |
| `geini acp`（HTTP 与 stdio）          | **不提供**，传了直接报错                                                     | 远程执行面：授权它等于把任意命令执行交给 token 持有者           |
| `geini web`（非 loopback）            | **不提供**                                                            | 同上：浏览器在远端时，操作者与 token 持有者不是一回事           |

  授权只认点名模式：`bypassPermissions` 覆盖 `acceptEdits`，反向不成立；笔误（如 `bypass`）当场报错，不会静默当成"未授权"。**授权不读 `config.json`、不读环境变量**——配置里的 `permissionMode` 是全局的，写一次会让所有无人值守宿主一起变成全自动（cron 的 job 级授权存在 `~/.geini/cron.json`，那是授权的载体，不是全局配置）。
- **授权生效时必须留痕**：stderr 打印 `[unattended] …`；账本 `turn_start` 记 `unattended` 与 `unattendedGrant`。子代理与 Route 执行 Agent 没有自己的会话（`session: null`），所以它们必须在**父会话**账本里留下 `subagent_start` / `subagent_end`（含任务标识、mode、`unattended`、`unattendedGrant`）——否则"授权在子代理里生效"事后查不出来。
- 新增无人值守宿主时必须给 `Agent` 传 `unattended: true`、调 `assertModeForHost()`、把授权传下去；漏传 `interactive` 一律按无人值守处理。`test/verify.ts` 的 `permissions: every Agent host gates elevated modes or is explicitly exempt` 会枚举 `src/` 里所有 `new Agent(` 的宿主逐个校验——按宿主校验，不是按 `ask: async () => 'n'` 的写法校验。
- `assertModeForHost()` 的 `grantHint` 要覆盖新宿主：给出与该宿主匹配的授权方式，别让 cron / web 场景收到"加 `--allow-unattended`"这种错指引。
- 不把密钥、token、Cookie 写入日志、会话记录或记忆文件。
