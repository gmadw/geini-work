# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)（`MAJOR.MINOR.PATCH`）和 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法。
版本号的唯一事实来源是 `package.json` 的 `version` 字段，其余位置都从它派生。

## [Unreleased]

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
