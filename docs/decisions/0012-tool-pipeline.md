# 0012 工具流水线阶段化：pre-execute 与 post-execute

- 状态：已采纳
- 日期：2026-12-14

## 背景

一次工具调用要过好几道判断：宿主白名单、失败次数、时间预算、内置守卫、外部钩子、权限模式、工具本体。这些判断原先直接写在 `runTool` 里，靠语句顺序表达优先级——顺序就是语义，但顺序只存在于代码位置，既没法单测，也没法向使用者解释"是谁拦的"。而且结果出来之后只有观察，没有"改写结果"的位置。

## 决策

把工具调用拆成两个**决策点**，判定逻辑抽成纯函数，主循环只负责按决定执行：

| 阶段 | 输入 | 输出 |
|---|---|---|
| `pre-execute` | 内置守卫结论 + 外部钩子结论 | `allow` / `ask` / `deny`（含来源与原因） |
| `post-execute` | 工具结果 + 钩子结论 | 接受 / 替换内容 / 阻断（转成错误结果） |

- `core/tool-pipeline.ts` 提供 `mergePreDecisions()` 与 `applyPostDecision()`，两者都不碰 IO。
- 优先级固定：`deny` > `ask` > `allow`；deny 是终态，不接受"再问一次"。
- 来源必须写清（`guard` / `hook` / `permission`），并进 `blockedBy` 与账本，不允许一律记成"用户拒绝"。
- `post-execute` 的阻断与替换通过钩子返回 `{ "decision": "block" }` / `{ "replaceOutput": "..." }` 表达。

## 备选方案

- **保持现状（顺序即语义）**：改动最小，但每加一道判断都要重新推导顺序，且无法覆盖"deny 不被后续放行覆盖"这类性质。
- **完整事件总线（dsh 的 tools/pre-execute 瀑布）**：扩展性最好，但要引入注册/注销生命周期与作用域，对单体项目是过度设计。
- **只做 pre、不做 post**：少一半工作量；但"工具输出被钩子改写"是最常见的需求（脱敏、截断、注入上下文），没有这个位置就只能让工具自己感知钩子。
- **把权限模式也并入 pre 决策**：模式是"要不要问人"，不是"能不能跑"，混进来会让 deny 的终态性依赖模式判断，正好破坏上一条不变量。

## 后果

- 判定变成纯函数，可以单独覆盖优先级矩阵与"deny 不可被高权限模式翻回"。
- `runTool` 变短，但多了一层间接；调试时要先看 merge 结果再看执行。
- 钩子协议新增 `replaceOutput`，需要与既有 `decision: "block"` 共存；两种写法都能表达阻断，取最先命中的。

## 验证

- `node test/verify.ts`：`tool pipeline: pre-execute merges guard and hook with deny first`、`tool pipeline: post-execute can replace or block a result`、`agent: a PostToolUse hook can replace or block the tool result`。
- 回归：既有 `guard: ...`、`builtin hooks: ...`、`agent: permission denial ...` 用例必须保持绿。
