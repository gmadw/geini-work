# Insights（自动生成）

> 由 `node scripts/insights-report.ts` 生成于 2026-12-30T12:09:06.648Z。
> 只含计数、工具名、命令动词、相对路径与归一化错误签名；不含 prompt、助手原文、绝对路径与凭据。

## 样本

- 会话 0 个（无账本 0 个，跳过 0 个超大文件）
- 回合 0 轮 / 工具调用 0 次
- 时间跨度 ? ~ ?

## 效率

- 轮/回合：mean 0 / p50 0 / p90 0
- tokens/回合：mean 0 / p50 0 / p90 0
- 缓存命中：无 usage 记录
- 压缩：0 次，涉及 0 轮，驱逐 0 条消息

## 结局分布

（无）

## 失败 Top

（无）

### 错误签名

（无）

- 拒绝/拦截 0 次；重复调用 0 次（0 轮）；Edit 未先 Read 0 次

## 习惯

（无）

- 命令动词：无
- 技能：启用 0 个，实际使用 无
- MCP：启用 0 个，未使用 无

## 趋势

近 14 天（2026-12-17 ~ 2026-12-30，0 轮）对比前 14 天（2026-12-03 ~ 2026-12-16，0 轮）：

| 指标 | recent | prior | delta | 方向 |
| --- | --- | --- | --- | --- |
| 轮/回合 | - | - | - | 样本不足 |
| tokens/回合 | - | - | - | 样本不足 |
| 工具错误率 | - | - | - | 样本不足 |
| 拒绝/拦截率 | - | - | - | 样本不足 |
| 重复调用率 | - | - | - | 样本不足 |
| Edit 未先 Read 率 | - | - | - | 样本不足 |
| 原地打转率 | - | - | - | 样本不足 |
| 超轮次率 | - | - | - | 样本不足 |
| 压缩率 | - | - | - | 样本不足 |

## 经验

（无）

## 待审候选

（无）

## 工作记忆协议账本事件（F005）

| 事件 | 核心字段 | 触发 |
| --- | --- | --- |
| `data_map` | `files, bytes, lines, tokens, handle, cached, truncated` | DataMap 工具 / survey |
| `table_query` | `file, matched, returned, scannedRows, complete, stoppedAtBytes` | TableQuery 工具 |
| `gateway_compress` | `round, tool, strategy, handle, beforeTokens, afterTokens, budgetHit` | 工具结果超过单次/单轮预算被压缩时 |
| `gateway_output_fetch` | `handle, offset, chars, totalChars` | OutputFetch 按句柄分页 |
| `state_card_update` | `round, reason, tokens` | 状态卡变化（user_input / round / fact） |
| `compaction`（`mode: "state-card"`） | `mode, before, after, removed, summarized: 0, stateCardTokens, checkpoint, evicted` | 状态卡折叠更早历史（不调摘要模型） |
| `support_check` | `round, action, retry, depth, checked, supported, coverage, unsupported(≤8), sufficient` | 完成闸门通过后的支撑核验 |
| `digest_followup` | `requested, mapped, skipped` | Digest 按 unresolved.needs 补读未映射分块 |
| `working_memory_probe` | `provider, model, toolCalling, windowTier, tier, supportVerifier, actionSet, cached` | auto 模式本地端点工具能力探测 |
| `acp_permission` | `action, name, runner, kind, source, digest, reason, command` | ACP 权限桥每次裁决（read-only / builtin-guard / workspace-boundary / 交互授权 / 无人值守白名单 / user-cwd-scope） |
| `schema_precheck_warn` | `name, mode, totalErrors, fields（Agent 主链另带 round）` | `schemaMode: "warn"` 预检未通过但放行工具执行时（每次调用只记一条） |
| `tool_result`（分段与结构化旁路字段） | `wallDurationMs, execDurationMs, approvalWaitMs, hookDurationMs`（兼容字段 `durationMs`、`approvalMs`；可选 `structuredContent`） | 工具结果记录：四段互不重叠耗时供 why/Markdown/Web 瀑布展示；`structuredContent` 仅成功且脱敏时附带 |

复现：`node scripts/insights-report.ts --out docs/insights.md`
