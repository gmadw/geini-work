---
feature_ids: [F005]
related_features: [F002, F003]
topics: [working-memory, small-model, state-card, retrieval-gateway, data-map, verification, context]
doc_kind: spec
created: 2026-12-30
status: done
---

# F005：工作记忆协议——面向小模型处理大数据的升级方案

> 依据：`E:\learn\小模型处理大数据.md`（五层设计 + "同一架构按模型能力调参数"）。
> 本文是可执行实现规格：另一个编码智能体照此逐阶段落地即可，不需要再自行设计接口。
> 所有路径相对仓库根 `D:\AI\geini-work_ts`（`package.json` 版本 3.11.0）。
>
> **落地状态：done（2026-12-30）** — Phase 0–5 全部落地，`workingMemoryMode` 默认 `off` 时旧行为逐字节不变；实现与规格的差异（四档 `xlarge`、`auto` 本地端点工具探测、`workingMemoryProbeTimeoutMs` 等）见文末「10. 落地记录」。

## 0. 结论先行（TL;DR）

目标：**让数据不进上下文，上下文只当工作记忆用**。模型每轮只看三样东西：

```
system（稳定前缀）+ 工作记忆状态卡（宿主脚本确定性维护）+ 本轮工具结果（经压缩网关截到预算内）
```

落到 geini-work 上新增 6 个纯内核模块 + 4 个 Node 适配模块 + 1 个工具集 + 1 个 Agent 协作者：

| 层（附件） | 新模块 | 一句话 |
|---|---|---|
| 能力档旋钮 | `core/working-memory.ts` | `workingMemoryMode` 开关 + `small/standard/large` 三档预算表，**不是两套模式** |
| 第1层 外部化+索引 | `core/data-map.ts` + `src/data-map.ts` → `DataMap` 工具 | 确定性脚本生成"数据地图"（文件/行数/schema/时间范围），落盘不占上下文 |
| 第2层 检索式读取+压缩网关 | `core/retrieval-gateway.ts` + `src/retrieval-gateway.ts` + `OutputFetch` 工具 | 所有工具结果按 token 预算确定性压缩；全文落产物目录并发稳定句柄 `o<N>` 供分页回取；0 命中给固定动作序列 |
| 第2/4层 查询与确定性聚合 | `core/tabular-query.ts` + `src/tabular-query.ts` → `TableQuery` 工具 | 流式读 CSV/TSV/JSONL，`where / group_by / aggregate / sort / limit` 只回命中片段与统计 |
| 第3层 滚动状态卡 | `core/state-card.ts` + `src/state-card.ts`（持久化） | 固定四分区（任务规格/已确认事实/未解决问题/下一步），每轮由宿主从 `goal / artifactTrace / failureTrace / todos / 工具事实` 重建；请求投影只带"状态卡 + 最近工具轮" |
| 第4层 任务分解 | 复用 `Digest`（F003），加 `follow_needs` 与状态卡事实 | 每个分块仍在干净上下文里独立跑；汇总继续用确定性 `reduceReports` / `TableQuery` |
| 第5层 验证与预算 | `core/support-verifier.ts` + Agent 收尾钩子 | 确定性检查最终回答的"强证据 token"是否被本轮证据支撑；不支撑按问题难度限次再检索 |

**总开关默认关闭**（`workingMemoryMode: 'off'`）：不开启时所有旧行为逐字节不变，既有全部用例无需改动。开启后旧压缩路径换成确定性的"状态卡压缩"（不再调用摘要模型）。

---

## 1. 硬约束（实现前必读，违反即视为未完成）

1. **零运行时依赖**：`package.json` 的 `dependencies` 保持为空；只能 `node:` 内置模块。不引入向量库 / embedding / SQL 引擎依赖。
2. **`core/**` 平台无关**：不得 `import node:*`、不得出现 `process`、不得 `require(`；新纯函数放 `core/`，IO 放 `src/`。
3. **TypeScript 直接运行**：只用可擦除语法（不用 `enum` / `namespace` / 参数属性）；相对导入写 `.ts` 扩展名；ESM only。
4. **新增文件 ≤450 行（硬限制）**；`src/agent.ts` 已是超限基线，**成块逻辑放 `src/agent/working-memory.ts` 协作者**，`agent.ts` 只加少量调用点。
5. **新能力必须补 `test/verify.ts` 用例**，最终 `node test/verify.ts` 0 failed；`npm run typecheck`、`npm run specifiers:check`、`npm run arch` 全绿。
6. **不改 `AGENTS.md`**（维护者维护，智能体只读）。不改仓库根的 `memory/`、`agents/` 等运行时目录。
7. **空 `catch` 必须写注释**说明可忽略原因；面向用户的错误写清"发生了什么 + 怎么改"（中文，与现有代码一致）。
8. **不动态增删工具定义**（F002 G04 反建议）：新工具照常注册进 `TOOLS`，小模型档只把非核心工具的 schema 降为索引形态（`ToolSearch` 可取回），工具清单本身不增删。
9. **审计留痕**：所有新机制写账本事件（见 §9.2 事件表），并更新 `docs/insights.md`（`node scripts/insights-report.ts --out docs/insights.md`）。
10. **不伪造成功**：压缩/截断/扫描上限/未验证都必须如实标注（沿用 `[... truncated ...]`、`[exit code: N]` 风格）。

---

## 2. 现状盘点与差距（改动前必须对着代码确认一遍）

| 附件要点 | geini-work 现状（符号/文件） | 缺口（本方案要补的） |
|---|---|---|
| 数据不进上下文；确定性数据地图 | `Read(offset,limit)` 逐段读（`src/tools.ts` `readTool`，默认 2000 行、结果 30k 字符封顶）；`Grep/Glob`；`Digest --manifest` 只针对单文件（`core/chunks.ts`）；`DbSchema/DbFind`（`src/db-tools.ts`）；`JsonQuery`（`core/json-query.ts`，≤2MiB） | 没有"工作区/目录级"的数据地图：文件清单、行数、schema、时间范围、字段统计；CSV/TSV/JSONL 无法查询只能整读 |
| 检索式读取 + 压缩网关 | `core/tool-output.ts` `headTailPreview`（固定 30k 字符头 2/3 尾 1/3）；`src/agent.ts` `archiveToolResult`（>20k 非分页工具结果落 `artifactsDir`，只留头部 4k 字符 + 绝对路径）；`PAGED_TOOL_NAMES = Read/Grep/Glob/Bash` 不走归档 | ① 预算是**字符固定值**，不随模型窗口/档位缩放；② 无结构感知压缩（重复行、表格、日志、搜索结果）；③ Read/Grep/Glob/Bash 无兜底预算；④ 无稳定短句柄与分页回取工具（只能读绝对路径）；⑤ 归档发生在脱敏**之前**且只覆盖非分页工具；⑥ 0 命中没有固定动作序列 |
| 滚动状态卡 | 压缩时 `summarizeOlder` + `decorateSummary` 注入 `goalSection/artifactSection/failureSection/todoSection`（`src/agent.ts`）；压缩后 `rebuildPackage()` 重建包；`Todos` 落盘 `saveTodos`（`src/todos.ts`）；resume 复述 `restoreMessages` + `resumeCheckPending` | 这些确定性区块**只在压缩时出现**；平时靠模型摘要历史；没有"每轮请求 = 状态卡 + 本轮工具结果"的投影；`compactMessages` 仍会调摘要模型 |
| 任务分解（干净上下文 + 确定性聚合） | `Digest` 工具 / `geini digest`（`src/digest.ts`）：`planChunks` → 只读子代理分块 map → `parseChunkReport` → `reduceReports`（`core/digest-reduce.ts`，冲突/置信度/`unresolved`）；`max_chunks` 32 超限拒绝 | `unresolved` 不自动补跑；没有把分块结论写进状态卡事实；多文件/数值聚合只能靠 `Digest` 文本结论，缺结构化 `TableQuery` 聚合 |
| 验证与预算分配 | `Verify` 工具、`aspectVerifiers`、`selfCorrectionMode`、`completion-gate.ts`、轮次/ token/费用/墙钟预算墙（`src/agent.ts` `budgetBreach`）、`turnTokenBudget` 等 | 没有"答案是否被已取片段支撑"的确定性检查；没有按问题难度分配再检索次数 |
| 同一架构按能力调参 | `core/aci-config.ts`：`promptProfile/toolProfile`（full/compact）、`localWindowPreset`（4k/8k/32k 覆盖窗口/预留/压缩比/compact）、`inputCoercion` 等；`core/tool-aci.ts` `COMPACT_FULL_TOOL_NAMES`（compact 下保留完整 schema 的 8 个核心工具） | 只有提示/工具表两档，没有把"输出预算 / 状态卡大小 / 历史保留轮数 / 验证强度 / 动作集"做成按档位联动的参数表 |

复用而不要重造：`estimateTokens`（`core/compact.ts`，4 字符≈1 token，全仓统一口径）、`evictionRecord`（`core/ledger.ts`）、`saveSessionArtifact`（`src/artifacts.ts`）、`atomicWriteJson`（`src/atomic-json.ts`）、`resolveWorkspaceReadPath`（`src/workspace-roots.ts`）、`Recall` 句柄机制（`src/session-recall.ts`）、`isVerificationCommand`（`core/completion-gate.ts`）。

---

## 3. 总体设计

### 3.1 配置面（只有 1 个新字段 + 1 个 CLI 别名）

`core/aci-config.ts`：

```ts
export const WORKING_MEMORY_MODES = ['off', 'auto', 'small', 'standard', 'large']
// 加入 ACI_DEFAULTS：
workingMemoryMode: 'off',
```

- `validateAciConfig(config)`：缺省填 `'off'`；非上述值抛
  `workingMemoryMode 必须是 "off"（关闭）、"auto"（按窗口自动选档）或 "small" / "standard" / "large" 之一，收到：<JSON>`。
- `src/config.ts` 的 `DEFAULTS = { ...ACI_DEFAULTS, ... }` 自动带上该字段，无需另写默认值；`loadConfig` 已调用 `validateAciConfig`（确认调用点后再决定是否补 `config` 数字校验）。
- `src/config-command.ts`：`configPatchFrom` 加 `if (opts.workingMemoryMode !== undefined) patch.workingMemoryMode = opts.workingMemoryMode`；`geini config set workingMemoryMode=auto` 走现有 `parseSet` 即可（`auto` 会被当字符串，确认 `parseSet` 不会把它转成 boolean；必要时在 `expandLocalPresetInPatch` 旁加显式分支）。`src/cli.ts` 若已有 `--local-window-preset`，同样加 `--working-memory <mode>`。
- `providerCapabilityWarnings(config)` 追加提示（不阻断）：当 `workingMemoryMode` 为 `off` 且 `maxContextTokens ≤ 8192`（或 `localWindowPreset` 为 `4k`/`8k`）时提示
  `当前窗口 ≤8k 且 workingMemoryMode="off"：小窗口下历史和工具输出会很快挤爆上下文，建议设为 "auto"（数据不进上下文 + 状态卡 + 工具输出预算）。`
- `localWindowPreset` 不自动打开该开关（opt-in，遵循 `computePolicy` / `aspectVerifiers` / `selfCorrectionMode` 的既有约定）。

> 落地实现说明：`WORKING_MEMORY_MODES` 实际包含 `'xlarge'`；`providerCapabilityWarnings` 的阈值按四档口径为 `maxContextTokens ≤ 32768`（或 `localWindowPreset` 为 `4k`/`8k`）；非法值错误文案列出 `xlarge`。详见 §10「落地差异」。

### 3.2 能力档位与旋钮表（`core/working-memory.ts`）

> 落地实现为四档（新增 `xlarge`，并对 `small`/`standard`/`large` 的数值按基准校准；`auto` 窗口边界见 §10），下表为原始设计基线，权威定义以 `core/working-memory.ts` 的 `WORKING_MEMORY_TIERS` 与 §10 为准。

```ts
export const WORKING_MEMORY_TIERS = {
  small: {
    toolOutputTokens: 500,      // 单次工具结果上限（含压缩后）
    roundEvidenceTokens: 1200,  // 同一轮（round）内所有工具结果累计上限；超出后逐次收紧
    stateCardTokens: 400,       // 状态卡硬上限
    historyRounds: 0,           // 请求投影保留的历史工具轮数（0 = 只留当前轮）
    dataMapTokens: 220,         // DataMap 输出上限
    queryRowLimit: 10,          // TableQuery 默认返回行数上限
    actionSet: 'core',          // 'core' = 非核心工具只发索引形态（ToolSearch 取回）
    supportVerifier: 'strict',  // 'strict' | 'standard' | 'off'
    maxSupportRetries: 2,
  },
  standard: {
    toolOutputTokens: 1500, roundEvidenceTokens: 4000, stateCardTokens: 800,
    historyRounds: 1, dataMapTokens: 450, queryRowLimit: 25, actionSet: 'core',
    supportVerifier: 'standard', maxSupportRetries: 2,
  },
  large: {
    toolOutputTokens: 4000, roundEvidenceTokens: 12000, stateCardTokens: 1400,
    historyRounds: 2, dataMapTokens: 900, queryRowLimit: 50, actionSet: 'full',
    supportVerifier: 'off', maxSupportRetries: 1,
  },
}
```

导出函数（全部纯函数）：

```ts
export function resolveWorkingMemory(config): {
  enabled: boolean, mode: string, tier: 'small' | 'standard' | 'large' | null,
  knobs: typeof WORKING_MEMORY_TIERS.small | null, cappedByWindow: boolean
}
// mode==='off'/空 → { enabled:false, tier:null, knobs:null }
// mode==='auto' → maxContextTokens <= 8192 ? 'small' : <= 65536 ? 'standard' : 'large'
//   （maxContextTokens 缺失/0/非有限 → 'large'，最保守）
// 显式 'small'/'standard'/'large' 直接用该档

export function workingMemoryPromptBlock(knobs): string   // §9.1 的固定提示文本
export function questionDepth(question): 'simple' | 'normal' | 'hard'
export function supportRetryBudget(question, knobs): number
```

`questionDepth` 的确定性规则（写测试固定）：

- `hard`：`estimateTokens(question) >= 120`，或按 `[？?。；;\n]|此外|同时|并且|以及|然后|分别|逐一` 切出的非空段 ≥ 3，或命中 `/(比较|对比|区别|差异|统计|汇总|全部|所有|每个|逐一|趋势|原因|为什么|分析|排查|审计|compare|all|each|every|summary|trend)/i`。
- `simple`：`estimateTokens(question) <= 40` 且段数 ≤ 1 且不命中 hard 词。
- 其余 `normal`。

`supportRetryBudget`：`simple → min(1, maxSupportRetries)`；`normal → min(1, maxSupportRetries)`；`hard → maxSupportRetries`。

旋钮与附件"大小模型真正不同的旋钮"的对应（写进文档/注释）：压缩激进度=`toolOutputTokens/roundEvidenceTokens`；动作集受限=`actionSet + queryRowLimit + 提示协议`；状态卡维护=`v1 三档都由宿主确定性维护（模型只能通过 TodoWrite 影响"下一步"，不能自写"已确认事实"）`；验证器强度=`supportVerifier/maxSupportRetries`；蒸馏=非目标（不训练模型）。

### 3.3 数据流

```
用户提问
  │
  ├─ 状态卡事件：goal / user_intent
  ▼
请求投影 requestMessages()  ──►  [ 状态卡(user) , 最近 historyRounds+1 个工具轮组 / 本轮用户消息 ]
  │                                     ▲（off 时不投影，旧路径完全不变）
  ▼
模型（小窗口）── 调工具 ──► 工具执行
                              │
                    sanitize（脱敏+外部边界）
                              │
              压缩网关 Retrieval Gateway（按 toolOutputTokens / roundEvidenceTokens）
                ├─ ≤ 预算：原样
                └─ > 预算：结构感知压缩 → 全文落 artifactsDir/outputs/o<N>.txt
                          → 末尾附 [output oN: 原 X 字符 → Y tokens；OutputFetch(handle="oN", offset=0)]
                              │
                 tool_result 回模型；同时写入状态卡事实（写文件/命令/数据地图/Digest）
                              │
                 TableQuery / DataMap / Grep / Read(offset,limit) ◄── 模型按需再检索
                              ▼
                     模型最终回答（无 tool_use）
                              │
                 完成闸门（现有）→ 支撑验证器 support-verifier
                    ├─ sufficient=false 且还有次数：注入 [harness] 提示继续一轮（账本 support_check.retry）
                    └─ 通过/次数用尽：按现有路径收尾（turn_end）
```

### 3.4 不变量

- **默认关闭**：`workingMemoryMode:'off'` 时，下列函数/路径一律短路：网关不压缩、不建句柄、不投影请求、不建状态卡、不跑支撑验证、不改变 `archiveToolResult` 与 `maybeCompact`。旧测试必须零改动通过。
- **off 以外**：`requestMessages()` 实际发送的消息永远只有 `[状态卡] + 最近工具轮`；`this.messages` 仍是完整历史（会话文件 append-only，可 `Recall`/`replay` 审计），但不再整段发给模型。
- **配对合法**：投影/状态卡压缩永不拆散 `tool_use` 与 `tool_result`，不产生以 `tool_result` 开头的片段（`findSplitIndex` 的同类保证，见 `core/compact.ts`）。
- **确定性优先**：数据地图、压缩、状态卡、支撑验证都不调模型；只有 `Digest` map 与现有摘要路径用模型（WM 开启后不再走摘要模型）。
- **不改权限面**：新工具全部 `readOnly: true`，只读工作区（`resolveWorkspaceReadPath`）或读 `artifactsDir` 内网关索引；不写工作区。

---

## 4. 模块规格（按层）

> 每个模块先写纯函数（`core/`）并配测试，再写 Node 适配（`src/`）。行数控制在 ≤450，注释写"为什么"。

### 4.1 第 1 层：数据地图 `DataMap`

#### `core/data-map.ts`（纯函数，无 IO）

```ts
export const DATA_MAP_VERSION = 1
export const DATA_MAP_DEFAULTS = { maxFiles: 200, sampleLines: 20, maxFieldSamples: 5, maxColumnsShown: 8, maxCellChars: 60 }
export type DataKind = 'csv' | 'tsv' | 'json' | 'jsonl' | 'log' | 'text' | 'binary' | 'unknown'

export function detectDataKind(filePath: string): DataKind
// 扩展名：.csv→csv .tsv/.tab→tsv .json→json .jsonl/.ndjson→jsonl .log→log
// .md/.txt/.yaml/.yml/.ini/.toml/.xml/.htm/.html→text；无扩展名→unknown（由内容嗅探覆盖）

export function sniffBinary(sampleText: string): boolean            // 含 \0 或不可打印字符占比 > 30%
export function parseDelimitedLine(line: string, delimiter: string): string[]  // 支持双引号包裹与 "" 转义
export function inferColumnType(values: string[]): 'integer' | 'number' | 'boolean' | 'date' | 'string' | 'empty'
export function profileDelimited(sampleLines: string[], opts: { delimiter?: string }): {
  columns: { name: string; type: string; nullable: boolean; samples: string[] }[]
  columnCount: number
  previewRows: string[][]
}
export function profileJsonl(sampleLines: string[], opts?): { columns: { name; type; nullable; samples }[]; columnCount; previewRows: string[][] }
export function profileJsonText(text: string, { maxKeys = 60 }): { shape: 'object' | 'array' | 'scalar'; keys?: string[]; length?: number; itemKeys?: string[] }
export function detectTimeRange(lines: string[]): { start: string; end: string } | null
// 只认 ISO 日期/时间（/20\d{2}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/g），取字典序 min/max
export function countLogLevels(lines: string[]): { error: number; warn: number; info: number }
// 行首/常见格式里的 ERROR|ERR|FATAL / WARN|WARNING / INFO 计数（大小写不敏感，仅抽样行内统计）
export function buildDataMapEntry(index: number, file: string, profile): {
  id: `d${number}`, file, kind, bytes, lines: number | null, rows: number | null,
  columns?: { name; type; nullable; samples: string[] }[], columnCount?: number,
  timeRange?: { start; end } | null, levels?: { error; warn; info }, previewRows?: string[][],
  linesCapped?: boolean, binary?: boolean
}
export function renderDataMap(map: { id: string; target: string; entries: DataMapEntry[]; totals: {...}; truncated?: boolean }, { maxTokens: number }): string
// 头部一行汇总 + 每文件一行（超预算时按序截断并附 `… 还有 N 个文件`），末尾固定提示一句（见下例）
export function renderFileDetail(entry: DataMapEntry, { maxTokens: number }): string
// 单文件：列名/类型/可空/样例值（最多 maxFieldSamples 个，单元格截 60 字符）、时间范围、样例行 ≤ 5
```

`renderDataMap` 输出样例（照此写断言）：

```
[数据地图 dm-1a2b3c4d | data/ · 12 文件 · 48.2 MB · 1,204,553 行]
d1  orders.csv   csv    120,443 行  cols: order_id,user_id,amount,status,created_at  time: 2026-01-01..2026-06-30
d2  users.jsonl  jsonl  50,000 行   cols: id,name,email,created_at
d3  app.log      log    1,034,110 行  ERROR×120 WARN×3,201  time: 2026-12-01..2026-12-30
[取数] 不要整文件 Read：用 TableQuery(file_path="data/orders.csv", where=…, group_by=…, aggregate=…)；单文件详情 DataMap(file="d1")
```

硬性：`renderDataMap` 结果必须 `estimateTokens(text) <= maxTokens`（超了先截尾部条目再截提示语，仍不超；用测试断言，含 30 个文件的场景）。

#### `src/data-map.ts`（Node 适配 + 工具）

- `export async function surveyDataMap({ cwd, path, glob, refresh, artifactsDir, readRoots, logLedger, sampleLines })`：
  1. 目标路径经 `resolveWorkspaceReadPath(cwd, subDirs, target)`（与 `Read` 相同边界，不能读工作区外）；`path` 可以是文件或目录；`glob` 为相对 glob（复用 `src/tools.ts` 的同款 `globToRegExp` 思路，可直接导出该函数或复制 20 行，**不要改 `src/tools.ts` 里现有工具的行为**）。
  2. 遍历：跳过目录沿用 `SKIP_DIRS` 集合（`node_modules/.git/.geini/.backup/dist/build/.next/__pycache__` 等）；文件数上限 `maxFiles`（默认 200），超出 `truncated:true` 并在顶部写 `filesScanned=200+`；按路径码点排序（确定性）。
  3. 每文件：`stat.size`；流式数行（`createReadStream` 64KiB 块，数 `\n`；超过 256MB 或 500 万行停止计数并置 `linesCapped:true, lines:null`）；嗅探二进制（前 64KiB）；按 kind 抽前 `sampleLines` 条非空行与后 200 行（时间范围）；csv/tsv 用 `profileDelimited`（`delimiter` 先嗅探 `,` `\t` `;`）；jsonl 用 `profileJsonl`；json 仅当 `size ≤ 1 MiB` 才 `JSON.parse` 后 `profileJsonText`，否则只记大小与首行提示；log 用 `countLogLevels` + `detectTimeRange`。
  4. 生成 `id = dm-` + `sha256(target + '|' + 文件相对路径列表 + '|' + 各自 size:mtimeMs)` 前 8 位；全量对象写 `<artifactsDir>/data-map-<id>.json`（`atomicWriteJson`）；没有 `artifactsDir` 时只返回内存对象不落盘。
  5. 缓存：`<artifactsDir>/data-map-index.json` 记录 `{ [absPath]: { id, signature } }`；同签名且 `refresh !== true` 直接读旧 map（`cached:true`）。`refresh` 强制重扫。
  6. 返回 `{ id, map, text, artifactPath, cached }`；写账本 `data_map`：`{ files, bytes, lines, tokens, handle: id, cached, truncated }`。
- `export function createDataMapTool()`：
  ```
  name: 'DataMap', readOnly: true
  description: '生成/查看数据地图（确定性脚本，不调模型）：文件清单、行数/行数上限、CSV/TSV/JSONL 列名与类型、时间范围、日志级别统计。数据本身不进上下文；取数用 TableQuery / Grep / Read(offset,limit)。'
  input_schema: { path?: string, glob?: string, detail?: 'brief'|'full', file?: string, refresh?: boolean }
  ```
  - `file` 给 `dN` 时返回 `renderFileDetail`（从已落盘 map 文件读回；找不到就报 `数据地图 dm-xxx 里没有 dN：先调用 DataMap(path=…) 重新生成`）。
  - 预算：输出先按 `dataMapTokens`（`knobs`；工具从 `ctx.config` 用 `resolveWorkingMemory` 取档，`workingMemoryMode:'off'` 时用 `'standard'` 档数值，保证单独用手动工具也不炸上下文）截断。
  - 成功后调用 `ctx.noteFact?.({ kind: 'data_map', text: '数据地图 ' + id + '：' + files + ' 文件 / ' + lines + ' 行' })`（`ctx.noteFact` 由 Agent 提供，见 §4.4）。
- 注册：新建 `src/data-tools.ts` 导出 `DATA_TOOLS = [dataMapTool, tableQueryTool, outputFetchTool]`，`src/tools.ts` 里 `...DB_TOOLS, ...DATA_TOOLS`；`core/tool-policy.ts` 的 `BUILTIN_TOOL_POLICY` 加
  `DataMap: { parallelRead: true, selfPaged: true }`、`TableQuery: { parallelRead: true, selfPaged: true }`、`OutputFetch: { parallelRead: true, selfPaged: true }`。

### 4.2 第 2 层：查询工具 `TableQuery`

#### `core/tabular-query.ts`（纯函数）

```ts
export const QUERY_DEFAULTS = { limit: 20, maxLimit: 200, maxGroups: 200, maxCellChars: 60 }
export const QUERY_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'starts', 'ends', 'in', 'regex']
export const QUERY_METRICS = ['count', 'sum', 'avg', 'min', 'max', 'count_distinct']

export function parseDelimitedLine(line, delimiter)                         // 与 data-map 共用实现（从 core/data-map.ts 导入，勿复制）
export function coerceCell(raw: string): string | number                   // /^-?\d+(\.\d+)?$/ → number（空串保持 ''）
export function normalizeWhere(where): { field; op; value }[]              // 非法 op / 缺 field 抛中文错误；数组自动转 in
export function matchesWhere(row: Record<string, any>, where): boolean
// eq/ne：字符串化比较（两边都数值化成功则数值比较）；gt/gte/lt/lte：两边必须都能转数值，否则 false；
// contains/starts/ends：String(row[field] ?? '')；in：value 数组；regex：new RegExp(value, 'i')（非法正则抛错）
export function aggregateRows(rows: Record<string, any>[], { groupBy, metrics, columns, sort, limit, offset }): {
  columns: string[]; rows: Record<string, any>[]; matched: number; returned: number; groups: number; truncated: boolean
}
// groupBy：string | string[]；无 aggregate 且无 groupBy → 直接按 where 过滤后的行（可选 columns/sort/limit/offset）
// 有 groupBy/aggregate：按组 key（码点排序稳定）聚合；count 不填 field 计行数；sum/avg/min/max 对数值化失败的单元记 null 并跳过；
//   avg 分母只数数值单元；组数超过 maxGroups 截断并置 truncated
// metrics 项：{ op, field?, as? }；as 默认 `${op}_${field ?? 'rows'}`；group_by 字段保持原名
export function renderQueryTable(result, { maxChars }): string
// 表头 + 行（单元格 clip maxCellChars）+ 脚注 `[table-query] matched=N returned=K`；被截断加 `… 还有 N 条`
export function emptyQueryHint(): string    // §4.3 固定动作序列（0 命中时拼在输出末尾）
```

#### `src/tabular-query.ts`（Node 适配 + 工具）

- `export async function runTableQuery({ cwd, file, where, groupBy, metrics, sort, limit, offset, columns, maxRows, scanBytes = 64 * 1024 * 1024, subDirs })`：
  - 路径经 `resolveWorkspaceReadPath`；按扩展名选分隔符（`.csv` 逗号、`.tsv/.tab` 制表符），`.jsonl/.ndjson` 每行 `JSON.parse` 后对象（解析失败的前 3 行报错并给行号，其余坏行计数进 `badRows`）；其他扩展名报
    `TableQuery 只支持 .csv / .tsv / .jsonl（收到 xxx）：用 DataMap 看结构，用 Grep/Read 看文本，或先转成 CSV。`
  - 用 `createReadStream` + `readline` 流式扫描，**不整文件读入内存**；累计字节超 `scanBytes` 立刻停，置 `complete:false, stoppedAtBytes` 并在输出脚注写明 `[scan stopped at X bytes of Y; complete=false]`。
  - 首行作表头（csv/tsv）；`matched` 为通过 where 的总行数（在扫描范围内）；最后应用 sort/limit/offset；默认返回行数 = `min(limit ?? queryRowLimit, QUERY_DEFAULTS.maxLimit)`，`queryRowLimit` 由调用方从档位传入（工具用 `resolveWorkingMemory(ctx.config)`，off 时用 standard 档 25）。
  - 输出：`renderQueryTable` + 若 `matched === 0` 追加 `emptyQueryHint()`；账本 `table_query` `{ file, matched, returned, scannedRows, complete, stoppedAtBytes }`。
- `createTableQueryTool()`：
  ```
  name: 'TableQuery', readOnly: true
  description: '确定性查询/聚合 CSV/TSV/JSONL（流式，不把数据读进上下文）：where 过滤、group_by 分组、aggregate 统计（count/sum/avg/min/max/count_distinct）、sort、limit/offset、columns。只返回命中行或统计表。'
  input_schema: {
    file_path: string,                                   // 必填
    where?: { field: string, op: 'eq'|'ne'|'gt'|'gte'|'lt'|'lte'|'contains'|'starts'|'ends'|'in'|'regex', value: any }[],
    group_by?: string | string[],
    aggregate?: { op: 'count'|'sum'|'avg'|'min'|'max'|'count_distinct', field?: string, as?: string }[],
    sort?: { field: string, order?: 'asc' | 'desc' },
    limit?: number, offset?: number, columns?: string[],
  }
  ```
  大 JSON 仍走现有 `JsonQuery`（`src/aci-tools.ts`）；SQLite 走现有 `DbQuery/DbSchema`。工具描述里各写一句指路即可，不合并。

### 4.3 第 2 层：压缩网关 `Retrieval Gateway` 与 `OutputFetch`

#### `core/retrieval-gateway.ts`（纯函数）

```ts
export const GATEWAY_DEFAULTS = { minBudgetTokens: 120, maxLineCells: 200 }
export function stripAnsi(text: string): string
export function collapseRepeatedLines(text: string): { text: string; removed: number }
// 连续重复行折叠为 `… 上一行重复 N 次`；非连续的整行重复只保留首次并计数（总移除 >0 才生效）；不改带行号的 Read 输出
export function compressReadResult(text: string, budgetChars: number): { text; keptLines; totalLines; nextOffset: number | null }
// 只保留能装下的头部连续行（`^(\d+)\t` 解析行号），末尾追加
// `[... 已显示第 A–B 行（共 N 行）；继续用同一 file_path 的 Read(offset=B+1, limit=…) ...]`；
// 若原文本来带 Read 的 `[... N more lines; use offset=K ...]` note，以其给出的总数重算 nextOffset
export function compressSearchResult(name: 'Grep'|'Glob'|'Query'|'TableQuery', text: string, budgetChars: number): { text; kept; total }
// 每条一行，保留头部能装下的条数，每条 clip 200 字符；末尾 `[... 还有 N 条未显示；缩小 pattern / head_limit / output_mode="files_with_matches" ...]`
export function compressLog(text: string, budgetChars: number): { text; keptErrorLines }
// Bash 输出：先挑出含 /error|fail|exception|fatal|panic|✗|FAIL|Error\b/i 的行（最多 12 行、每行 240 字符）放前，
// 再在剩余预算内做头 2/3 + 尾 1/3；必须原样保留最后一行 `[exit code: N]`（若存在）
export function compressTableOutput(text: string, budgetChars: number): { text }
// TableQuery/DataMap 超预算时保留表头 + 前若干行 + 脚注，不破坏 markdown 表格结构
export function compressToolOutput({ name, text, budgetTokens, minBudgetTokens? }): {
  text: string; strategy: 'passthrough'|'dedupe'|'read'|'search'|'log'|'table'|'generic';
  beforeChars: number; afterChars: number; beforeTokens: number; afterTokens: number; truncated: boolean
}
// 规则（顺序）：
//  1) estimateTokens(text) <= budgetTokens → passthrough（原文一字不改，保证旧测试/普通小结果零影响）
//  2) budgetChars = max(minBudgetTokens, budgetTokens) * 4（estimateTokens 同口径 4 字符/token）
//  3) 若文本以 EXTERNAL_CONTENT_BEGIN 开头且以 EXTERNAL_CONTENT_END 结尾（core/tool-output.ts）：
//     剥壳压缩内部正文后重新包壳——外部边界标记永不被截掉
//  4) 按 name 选策略：Read→compressReadResult；Grep/Glob→compressSearchResult；
//     Bash→compressLog；TableQuery/DataMap→compressTableOutput；其余：collapseRepeatedLines 后仍超 → headTailPreview(text, budgetChars)
//     （headTailPreview 来自 core/tool-output.ts）
//  5) 任何策略输出都保证 estimateTokens(result.text) <= budgetTokens + 40（footer 另计，测试按实际口径断言）
export function outputHandleFooter(handle: string, totalChars: number, budgetTokens: number): string
// `[... 输出共 ${totalChars} 字符，已压缩到 ~${budgetTokens} tokens；全文句柄 ${handle}：OutputFetch(handle="${handle}", offset=0) 分页读 ...]`
export function emptyResultHint(name: string): string
// 见下（0 命中固定动作序列；name 为 Grep/Glob/TableQuery/DataMap 时用，其余返回 ''）
```

`emptyResultHint` 固定文案（写进提示词与工具输出共用同一份常量，避免两处漂移）：

```
[0 命中 · 按顺序处理，不要自由发挥：① 放宽条件（去掉一个过滤项 / 改用 contains / 缩短关键词）② 用 DataMap 核对字段名与取值 ③ 换工具（TableQuery / Grep / Read）④ 仍无结果就停止检索并报告缺口（说明试过哪些条件、缺什么）]
```

#### `src/retrieval-gateway.ts`（Node 适配）

```ts
export function createRetrievalGateway({ artifactsDir, knobs, logLedger }): {
  async compress({ name, text, round }): Promise<{ text; handle: string | null; truncated: boolean; beforeTokens; afterTokens }>
  async readHandle(handle, { offset?, limit? }): Promise<{ text; totalChars; nextOffset: number | null }>
  resetRound(round): void          // 每轮开始清零 roundEvidenceTokens 累计
  handles(): Record<string, { tool; chars; tokens; file; round }>
}
```

- 句柄存储：`<artifactsDir>/outputs/index.json`（`{ next: number, items: { o1: { tool, chars, tokens, file, round } } }`，用 `atomicWriteJson`）+ `<artifactsDir>/outputs/o7.txt`（完整脱敏后正文）。句柄格式 `^o\d+$`，解析时严格校验，绝不接受任意路径。
- **没有 `artifactsDir` 时（子代理/无会话宿主）**：只做原地压缩，不落盘、不产生句柄、footer 写 `[... 已压缩到 ~N tokens ...]`（不带 OutputFetch 提示）——功能降级但不报错。
- 预算累计：网关维护 `roundSpentTokens`；每次压缩前 `remaining = max(120, knobs.roundEvidenceTokens - roundSpentTokens)`，单次预算取 `min(knobs.toolOutputTokens, remaining)`；累计超限时账本记 `gateway_compress.budgetHit = true` 并把后续预算压到 `minBudgetTokens`。每次成功压缩（`truncated:true`）写账本 `gateway_compress` `{ round, tool, strategy, handle, beforeChars, afterChars, beforeTokens, afterTokens, budgetHit }`。
- `readHandle(handle, { offset, limit })`：`offset` 默认 0（字符），`limit` 默认 `knobs.toolOutputTokens * 4`、上限 `max(knobs.toolOutputTokens * 4, 4000)`；返回片段 + `[... 还有 N 字符未读：OutputFetch(handle="o7", offset=<next>) ...]`；句柄不存在抛
  `输出句柄 o7 不存在或已失效（会话产物目录里没有它）；重新执行原工具调用，或用 Read 直接读原文件`。
- `OutputFetch` 工具（可放 `src/data-tools.ts`）：
  ```
  name: 'OutputFetch', readOnly: true
  description: '按句柄分页读取被压缩网关压缩过的工具结果全文（句柄形如 o7，见工具结果末尾的 [output o7: …] 提示）。不要重跑原命令。'
  input_schema: { handle: string, offset?: number, limit?: number }   // required: ['handle']
  run: 从 ctx.artifactsDir 构造/复用网关实例（或直接读 outputs/index.json），调 readHandle；账本 gateway_output_fetch { handle, offset, chars, totalChars }；命中 'readOnly' 走统一权限与并行调度
  ```

#### `src/agent.ts` 集成点（找符号，不写死行号）

1. `runTool()` 内：`const archived = await this.archiveToolResult(name, result.content)` 改为
   `const archived = this.workingMemoryRuntime?.enabled ? null : await this.archiveToolResult(name, result.content)`（网关在脱敏后统一落盘，避免"原文含密钥被归档"与双份归档）。
2. `runTool()` 内，`PostToolUse` 钩子与最终 `sanitizeToolResult` 之后、`return result` 之前（即 `finally` 之前）：
   ```ts
   if (this.workingMemoryRuntime?.enabled && result && typeof result.content === 'string' && !isMediaToolResult(result) && !isBackgroundToolResult(result)) {
     result.content = await this.workingMemoryRuntime.compressToolResult(result.content, { name, round })
   }
   ```
   （`isMediaToolResult` 已在文件中导入；`isBackgroundToolResult` 已在导入列表里。）
3. 0 命中提示：在网关 `compress` 的 passthrough 分支也做一次纯文本判断（`/^No matches for |^No files matched /` 或 TableQuery 的 `matched=0`），命中则追加 `emptyResultHint(name)`（仅 WM 开启时）。
4. 账本：现有 `tool_result` 事件的 `bytes`/`preview` 自动记录压缩后的内容；无需改结构。

### 4.4 第 3 层：滚动状态卡 `State Card`

#### `core/state-card.ts`（纯函数）

```ts
export const STATE_CARD_VERSION = 1
export const STATE_CARD_PREFIX = '[working state]'
export const STATE_CARD_DEFAULTS = { goalTokens: 120, intentTokens: 80, maxFacts: 10, maxFactCommands: 3, maxFactData: 4, maxOpen: 6, maxNext: 4 }

export function createStateCardState(): { version: 1; goal: string; userIntent: string; facts: { kind: string; text: string; round: number }[]; round: number }
export function applyStateCardEvent(state, event): state   // 纯 reducer，返回新对象；event 见下
//  { type:'goal', text }             首次非空才写入（首个用户消息，永不覆盖）
//  { type:'user_intent', text }      最新一条真实用户消息（clip intentTokens*4 字符），覆盖旧值
//  { type:'fact', kind, text, round }  追加 fact（同类同 text 去重后移动到末尾；facts 数组最多保留 30 条，渲染时再裁）
//  { type:'round', round }           更新 state.round
export function clipText(text, maxChars): string  // 末尾加 `…`

export type StateCardView = {
  goal: string; userIntent: string;
  facts: string[]; open: string[]; next: string[];
}
export function buildStateCardView({ state, artifacts, failures, todos, commands? }): StateCardView
// artifacts: [{ tool, target, count, firstRound, lastRound }]（来自 Agent.artifactTrace）
// failures:  [{ tool, arg, count, firstRound, lastRound, blockedBy }]（来自 Agent.failureTrace）
// todos:     [{ content, status, activeForm }]（来自 ctx.todos）
// 组装规则（全部确定性、有界）：
//  facts:
//    - 文件：`文件 <target> 已改（<tool> ×N，第 a–b 轮）`，取末尾 8 条，最近在前
//    - 来自 state.facts：命令事实（kind='command'：`命令 <cmd 80字> → exit <code或?>（第 N 轮）`）、
//      验证（kind='verification'）、数据地图（kind='data_map'）、digest（kind='digest'）
//  open:
//    - failures 映射 `失败/被拦：<tool> <arg>（×N，第 r 轮）` 取末尾 4 条
//    - status !== 'completed' 的 todos 中前 2 条作为 `待办未完成：<content>`
//    - 无内容时 []
//  next: todos 里 in_progress 优先、随后 pending，取前 4 条文本（状态前缀 `[进行中]` / `[待办]`）
export function renderStateCard(view: StateCardView, { maxTokens }): string
// 固定四分区，空分区写 `- 无`（防小模型脑补）；头部一行说明"宿主维护，不是用户发言"：
//   [working state] 宿主维护的工作记忆（不是用户发言；更早的对话已不在上下文里，只信这里与上一轮工具结果）
//   ## 任务规格
//   - 目标：<goal 或 无>
//   - 最新要求：<userIntent 或 无>
//   ## 已确认事实
//   - <facts 逐条 或 无>
//   ## 未解决问题
//   - <open 逐条 或 无>
//   ## 下一步
//   - <next 逐条 或 无>
// 末尾固定一句：`需要旧信息：Recall（会话原文）或重新读取；推断必须标注为未验证。`
export function trimStateCardView(view, { maxTokens }): StateCardView
// 超预算裁剪顺序（确定性）：删最旧 facts（保留至少 1 条）→ next 减到 2 条 → open 减到 3 条 → 截 goal（每次 −20 字符）→ 截 userIntent → 仍超才丢空分区标题之外的内容
export function stateCardMessage(text: string): { role: 'user'; content: string; meta: { kind: 'state_card' } }
// content = `${STATE_CARD_PREFIX}\n${text}`
export function isStateCardMessage(message): boolean   // meta?.kind === 'state_card' 或字符串以 STATE_CARD_PREFIX 开头

export function selectWorkingTail(messages, { keepRounds = 0 }): any[]
// 算法（必须写测试覆盖 tool_use/tool_result 配对）：
//  1) 忽略 state_card / state_anchor / SUMMARY_PREFIX / `[harness]` 开头且 meta.kind 存在的注入消息（仅指不把它们当作“用户新提问”）
//  2) 找最后一条真实用户消息 lastUser（role=user、字符串 content、!isSummaryMessage、!isStateCardMessage、不以 `[harness]` 开头）
//  3) 从末尾向前按“工具轮组”收集：一个组 = 一条含 tool_use 的 assistant 消息 + 其后直到下一条 assistant(tool_use) 之前的全部消息
//     （通常是携带 tool_result 的 user 消息；若末尾还有模型文本/提醒也归入该组）
//  4) 若 lastUser 之后没有任何消息 → 返回 [messages[lastUser]]（新一轮首请求）
//     若 lastUser 之后有工具轮组 → 返回最后 (1 + keepRounds) 个组（按原顺序）
//     若 lastUser 之后既无组也只有 assistant 文本 → 返回从 lastUser 到末尾
//     没有任何真实用户消息时（罕见：只有 harness 注入）→ 返回末尾最后一个组或最后 1 条消息
//  5) 绝不返回以 tool_result 开头的切片：组边界天然保证 assistant(tool_use) 在前
export function buildWorkingRequestMessages(messages, { stateCardText, keepRounds }): { role; content; meta? }[]
// return [stateCardMessage(stateCardText), ...selectWorkingTail(messages, { keepRounds })]
```

#### `src/state-card.ts`（持久化）

```ts
export async function loadStateCardState(file): Promise<state>     // 缺失/坏 JSON → createStateCardState()（坏文件忽略但写一条提示日志由调用方决定）
export async function saveStateCardState(file, state): Promise<void>  // 目录不存在先 mkdir；atomicWriteJson
```

#### Agent 协作者 `src/agent/working-memory.ts`

把成块逻辑放这里，`agent.ts` 只留调用点（保持 `agent.ts` 净增 < ~60 行）：

```ts
export function createWorkingMemoryRuntime(agent, { artifactsDir }): WorkingMemoryRuntime | null
// agent = Agent 实例；artifactsDir 可能为 null
// 返回 null 当 resolveWorkingMemory(agent.config).enabled === false（off 时 agent 零开销、零行为变化）
// 也返回 null 当 agent.role === 'router'：Router 是编排器不是数据消费者，保留原有历史/压缩路径
```

| 方法 | 职责（挂载点） |
|---|---|
| `init()` | 在 `Agent.init()` 内（`buildSystem()` 之后即可）调用：`loadStateCardState(<artifactsDir>/state-card.json)`（无 artifactsDir 用内存）；调用 `createRetrievalGateway`（无 artifactsDir 传 null）；`agent.ctx.noteFact = fact => this.noteFact(fact)`。`/cd` 走 `switchWorkspace()` 时重建 runtime 并重新 `init()`（新 artifactsDir、清空 turnEvidence / supportRetries） |
| `onTurnStart(promptText)` | `Agent.send()` 的 `turn_start` 附近：若 `state.goal` 为空写入 goal（`clipText(promptText, goalTokens*4)`）；`user_intent` 写入本次 `promptText`；`round` 清零网关预算 `gateway.resetRound(0)`；`save()` + `logLedger('state_card_update', { reason: 'user_input', tokens, round: agent.round })` |
| `noteFact(fact)` | 经 `applyStateCardEvent({type:'fact', ...})` 写入并 `save()`（`ctx.noteFact` 供工具调用） |
| `async onToolResult({ name, input, ok, content, round })` | 在 `runTool()` finally 中 `logLedger('tool_result', …)` 之后调用：`Bash` 成功/失败 → `fact{kind:'command', text:'命令 <cmd 截80> → exit <lastExitCode(content) 或 '?'>'}`（失败也记，转成 open 由 failures 覆盖）；`Bash` 且 `isVerificationCommand(cmd)` → `fact{kind:'verification', text:'验证命令 <cmd> 退出码 <code>'}`；`Digest` 成功的事实由 `Digest` 工具内 `ctx.noteFact` 记（见 §4.5，不在此重复）；`Edit/Write` 失败无需记（failureTrace 已有）；state.facts 只保留 `maxFactCommands` 条 command/verification 与 `maxFactData` 条 data_map/digest（超出丢最旧）。**不要在此再调 save 刷盘太频繁：`onRoundEnd` 统一 save。** |
| `async onRoundEnd({ round })` | 每个工具批次结束（`runToolBatch` 返回并追加消息之后）：`applyStateCardEvent({type:'round', round})`；`save()`；`logLedger('state_card_update', { reason: 'round', round, tokens })`（只在内容变化时记，避免每轮重复账本噪音） |
| `requestMessages(baseMessages)` | 供 `Agent.requestMessages()`：`buildWorkingRequestMessages(baseMessages, { stateCardText: this.renderCard(), keepRounds: knobs.historyRounds })`；`stateCardText` 用 `buildStateCardView` + `trimStateCardView` + `renderStateCard(maxTokens: knobs.stateCardTokens)`，结果按 (facts 指纹 + round?) 缓存到状态变化才重渲染 |
| `async compressToolResult(text, { name, round })` | 调网关 `compress`；同时把**模型最终看到的文本**追加进 `agent.turnEvidence`（每轮清空；最多保留 12 条 / 60k 字符，超出丢最早——支撑验证器用） |
| `async maybeCompact({ force, tools })` | `Agent.maybeCompact()` 的开关前缀：`if (this.workingMemoryRuntime?.enabled) return this.workingMemoryRuntime.maybeCompact({ force, tools });` 实现见下 |
| `checkSupport({ answer, question, round, systemWake })` | 完成闸门通过后调用（见 §4.6）；返回 `{ action: 'pass' | 'retry' | 'exhausted', reminder?: string }` |
| `renderCard()` / `buildView()` | 组装/渲染状态卡（可被测试直接调用） |

**`maybeCompact` 的状态卡版本**（不调摘要模型）：

1. 计算 `window = config.maxContextTokens`、`ratio = compactThresholdRatio ?? 0.5`、`postRatio = postTurnCompactRatio ?? 0.7`、`threshold = floor(window * ratio)`。
2. 估算**实际投影请求**的输入：`overhead = estimateTokens(agent.system) + (agent.contextMessage ? estimateTokens(agent.contextMessage.content) : 0) + estimateTokens(JSON.stringify(tools ?? agent.availableTools()))`；`projected = overhead + messagesTokens(agent.requestMessages())`。
3. 触发条件：`force` 或 `projected > threshold` 或 `lastInputTotal > 0 && lastInputTotal >= floor(window * postRatio)`（真实 usage 兜底，沿用现有口径）。
4. 执行 `compactWithStateCard()`：`tail = selectWorkingTail(agent.messages, { keepRounds: knobs.historyRounds })`；被丢弃部分 = `agent.messages` 中不在 `tail` 的其余消息（含旧的 anchor 标记）；`anchor = { role:'user', content:'[working state anchor] 更早的历史已折叠进状态卡，原文在会话记录里可用 Recall 回取。', meta:{ kind:'state_anchor' } }`；`agent.messages = [anchor, ...tail]`。
5. 记账（镜像 `applyCompaction`，但不调 `rebuildPackage`、不写 `compact` 的模型摘要）：
   - `agent.evictedMessages.push(...dropped)`；`agent.prefillInputTotal = messagesTokens(agent.messages)`；`agent.lastInputTotal = 0`；`agent.lastInputMessageTokens = agent.prefillInputTotal`；
   - `logLedger('compaction', { round, mode: 'state-card', before, after, removed: dropped.length, summarized: 0, stateCardTokens, usedInput, messages: agent.messages.length, evicted: evictionRecord(dropped) })`（`evicted` 必须带，Recall 的 `:e<index>` 句柄依赖它）；
   - `agent.session?.append({ type: 'compact', mode: 'state-card', before, after, messages: agent.messages })`；
   - `agent.print('\n\x1b[2m[context compacted by state card: ~X → ~Y tokens, N messages folded]\x1b[0m')`。
6. 返回 `{ compacted: true, mode: 'state-card', before, after, removed, evicted: dropped }`；未触发返回 `{ compacted: false, before, usedInput }`。
7. 投机压缩 `startSpeculativeCompaction` 在 WM 模式下不启动（`maybeCompact` 前缀直接走状态卡版本，自然绕过）。

**`requestMessages()` 改动**（`src/agent.ts`）：保持现有 `contextMessage ? [this.contextMessage, ...this.messages] : this.messages` 的 off 行为；WM 开启时返回 `[contextMessage?, ...this.workingMemoryRuntime.requestMessages(this.messages)]`。注意 `runModelRequest` 多次调用 `requestMessages()` 做 token 基线——函数须纯、缓存可重复。

**提示词注入**：`syncSystem()` 里拼 `extraBlocks` 处（现有 Advisor / Parallel read 提示附近）：

```ts
if (this.workingMemoryRuntime?.enabled && this.role !== 'router') {
  extraBlocks.push({ name: 'Working memory protocol', content: workingMemoryPromptBlock(this.workingMemoryRuntime.knobs) })
}
```

（Router 不建 runtime、不注入（`createWorkingMemoryRuntime` 对 `role === 'router'` 返回 null）：Router 只派发任务。Task 子代理继承 config，会自然获得同一块提示与投影；`Digest` 的只读子代理显式关闭，见 §4.5。）

**恢复**：`restoreExecutionTraces()` 末尾已有 goal/artifactTrace/failureTrace 重建；状态卡持久文件独立加载，`init()` 时若 state 文件缺失但 `agent.goal` 已有（从会话恢复）则 `applyStateCardEvent({type:'goal', text: agent.goal})` 兜底。

**账本 `turn_start`**：开启时加 `workingMemory: { mode, tier, stateCardTokens, toolOutputTokens }`，让 `why`/审计能查到这次运行用的档位。

### 4.5 第 4 层：任务分解衔接（`Digest` 扩展，改 `src/digest.ts`）

1. **状态卡事实**：`createDigestTool().run` 成功后调用 `ctx?.noteFact?.({ kind: 'digest', text: 'Digest ' + basename(target) + ' 完成（' + result.findings.length + ' 条结论）' })`；同时 Agent 的 `onToolResult` 已按 `name === 'Digest' && ok` 记一条简化事实——**两者只留一处**：以工具内 `ctx.noteFact` 为准（能拿到结论数），`onToolResult` 不再为 Digest 重复记。
2. **`follow_needs` 第二轮 map（可选、默认关闭，WM 开启时工具默认 true）**：
   - `runDigest` 新参数 `followNeeds = false`、`maxFollowups = 4`；`Digest` 工具 input_schema 加 `follow_needs?: boolean`；未显式传入时 `ctx?.config?.workingMemoryMode` 非 off 则 `true`。
   - 流程：第一轮 `reduceReports` 后，取 `result.unresolved.flatMap(u => u.needs)` 去重 → 过滤出「在 `plan.chunks` 里且未 mapped」的 id → 截前 `maxFollowups` 个 → 用同一 `mapChunks` + `chunkPrompt` 只对这些块再跑一轮（仍只读子代理）→ 与第一轮 reports 合并后重新 `reduceReports`（`coverage.planned` 仍为总块数，`mapped` 为去重后的已 map 块数）。记账 `digest_followup` `{ requested, mapped, skipped }`；失败块照常进 `coverage.failed`；最终 `text` 末尾附 `（按 needs 自动补读了 N 块：c3, c7）` 或 `（needs 指向的 c9 未在本次计划内，未补读）`。
   - 第二轮仍不递归：子代理工具集不变；`max_chunks` 上限按「第一轮选中数 + 补读数」合计判断，超出不启动任何子代理（与现有一致）。
3. **只读子代理关闭工作记忆**：`spawnSubAgent` 新增选项 `workingMemory?: boolean`；`mapChunks` 调 `spawn({ description, prompt, readOnlyOnly: true, workingMemory: false })`。`spawnSubAgent` 构造子 Agent 时若 `options.workingMemory === false`，传**新对象** `{ ...config, workingMemoryMode: 'off' }`（不能原地改父 config）。原因：分块 2500 token，子代理若吃小模型档 500 token 的工具预算会把一次 Read 截成多次 OutputFetch，纯亏。
4. **确定性聚合**：数值统计一律 `TableQuery`（§4.2）；`Digest` 的 `reduceReports` 已是确定性合并，不改成模型汇总。**多文件 Digest 不在本方案范围**（列为后续项）。
5. **Prompt**：不新增独立提示；`Digest` 工具描述补一句 `unresolved 里的 needs 在 WM 开启时会自动补读（最多 4 块）；可用 follow_needs=false 关闭`。

### 4.6 第 5 层：支撑验证器 `Support Verifier` + 预算分配

#### `core/support-verifier.ts`（纯函数）

```ts
export const SUPPORT_DEFAULTS = { minCoverage: 0.6, maxAnswerChars: 20000, maxChecked: 40, strictMinCoverage: 0.8 }
export function extractVerifiableClaims(answer: string): { token: string; kind: 'quote' | 'code' | 'path' | 'line_ref' | 'number' }[]
// 抽取规则（确定性、保守；全部写测试）：
//  - quote：中文/英文引号或 `「…」`/`“…”`/`"…"` 内长度 2–120 的片段
//  - code：反引号内长度 2–120 的片段（去掉与 quote 重复的）
//  - path：/\b[\w.-]+(?:\/[\w.-]+)+\.\w{1,8}\b|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|json|md|py|csv|tsv|jsonl|txt|log|sql|yaml|yml|toml|sh|css|html)\b/
//  - line_ref：/([\w./-]+):(\d+)(?:[-–](\d+))?/（前面若已抓为 path 不重复抓）
//  - number：/\d[\d,]*(?:\.\d+)?(?:\s?(?:%|ms|s|KB|MB|GB|TB|万|亿|行|条|个|次))?/g 中只保留
//            「带小数 / 带单位 / 千分位 / 纯数字 ≥ 3 位且不是 19xx|20xx 年份」的，去掉行首序号（如 `1.` `（2）`）与年份
//  - 所有 token 按出现顺序去重；超过 maxChecked 截断
export function checkSupport({ answer, evidence, strict = false, options }): {
  checked: number; supported: number; unsupported: { token; kind }[]; coverage: number; sufficient: boolean; present: boolean
}
// evidence: string | string[]；norm(s) = s.toLowerCase().replace(/\s+/g, ' ')
// 每个 token 在 norm(evidence).includes(norm(token)) 视为支撑；带引号/代码 token 支持去引号后查；
// path token 允许按 basename 命中（证据里写了相对/绝对路径任一即可）
// non-strict（'standard' 档）：只检查 quote/code/path/line_ref，忽略 number
// strict（'strict' 档）：连同 number 一起检查
// present = evidence 归一化后非空；!present 时 sufficient=true（没有可核对证据，不惩罚，账本记 checked=0）
// coverage = checked === 0 ? 1 : supported / checked
// sufficient = checked === 0 || (unsupported.length === 0 && coverage >= (strict ? strictMinCoverage : minCoverage))
export function supportCheckReminder(unsupported, remaining): string
// `[harness] 支撑检查：以下结论在本轮已取证据里找不到支撑：<token 列表(最多8个，带 kind)>。\n`
// `按顺序：① 用 TableQuery/Grep/Read 再检索一次补证据；② 或在回答里删掉/标注为“未验证”。剩余重试次数：<remaining>。`
```

#### 钩子位置（`src/agent.ts` 的 `send()`）

在 `toolUses.length === 0` 分支里、**完成闸门 `gate` 判定通过之后**（`completed = true` 之前）插入：

```ts
if (this.workingMemoryRuntime?.enabled && !isSystemWake(this.wakeReason)) {
  const verdict = this.workingMemoryRuntime.checkSupport({ answer: said, question: promptText, round: rounds, systemWake: false })
  if (verdict.action === 'retry') {
    const reminder = { role: 'user', content: verdict.reminder }
    this.messages.push(reminder)
    await this.session?.appendMessage(reminder)
    await this.logLedger('support_check', { round: rounds, action: 'retry', retry: verdict.retry, depth: verdict.depth, ...verdict.summary })
    this.print('\n\x1b[33m[support check: claims not backed by evidence; asking for one more retrieval]\x1b[0m')
    continue
  }
  await this.logLedger('support_check', { round: rounds, action: verdict.action, retry: verdict.retry, depth: verdict.depth, ...verdict.summary })
}
```

`checkSupport` 的语义（runtime 内维护 `this.supportRetries`，`onTurnStart` 清零）：

- 只在 `knobs.supportVerifier !== 'off'` 时生效；`agent.turnEvidence` 为空 → `action:'pass'`。
- `budget = supportRetryBudget(question, knobs)`；`retry < budget` 且 `!check.sufficient` → `action:'retry'`，`reminder = supportCheckReminder(unsupported, budget - retry)`，`supportRetries += 1`。
- 否则 `sufficient` → `'pass'`；次数用尽仍不支撑 → `'exhausted'`（**不阻断收尾**：答案已输出，只在账本如实记 `supported:false`；若 `completion_gate` 已有 `verified=false` 语义照常）。
- 每次 `onToolResult` 把结果文本压进 `turnEvidence`（最多 12 条 / 60k 字符）；状态卡文本在每个请求时也在 evidence 里（`renderCard()` 增量加入或检查时拼入）。

---

## 5. 逐文件改动清单（给实现者的 checklist）

| 文件 | 动作 | 要点 |
|---|---|---|
| `core/working-memory.ts` | 新增（~150 行） | `WORKING_MEMORY_TIERS`、`resolveWorkingMemory`、`workingMemoryPromptBlock`、`questionDepth`、`supportRetryBudget` |
| `core/retrieval-gateway.ts` | 新增（~260 行） | §4.3 纯函数（含外部边界保壳、`emptyResultHint`） |
| `core/state-card.ts` | 新增（~260 行） | §4.4 reducer / view / render / trim / projection |
| `core/data-map.ts` | 新增（~280 行） | §4.1 纯函数 |
| `core/tabular-query.ts` | 新增（~300 行） | §4.2 纯函数（从 `core/data-map.ts` 导入 `parseDelimitedLine`） |
| `core/support-verifier.ts` | 新增（~220 行） | §4.6 |
| `src/retrieval-gateway.ts` | 新增（~170 行） | 句柄索引、`outputs/oN.txt`、`OutputFetch` 支撑 |
| `src/state-card.ts` | 新增（~50 行） | load/save（`atomicWriteJson`） |
| `src/data-map.ts` | 新增（~300 行） | `surveyDataMap` + `createDataMapTool` |
| `src/tabular-query.ts` | 新增（~260 行） | `runTableQuery` + `createTableQueryTool` |
| `src/data-tools.ts` | 新增（~90 行） | `createOutputFetchTool` + `DATA_TOOLS = [createDataMapTool(), createTableQueryTool(), createOutputFetchTool()]` |
| `src/agent/working-memory.ts` | 新增（~220 行） | §4.4 协作者；含 `maybeCompact` 状态卡版本、`checkSupport` 判定与 reminder |
| `core/aci-config.ts` | 改 | `WORKING_MEMORY_MODES` + `ACI_DEFAULTS.workingMemoryMode='off'` + `validateAciConfig` + `providerCapabilityWarnings` |
| `src/config.ts` | 确认即可 | `DEFAULTS = { ...ACI_DEFAULTS }` 已继承；如 `validateAciConfig` 调用点后还有其他校验，确认 `workingMemoryMode` 透传 → `loadConfig` 返回值包含它 |
| `src/config-command.ts` / `src/cli.ts` | 改 | `configPatchFrom` 透传 `opts.workingMemoryMode`；有 `--local-window-preset` 的 CLI 解析处加 `--working-memory` |
| `src/tools.ts` | 改 | `import { DATA_TOOLS } from './data-tools.ts'`；`TOOLS` 里 `...DB_TOOLS, ...DATA_TOOLS`；不改 `MAX_OUTPUT`/`truncate`（关闭时旧行为不变） |
| `core/tool-policy.ts` | 改 | `BUILTIN_TOOL_POLICY` 加 `DataMap` / `TableQuery` / `OutputFetch` 的 `parallelRead + selfPaged` |
| `core/tool-aci.ts` | 改（1 行） | `COMPACT_FULL_TOOL_NAMES` **不加**新工具（走 ToolSearch 索引即可）；确认 `compactBuiltinToolForm` 对新工具只保留必填字段不报错 |
| `src/agent.ts` | 改（小 diff） | 构造 `this.workingMemoryRuntime = createWorkingMemoryRuntime(this, { artifactsDir: this.artifactsDir })`（在 `this.ctx` 构造之后；`init()` 里调 `await this.workingMemoryRuntime?.init()`；`switchWorkspace()` 重设 `artifactsDir`/`messages`/`goal` 后必须重建/重绑 runtime（重新加载新会话目录的 state-card、清空 turnEvidence 与 supportRetries），与 `ctx.artifactsDir` 同步）；`requestMessages()`、`maybeCompact()` 前缀、`availableTools()`（actionSet，见下）、`runTool()` 网关调用 + `archiveToolResult` 跳过 + `onToolResult`；`runToolBatch` 结束后 `onRoundEnd`；`send()` 在 `turn_start` 账本之后（`promptText` 已在作用域内）调 `onTurnStart(promptText)`、完成闸门后 `checkSupport`、`turn_start` 账本加 `workingMemory` 字段；`syncSystem` 注入提示块；`restoreExecutionTraces` 后 `init` 兜底 |
| `src/system-prompt.ts` | 不改 | 通过 `extraBlocks` 注入（与 Advisor/Parallel read 同路） |
| `src/digest.ts` | 改 | `runDigest({ followNeeds, maxFollowups, ... })` 两轮 map + `digest_followup` 账本 + `Digest` tool `follow_needs` + `ctx.noteFact` + `workingMemory:false` 传给 spawn |
| `src/agent.ts` `spawnSubAgent` | 改 | 支持 `options.workingMemory === false` → 子配置 `{ ...config, workingMemoryMode: 'off' }`；默认继承 config（含 WM） |
| `core/ledger.ts` | 确认 | 新事件类型与 `compaction.mode='state-card'` 不破坏 `groupTurns` / `replay`（读取方须容忍未知字段，现有注释已约定 v1 只增字段）；如 `groupTurns` 对 `compaction` 有特殊处理，补 `mode` 透传 |
| `scripts/arch-check.ts` | 不改 | 新文件都 ≤450；若新增文件超限需拆，不改基线 |
| `docs/features/F005-working-memory-large-data.md` | 改 | 完成后把 frontmatter `status: done`，补齐"落地"说明（照 F002/F003 风格） |
| `docs/decisions/0017-working-memory-protocol.md` | 新增 | ADR：五层如何映射、为何默认关、为何不引入向量库、为何状态卡由宿主维护 |
| `CHANGELOG.md` `[Unreleased]` | 加条目 | 面向用户说明新配置与默认行为 |
| `README.md` / `README.en.md` | 改 | 各加一节（zh/en 对齐）：`workingMemoryMode` 用法、新工具 `DataMap/TableQuery/OutputFetch`、限制（本地模型、默认 off、不会自动改配置） |
| `docs/insights.md` | 重新生成 | `node scripts/insights-report.ts --out docs/insights.md` |
| `test/verify.ts` | 加用例 | 见 §6 |

**`availableTools()` 的 actionSet 实现**（`src/agent.ts`）：在现有 `map(tool => toolIndexForm(tool, this.config.toolProfile === 'compact'))` 之后，若 `this.workingMemoryRuntime?.knobs.actionSet === 'core'`，对不在「核心集」里的内置工具**强制**用 `compactBuiltinToolForm(tool)`（从 `core/tool-aci.ts` 导入；`mcp__*` 已是索引形态不受影响）。核心集 = `COMPACT_FULL_TOOL_NAMES`（8 个：Read/Write/Edit/Bash/Glob/Grep/TodoWrite/ToolSearch）∪ `{ 'DataMap', 'TableQuery', 'OutputFetch', 'Recall', 'Memory', 'Digest' }`。顺序仍按 name 排序（缓存前缀稳定），工具**不删**。

**`ctx.noteFact`**：构造 `this.ctx` 时加 `noteFact: fact => this.workingMemoryRuntime?.noteFact(fact)`（runtime 为 null 时 no-op）。

---

## 6. 测试与验收

全部新用例写进 `test/verify.ts`（照现有 `await check('前缀: 描述', async () => {…})` 风格，使用 `test/harness.ts` 的 `checker`；需要 Agent 端到端时复用现有 mock 模型 server/fixture，参考 `test/verify.ts` 里 `digest:` 与 `localWindowPreset` 段落的写法）。用例名与最少断言：

### Phase 0（配置与档位）
- `working-memory: 配置校验与默认关闭` — 默认 `'off'`；`auto` 随 `maxContextTokens` 映射 `4096→small / 8192→small / 32768→standard / 65536→standard / 128000→large / 1024000→large`；非法值抛含 `workingMemoryMode` 的错误；`loadConfig({ workingMemoryMode: 'auto' })` 回读一致。
- `working-memory: 档位旋钮与问题难度/重试预算` — 三档全字段快照；`questionDepth` 的 simple/normal/hard 边界样例；`supportRetryBudget` 三档 × 三深度结果。

### Phase 1（检索网关 + OutputFetch）
- `working-memory: 压缩网关按名称选策略且不超预算` — Read/Grep/Bash/TableQuery/普通长文本各一例；`estimateTokens(out.text) <= budgetTokens + 40`；Bash 保留 `[exit code: 7]` 且错误行在前；外部边界 `EXTERNAL_CONTENT_BEGIN/END` 保留；`passthrough` 不改一字。
- `working-memory: 重复行折叠与 0 命中固定提示` — 连续重复行折叠；`No matches for` 输出附 `emptyResultHint` 四步话术。
- `working-memory: 输出句柄落盘与 OutputFetch 分页` — 通过 `createRetrievalGateway`（临时 artifactsDir）压缩超预算文本得到 `o1`；`readHandle('o1', {offset:0})` 返回头部 + nextOffset；分页直到读完拼回原文；非法/不存在句柄报中文错误；`artifactsDir=null` 时压缩但不产句柄。
- `working-memory: 开启后工具结果被压缩并记网关账本（mock Agent）` — mock 模型发起一次 60k 字符的 Bash 输出，断言回填的 `tool_result.content` 的 `estimateTokens ≤ 500+…`、含 `OutputFetch` 提及、账本出现 `gateway_compress` 且 `handle='o1'`；**关闭时同场景输出与旧路径一致（长度 30k 头尾截断逻辑不变）**。
- `working-memory: roundEvidenceTokens 累计收紧` — 同一 round 连续 3 次接近单次预算的输出，第三次预算被收紧且 `budgetHit=true`。

### Phase 2（状态卡）
- `state-card: reducer 确定性、去重与裁剪` — goal 只写首次；user_intent 覆盖；facts 去重移动末尾且渲染裁剪遵守优先级（删最旧 facts → next → open → 截 goal）；`renderStateCard` 四分区齐全、空分区写 `- 无`、`estimateTokens ≤ maxTokens`。
- `state-card: 请求投影只留状态卡 + 最近工具轮且配对合法` — 构造 `[system 外消息：user1, assistant(tool_use A), user(tool_result A), assistant(tool_use B), user(tool_result B)]`：`keepRounds=0` 返回 `[state_card, assistant(B), user(B)]`；`keepRounds=1` 含 A 组；首请求 `[user1]` 返回 `[state_card, user1]`；切片永不以 `tool_result` 开头；`[harness]` 注入消息不被当成新提问。
- `state-card: WM 请求只发状态卡 + 本轮结果（mock Agent）` — 两轮工具调用后断言第二次 `model_request` 的 `messageTokens` 明显小于全历史，且发出的 messages[0] 以 `[working state]` 开头、历史工具组数量 = 1；关闭 WM 的对照 Agent 发出全量历史。
- `state-card: 状态卡压缩不调摘要模型且账本与 Recall 句柄齐全` — 强制超过阈值触发 `maybeCompact`：断言 `compaction.mode==='state-card'`、`summarized===0`、`evicted.length>0`、会话 JSONL 有 `type:'compact', mode:'state-card'`；没有发生 `role_model_response`/摘要请求；`Recall` 可按 `:e0` 句柄取回被折叠消息（或至少 ledger `compaction.evicted[0].content` 存在）。
- `state-card: 持久化与恢复` — `saveStateCardState`/`loadStateCardState` 往返；坏 JSON 回退空状态；`init` 加载后 `requestMessages` 含先前 facts。

### Phase 3（DataMap + TableQuery + actionSet）
- `data-map: CSV/TSV/JSONL/日志画像与类型推断` — 固定样例断言列名、类型（integer/number/boolean/date/string/empty）、可空、样例值、时间范围、日志级别计数；二进制文件被标 `binary:true` 不解析。
- `data-map: 地图渲染遵守 token 上限且列表截断如实` — 30 文件场景 `estimateTokens ≤ maxTokens` 且含 `… 还有 N 个文件`；`renderFileDetail` 含列详情与样例行。
- `data-map: surveyDataMap 确定性、缓存与 readOnly` — 同目录两次调用第二次 `cached:true` 且 id 相同；`refresh:true` 重扫；工作区外路径被拒绝；工具 `readOnly === true`；账本 `data_map`。
- `tabular-query: where/group_by/aggregate/sort/limit 确定性结果` — 固定 CSV 上 5 组断言：过滤+limit、分组计数+求和+均值、count_distinct、sort desc + offset、非法 op / 缺字段报错；空匹配附四步提示。
- `tabular-query: 流式扫描上限如实标记` — 给很小的 `scanBytes` 断言 `complete:false`、`stoppedAtBytes` 出现、脚注含 `complete=false`；jsonl 坏行计数。
- `working-memory: 小档 actionSet=core 只降 schema 不删工具` — `workingMemoryMode:'small'` 的 Agent `availableTools()` 里 `DataMap` 仍有条目但 `input_schema.properties` 仅必填字段并带 `ToolSearch` 提示；`Read` 仍是完整 schema；工具总数与 off 相同；`ToolSearch(['DataMap'])` 能取回完整 schema。

### Phase 4（支撑验证器）
- `support-verifier: 强证据 token 抽取与支撑判定` — 回答含引号/代码/路径/行号/数字样例；证据命中→sufficient；缺一个引号 token→unsupported 含它；`standard` 忽略 number、`strict` 检查 number；evidence 为空→sufficient 且 checked=0；coverage 边界（0.6 / strict 0.8）。
- `support-verifier: 不支撑触发再检索且限次后如实收尾（mock Agent）` — mock 第一轮最终回答含未支撑 token → 断言注入 `[harness] 支撑检查` 并继续；第二轮回答有证据支撑 → 正常 completed 且账本 `support_check` 先 retry 后 pass；一直不支撑 → 重试次数 = `supportRetryBudget`（hard 问题 2 次、simple 1 次）后 `action:'exhausted'` 并结束；`systemWake` 不触发；`supportVerifier:'off'` 不触发。

### Phase 5（Digest 衔接）
- `digest: follow_needs 自动补读未映射分块（≤ maxFollowups）且不递归` — 构造 c2 报告 `needs:['c3']`：开启后第二轮只 spawn c3，最终 `unresolved` 为空，账本 `digest_followup`；`follow_needs:false` 时行为与旧用例一致；指向不存在的 id 不触发 spawn 并如实提示。
- `digest: 分块子代理关闭工作记忆` — 断言 mapChunks 传给 spawn 的选项含 `workingMemory:false`；父 config 未被原地修改（`parent.config.workingMemoryMode` 保持）。
- 回归：现有全部 `digest:` 用例不改动即通过。

### 常跑门禁（每阶段结束都跑）
```bash
node test/verify.ts                      # 必须 0 failed
npm run typecheck                        # strict:false 0 error
npm run specifiers:check
npm run arch                             # core 纯净、无环、新文件 ≤450
node test/bench.ts                       # 改到启动/热循环/Grep 时
node test/workload.ts                    # 改到工具执行/TUI 时
node test/long-task-p1.ts                # 改到 session/checkpoint/WAL 时（本方案改了 compact 记账，必跑）
node test/redteam.ts                     # 改了安全守卫/工具策略（新工具注册进 TOOL_POLICY）时
npm run memory:eval                      # 若碰到 memory 排序（通常不需要）
node scripts/insights-report.ts --out docs/insights.md
```
发版前 `npm run gate`。

### 端到端手工验收（本地假模型或真实小模型）
1. `geini config set workingMemoryMode=auto`（或 `--working-memory auto`），`geini --resume` 旧会话能正常继续（状态卡兜底 goal）。
2. 对一个 50MB CSV 目录问"统计每个 status 的金额总和"：模型依次 `DataMap` → `TableQuery(group_by=status, aggregate=sum(amount))`，上下文里没有 CSV 原文；账本可查 `data_map`、`table_query`。
3. 让 Bash 输出 10 万字符：上下文只出现压缩后文本 + `[output oN …]`；模型 `OutputFetch` 能分页读完。
4. 多轮对话 10 轮后：每轮 `model_request` 的 `messageTokens` 不随轮数增长（WM 生效）；`geini replay --full` 仍能看全历史；`Recall` 能取回被折叠消息。
5. 构造一个胡编数字/引用的回答：日志出现 `[support check: …]`，模型被要求重查或改口，账本 `support_check` 有 `supported:false` 记录。

---

## 7. 风险与非目标

**风险（每条附缓解）**
- **压缩误伤关键证据**：小档 500 token 可能截掉需要的行 → 句柄 + `OutputFetch` 保证可回取；压缩 footer 永远如实写"还有多少、怎么取"；Bash 先保错误行与 exit code。
- **投影后模型"失忆"**：状态卡四分区必须有内容（写 `- 无` 而非省略）；`historyRounds=0` 只留当前轮，依赖状态卡的"已确认事实"；`TodoWrite` 提示保留；`Recall` 兜底。
- **支撑验证器误报**（推算数字、改写表述）：`standard` 档忽略裸数字；`strict` 也只查强 token；次数受限（≤2）；耗尽只记 `exhausted` 不阻断答案；`present=false` 不惩罚。
- **Token 估算误差**（4 字符/token）：预算按估算卡口，footer 明说"~N tokens"；真实 usage 仍由既有 `lastInputTotal` 兜底（`postTurnCompactRatio`）。
- **会话恢复**：状态卡文件缺失/损坏要无痛回退到从 `agent.goal` + `artifactTrace`（`restoreExecutionTraces` 重建）生成；测试覆盖。
- **Digest 子代理被网关拖慢**：显式 `workingMemory:false`，用测试锁住。
- **`src/agent.ts` 继续膨胀**：所有成块逻辑放新协作者 `src/agent/working-memory.ts`，`agent.ts` 只加调用点；完成后 `npm run arch` 检查基线告警变化可接受。

**非目标（明确不做）**
- 不引入向量库 / embedding / 本地模型推理；语义检索继续走外部 RAG + `Digest --manifest` 契约（F003 边界不变）。
- 不训练 / 不蒸馏模型（附件里"是否需要蒸馏"是训练侧，不是本仓库范围）。
- 不做多文件 `Digest`、不做分块结果磁盘缓存（沿用 F003 Open Questions）。
- 不改 `AGENTS.md`；不改默认 `localWindowPreset` 行为；不在 `off` 下改变任何既有输出字节。
- 不给状态卡开"模型自写事实"通道（v1 全部宿主确定性维护；模型只经 `TodoWrite` 影响下一步）。

---

## 8. 建议提交顺序（一条线做完一个阶段再下一阶段）

1. **Phase 0**：`core/working-memory.ts` + `core/aci-config.ts` + `src/config.ts` 确认 + `src/config-command.ts` + 用例 → 跑 verify/typecheck/arch。
2. **Phase 1**：`core/retrieval-gateway.ts` + `src/retrieval-gateway.ts` + `OutputFetch` + `src/agent.ts` 接入 + `BUILTIN_TOOL_POLICY` + 用例。
3. **Phase 2**：`core/state-card.ts` + `src/state-card.ts` + `src/agent/working-memory.ts`（先做状态卡/投影/压缩/持久化，验证器留空壳）+ `agent.ts` 接线 + 用例；`node test/long-task-p1.ts` 必跑。
4. **Phase 3**：`core/data-map.ts` + `src/data-map.ts` + `core/tabular-query.ts` + `src/tabular-query.ts` + `src/data-tools.ts` + `tools.ts` 注册 + `availableTools` actionSet + 用例；跑 `node test/bench.ts`。
5. **Phase 4**：`core/support-verifier.ts` + runtime `checkSupport` + `send()` 钩子 + 用例。
6. **Phase 5**：`src/digest.ts`（`follow_needs`、`workingMemory:false`、`noteFact`）+ `spawnSubAgent` 选项 + 用例；文档（F005 标 done、ADR 0017、CHANGELOG、README zh/en、insights.md）；`npm run gate`。

每个阶段结束时 `node test/verify.ts` 必须 0 failed 且新增用例全部通过；如果既有用例挂了，优先检查是否在 `off` 默认路径引入了行为变化（最常见的坑：把新逻辑写进了未加开关判断的公共函数）。

---

## 9. 附录

### 9.1 `workingMemoryPromptBlock(knobs)` 固定文案

```
## 工作记忆协议（宿主已启用）
- 历史对话不会保留在后续请求里：每次请求只带「工作记忆状态卡」+ 上一轮工具结果。需要旧信息用 Recall（会话原文）或重新读取数据，不要凭记忆编造。
- 数据默认不进上下文：先用 DataMap 看数据地图，再用 TableQuery / Grep / Read(offset, limit) 取需要的片段；不要整文件 Read 进上下文。
- 工具结果被压缩时末尾有输出句柄（如 o7）：需要更多内容用 OutputFetch(handle="o7", offset=0) 分页读，不要把同一命令重跑一遍。
- 检索 0 命中按固定顺序：① 放宽条件 ② 用 DataMap 核对字段名与取值 ③ 换工具 ④ 停止检索并报告缺口（说明试过的条件）。
- 只有状态卡「已确认事实」与本轮工具结果可以当作已确认证据；推断必须标注“未验证”。
- 每完成一步或改变计划，用 TodoWrite 更新待办——它就是状态卡里的「下一步」。
- 一次只发起 1–2 个工具调用，先取证据再回答。   ← 仅 small 档追加这一行
```

### 9.2 新账本事件一览（写进 `docs/insights.md` 的说明里）

| 事件 | 字段（核心） | 触发 |
|---|---|---|
| `data_map` | `files, bytes, lines, tokens, handle, cached, truncated` | DataMap 工具 / survey |
| `table_query` | `file, matched, returned, scannedRows, complete, stoppedAtBytes` | TableQuery 工具 |
| `gateway_compress` | `round, tool, strategy, handle, beforeTokens, afterTokens, budgetHit` | 网关压缩超预算时 |
| `gateway_output_fetch` | `handle, offset, chars, totalChars` | OutputFetch |
| `state_card_update` | `round, reason, tokens` | 状态卡变化（user_input / round / fact） |
| `compaction`（`mode:'state-card'`） | `mode, before, after, removed, summarized:0, stateCardTokens, checkpoint, evicted` | 状态卡压缩 |
| `support_check` | `round, action, retry, depth, checked, supported, coverage, unsupported(≤8), sufficient` | 支撑验证器 |
| `digest_followup` | `requested, mapped, skipped` | Digest 第二轮补读 |

### 9.3 关键错误文案（照抄，测试会匹配子串）

- 配置：`workingMemoryMode 必须是 "off"（关闭）、"auto"（按窗口自动选档）或 "small" / "standard" / "large" 之一，收到：…`
- 句柄：`输出句柄 o7 不存在或已失效（会话产物目录里没有它）；重新执行原工具调用，或用 Read 直接读原文件`
- 地图详情：`数据地图 dm-xxx 里没有 dN：先调用 DataMap(path=…) 重新生成`
- TableQuery 格式：`TableQuery 只支持 .csv / .tsv / .jsonl（收到 xxx）：用 DataMap 看结构，用 Grep/Read 看文本，或先转成 CSV。`
- 条件非法：`where[0].op="like" 不是支持的操作符（可用：eq/ne/gt/gte/lt/lte/contains/starts/ends/in/regex）`

### 9.4 关闭态回归对照表（实现后自检）

| 行为 | `workingMemoryMode:'off'` 必须保持 |
|---|---|
| `Agent.requestMessages()` | `[contextMessage?, ...this.messages]` 原样 |
| `Agent.maybeCompact()` | 原 `compactMessages` + 摘要模型路径原样 |
| `Agent.runTool()` 归档 | 原 `archiveToolResult`（>20k 非分页工具结果落盘留头 4k）原样 |
| 工具输出 | `Read/Grep/Glob/Bash` 仍 30k `MAX_OUTPUT`；新工具可单独调用但走自身预算 |
| 提示词 | 不出现 `Working memory protocol`；系统前缀逐字节稳定 |
| 工具清单 | 多 3 个只读工具（照 `Digest/Recall` 先例），`availableTools` 排序仍按 name；Router 的 `allowedTools` 测试不受影响 |

## 10. 落地记录（2026-12-30）

Phase 0–5 全部落地，ADR 见 `docs/decisions/0017-working-memory-protocol.md`。

### 交付模块

| 层 | 模块 | 说明 |
|---|---|---|
| 能力档 | `core/working-memory.ts`、`core/aci-config.ts`、`src/config-command.ts`、`src/cli.ts` | `workingMemoryMode` 默认 `off`；`small / standard / large / xlarge` 四档（见下）；`auto` 按窗口选档并可叠加本地端点 `checkTools` 探测（`src/working-memory-probe.ts`，结果记 `working_memory_probe`） |
| 第 1 层 | `core/data-map.ts`、`src/data-map.ts`、`src/data-survey.ts` | 确定性数据地图 + 签名缓存，`DataMap` 只读工具 |
| 第 2 层 | `core/retrieval-gateway.ts`、`src/retrieval-gateway.ts`、`core/tabular-query.ts`、`src/tabular-query.ts`、`src/data-tools.ts` | 结构感知压缩 + 句柄 `outputs/o<N>.txt` + `OutputFetch`；`TableQuery` 流式查询；0 命中固定四步提示 |
| 第 3 层 | `core/state-card.ts`、`src/state-card.ts`、`src/agent/working-memory.ts`、`src/agent.ts` | 状态卡 reducer/渲染/裁剪、请求投影、状态卡压缩（不调摘要模型）、持久化与恢复 |
| 第 4 层 | `src/digest.ts`、`src/agent.ts` | `follow_needs` 一轮补读（≤4 块、不递归、`max_chunks` 合计守卫、`digest_followup` 账本）；分块子代理 `workingMemory:false`（子配置副本改 `off`）；Digest 成功写状态卡 `digest` 事实 |
| 第 5 层 | `core/support-verifier.ts`、`src/agent/working-memory.ts`、`src/agent.ts` | 强证据 token 抽取与核对、按问题难度限次重试、`support_check` 账本；证据在 `onToolResult` 统一记录（含 OutputFetch/Task）并拼入状态卡文本 |

### 与规格的落地差异（如实记录）

- **四档而非三档**：新增 `xlarge`（`toolOutputTokens: 8000`、`roundEvidenceTokens: 24000`、`stateCardTokens: 2400`、`historyRounds: 12`、`dataMapTokens: 1600`、`queryRowLimit: 100`、`actionSet:'full'`、`supportVerifier:'off'`、`maxSupportRetries: 1`）；`auto` 窗口边界为 `≤32768 → small`、`≤65536 → standard`、`≤131072 → large`、其余 `xlarge`，`small` 档默认值按实际基准校准为 `toolOutputTokens: 1000 / roundEvidenceTokens: 2400 / stateCardTokens: 600 / historyRounds: 1 / dataMapTokens: 400 / queryRowLimit: 20`，`standard` 的 `historyRounds: 1`、`large` 的 `historyRounds: 6`。
- **工具调用探测**：`auto` 只在本地/内网端点（`isLocalWorkingMemoryEndpoint`）调用 `probeAutoToolCalling`（`checkTools`）一次并按 `(baseUrl, model)` 缓存；`toolCalling === false` 时档位不低于 `standard`，强制 `actionSet:'core'` 且 `supportVerifier` 不为 `off`；云端端点不探测。
- **小窗口提醒阈值**：`providerCapabilityWarnings` 的 `workingMemoryMode="off"` 提醒按四档口径改为 `maxContextTokens ≤ 32768`（或 `localWindowPreset` 为 `4k`/`8k`），文案随之改为 `≤32k`；非法值错误文案也列出 `xlarge` 并说明 `auto` 会结合窗口与工具探测选档。
- **actionSet 核心集**：`WORKING_MEMORY_CORE_TOOL_NAMES = COMPACT_FULL_TOOL_NAMES ∪ { TableQuery, OutputFetch, Recall, Memory, Digest }`（`DataMap` 按 §6 验收断言走精简形态，无必填参数时 `properties={}`）；仍只改下发 schema，不增删工具定义。
- **Digest 补读默认值**：`Digest` 工具未显式传 `follow_needs` 时，以 `ctx.config.workingMemoryMode !== 'off'` 决定默认开启；`followNeeds=false` 时不产生任何 `digest_followup` 账本或补读提示；无 `unresolved.needs` 时不写账本（保持旧 `digest_start → digest_end` 事件序列不变）。
- **支撑验证**：`supportVerifier:'off'` 或 `systemWake` 时 runtime 返回 `skipped`，不落 `support_check`；`turnEvidence` 为空时记 `action:'pass'`（checked=0）；`exhausted` 不阻断完成、不改写 `completion_gate` 既有 `verified` 语义。
- **无会话子代理的状态卡不落盘**：Task 等子代理（`session=null`）共享父会话的 `artifactsDir`；即使继承 `workingMemoryMode`，其状态卡也只留内存（不写共享的 `state-card.json`），避免子代理 `onTurnStart` 覆盖父会话持久化的目标/事实。根 Agent 与会话级状态卡持久化行为不变。

### 验证与文档

- 用例（`test/verify.ts`）：`working-memory:` 12 条（含端到端 `DataMap→TableQuery` 与 `Bash→OutputFetch` mock Agent 流程）、`state-card:` 5 条、`data-map:` 3 条、`tabular-query:` 2 条、`support-verifier:` 2 条、`digest:` 新增 `follow_needs` 与分块子代理关闭工作记忆 2 条；`node test/verify.ts` 全量 **1078 passed / 0 failed**。
- 门禁：`npm run typecheck`、`npm run specifiers:check`、`npm run arch`、`node test/long-task-p1.ts`、`npm run gate` 全绿；`docs/dependency-health.md` 已按新模块重新生成。
- 文档：`docs/decisions/0017-working-memory-protocol.md`、`CHANGELOG.md` `[Unreleased]`、`README.md` / `README.en.md` 工作记忆协议一节、`AGENTS.md` 工作记忆协议与目录约定；`docs/insights.md` 重新生成并在报告 Markdown 中固定列出 F005 新账本事件说明表（`core/insights/render.ts`）。

