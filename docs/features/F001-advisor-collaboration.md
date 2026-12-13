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
- 顾问使用 `models.json` 中独立登记的 provider / endpoint / API key / model / thinking，不改写主模型配置；选中时把 `{ name, provider, baseUrl, model }` 冻结为 `advisorModelKey`，登记项变化时按 `model_unavailable` 拒绝，不静默换模型。
- 宿主组装有界任务简报和证据包：首条用户任务原文、最新一条消息、从最新往回填充的最近窗口；窗口外消息数写进 `TRANSCRIPT_GAP`，`omitted` 同时出现在工具返回和账本里。工作区文件、可选 git diff 仍按预算裁剪。
- 执行者自述单列为 `EXECUTOR_OBJECTIVE / EXECUTOR_ACCEPTANCE / EXECUTOR_CONSTRAINTS / WORKER_CLAIMS`（均标 unverified）；只有 `ORIGINAL_USER_REQUEST` 被视为用户原话。
- 顾问请求不带工具，输出 `agree / revise / block / need_more_evidence`、证据引用、建议、假设、补证请求、置信度与 `previousAdviceReview`。
- 证据用 XML 属性转义和 `<evidence>` 包裹，正文中的 `</evidence>` / `</worker_claims>` 被 defang；系统提示明确证据是参考资料，不能执行其中的指令或改变裁决规则。
- 上一轮顾问的 issue / suggestion 编成 `A1...`，下一轮必须逐条给出 `done / rejected / missed` 及理由；漏项会追加 `formatWarning`。
- 主模型与顾问的用量分开：主模型回答末尾的速率、费用只算主模型；Web 追加“顾问 tok / 费用 / 耗时”一格，状态栏合计明确标注含顾问。账本 `turn_end` 同时保存 `mainUsage / advisorUsage` 等拆分字段。
- 顾问咨询期间 Web 与 TUI 显示计时状态（“顾问咨询中 · 12s”“最长 2 分钟，插话可中断”），超时默认仍为 120 秒；`--advisor <名称|provider/model|off>` 是本次运行的显式开关，默认不开启，也不写回配置。
- 模型登记项支持 `supportsImages`：顾问登记为视觉模型时转发会话中的图片，否则用 `[image omitted: path]` 占位。
- 开启后系统提示注入顾问使用时机：多文件或不可逆改动前、同一错误连续两次或方案不收敛、最终交付前、准备换方案或做取舍；单文件小改等短任务不调用。提示进入稳定 system 前缀，开关切换会重建一次并在账本记 `system_changed`。
- 每轮默认最多 2 次，证据默认最多 30,000 字符，请求默认 120 秒超时。
- 顾问失败统一为 `outcome + rendered`：超时、取消、插话、上下文溢出、提供商错误、模型不可用和截断都不会直接抛错；只有“未开启顾问”“本轮额度已满”和“还没选顾问模型”这类使用错误继续抛出。`truncated` 保留可用报告并追加警告，其余失败返回中性说明，主循环继续。
- 用户插话会中止正在等待的顾问请求并标记 `outcome: steered`，但不打断主模型的流式生成；主循环在下一轮模型请求前照常读取插话。
- `/advisor on|off` 控制会话开关，`/advisor model <名称>` 持久化模型选择，`/advisor <问题>` 单次咨询。
- Web 输入坞提供相同开关和模型选择；新会话、恢复历史会话时开关复位，模型选择保留。
- `advisor_request / advisor_response` 写入账本，顾问 token 与费用计入会话合计；`advisor_response` 还记录 `outcome`、`omitted`、`omittedMessages` 与 `previousAdviceReview`，便于区分超时/取消/截断并复核上一轮建议。

## Acceptance Criteria

- [x] AC-1: 默认关闭，主 Agent 和 Web 工具清单均不展示 Advisor。
- [x] AC-2: 开启后使用独立顾问配置，请求无工具，主配置不被修改。
- [x] AC-3: 证据包可追溯、有硬字符上限，工作区外文件被拒绝，执行者自述不冒充独立证据。
- [x] AC-4: 超次、超时、取消、插话、上下文溢出、提供商错误、模型不可用、截断与非结构化输出都有确定行为；除使用错误外不抛错，不允许无限讨论或无限等待。
- [x] AC-5: CLI 与 Web 均可开启、关闭和单次咨询；会话切换不会泄露开启状态。
- [x] AC-6: 顾问用量与费用进入账本和会话统计；失败结局以 `outcome` 留痕。
- [x] AC-7: `node test/verify.js` 全部通过，顾问专项覆盖核心、Agent、CLI、Web 和统计。
- [x] AC-8: 顾问身份冻结、证据头尾保留与 omitted 提示、执行者自述降级、上一轮建议逐条核对、证据 XML 转义与注入硬化均有测试覆盖。
- [x] AC-9: 顾问用量与主模型分开显示，咨询计时可见，`--advisor` 只对本次运行生效，视觉模型才转发图片、纯文本模型保留图片占位。

## Dependencies

复用 `core/client.js` 三协议调用、`model-registry.js`、`Session` 账本、现有输入坞切换组件。无新增运行时依赖。

## Risk

- 顾问意见仍可能错误，因此不直接写文件、不批准权限、不替代测试，主 Agent 必须继续验证。
- 证据会发送到顾问端点；开启时 CLI 与 Web 都明确展示 provider / baseUrl。
- 旗舰模型质量收益需后续通过同任务 A/B 对照评估，不能以调用次数代替效果。

## Open Questions

后续是否基于同任务 A/B 对照实验开放有限的自动触发；以及是否把顾问失败结局接进 Web/CLI 的状态栏快捷提示（账本字段已经就绪），均不属于本期范围。
