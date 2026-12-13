---
feature_ids: [F003]
related_features: [F002]
topics: [digest, chunking, mapreduce, rag, subagent, confidence, conflict]
doc_kind: spec
created: 2026-12-11
---

# F003: 大文件消化（切块 → 并行只读子代理 → 结构化 reduce）

> Status: done | Owner: TBD

## Why

一份 25M 的文本远超 1M 上下文，业界有四条路线：**RAG + 智能分块**、**MapReduce 分治**、**分层记忆 / 蒸馏**、**多代理协作**。geini 已有其中三条的零件：

- 检索侧：`Grep` / `Glob` / `Read(offset, limit)`、`Recall`（关键词扫会话文件，无索引）、记忆热冷两层。
- 记忆侧：insights 的"会话 → 经验 → 候选"蒸馏链、锚定增量压缩。
- 协作侧：`Task` 子代理、`Verify` 只读委派、Router 任务简报。

缺的是**把一份大文件整体读完并合并结论**的原语：现在只能靠主上下文自己 `Read` 分段，读多少、漏了哪一段、哪两段说法冲突，全靠模型自觉。子代理的交付物又是纯自述，父代理无法区分"读到了"和"猜的"。

**语义检索不在本特性范围内**：用户明确选择用外部 MCP 做 RAG。geini 只负责给出**确定性的分块清单**和**按选块映射**的能力，让外部检索决定读哪些块。

## What

### 1. 确定性分块（`core/chunks.js`，平台无关）

- 按行 + token 预算切（4 字符 ≈ 1 token，与 `core/compact.js` 的 `estimateTokens` 同口径），默认 `chunkTokens: 2500`、`maxLines: 1500`。
- **不做 overlap**：检索场景下重叠没有可测量的收益，只会让同一段内容被两个子代理各读一遍，reduce 再把它当成两份独立证据，置信度凭空翻倍。
- 单行超预算也自成一块（拆不开的行只能整行交给子代理）。
- `chunkManifest()` / `selectChunks(only | ranges)` / `manifestBrief()`：清单是给外部检索吃的契约，`version: 1`。

### 2. 分块 map（`src/digest.js`）

- 每个分块一个只读子代理（`spawnSubAgent({ readOnlyOnly: true })`），子代理自己 `Read(offset, limit)` 取自己的行范围——**主上下文一个字节的原文都不读**。
- 子代理工具集排除 `Task` / `Verify` / `Digest`：不可递归。
- 强制结构化输出：`{"findings":[{"claim","confidence","evidence":[{"line","quote"}],"needs":["c12"]}],"notes":""}`。
- 一块失败不拖垮其余块：失败原因进 `coverage.failed`，reduce 如实列出。
- 超过 `max_chunks`（默认 32）**不启动任何子代理**，只回清单 + 缩小范围的办法。

### 3. 结构化 reduce（`core/digest-reduce.js`，平台无关）

- 同结论合并（`normalizeMemoryKey` 归一），证据去重合并，`support` 记哪几块支持。
- 冲突标记复用 `core/insights/memory-conflict.js`（同主题、极性相反，按较小一侧归一，`minOverlap: 0.7`）。
- 置信度校准只做三件事，每一项都留在 `factors` 里可解释：

  | 因子 | 作用 |
  | --- | --- |
  | 无证据 | `stated × 0.5` |
  | 多块独立支持 | `+0.15 × (support − 1)`，上限 1 |
  | 被冲突压住 | `× 0.5` |

- `needs` 指向没参与本次 map 的分块时进 `unresolved`，不猜、不自动补跑。

### 4. 外部 RAG 挂钩

```bash
geini digest big.log --manifest --out chunks.json   # 不调模型、不需要 API key
geini digest big.log --only c3,c7                   # 只 map 外部检索选中的块
geini digest big.log --ranges 1-400                 # 或按行号范围
```

### 5. 入口

- `Digest` 工具（`readOnly: true`）：不写工作区，子代理也被收窄到只读，所以没有可放行的写操作。
- `geini digest` 子命令：清单路径在 `buildConfigFrom` / `createRuntime` 之前返回；map 路径走 `assertModeForHost({ host: 'geini digest' })`，授权只来自本次 `--allow-unattended`。
- 退出码如实反映"有没有真的消化完"：有失败块或超限拒绝都是非 0。

## Acceptance Criteria

- [x] AC-1: 分块首尾相接、不重叠、不漏行；单行超预算自成一块；行数上限生效
- [x] AC-2: `only` / `ranges` 选块，未知 id 报错而不是静默忽略；紧凑清单不把整张分块表塞进上下文
- [x] AC-3: 分块报告解析容错（围栏 JSON、裸数组、夹带说明文字）；坏 JSON 只算这一块失败
- [x] AC-4: reduce 合并同结论、标出冲突、校准置信度、列出未覆盖依赖与失败块
- [x] AC-5: `Digest` 工具只读、不递归；超限只给清单；子代理失败不影响其余块；账本留 `digest_start` / `digest_end`
- [x] AC-6: `geini digest --manifest` 离线可用（不需要 API key）；map 全部失败时退出码非 0、失败块如实列出

对应用例（`test/verify.js`）：`digest: 分块按预算切…`、`digest: 清单与选块…`、`digest: 分块报告解析容错…`、`digest: reduce 合并同结论…`、`digest: 工具只读、不递归…`、`digest: CLI 导出清单不调模型…`。

## Dependencies

- `core/compact.js` 的 `estimateTokens`（分块预算口径）
- `core/insights/memory-rank.js` 的 `normalizeMemoryKey`（结论归一）
- `core/insights/memory-conflict.js` 的 `findConflictingEntries`（冲突检测）
- `src/agent.js` 的 `spawnSubAgent({ readOnlyOnly })`

## Risk

- **成本**：块数 × 子代理，每块至少一次模型往返。`max_chunks` 是硬闸门，超限直接拒绝而不是偷偷跑。
- **置信度是启发式**：它衡量"证据与支持度"，不是概率。`factors` 全部留痕，事后能解释分数怎么来的。
- **冲突检测只抓"同主题、极性相反"**：漏判的照常合并，宁可漏判也不用启发式替人裁决。
- **外部检索可能选错块**：geini 不验证选块相关性，只保证映射是确定性的、未知 id 会报错。

## Open Questions

- 是否把 `unresolved` 的 `needs` 自动转成第二轮 map（当前只列出，由人/模型决定是否补跑）。
- 是否给分块结果做缓存（同一文件 + 同一问题重复消化）。
- 是否支持多文件 digest（当前一次一个文件）。
- `geini digest` 是新的 Agent 宿主，AGENTS.md 的宿主清单需要补一行（该文件由人维护，本特性不改）。
