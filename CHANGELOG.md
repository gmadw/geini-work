# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)（`MAJOR.MINOR.PATCH`）和 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法。
版本号的唯一事实来源是 `package.json` 的 `version` 字段，其余位置都从它派生。

## [Unreleased]

## [3.17.0] - 2027-01-01

- 版本号更新到 3.17.0

## [3.16.1] - 2026-12-31

- 版本号更新到 3.16.1

## [3.16.0] - 2026-12-30

- 版本号更新到 3.16.0

## [3.15.0] - 2026-12-30

- 版本号更新到 3.15.0

## [3.14.0] - 2026-12-30

- 记忆跨进程事务与候选 CAS（P0-1）：新增 `src/file-lock.ts`（独占创建、心跳续期、本机死 PID 立即回收、安全破锁墓碑恢复、仅释放自身锁）与 `src/atomic-write.ts`（`EPERM`/`EBUSY`/`EACCES` 退避重试与临时文件清理）；`src/memory-io.ts` 重构为 `mutateMemoryTx` / `withMemoryLocks`（进程内多键同步 FIFO 批次占位防插队、规范化路径排序一次拿齐锁、AsyncLocalStorage `tx` 覆盖断言与防自死锁）。热冷层记忆、遗忘墓碑、证据计数与候选队列写入（`Memory` 工具 add/remove、CLI `memory add`、内置记忆钩子、历史压缩）统一进事务锁内重读与原子写回；新增纯策略 `core/insights/memory-write-policy.ts` 与命令层 `src/memory-write.ts`，CLI/钩子保留各自原墓碑规则。
- 候选 `revision` 乐观锁：`core/insights/candidates.ts` 引入 `revision`（新建 1，合并更新与裁决 +1，不可变克隆修改）；`reviewCandidates` 新增 `expectedRevisions` / `expectedRevision` 在锁内任何副作用前原子预校验，过期抛 `STALE_CANDIDATE_REVISION` 且零文件写入，不传版本保持原幂等跳过；CLI `geini memory review` 支持 `--expect <rev>` 或 `--expect <id>:<rev>[,id2:rev2]`（`src/cli.ts` 与 `src/memory-candidates.ts`）。
- 技能/插件目录原子覆盖与镜像止损：新增 `src/directory-swap.ts`，`installSkill` 与插件安装/更新改为同卷 `.incoming` 拷贝 → 目标锁内复查 → `dest → .prev` 与 `.incoming → dest` 两段改名与失败自动回滚（绝不先 `rm(dest)`），自动恢复孤儿 `.prev`、清理死进程 `.incoming` 且不动活进程 `.incoming`，锁文件放系统临时目录（不在技能/插件目录留锁文件），技能扫描跳过 `.` 隐藏目录；`src/memory-mirror.ts` / `scripts/memory-mirror.ts` / cron `memory-mirror` 默认改为 `keepExisting: true` 合并保留外部图谱写入，显式 `--replace`（或 `keepExisting: false`）才整份替换。
- ACP 权限桥与 `AcpCall` 边界收口（P0-2）：新增 `src/acp-host-bridge.ts` 并接入 `src/acp.ts` 与 `src/acp-stdio-client.ts`（`onPermission` / `fsBridge`）——远端 `session/request_permission` 与 `fs/read_text_file` / `fs/write_text_file` 统一走宿主权限模型、内置守卫与 `workspaceRoot`/`readRoots` 硬边界（含符号链接/junction 祖先防逃逸）；`fs/write_text_file` 走宿主 `Write` 全管线（权限卡、钩子、`tool_started` 检查点与原子写），不再裸写磁盘；`readOnly`（`Verify`）与写根越界硬拒先于弹窗且不受 `bypassPermissions` 覆盖；交互宿主逐条弹卡而非全拒，放行只映射为 `allow_once`（绝不返回 `allow_always`、不写 `autoApprove`），无人值守按显式 `unattendedGrant` 白名单判定；目标 `cwd` 限制在允许根内，越界未批准不 spawn、批准后仅本次扩大；`AcpCall` 移除 `token` 入参，HTTP 凭证仅从同源 `acpHttpUrl` 绑定的 `acpHttpToken` / `acpHttpTokenEnv` 读取，并加入 `WORKER_EXCLUDED` 与 `SUBAGENT_EXCLUDED_TOOLS`；所有裁决写 `acp_permission` 账本并在 `geini why` 展示。
- Schema-first 补全、语义元数据与结构化闭环（P0-3）：`core/tool-schema.ts` 拆出原语模块 `core/tool-schema-coerce.ts`，补全 `additionalProperties`/`const`/`maxLength`/`pattern`（防嵌套量词 ReDoS）/`minItems`/`maxItems`/`anyOf`/`oneOf`（严格单匹配）/`allOf`/`not`/本地 `$ref`（JSON Pointer 反转义、环保护与未定义引用拒绝），导出 `validateJsonSchema` 与 `resolveSchemaMode`；新增 `schemaMode` / `schemaModes[tool]` 单工具回退（`warn` 记单条 `schema_precheck_warn` 后放行执行，`enforce` 默认保持严格拒绝），消除 `Agent.runTool` 与 `executeTool` 双重预检。`core/tool-policy.ts` 新增 `toolMetadataFor` 并经 `src/tool-registry.ts` `toolDefinitions` 透出语义元数据（`parallelSafe` 与调度器一致、外部 hint 只收紧不放宽），四家 provider 工具线表保持白名单零泄漏。新增 `core/tool-result.ts` 内部信封与脱敏限长工具，MCP `mcpToolDefinition` 携带 `outputSchema` 并在信封层强校验 `structuredContent`，`McpClient` / `McpHttpClient` 新增 `callToolEnvelope`（`callTool` 字符串契约不变）；`Agent.runTool` 与 `executeTool` 支持 `rawToolEnvelope` 内部互通，模型 `tool_result` 块保持纯字符串/媒体块不变，成功结构化结果经脱敏与 32KB 封顶写入账本 `structuredContent`、64 条有界 LRU（`agent.getToolStructuredResult(toolUseId)`）、`onToolEnd` 第三参 meta 与 dataset `toolCalls[].structuredContent`。
- 工具耗时四段拆分：`Agent.runTool` 的 `tool_result` 账本新增互不重叠的 `wallDurationMs`、`execDurationMs`、`approvalWaitMs`、`hookDurationMs`（满足三者之和 ≤ `wallDurationMs`），保留 `durationMs` 兼容并让 `approvalMs` 对齐 `approvalWaitMs`（含被拒绝路径的权限等待）；`core/ledger.ts` 导出 `formatToolTimingSegments`，`renderWhy`、`renderMarkdown` 与 Web 时间线（`web/timeline.ts`、`web/timeline-view.ts`，数据经 `plainTurns` 透传）展示“总 X（执行 A · 权限 B · 钩子 C）”分段瀑布，旧账本自动回退原格式。新增账本事件说明与 `README.md` / `README.en.md` 契约说明，`docs/dependency-health.md` 与 `docs/insights.md` 重新生成。

## [3.13.1] - 2026-12-30

- 新增 F005 工作记忆协议（`workingMemoryMode`，默认 `"off"` 完全保持旧行为不变；可选 `auto` / `small` / `standard` / `large` / `xlarge`）：`dataMapTokens / queryRowLimit / toolOutputTokens / roundEvidenceTokens / stateCardTokens / historyRounds / actionSet / supportVerifier / maxSupportRetries` 按档位联动；`auto` 按窗口选档，本地/内网端点初始化时用 `checkTools` 探测工具调用能力（不支持原生工具调用时档位不低于 `standard`、收回 `core` 动作集并开启支撑核验，探测结果记 `working_memory_probe`）。CLI 支持 `--working-memory <mode>` / `geini config set workingMemoryMode=<mode>`；小窗口（≤32k）且关闭时 `providerCapabilityWarnings` 给出不阻断建议。
- 新增三个只读工具：`DataMap`（确定性数据地图：文件清单、行数上限、CSV/TSV/JSONL 列名与类型、时间范围、日志级别，按 `(target,size,mtime)` 签名缓存，数据不读进上下文）、`TableQuery`（流式扫描 CSV/TSV/JSONL，支持 `where / group_by / aggregate(count,sum,avg,min,max,count_distinct) / sort / limit / offset / columns`，超扫描上限如实标 `complete=false`）、`OutputFetch`（按稳定句柄 `o<N>` 分页回取被压缩网关落盘的完整脱敏输出）。均登记 `BUILTIN_TOOL_POLICY`（`parallelRead + selfPaged`），0 命中附固定四步动作提示。
- 新增工具结果压缩网关与滚动状态卡：按工具结构感知压缩（Read 行号续读、检索条数、Bash 先保错误行与 `[exit code: N]`、表头保留、外部内容边界保壳），超出单次/单轮预算时全文脱敏落 `artifactsDir/outputs/o<N>.txt` 并附句柄；状态卡固定四分区（任务规格/已确认事实/未解决问题/下一步）由宿主确定性重建并持久化 `state-card.json`，请求投影只发状态卡 + 最近工具轮组（保持 tool_use/tool_result 配对），压缩改为 `compaction mode:"state-card"` 且不调摘要模型（保留 evicted 供 Recall 回取），`off` 时全部走旧路径。
- 新增确定性支撑验证器（`core/support-verifier.ts`）：完成闸门通过后核对最终回答里的引号/代码/路径/行号/数字能否在本轮已取证据与状态卡中找到字面支撑，`standard` 忽略裸数字、`strict` 连数字一起查；不支撑时按问题难度限次注入 `[harness] 支撑检查` 再检索，次数用尽如实记 `support_check action:"exhausted"` 不阻断收尾，`systemWake` 与 `supportVerifier:"off"` 不触发；证据统一在 `onToolResult` 记录（覆盖 OutputFetch/Task）。
- `Digest` 与工作记忆衔接：分块子代理显式 `workingMemory:false`（`spawnSubAgent` 仅在子配置副本改 `workingMemoryMode:"off"`，父配置不变）；WM 开启时 `Digest` 默认自动补读 `unresolved.needs` 指向且未映射的分块（一轮、最多 4 块、不递归；第一轮选中数+补读数超过 `max_chunks` 时一块都不补读），记 `digest_followup { requested, mapped, skipped }` 并如实提示未补读原因，`follow_needs=false` 可关闭；成功消化后在状态卡记 `digest` 事实。
- 文档与审计：新增 `docs/decisions/0017-working-memory-protocol.md`，`docs/features/F005-working-memory-large-data.md` 标 `done` 并补落地记录，`README.md` / `README.en.md` 新增工作记忆协议一节，`AGENTS.md` 的工作记忆协议与目录约定同步更新，`docs/dependency-health.md` / `docs/insights.md` 重新生成（insights Markdown 固定附 F005 账本事件说明表）；新增账本事件 `data_map / table_query / gateway_compress / gateway_output_fetch / state_card_update / support_check / digest_followup / working_memory_probe`。

## [3.13.0] - 2026-12-30

- 版本号更新到 3.13.0

## [3.12.0] - 2026-12-30

- 版本号更新到 3.12.0

## [3.11.0] - 2026-12-29

- 版本号更新到 3.11.0

## [3.10.2] - 2026-12-29

- 修复执行后端 `network` 默认压成 `host` 导致覆盖沙箱网络档位的问题：`execution.network` 未设置时继承 `sandbox.network`（`host`/`none`/`ask` 三档与逐条放行语义一致），容器 `ask`/`none` 落 `--network none`。
- 打通本地沙箱不可用但 `execution.backend=docker` 可用时的隔离状态合成（`effectiveSandboxStatus`）：`sandbox.mode=require` 与 Docker 隔离不再互斥拒绝，Web `/api/state`、启动提示、账本与 `bashPreflight` 保持一致。
- `Skill` 工具声明 `readOnly: true` 并返回 `Location` / `Base directory`，只读边界（含 Worker `readOnly` scope 与 plan 模式）允许读取技能目录内 `references/`、`scripts/`，技能目录本身始终只读且禁用后即时收回权限；Worker 默认工具白名单纳入 `Skill`，池化 Worker runtime 继承 Router 已开启技能；`bundled skills`（包内 `skills/`）进入最低优先级技能目录并随 npm 包发布，`skill-creator` 契约重写为 geini 原生工具/路径/shell 语义，`lint-skill.js` 拦截外部宿主契约残留。
- 测试与门禁健壮性：`acpChild` 增加请求超时、stderr 诊断、子进程退出/EPIPE 立即 reject 与整棵进程树清理；`scripts/gate.ts` 每步墙钟超时（`GEINI_GATE_STEP_TIMEOUT_MS` 可覆盖）并超时/信号终止进程树；`terminateProcessTree` 修复永久去重吞掉二次升级清理的问题并清扫孤儿孙进程；干净克隆/解包不再因缺少 `vendor/rg` 或外层 `.git` 失败（内置 Grep 纯 JS 回退实测、`GEINI_BUNDLED_RG_TEST=1` 严格校验捆绑二进制、自建临时 git 仓库、内置技能断言自包含）；消除 TUI 拖选高亮用例的回合并发竞态。
- npm 包与真实入口：包名改为合法的 `geini-work`，源码根 `package.json` 保持 `.ts` 直跑入口不变，可安装包通过 `scripts/build-npm-package.ts`（`npm run build:package` / `pack:package` / `publish:package`）在 `build/npm-package` 生成纯 JS 暂存包（内置 `stripTypeScriptTypes` 剥离类型、`.ts/.mts` 导入改写为 `.js/.mjs`、模块图闭合与非 `node:` 外部依赖审计，规避 Node 拒绝剥离 `node_modules` 内 `.ts` 的平台限制）；根 `prepack` 护栏（`scripts/guard-raw-npm-pack.ts`）默认拦截误在源码根目录裸 `npm pack`/`npm publish`；npm `bin.geini` 指向带 shebang 的真实入口 `bin/geini-cli.mjs`（纯 JS 前置校验 Node ≥ 22.18、共享 `src/startup.ts` 预检、不写 PATH 启动器、同进程执行 `src/cli.ts` `main()`），`defaultEntryPath` / `shell-command` / `web-server` 静态层兼容源码 `.ts` 与编译 `.js` 双形态，`files` 纳入内置技能；新增 `scripts/package-smoke.ts`（`npm run test:package`，已纳入 `verify`/`gate`）做真实暂存构建、`npm pack` 与全新缓存离线全局安装端到端冒烟（覆盖 shim、包名导入、内置技能与引用、MCP `.mjs`、Web 静态资源与 lint 脚本）。

## [3.10.1] - 2026-12-29

- 版本号更新到 3.10.1

## [3.10.0] - 2026-12-29

- 版本号更新到 3.10.0

## [3.9.1] - 2026-12-29

- 版本号更新到 3.9.1

## [3.9.0] - 2026-12-28

- 版本号更新到 3.9.0

## [3.8.0] - 2026-12-28

- 版本号更新到 3.8.0

## [3.7.0] - 2026-12-28

- 版本号更新到 3.7.0

## [3.6.0] - 2026-12-28

- 版本号更新到 3.6.0

## [3.5.9] - 2026-12-28

- 版本号更新到 3.5.9

## [3.5.8] - 2026-12-28

- 版本号更新到 3.5.8

## [3.5.7] - 2026-12-28

- 版本号更新到 3.5.7

## [3.5.6] - 2026-12-28

- 版本号更新到 3.5.6

## [3.5.5] - 2026-12-28

- 版本号更新到 3.5.5

## [3.5.4] - 2026-12-27

- 版本号更新到 3.5.4

## [3.5.3] - 2026-12-27

- 版本号更新到 3.5.3

## [3.5.2] - 2026-12-27

- 版本号更新到 3.5.2

## [3.5.1] - 2026-12-27

- 版本号更新到 3.5.1

## [3.5.0] - 2026-12-27

- 版本号更新到 3.5.0

## [3.4.0] - 2026-12-27

- 版本号更新到 3.4.0

## [3.3.1] - 2026-12-26

- 版本号更新到 3.3.1

## [3.3.0] - 2026-12-26

### Added
- 声明式护栏策略层（check-only）：`core/policy.ts` + `src/policy.ts`，读取 `~/.geini/policy.json` 与 `<cwd>/.geini/policy.json`，在外部工具结果（`external`）与最终输出（`output`）两个阶段执行 `flag` / `redact` / `block`；内置外部内容提示注入规则与 `output.secret` 凭据脱敏（含 URL 查询参数凭据）；命中写账本 `policy_verdict`；新增 `geini policy [list]` 与 `geini policy check "<text>" [--stage external|output] [--json]`。
- 可插拔 Bash 执行后端：`config.execution` 支持 `local`（默认）/ `docker` / `ssh`；新增 `core/exec-backend.ts`、`src/execution.ts`（`docker --version` / `ssh -V` 探测与缓存）；后端不可用时 fail-closed 拒绝 `Bash`（`blockedBy: "execution"`），`sandbox_verdict` 与 `GET /api/state` 带 `execution` 摘要；子代理继承父会话执行后端。
- 轨迹→评测数据集导出：`core/dataset.ts` + `src/dataset.ts`，新增 `geini dataset export [--session <id>|--all] [--limit 20] [--max-chars 2000] [--out <file>] [--json]`，把会话账本按轮组装为脱敏 JSONL（路径/凭据/敏感键脱敏、长度截断、未闭合轮标 `incomplete`），输出统计摘要。
- `src/agent/request-runner.ts` 流式文本增量在落终端前先过凭据脱敏。

### Docs
- README 新增「执行后端（execution）」「护栏策略（policy）」「轨迹数据集导出（dataset）」章节及「当前边界」补充。

## [3.2.0] - 2026-12-26

### Added
- 记忆失效写侧血缘：作废不再删行，改写 `supersededBy` / `invalidAt` 元数据；新增 `geini memory history` 查看“过去什么为真”；`geini memory`、`/memory` 与记忆工具跳过失效条目。
- SDK 嵌入出口：`package.json` 增加 `exports` 映射（`.`、`./sdk`、`./core/*`），新增 `src/sdk.ts` 门面（`createHostAgent` / `Agent` / `Session` / `createRuntime`）；README 增加“嵌入为 SDK（二次开发）”与稳定契约。
- 画像双态：`~/.geini/USER.md` 增加“近期活动（近 14 天工作区、进行中的 Space、命令偏好变化）”段，会话结束自动刷新，并新增内置 cron 任务 `profile-refresh`；段外手写区保留。
- SOP 流程资产化：`.geini/sops/<name>.json` 声明式阶段模板（阶段、agent、验收、`gate: verify|approve`），Router 的 `Sop` 工具逐阶段派发并把运行记录写到 `.geini/sops/runs/`。
- 沙箱 `mode=require` 改为 fail-closed：后端不可用（含 Windows）时拒绝 `Bash` 并给出原因与解除办法，工具层同样兜底拒绝；`GET /api/state` 新增 `sandbox` 状态字段；README 增加“沙箱（sandbox）”一节。

### Changed
- `sandbox.mode=require` 后端不可用时的启动提示改为“Bash 命令将被拒绝”（不再声称会无隔离执行），`auto` 才提示无隔离执行。
- 会话洞察把沙箱拒绝记为 `blockedBy: "sandbox"` 的拒绝项。

## [3.1.0] - 2026-12-26

### Added
- 质量门禁 `npm run gate`（`scripts/gate.ts`）：按 package.json 的 verify 链逐项执行，再跑 typecheck、导入说明符、架构检查、memory:eval、long-task-quality 与 prompt-shadow；支持 `--list` / `--only` / `--skip` / `--bail`。
- 离线红队对抗集 `npm run redteam`（`test/redteam.ts`，7 项检查），并补齐 `core/guard.ts` 对「网络内容管道给 shell / iex」「base64 解码管道给解释器」的拒绝规则。
- 技能自改进闭环：`geini skill review`（`--propose` 离线蒸馏新建与改进草稿、`--accept` 先过 skill-review 再安装或更新并保留 `.bak`、`--reject` / `--reopen`、`--usage` 查看载入与失败率）；新增内置 cron 任务 `skill-propose`。草稿只进 `skill-candidates.json`，不 accept 不会改动 `skills/`。
- Web 信任边界（`core/web-security.ts`、`src/web-auth.ts`）：Host / Origin 校验、认证失败限流、写请求只认 `Authorization: Bearer`（`?token=` 仅限 GET/HEAD）、认证失败审计行；`test/web-security.ts` 专项测试。

### Fixed
- `test/long-task-p0.ts` 的「续跑复述校验」用例剧本过期（基线 `b91fcdd` 上即失败）：写后用 `echo test` 不算真实验证，完成闸门会追问一次，用例补充第 6 个回复并断言追问轮工具表不收缩。

### Changed
- `SessionDigest` 升到 v2：回合新增 `gate`（完成闸门结论）与 `skillLoads`（成功载入的技能名），供技能使用统计与草稿资格判断使用。
- `geini profile` 子命令实现移到 `src/profile-command.ts`，为 `geini skill` 腾出 `src/cli.ts` 行数预算。

## [3.0.0] - 2026-12-25

- 版本号更新到 3.0.0

## [2.0.0] - 2026-12-24

- 版本号更新到 2.0.0

## [1.0.0] - 2026-12-21

- 版本号更新到 1.0.0

## [0.1.0] - 2026-12-21

### Added
- 初始版本基线：工具调用循环、权限审批、会话恢复与分叉、长期记忆、技能/MCP/插件扩展、助理模式、浏览器工作台、定时任务与决策账本。
- 版本号管理：`geini --version`、`geini version [show|check|bump]`、`scripts/version.mjs`，以及以 `package.json` 为单一事实来源的 CHANGELOG 与发布标签流程。
