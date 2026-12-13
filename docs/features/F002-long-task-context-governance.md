---
feature_ids: [F002]
related_features: [F001]
topics: [long-task, context, compaction, subagent, memory, budget, advisor]
doc_kind: spec
created: 2026-12-10
---

# F002: 复杂长任务应对机制治理

> Status: done | Owner: TBD

## Why

本项目的长任务底座在**可审计性**上强于多数同类实现：append-only 会话、事件账本、被驱逐原文留档、`Recall` 回取、独立只读 `Verify`、权限逐层传递。工具清单按 name 确定性排序以保前缀缓存，skills 走"轻量索引 + 按需展开"，系统提示时间戳是日粒度——这几点都恰好避开了业界已知的坑，不要动。

但对照 2026-12 的三份调研报告，四个维度有明确缺口：**没有预算维度、压缩是自由摘要（必然丢工件轨迹）、子代理交付物是纯自述全文（污染 + 不可验证 + 用量不可归因）、任务状态不落盘（无复诵）**。其中 G01–G03 是正确性缺口，会给出错误结果，不只是效率问题。

优化目标是 **tokens per task**，不是压缩率、不是单请求 token。

## What

四个梯队共 22 项。**G01–G03 优先**，改动集中在 `src/agent.js` 的 `spawnSubAgent`。

> 进度（2026-12-10）：G01–G22 与 P0 行为复核全部完成。`npm run verify` 主套件 **547 passed / 0 failed**、独立套件 **32 passed / 0 failed**（Git 安全目录使用单次进程级配置，未改全局配置）；P0 相关 14 条行为检查通过，其中 7 条为本次新增的真实行为回归用例。
>
> P0 复核补丁：目标重申改按工具 `round`；预算收尾支持 TodoWrite 后的无工具总结、宿主兜底总结及在途模型请求墙钟中断；Task/Route 子代理统一记录 trace 与用量并进入 turn/session 汇总，`replay --full` 和 Advisor 均可按子代理 ID 下钻；resume 先执行只读复述阶段再恢复写工具；无证据的 Advisor `block` 自动降为 `need_more_evidence`。

### 第一梯队：正确性缺口（P0）

- **G01 Task 子代理不检查 `endReason`** ✅
  - 现状：`src/agent.js:608-617` 跑完 `child.send()` 后只抽 assistant 文本，从不读 `child.endReason`
  - 风险：子代理 `stalled` / `round_cap` 时，父代理拿到一段语气完整的自述，与正常完成无法区分
  - 对照：Route 已做对（`src/assistant.js:213-227`），Task 漏了
  - 改法：读 `child.endReason`，非 `completed` 时在回传文本头部标注 `[sub-agent 未完成: <endReason>]`；`endReason` 写进 `subagent_end`
  - 验收：新用例形态照抄 `Route reports round_cap instead of silently accepting a stopped worker`
  - 落地：`spawnSubAgent` 读 `child.lastTurn`，非 `completed` 时回传文本头部标注未完成原因，`subagent_end` 记 `endReason` / `rounds`

- **G02 子代理证据轨迹零留存** ✅
  - 现状：子代理 `session: null`（`src/agent.js:584`），其 `tool_call` / `tool_result` / `compaction` 不进任何账本
  - 风险：父代理与 Advisor 拿到的 100% 是子代理自我汇报，违反"摘要不能由被监督者单方生成"
  - 改法：给子代理一个内存态 ledger sink（不写会话文件），把工具调用压成 `subagent_trace`（名 + 参数摘要 + 结果首行 + `is_error` + 是否写文件），挂在父会话的 `subagent_end` 里
  - 验收：父代理默认不看，但 `ledger replay --full` 与 Advisor 可下钻
  - 落地：子代理用内存 `ledgerSink` 接事件，父会话的 `subagent_end` 带上 `trace`（工具名 + 参数摘要 + 结果首行 + `is_error`）；`geini replay --full` 与 Advisor 都能下钻

- **G03 `subagent_end` 没有用量** ✅
  - 现状：只有 `{ kind, id, ok, durationMs }`（`src/agent.js:622-627`）
  - 风险：Router 最坏 6 轮 × 3 并行 worker × 120 轮，账本查不出任何一个 token / 费用数字
  - 改法：`subagent_end` 补 `rounds` / `usage` / `cost` / `endReason`，账本渲染层汇总进 `turn_end`
  - 验收：一次含 Task 的会话，`ledger` 导出能回答"这个长任务花了多少"
  - 落地：`subagent_end` 补 `rounds` / `usage` / `cost` / `endReason`，账本导出能直接回答"这个长任务花了多少"

### 第二梯队：成本与上下文（P1）

- **G04 MCP / 扩展工具定义每轮全量发送** ✅
  - 现状：`toolDefinitions()` 返回注册表全部工具，`availableTools()` 每轮整包进请求，并计入压缩 overhead
  - 依据：Qoder 实测一次任务 12 万 input token 中 93.5% 是从未调用的工具定义；Cursor 的 MCP 按需加载让总 token 降 46.9%
  - 改法：**索引常驻 + 元工具按需展开**——只发 `name` + 一行描述，新增 `ToolSearch` 元工具返回完整 `input_schema`，展开结果走 tool_result 进上下文
  - 约束：**不要动态增删工具清单**（Manus "Mask, Don't Remove"：破坏前缀缓存 + 幻觉调用）
  - 落地：`src/tools.js` 的 `toolIndexForm()` 只对 `mcp__*` 收窄成 `{ name, 一句话描述 + ToolSearch 提示, 空 properties }`，内置工具保持完整定义（省一次往返）；`ToolSearch` 工具按 `ctx.allowedTools` 过滤，子代理查得到定义但调不动的工具只回「当前会话不可用」，不漏 Task / Verify

- **G05 压缩保留"最近 8 条"是固定条数，不是 token 预算** ✅
  - 现状：`src/agent.js:671` 写死 `keepRecent: 8`
  - 问题：1M 窗口下 8 条可能只有几千 token（压完立刻又涨）；工具输出大时 8 条可能几十万（等于没压）
  - 改法：`keepRecent` 改成尾部 token 预算（压缩后目标量的百分比），保留 `findSplitIndex` 不拆散 tool_use/tool_result 配对的现有保证
  - 落地：尾部按 token 预算保留（不再写死条数），`findSplitIndex` 仍然保证 tool_use / tool_result 不被拆散

- **G06 压缩摘要是自由摘要** ✅
  - 现状：prompt 只有一句 `Keep decisions, file paths, commands already run, and open tasks. Be concise.`（`src/agent.js:636-637`）
  - 依据：Factory.ai 在 36,611 条生产消息上盲评，"工件轨迹（改过哪些文件）"是全部维度最弱项（2.19–2.45/5.0）；胜出机理是**固定分区即清单**，摘要器必须逐项填写或显式留空
  - 改法（性价比最高）：
    1. prompt 换成分区模板：会话意图 / 改过的文件 / 关键决策 / 已试错并放弃的方案 / 未解决问题 / 下一步 / 需保留的约束，逐项必填或显式写"无"
    2. 「改过的文件」与「已试错并放弃的方案」**由 harness 从账本确定性生成**，不交给模型——账本里已有成功的 `Write` / `Edit` 与 `is_error` 记录，这是本项目相对其他实现的独有优势
    3. 摘要末尾固定附通道提示：被压缩原文可用 `Recall` 按关键词回取（`scope=evicted`）——现在模型不知道这条通道存在，等于留了档案没给钥匙
  - 落地：`SUMMARY_SYSTEM_PROMPT` 换成固定五分区模板（逐项必填或显式写「无」）；`artifactSection()` / `failureSection()` 由宿主从 `artifactTrace` / `failureTrace` 确定性生成并挂进 `decorateSummary()`，模型不重复填写；摘要末尾固定附 `RECALL_HINT`

- **G07 压缩链复合误差：每次全量重摘要** ✅
  - 现状：`compactMessages` 每次把 older 整体重新摘要（`core/compact.js:98-131`），而 older 里含上一版摘要 → 摘要的摘要
  - 改法：锚定迭代——上一版摘要作为**不可重写的锚**，只对锚之后新增的消息做摘要，再增量合并到锚的对应分区
  - 落地：`compactMessages` 锚定迭代——已有摘要作为不可重写的锚，只摘要锚之后新增的消息，不再做"摘要的摘要"

- **G08 默认压缩阈值吃满 1M 才触发** ✅
  - 现状：`maxContextTokens` 默认 `1024000`（`src/config.js`），靠上游 overflow 报错时 `force: true` 同轮重试兜底（`src/agent.js:1105-1121`）
  - 依据：Claude Code 2026 把 1M 模型的默认 autocompact 窗口从 ~967K 降到 400K（实际约 367K 触发），理由是长会话质量；Qoder 建议 200K 窗口下 40% 主动压
  - 改法：默认值改成窗口比例（建议 45–50%），"吃满才压"留给显式配置
  - 落地：`compactThresholdRatio`（默认 0.5）按窗口比例主动压；阈值不等于窗口上限——吃满才压会让压缩调用自己都装不下历史。overflow 报错时的 `force: true` 同轮重试保留为兜底

- **G09 只有轮次，没有预算维度；撞墙不注入收尾指令** ✅
  - 现状：`MAX_ROUNDS = 40` × `MAX_ROUND_WINDOWS = 3`；全仓无 token 预算 / 费用封顶 / 墙钟上限，`turnUsage` / `turnCost` 只累积不设限；撞 `round_cap` 只打印停止说明
  - 依据：轮次只当保险丝，真正控盘的是预算和验证器；一轮可能是几万 token 的大工具输出，轮次与消耗不成线性
  - 改法：加 token / 费用 / 墙钟三把尺子（账本数据已现成）；撞墙**不掐死，注入收尾指令**——强制总结进度、写出已知问题、把状态写进 todos 后退出
  - 落地：`turnTokenBudget` / `turnCostBudget` / `turnTimeBudgetMs`（默认 0 = 不限）；`budgetBreach()` 在每轮开头先于轮次墙判定；撞墙走 `wrapUp()`——注入已用额度与剩余待办，只保留 `TodoWrite`（其他工具调用直接回错误结果，保证 tool_use 有配对），`endReason = 'budget'`，账本留 `budget_wrap_up` 与 `turn_end.budget`。费用未知时 used 恒为 0，由 token 与墙钟兜底

- **G10 打转检测只看字面重复** ✅
  - 现状：批次指纹（工具名 + 参数 + 结果全文）第一次重复注入提醒、第二次硬停——比"同参数调用 ≥2 次拦截"更严，但抓不到"换参数重试同一件事"、连续读不同文件但工作区毫无变化
  - 改法：补正交的**工作区状态判据**——每批工具前后对 `git status --porcelain` + 目标文件 mtime/size 做快照，连续 3 轮无变化注入换路提示（只 nudge，不硬停）；再加**每工具失败计数器**（上限 2，同一命令失败两次后禁止再试、转入失败汇报）
  - 落地：`src/workspace-signature.js` 取 `git --no-optional-locks status --porcelain=v1` + 本会话碰过的文件的 `size:mtimeMs`（非 git 目录这一维作废，不算错误）；连续 3 轮不变则往最后一个 tool_result 追加换路提示并记 `workspace_stall`，提醒后计数归零、不硬停。`turnFailures` 按 `toolKey` 计数，同一轮内满 2 次即以 `blockedBy: 'repeated_failure'` 挡住第 3 次同参数重试；计数按轮清零，用户在两轮之间修好环境后可以重试

### 第三梯队：目标漂移与状态外化（P2）

- **G11 `TodoWrite` 只在内存，不落盘、不复诵** ✅
  - 现状：`ctx.todos` 仅内存赋值
  - 依据：Manus recitation——把全局目标推到上下文近端，同时对冲目标漂移与 lost-in-the-middle，是成本最低的一招
  - 改法：todos 落盘到会话目录；每轮复诵进上下文末端；压缩后重注入
  - 落地：`src/todos.js` 把待办写到 `<session>.todos.json`（跟着会话走，resume 后还在、换会话不会串味；子代理没有会话，不落盘）；`init()` 恢复；每批工具后把未完成项复诵到最后一个 tool_result 尾部（只列未完成项，最多 12 条）；`decorateSummary()` 增加宿主生成的「当前待办」分区

- **G12 压缩后不重注入状态** ✅
  - 现状：压缩后只留摘要 + 尾部消息；系统提示每轮重发所以 AGENTS.md 天然存活（这是优势），但 git status、改过的文件、todos 不重注入
  - 依据：Claude Code 压缩后重注入 CLAUDE.md / git status / 最近 5 个文件 / todos / 后台任务
  - 改法：加"压缩后重建包"——当前 todos + `git status` 摘要 + 本会话改过的文件清单（从账本算）
  - 落地：`rebuildPackage()` 在压缩成功后往尾部追加一条宿主生成的 user 消息（`gitStatusSummary` 封顶 20 条 + `artifactTrace` 最近 20 个文件 + 待办复诵），随 `compact` 事件一起写进会话，resume 后同样在位。摘要开头的分区解决"记不记得"，尾部的重建包解决"动手前看不看得到"

- **G13 `--resume` 不强制复述校验** ✅
  - 依据：续跑中断会话的第一句应是"读状态、复述当前状态和下一步、再继续"，直接对冲"遗漏 → 重复劳动"；Qoder 也有"压缩后复述校验法"
  - 改法：resume 与压缩后各注入一条校验轮
  - 落地：新增 `Agent.restoreMessages()`（历史来自磁盘时才标记续跑；web / acp 逐回合重建 Agent 走普通赋值，不能误触发），`send()` 在续跑后的第一轮先注入复述校验指令并记 `resume_restate`，只发一次；`rebuildPackage()` 末尾追加"先核对状态是否一致，不一致以现状为准"。五个 resume 入口（`cli` / `repl` 启动 / `repl` 的 `/resume` / `tui` / `assistant-cli`）统一改用该方法，顺带修掉 `/resume` 换会话后待办文件仍指向旧会话的问题

- **G14 Advisor 无下钻权** ✅
  - 现状：无工具（`src/advisor.js:29-31`），只读最近 12 条 ×6000 字 + 8 文件 + diff，每轮限 2 次（`src/agent.js:404-407`）
  - 依据：顾问默认读证据包，但必须保留**按需下钻原始证据**的能力；证据矛盾 / 高风险 / 置信低时升级为全文审计。禁止下钻 = 只能看摘要 = 必然决策失误
  - 改法：Advisor 返回结构化 `needMore: [{kind:'message', id} | {kind:'file', path} | {kind:'diff'}]`，harness 二次取证后再问一次。**地址已就绪**——`message:<n>` 引用标记已存在（`src/advisor.js:85-96`）
  - 注：F001 的 Open Questions 已把"按需补证第二轮"列为后续项，本条即其落地
  - 落地：`runAdvisor` 变成最多两轮——首轮报告带 `needMore` 时，宿主用 `collectDrillDownEvidence` 按点名取证（窗口外的历史消息、执行者没列进 `files` 的文件、完整 diff），补证以 `D<n>` 编号排在原证据之前（预算不够时先被截断的应该是顾问已经看过的部分），并把顾问自己上一轮的报告一起送回去。第二轮各自套超时与字符预算。取不到的证据（越界路径、不存在的消息、空 diff）变成 `drill_down_refused` 条目如实告知，而不是静默少给一份。补证那一轮与首轮共用 `advisorMaxCallsPerTurn` 额度：额度用尽就不下钻，报告尾部注明"裁决建立在未满足的证据上"

- **G15 证据无置信度；裁决不强制引用证据 ID** ✅
  - 依据：证据包带来源和置信度；裁决必须引用证据 ID 或说明依据，分歧时触发下钻而非和稀泥
  - 改法：Advisor 输出 schema 加 `confidence` 与 `evidence: [id]`；账本 `advisor_response` 记录二者，评审导出可查"这条建议依据哪条证据"
  - 落地：`parseAdvisorReport` 新增顶层 `evidence`（只保留实际发给顾问的 ID）与结构化 `needMore`（形状不对的条目直接丢弃，不猜意图去执行）；`block` 是唯一会挡住执行者的裁决，没有任何证据引用时自动降为 `need_more_evidence` 并记录 `formatWarning`，不再只告警而保留阻塞结论。账本 `advisor_response` 显式记 `confidence` / `evidence` / `needMore` / `attempt`，`advisor_request` 也记 `attempt`，两轮咨询在账本里可分辨

- **G16 目标只在会话开始声明一次** ✅
  - 依据：代码注释里的"团队共识"足以随时间压过 system prompt 的显式约束；所有被测模型最终都漂移
  - 改法：长会话周期性重申目标（与 G11 复诵同一机制）；把验收标准放进环境（测试 / CI）而非只靠指令
  - 落地：`Agent` 记下首条用户消息作为会话目标（`restoreMessages` 从历史里找回来），每隔 `GOAL_RESTATE_TURNS` 轮把 `goalSection()` 追加到最后一个 tool_result 尾部并记 `goal_restate`；`decorateSummary()` 与 `rebuildPackage()` 都带上目标，压缩一次目标不会沉底。目标块同时写死验收口径：判定"做完了"以环境为准（测试 / lint / 构建），不凭自述

### 第四梯队：记忆与续命（P3）

- **G17 无离线整固** ✅
  - 现状：有热/冷双层（`src/memory.js:34-39`）+ 候选队列（只有显式 accept 才写 `memory.md`）+ Stop 钩子压缩，但没有离线复盘
  - 依据：任务中途写的笔记是局部最优的（帮当前任务、可能编码错误教训、不考虑未来任务）；Anthropic "Dreaming" 用离线进程复盘历史会话 + 记忆库、修正合并
  - 改法：用现有 cron 跑低频"记忆整固"作业，**只产出候选、不直接落盘**——契合"只有显式 accept 才写"的硬约束
  - 落地：`src/insights.js` 新增 `consolidateMemory()`（扫会话 → digest → 蒸馏 → `proposeCandidates`，全程不碰 `memory.md`）；cron 新增内置任务类型 `memory-consolidate`，**不建 Agent、不发请求、不建会话**，因此没有权限闸门也没有授权面。`addJob` 校验 `kind` / `prompt` / `sessionId` 互斥，笔误当场报错

- **G18 记忆无语义冲突消解** ✅
  - 现状：去重只按 `normalizeMemoryKey`（字面）；有半衰期 90 天 + `retentionDays` + pin，覆盖了"新鲜度"，缺"冲突"——旧条目说 X、新条目说非 X 时两条共存
  - 依据：写时与现有记录比对消解冲突；检索时用来源权威 / 版本 / 新鲜度消歧
  - 改法：写入前做冲突检测，冲突双方都进候选队列由人裁决
  - 落地：`core/insights/memory-conflict.js` 做确定性冲突检测（主题重叠 ≥ 0.7 且极性相反，无嵌入、无模型调用）。`reviewCandidates` 的 accept 路径命中冲突时不写热层，把冲突的另一方**镜像**成 `kind: 'memory'` 的待审候选；拒绝镜像候选就是裁决"旧的那条作废"（按语义 key 定位并从对应作用域移除），之后新条目才写得进去。抓不到的冲突照常写入——宁可漏判，也不用启发式替人删记忆

- **G19 注入时优先级未明确** ✅
  - 依据：注入时"会话指令 > 存储记忆"，避免旧记忆覆盖当前指令
  - 改法：记忆块头部写明该优先级，并加用例
  - 落地：`MEMORY_PRECEDENCE` 写明"本轮会话指令与项目指令（AGENTS.md / GEINI.md）永远压过下面的记忆；冲突时按指令执行并说明这条记忆可能过期"，`memoryBlock()` 与 `rankedMemoryBlock()` 共用同一份头部

### 第五梯队：结构性（P4）

- **G20 cron 不能续跑闭环** ✅
  - 现状：cron 只是 `run(job.prompt, { job })`（`src/cron.js:110`），每次全新 prompt；Router 的 `carryCycle` 跨轮交接在 cron 场景下丢失
  - 改法：cron job 可绑定 Assistant 闭环状态文件，下次触发时 `carryCycle` 接上。权限模型已支持 job 级 `unattendedApproval`，续跑不引入新授权面
  - 落地：job 新增 `sessionId` 与 `assistant`——绑定会话的任务每次触发都写回**同一个会话**，`restoreMessages` 恢复历史（首轮先做复述校验），`--assistant` 再走 `enterAssistant` + `runAssistantTurn`，`carryCycle` 与 `assistant_cycle` 落盘都在会话文件里，因此归档策略天然与 `Session` 对齐。`addJob` 在写入时就校验会话 id，笔误不会变成"任务静默失败"。权限不变：仍走 job 级 `unattendedApproval` 与 `assertModeForHost`

- **G21 `run_in_background` 是假参数** ✅
  - 现状：明确"accepted for compatibility; child runs are awaited"（`src/subagent.js:18-21`）
  - 判断：真异步子代理复杂度高（进程生命周期、结果回收、权限闸门），可以不做；但**留一个假参数比没有更糟**——模型会以为派出去就能继续干
  - 改法：要么实现，要么从 schema 删除并在文档写明
  - 落地：从 `Task` 的 `input_schema` 删除。同一轮里的多个 Task 调用本来就并行，每个都在本轮继续前被等完——`skills/skill-creator` 里教人用 `run_in_background: true` 的两处说明同步改掉

- **G22 无会话 fork / time travel** ✅
  - 现状：有 worktree（物理隔离）但无会话分叉
  - 改法：账本已是事件流、`replay` 已有（逐帧文本重放），fork 是自然延伸。低优先级
  - 落地：`Session.fork(cwd, id, { turn })` 按账本的 `turn_start` 计数切事件流（不按消息下标——压缩会改下标），写成一个新会话文件，原会话一个字节都不动；`geini fork <session-id> [--turn <n>]` 分叉后直接落到普通 `--resume` 流程。分叉不带待办文件：待办反映的是原会话最新状态，带过来等于把"未来"塞进分叉点

## 明确不做（反建议）

1. **不上向量库 / 知识图谱记忆**——MemEval 统一管线下多数专用记忆 F1 不如"全量塞上下文"基线（PropMem 0.605 vs Full-Context 0.542，token 差 6 倍）；Letta 实测文件系统基线 LoCoMo 74.0% > Mem0 68.5%。现有确定性排序 + 文件系统 + `Recall` 符合 "Bitter Lesson" 忠告。
2. **不动态增删工具定义**——只做索引常驻 + 元工具展开，见 G04。
3. **不把压缩率当优化目标**——压缩率最高的方案质量分最低；正确指标是 tokens per task。账本已能算每任务 token，可直接当回归指标。
4. **不擦除失败尝试**——保留失败动作与报错，模型会隐式更新信念；擦掉反而提高重复犯错率。与 G06 的"已试错并放弃的方案"分区是同一件事。
5. **不给系统提示加秒级时间戳**——现在是日粒度，恰好安全。
6. **不让子代理自评完成**——`Verify` 的独立只读 + git status 污染检测方向是对的，应扩大使用面（如 Route 验收时可选挂一次 Verify 核对 worker 的 claim），而不是找理由替代它。

## Acceptance Criteria

- [x] AC-1: G01–G03 落地，Task 子代理的 `endReason`、证据轨迹与用量全部进父会话账本，`node test/verify.js` 0 failed
- [x] AC-2: G04–G08 落地，压缩产物含确定性工件轨迹分区，工具定义不再每轮全量发送
- [x] AC-3: G09–G10 落地，长任务有预算硬墙与收尾指令，语义空转可被检出
- [x] AC-4: G11–G16 落地，任务状态跨压缩 / 跨会话存活，Advisor 具备下钻权
- [x] AC-5: G17–G22 落地，记忆可离线整固，cron 可续跑闭环
- [x] AC-6: 每项改动均补 `test/verify.js` 或 `npm run verify` 统一覆盖的独立行为用例；改到 Grep / 启动路径 / 热循环时补跑 `node test/bench.mjs`，改到 core/tui / 工具执行 / 进度渲染时补跑 `node test/workload.mjs`，新增或移动模块时补跑 `node scripts/dep-health.mjs`

## Dependencies

复用现有 `Session` 账本、`core/ledger.js` 事件模型、`core/compact.js`、`Recall` 工具、cron 基础设施、权限闸门。无新增运行时依赖。

## Risk

- G04 的按需展开会改变工具可用性感知，模型可能不知道某个工具存在；索引描述必须写清"这个工具能做什么"。
- G06 的确定性注入依赖账本完整性；跨会话聚合时 `compaction.evicted` 会被置空（`src/ledger.js:34-51`），工件轨迹生成要在单会话范围内做。
- G09 的预算墙会改变现有长任务的收尾行为，撞墙后的总结轮本身也要消耗预算，需要预留。
- G14 的 Advisor 第二轮会让顾问成本翻倍，必须受 `advisorMaxCallsPerTurn` 约束。**已落地**：补证那一轮与首轮共用同一份额度，额度用尽就不下钻并在报告里注明。
- G18 的冲突检测是确定性的（词重叠 + 极性），只能抓"同一主题、说法相反"这一类；抓不到的冲突照常写入。这是有意的：宁可漏判，也不用启发式替人删记忆。
- G20 的续跑把 cron 从"每次全新会话"变成"写回同一个会话"，会话文件会随触发次数增长；归档策略与普通会话一致（`Session` 的 archived 标记会让续跑直接报错，而不是悄悄跑一个不该跑的分支）。
- G22 的分叉不带待办文件：待办反映的是原会话最新状态，带进分叉点等于把"未来"塞进过去。

## Open Questions

- ~~G04 的元工具命名与索引粒度：按 MCP server 分组，还是按单个工具？~~ 已定：**按单个工具**（`ToolSearch` 一次可查多个名字）。
- ~~G09 的预算默认值：按 token 还是按费用？~~ 已定：**三把尺子都上**（token / 费用 / 墙钟），任一撞墙即触发收尾；免费模型下费用尺恒为 0，由 token 与墙钟兜底。
- ~~G20 的闭环状态文件放会话目录还是 cron 目录？归档策略如何与 `Session` 对齐？~~ 已定：**放会话目录**——`assistant_cycle` 本来就落在会话文件里，cron 只需要绑定一个稳定的 `sessionId`；归档标记由 `Session` 统一管，续跑遇到已归档会话直接报错。
