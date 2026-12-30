# 0017 工作记忆协议：数据不进上下文，状态卡由宿主确定性维护

- 状态：已采纳
- 日期：2026-12-30

## 背景

小模型（本地 4k–32k 窗口）处理大文件、日志、表格时，历史对话和整份工具输出会迅速挤爆上下文；现有 `compactMessages` 依赖模型摘要，摘要本身会丢工件轨迹、数字和引用，且每轮都要多一次模型调用。F005 方案要求在不引入向量库、embedding、SQL 引擎等任何运行时依赖的前提下，把「大数据的处理」和「模型的工作记忆」分开：数据留在磁盘上按需检索，模型每轮只看到确定性维护的状态卡、最近工具轮和经过预算压缩的本轮工具结果。

## 决策

1. **能力档旋钮而非两套模式**：`core/working-memory.ts` 定义 `small / standard / large / xlarge` 四档 `WORKING_MEMORY_TIERS`（单次工具输出上限、单轮证据预算、状态卡 tokens、历史保留轮数、数据地图 tokens、查询行数、动作集、支撑验证强度、重试次数），`workingMemoryMode: 'off' | 'auto' | 'small' | 'standard' | 'large' | 'xlarge'` 默认 `off`；`auto` 按窗口选档，本地/内网端点在 `init()` 时用 `checkTools` 探测工具调用能力，不支持原生工具调用时档位不低于 `standard` 并收回 `core` 动作集。
2. **第 1 层数据地图**：`core/data-map.ts` + `src/data-map.ts` 生成确定性数据地图（文件、行数上限、CSV/TSV/JSONL 列类型、时间范围、日志级别），落盘到 `artifactsDir/data-map-<id>.json` 并按 `(target, size, mtimeMs)` 签名缓存；`DataMap` 工具只回地图不把数据读进上下文。
3. **第 2 层压缩网关与 OutputFetch**：`core/retrieval-gateway.ts` 按工具名做结构感知压缩（Read 行号续读、检索条数、Bash 先保错误行与 `[exit code: N]`、表输出保表头、外部内容边界保壳），超出 `toolOutputTokens / roundEvidenceTokens` 时全文脱敏后落 `artifactsDir/outputs/o<N>.txt` 并附稳定句柄；`OutputFetch` 按句柄分页回取。`TableQuery`（`core/tabular-query.ts` + `src/tabular-query.ts`）流式扫描 CSV/TSV/JSONL 做 where/group_by/aggregate/sort，不整文件读入内存，超扫描上限如实标 `complete=false`；0 命中给固定四步动作序列。
4. **第 3 层滚动状态卡**：`core/state-card.ts` 是纯 reducer + 有界视图渲染，固定四分区（任务规格/已确认事实/未解决问题/下一步），空分区写 `- 无`。宿主从 `goal / userIntent / 状态卡事实 / artifactTrace / failureTrace / todos` 确定性重建，模型不能自写「已确认事实」（只经 `TodoWrite` 影响下一步）。`requestMessages()` 投影为 `[状态卡] + 最近 historyRounds+1 个工具轮组`，保持 `tool_use`/`tool_result` 配对；压缩时用 `mode: 'state-card'` 折叠更早历史并保留 evicted 记录，**不再调用摘要模型**，状态卡持久化在会话产物目录 `state-card.json`，缺失/损坏时从 `agent.goal` 与执行轨迹兜底重建。
5. **第 4 层 Digest 衔接**：`Digest` 分块子代理显式 `workingMemory:false`（`spawnSubAgent` 在子配置副本上改 `workingMemoryMode:'off'`，绝不原地改父 config）；WM 开启时 `Digest` 默认 `follow_needs=true`，一轮确定性补读 `unresolved.needs` 指向且未映射的分块（≤ `maxFollowups`，第一轮选中数+补读数超过 `max_chunks` 时一块都不补读，不递归），结果记 `digest_followup`，成功后在状态卡记一条 `digest` 事实。
6. **第 5 层支撑验证器**：`core/support-verifier.ts` 确定性抽取强证据 token（引号/代码/路径/行号/数字；`standard` 档忽略裸数字，`strict` 档连数字一起查）并核对本轮已取证据与状态卡文本；完成闸门通过后不支撑时按 `questionDepth` / `supportRetryBudget` 限次注入 `[harness] 支撑检查` 让模型再检索，次数用尽如实记 `action:'exhausted'` 不阻断收尾。证据在 `onToolResult` 统一记录（覆盖 OutputFetch / Task 等所有模型可见最终文本）。
7. **审计与开关边界**：新事件 `data_map / table_query / gateway_compress / gateway_output_fetch / state_card_update / compaction(mode=state-card) / support_check / digest_followup` 全部进账本；`workingMemoryMode:'off'` 时不建 runtime（`createWorkingMemoryRuntime` 返回 null），`requestMessages / maybeCompact / runTool 归档 / 摘要压缩 / 工具输出截断` 全部走旧路径，旧行为逐字节不变。新工具全部 `readOnly: true`，不改权限面。

## 备选方案

- **方案 A：用向量库 / embedding 做语义检索**：需要外部服务或本地模型依赖，违反零运行时依赖约束；语义检索继续走外部 MCP 与 `Digest --manifest` 契约，F005 不做向量检索。
- **方案 B：让模型自己维护状态卡（自写已确认事实）**：小模型容易把猜测写成事实、或在压缩后篡改既有结论；改为宿主 reducer 确定性维护，模型只能通过 `TodoWrite` 影响「下一步」。
- **方案 C：默认开启，用 `localWindowPreset` 自动打开**：会改变未开启用户的压缩/提示/工具线表输出，破坏旧行为逐字节不变的可回归承诺；沿用 `computePolicy / aspectVerifiers / selfCorrectionMode` 的 opt-in 约定，只在 `providerCapabilityWarnings` 给不阻断提示。
- **方案 D：Digest 分块子代理继承父会话的工作记忆**：分块预算只有 2500 token，小档 `toolOutputTokens` 会把一次 Read 截成多段 OutputFetch，且分块映射不需要状态卡；显式关闭（非显式开启时子代理仍继承父配置）。
- **方案 E：支撑验证器用模型裁判**：每轮多一次模型调用与成本，且不可复现；v1 只用确定性字面支撑检查，误报由 `standard` 忽略裸数字、限次重试和 `exhausted` 不阻断收尾来兜底。
- **方案 F：把状态卡写进 system 提示**：会随每轮状态变化破坏 KV cache 前缀稳定；状态卡作为请求投影里的第一条 `meta.kind='state_card'` 消息发送，`system` 只注入固定的工作记忆协议块。

## 后果

- 开启后上下文量不再随轮数线性增长（每轮只发状态卡 + 最近工具轮 + 压缩后的本轮结果），代价是更早的历史只能靠 `Recall` 或重新检索；`off` 下零开销、零行为变化。
- 工具层多出 `DataMap / TableQuery / OutputFetch` 三个只读工具；`actionSet='core'` 时非核心工具只发精简索引 schema（不删工具），需要完整参数时用 `ToolSearch` 取回。
- 确定性优先：数据地图、压缩、状态卡、支撑验证都不调模型；`Digest` 的 map 与 `follow_needs` 补读仍用子代理。`large / xlarge` 档关闭支撑验证（`supportVerifier:'off'`）以控制大模型场景的额外轮次。
- 小窗口下 `DataMap` 等新工具的结果仍按档位预算截断；`OutputFetch` 分页大小同样受 `toolOutputTokens` 约束。
- 状态卡文件落在会话产物目录，多会话隔离；Task 子代理默认继承父配置，Digest 分块子代理显式关闭，避免共享同一份状态卡文件与预算错配。

## 验证

- `node test/verify.ts` 全部用例 0 failed；新增覆盖：`working-memory: 配置校验与默认关闭`、`working-memory: 档位旋钮与问题难度/重试预算`、`working-memory: 压缩网关按名称选策略且不超预算`、`working-memory: 重复行折叠与 0 命中固定提示`、`working-memory: 输出句柄落盘与 OutputFetch 分页`、`working-memory: 开启后工具结果被压缩并记网关账本（mock Agent）`、`working-memory: roundEvidenceTokens 累计收紧`、`state-card: reducer 确定性、去重与裁剪`、`state-card: 请求投影只留状态卡 + 最近工具轮且配对合法`、`state-card: WM 请求只发状态卡 + 本轮结果（mock Agent）`、`state-card: 状态卡压缩不调摘要模型且账本与 Recall 句柄齐全`、`state-card: 持久化与恢复`、`data-map: CSV/TSV/JSONL/日志画像与类型推断`、`data-map: 地图渲染遵守 token 上限且列表截断如实`、`data-map: surveyDataMap 确定性、缓存与 readOnly`、`tabular-query: where/group_by/aggregate/sort/limit 确定性结果`、`tabular-query: 流式扫描上限如实标记`、`working-memory: 小档 actionSet=core 只降 schema 不删工具`、`support-verifier: 强证据 token 抽取与支撑判定`、`support-verifier: 不支撑触发再检索且限次后如实收尾（mock Agent）`、`working-memory: 端到端 DataMap→TableQuery 与 Bash→OutputFetch（mock Agent）`、`digest: follow_needs 自动补读未映射分块（≤ maxFollowups）且不递归`、`digest: 分块子代理关闭工作记忆`。
- 门禁：`npm run typecheck`、`npm run specifiers:check`、`npm run arch`（新文件 ≤450 行、`core/` 无 `node:`/`process`）、`node test/long-task-p1.ts`；发版前 `npm run gate`。
