# 0016 第三阶段：MCP 协议补齐、记忆分词与 IDF、Recall 句柄、工具策略元数据与可选 OTel

- 状态：已采纳
- 日期：2026-12-23

## 背景

对照参考智能体项目集评估后，第三阶段需要在零运行时依赖与 `core/` 平台无关的硬约束下补齐五类能力：MCP 的 `structuredContent` 与 `list_changed`、取消协议；中文记忆检索的伪二元组与高频套话压制；压缩后 Recall 只给 400 字片段导致的反复换词猜片段；工具并行/脱敏/外部边界名单散落多处；以及可观测性导出不能静默外发提示词或密钥。同时，记忆与工具策略涉及模型行为，不能只靠单测判断优劣。

## 决策

1. MCP：stdio 与 HTTP 客户端拆分为独立模块（`src/mcp-client.js`、`src/mcp-http-client.js`），`structuredContent` 经 `core/mcp-tool.js` 统一拼入工具结果；外部 `AbortSignal` 与超时均发送 `notifications/cancelled`；仅在服务端声明 `tools.listChanged` 时订阅通知，工具表原位热刷新并递增 `extensions.version` 同步提示与缓存。
2. 记忆排序：只对连续汉字段切二元组（孤立单字保留单字 token），IDF 采用 BM25 平滑公式并在全量候选池计算后再过滤；`memoryRankingMode: 'legacy'` 与 `recallPrompt` 保留作基线与回滚开关。修复 `init()` 空查询锁定上下文记忆块的缺陷：首轮真实提问在 `send()` 内触发一次重选并重建 `contextMessage`，首轮之后冻结以保证 KV cache 前缀稳定。
3. Recall：搜索结果附 `<session>:L<行号>` / `<session>:L<行号>:e<index>` 稳定句柄，`handle` 参数支持逗号分隔多个句柄与 `offset` 分页；压缩摘要末尾提示词引导“搜索拿句柄、按句柄取全文”。
4. 工具策略：并发只读、外部不可信边界、秘密脱敏、自分页与工件写入追踪统一收敛到 `core/tool-policy.js`；声明 `readOnlyHint` 的 MCP 工具在元数据模式下可并行。`agent.js` 顺手拆出后台任务编排（`src/background-jobs.js` 与 `core/background-render.js`），`mcp.js` 拆出两个客户端类后降至 450 行以内。
5. OTel：默认关闭（必须显式 `otel.enabled` 或 `GEINI_OTEL_ENABLED=1`），支持 OTLP/HTTP JSON 与本地 JSONL；span 属性只含模型/工具名、数值与布尔状态、token 数与耗时，绝不导出 prompt 或工具入参原文。
6. CodeAct 不进主线：代码生成式工具执行只保留为隔离沙箱实验的候选方向，本仓库不引入 CodeAct 工具或执行链路。

## 备选方案

- **方案 A：记忆按字符整体滑窗切二元组**：会跨英文、标点和空格拼出「改 src 超 → 改超」这类伪词，未选；改为仅连续汉字段内切分。
- **方案 B：记忆排序每次用户输入都重算并改写上下文消息**：会破坏多轮对话的 KV cache 前缀稳定，未选；只在首轮提问落定时重选一次，之后冻结，跨轮补记忆走 `Memory` recall 工具。
- **方案 C：OTel 默认跟随 `OTEL_EXPORTER_OTLP_ENDPOINT` 环境变量自动开启**：终端或 CI 环境常预设该变量，容易在用户不知情时外发遥测元数据，未选；坚持显式开关双通道开启。
- **方案 D：CodeAct 作为默认代码执行路径替代工具调用**：零依赖约束下仍需隔离执行环境与额外安全审查，且缺真实 A/B 证据支撑其收益，未选；仅保留为隔离实验议题。

## 后果

- 换来协议兼容性（结构化结果不丢、工具动态上下线自动生效、取消可传递到子进程与服务端）和可回滚的排序/提示开关。
- `toolSchedulingStrategy: 'legacy'` 同时控制旧并行名单与关闭并行提示，属于“旧调度策略包”开关；纯提示消融需用 `toolSchedulingPrompt: false` 配合 `toolSchedulingStrategy: 'metadata'`。
- 全量句柄取回会把更长原文注入后续上下文，token 收益依赖模型是否减少检索轮次；真实效果以 A/B 实测报告（`docs/phase3-ab.md`）为准，不凭直觉假定改善。
- `agent.js` 仍为超限大文件，本次只按约定拆走本任务直接涉及的后台与策略逻辑，不做无关大搬迁。

## 验证

- 确定性回归：`node test/verify.js`（含 MCP stdio/HTTP 取消与热刷新、IDF 与 CJK 分词、Recall 句柄分页、OTel 配对与不泄密、首轮记忆重排等用例）与 `npm run verify` 必须 0 failed。
- 硬约束：`node scripts/dep-health.mjs` 保持 0 运行时依赖，`core/` 无 `node:` 与 `process`。
- 真实模型 A/B：运行 `node scripts/phase3-ab.mjs`（主模型 N=12/臂，交叉模型 N=8/臂），对比 `tokens/task`、`验证后返工率`、`任务成功率` 及机制指标（MCP 最大并发、记忆目标入上下文率），报告落盘 `docs/phase3-ab.md`。
