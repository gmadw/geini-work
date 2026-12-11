---
feature_ids: [F001]
related_features: []
topics: [advisor, model-registry, collaboration]
doc_kind: spec
created: 2026-12-09
---

# F001: 顾问—干活模型协作

> Status: done | Owner: geini

## Why

主执行模型通常是速度优先的 Flash 模型。在多文件改造、连续修复失败、安全审查和最终复核等关键节点，允许用户手动调用旗舰模型做只读顾问，可以用按需成本换取独立判断，同时避免常驻双模型的延迟、费用和上下文污染。

## What

- 主 Agent 继续负责会话、工具、文件修改、测试与用户交付。
- `Advisor` 只在当前会话手动开启后进入主 Agent 工具清单；Router、`Task` 和 Route Worker 不继承。
- 顾问使用 `models.json` 中独立登记的 provider / endpoint / API key / model / thinking，不改写主模型配置。
- 宿主组装有界任务简报和证据包：最近对话与工具结果、工作区文件、可选 git diff；执行者自述单列为 `WORKER_CLAIMS`。
- 顾问请求不带工具，输出 `agree / revise / block / need_more_evidence`、证据引用、建议、假设、补证请求与置信度。
- 每轮默认最多 2 次，证据默认最多 30,000 字符，请求默认 120 秒超时。
- `/advisor on|off` 控制会话开关，`/advisor model <名称>` 持久化模型选择，`/advisor <问题>` 单次咨询。
- Web 输入坞提供相同开关和模型选择；新会话、恢复历史会话时开关复位，模型选择保留。
- `advisor_request / advisor_response` 写入账本，顾问 token 与费用计入会话合计。

## Acceptance Criteria

- [x] AC-1: 默认关闭，主 Agent 和 Web 工具清单均不展示 Advisor。
- [x] AC-2: 开启后使用独立顾问配置，请求无工具，主配置不被修改。
- [x] AC-3: 证据包可追溯、有硬字符上限，工作区外文件被拒绝，执行者自述不冒充独立证据。
- [x] AC-4: 超次、超时、非结构化输出均有确定行为，不允许无限讨论或无限等待。
- [x] AC-5: CLI 与 Web 均可开启、关闭和单次咨询；会话切换不会泄露开启状态。
- [x] AC-6: 顾问用量与费用进入账本和会话统计。
- [x] AC-7: `node test/verify.js` 全部通过，顾问专项覆盖核心、Agent、CLI、Web 和统计。

## Dependencies

复用 `core/client.js` 三协议调用、`model-registry.js`、`Session` 账本、现有输入坞切换组件。无新增运行时依赖。

## Risk

- 顾问意见仍可能错误，因此不直接写文件、不批准权限、不替代测试，主 Agent 必须继续验证。
- 证据会发送到顾问端点；开启时 CLI 与 Web 都明确展示 provider / baseUrl。
- 旗舰模型质量收益需后续通过同任务 A/B 对照评估，不能以调用次数代替效果。

## Open Questions

后续是否增加由宿主执行的“按需补证”第二轮，以及是否基于对照实验开放有限的自动触发；均不属于本期范围。
