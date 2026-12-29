# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)（`MAJOR.MINOR.PATCH`）和 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法。
版本号的唯一事实来源是 `package.json` 的 `version` 字段，其余位置都从它派生。

## [Unreleased]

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
