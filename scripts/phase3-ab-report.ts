// AI生成
// Phase 3 真实模型 A/B 报告生成器：从主实验原始 results.json 计算统计量、精确检验与机制指标，输出 docs/phase3-ab.md。
// 用法：node scripts/phase3-ab-report.mjs [--dir .tmp/phase3-ab/main3-deepseek-flash-hr] [--out docs/phase3-ab.md]
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
process.chdir(rootDir)
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]])
  return acc
}, []))
const dir = args.dir || '.tmp/phase3-ab/main3-deepseek-flash-hr'
const outPath = args.out || 'docs/phase3-ab.md'
const baseRaw = JSON.parse(readFileSync(path.join(dir, 'results.json'), 'utf8'))
const recallDir = args.recallDir || dir
const recallRaw = recallDir === dir ? baseRaw : JSON.parse(readFileSync(path.join(recallDir, 'results.json'), 'utf8'))
const raw = [...baseRaw.filter(r => r.scenario !== 'recall'), ...recallRaw.filter(r => r.scenario === 'recall')]
const clean = raw.filter(r => !r.infraFailed && !r.sendError)
const { LEVER_DEFINITIONS } = await import('../core/levers.ts')

const sum = a => a.reduce((s, x) => s + x, 0)
const mean = a => (a.length ? sum(a) / a.length : 0)
const median = a => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const logFact = n => { let r = 0; for (let i = 2; i <= n; i++) r += Math.log(i); return r }
// 精确双侧符号检验：对非零配对差的正/负个数做 Binomial(m, 0.5) 双侧尾概率。
function signTestP(deltas) {
  const nz = deltas.filter(d => Math.abs(d) > 1e-9)
  const m = nz.length
  if (!m) return { m: 0, plus: 0, minus: 0, p: 1 }
  const plus = nz.filter(d => d > 0).length
  const k = Math.min(plus, m - plus)
  let tail = 0
  for (let i = 0; i <= k; i++) tail += Math.exp(logFact(m) - logFact(i) - logFact(m - i) - m * Math.log(2))
  return { m, plus, minus: m - plus, p: Math.min(1, 2 * tail) }
}
// Fisher 精确检验（双侧：列出所有边缘和固定且概率不超过观测表超几何概率的表）。
function fisherP(a, b, c, d) {
  const n1 = a + b
  const n2 = c + d
  const k1 = a + c
  const n = n1 + n2
  const logC = (nn, kk) => (kk < 0 || kk > nn ? -Infinity : logFact(nn) - logFact(kk) - logFact(nn - kk))
  const logP = x => logC(n1, x) + logC(n2, k1 - x) - logC(n, k1)
  const obs = logP(a)
  let total = 0
  for (let x = 0; x <= n1; x++) {
    const lp = logP(x)
    if (lp <= obs + 1e-9) total += Math.exp(lp)
  }
  return Math.min(1, total)
}

const scenarios = raw.length ? [...new Set(raw.map(result => result.scenario))] : ['recall', 'parallel-prompt', 'memory', 'mcp-sched']
const leverMechanismKeys = {
  'aci-edit-feedback': ['editFeedback'], 'aci-strict-edit': ['strictUnreadBlock'],
  'aci-static-diagnostics': ['staticDiagnostics'], 'symbol-tools': ['symbolCalls'],
  'lessons-online': ['onlineHint'], 'summarizer-model': ['summarizerModelCalls'],
  'verify-strict': ['cleanContinuation', 'continues', 'status'], 'handoff-audit': ['auditBlocked'],
  'compute-policy': ['computeLevels'], 'aspect-verifiers': ['aspectsPresent'],
  'verifier-model': ['criticModelCalls'], 'best-of-n': ['bestOfWinner'],
}
const meta = {
  recall: {
    dim: '提示词维度（子项 A：压缩摘要 Recall 指引）',
    title: 'Recall 句柄两步检索提示 vs 关键词回取提示',
    knob: '`recallPrompt`：`legacy`（按关键词回取）vs 默认句柄指引（搜索拿 handle → 按 handle 取全文）',
    mech: p => `Recall 调用 ${mean(p.map(r => r.recallCalls)).toFixed(2)} 次/任务`,
  },
  'parallel-prompt': {
    dim: '提示词维度（子项 B：只读工具并行指引）',
    title: '只读工具并行提示 开 vs 关',
    knob: '`toolSchedulingPrompt`：`false` vs `true`（两臂 `toolSchedulingStrategy` 均为 `metadata`）',
    mech: p => `单轮最大工具批 ${mean(p.map(r => r.maxBatchTools)).toFixed(2)}`,
  },
  memory: {
    dim: '记忆排序维度',
    title: 'CJK 分词 + 全池 IDF 加权 vs legacy 未加权词重叠',
    knob: '`memoryRankingMode`：`legacy` vs 默认 `bm25`',
    mech: p => `目标记忆入上下文 ${p.filter(r => r.memoryInContext).length}/${p.length}；Memory 检索调用 ${mean(p.map(r => r.memoryCalls)).toFixed(2)} 次/任务`,
  },
  'mcp-sched': {
    dim: '工具调度维度',
    title: 'MCP readOnlyHint 并行调度 vs legacy 静态只读名单',
    knob: '`toolSchedulingStrategy`：`legacy`（旧名单 + 无并行提示）vs 默认 `metadata`（readOnlyHint 并行 + 并行提示）',
    mech: p => `MCP 服务端实测最大并发 ${mean(p.map(r => r.mcpMaxConcurrency)).toFixed(2)}`,
  },
}

const lines = []
const summaryRows = []
for (const sc of scenarios) {
  const leverId = sc.startsWith('lever:') ? sc.slice(6) : ''
  const lever = LEVER_DEFINITIONS.find(item => item.id === leverId)
  const m = meta[sc] ?? (lever ? {
    dim: `设计杠杆（${lever.driver}）`,
    title: lever.label,
    knob: `\`${lever.id}\`：legacy vs next（配置见 results.json）`,
    mech: pool => (leverMechanismKeys[lever.id] ?? []).map(key => `${key}=${JSON.stringify(pool.map(item => item.mechanism?.[key]))}`).join('；'),
  } : null)
  if (!m) continue
  const arms: any = {}
  for (const st of ['legacy', 'next']) {
    arms[st] = clean.filter(r => r.scenario === sc && r.strategy === st).sort((a, b) => a.seed - b.seed)
  }
  const lg = arms.legacy
  const nx = arms.next
  const paired = []
  for (const l of lg) {
    const n = nx.find(x => x.seed === l.seed)
    if (l.setupValid !== false && n && n.setupValid !== false) paired.push([l, n])
  }
  const lgValid = paired.map(p => p[0])
  const nxValid = paired.map(p => p[1])
  const tokDiffs = paired.map(([l, n]) => n.tokensTotal - l.tokensTotal)
  const tokP = signTestP(tokDiffs)
  const tokDiffMean = mean(tokDiffs)
  const diffPct = (mean(nxValid.map(r => r.tokensTotal)) - mean(lgValid.map(r => r.tokensTotal))) / mean(lgValid.map(r => r.tokensTotal)) * 100

  const verL = lgValid.filter(r => r.verifiedAtLeastOnce).length
  const verN = nxValid.filter(r => r.verifiedAtLeastOnce).length
  const rwL = lgValid.filter(r => r.reworkAfterVerify).length
  const rwN = nxValid.filter(r => r.reworkAfterVerify).length
  const okL = lgValid.filter(r => r.taskSuccess).length
  const okN = nxValid.filter(r => r.taskSuccess).length
  const rwFisher = fisherP(rwL, verL - rwL, rwN, verN - rwN)
  const okFisher = fisherP(okL, lgValid.length - okL, okN, nxValid.length - okN)

  const row = {
    scenario: sc,
    nL: lgValid.length, nN: nxValid.length,
    tokL: Math.round(mean(lgValid.map(r => r.tokensTotal))), tokN: Math.round(mean(nxValid.map(r => r.tokensTotal))),
    medL: Math.round(median(lgValid.map(r => r.tokensTotal))), medN: Math.round(median(nxValid.map(r => r.tokensTotal))),
    outL: Math.round(mean(lgValid.map(r => r.outputTokens))), outN: Math.round(mean(nxValid.map(r => r.outputTokens))),
    callsL: mean(lgValid.map(r => r.modelCalls)).toFixed(2), callsN: mean(nxValid.map(r => r.modelCalls)).toFixed(2),
    msMedL: Math.round(median(lgValid.map(r => r.wallMs))), msMedN: Math.round(median(nxValid.map(r => r.wallMs))),
    okL, okN, rwL, verL, rwN, verN, tokP, diffPct, rwFisher, okFisher,
  }
  summaryRows.push(row)

  lines.push(`## ${m.dim}：${m.title}`, '')
  lines.push(`- 对比开关：${m.knob}`)
  lines.push(`- 有效配对样本：${paired.length} 对（原始 clean 运行 legacy ${lg.length} / next ${nx.length}，剔除 API 错误 ${raw.filter(r => r.scenario === sc && r.sendError).length} 次、setup 无效 ${lg.length - lgValid.length + (nx.length - nxValid.length)} 次）`)
  lines.push(`- 机制验证：legacy 侧「${m.mech(lgValid)}」；next 侧「${m.mech(nxValid)}」`, '')
  lines.push('| 指标 | legacy 基线 | 第三阶段默认/新策略 | 差异与精确检验 |')
  lines.push('|---|---|---|---|')
  lines.push(`| tokens/task（均值，未缓存输入+输出） | ${row.tokL.toLocaleString()} | ${row.tokN.toLocaleString()} | 均值变化 ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)}%（配对差 ${Math.round(tokDiffMean).toLocaleString()}，精确符号检验 p=${tokP.p.toFixed(3)}） |`)
  lines.push(`| tokens/task（中位数） | ${row.medL.toLocaleString()} | ${row.medN.toLocaleString()} | 非零配对 ${tokP.m} 对中 next 更低 ${tokP.minus} 对 |`)
  lines.push(`| 输出 tokens 均值 / 模型请求轮次均值 | ${row.outL} / ${row.callsL} | ${row.outN} / ${row.callsN} | — |`)
  lines.push(`| 验证后返工率（返工数/至少一次验证通过数） | ${pctStr(rwL, verL)} | ${pctStr(rwN, verN)} | Fisher 精确 p=${rwFisher.toFixed(3)} |`)
  lines.push(`| 任务成功率（外部离线 grader 核对磁盘产物） | ${pctStr(okL, lgValid.length)} | ${pctStr(okN, nxValid.length)} | Fisher 精确 p=${okFisher.toFixed(3)} |`)
  lines.push(`| 首次验证通过率（附加过程指标） | ${pctStr(lgValid.filter(r => r.passedFirstVerify).length, lgValid.length)} | ${pctStr(nxValid.filter(r => r.passedFirstVerify).length, nxValid.length)} | — |`)
  lines.push(`| 验证执行率（运行过 verify.mjs） | ${pctStr(lgValid.filter(r => r.verifyAttempted).length, lgValid.length)} | ${pctStr(nxValid.filter(r => r.verifyAttempted).length, nxValid.length)} | — |`)
  lines.push(`| 运行耗时中位数（墙钟 ms） | ${row.msMedL.toLocaleString()} | ${row.msMedN.toLocaleString()} | 受模型端点网络波动影响，仅作参考 |`, '')
}

function pctStr(a, b) {
  return b ? `${((a / b) * 100).toFixed(1)}%（${a}/${b}）` : 'n/a（0 样本）'
}

const header = [
  '# 第三阶段真实模型 A/B 验收报告', '',
  `- 生成时间：${new Date().toISOString()}`,
  `- 真实模型：\`${clean[0]?.model ?? 'unknown'}\`（端点与密钥不写入报告；配置见 results.json）。`,
  '- 实验设计：单因子/策略包配对 A/B，按 seed 配对（同一 seed 两臂任务夹具、目标值、提示完全一致，只切换对比开关）；每个子进程独立 `GEINI_HOME`、独立临时工作区、独立全局工具表，排除跨运行污染；交替派发顺序抵消时间漂移。',
  '- 防作弊与防误判措施：',
  '  1. `verify.mjs` 只写入**格式结构校验**（键存在、类型、排序、非空），绝不写入标准答案；精确取值只在 worker 内存中的外部 grader 比对磁盘产物。试跑中曾发现模型 `Read verify.mjs` 读取内嵌答案，移除内嵌答案后所有场景才进入正式统计。',
  '  2. Recall 场景要求目标随机码在真实压缩后既不出现在模型上下文摘要里、也不出现在 400 字搜索片段里（脚本自动校验 `setupValid`，不合格样本剔除）。',
  '  3. “一次验证通过”只计**实际执行** `node ... verify.mjs` 且工具结果非错误、含 `VERIFY PASS` 且无 `FAIL:` / 非零 `[exit code]` 的记录；`cat verify.mjs` 等只读查看命令不计入（修正了早期用 `/verify\\.mjs/` 匹配把查看脚本误判为通过的口径缺陷，全部正式数据均按修正后口径重跑）。',
  '  4. 任何中途出现 `sendError`（如 API 402/网络中断）或进程基础设施异常的运行**整次剔除**出行为指标，绝不混入均值或成功率。',
  '- 指标定义：',
  '  - `tokens/task`：任务执行阶段所有模型请求的 `input + output` token 之和（与项目 `turnUsage.total` 预算口径一致，不含 Recall 场景前置真实压缩摘要阶段的 token，两臂该前置阶段流程相同）。同时附输出 token 与模型请求轮次。',
  '  - `验证后返工率`：分子为「首次有效验证通过后再次调用 `Write`/`Edit`」的运行数，分母为「至少完成一次有效验证通过」的运行数；同时给 Fisher 精确检验判断小样本波动。',
  '  - `任务成功率`：外部 grader 直接读取临时工作区产物 JSON，与 seed 对应的精确 ground truth 比对通过的比例（不依赖模型自报或是否跑过 `verify.mjs`）。',
  '',
]
const notesPath = path.join(dir, 'conclusions.md')
const tail = existsSync(notesPath) ? ['---', '', readFileSync(notesPath, 'utf8').trim(), ''] : []
writeFileSync(path.resolve(rootDir, outPath), [...header, ...lines, ...tail].join('\n'), 'utf8')
console.log(`Wrote ${outPath}; clean runs=${clean.length}/${raw.length}`)
console.log(JSON.stringify(summaryRows, null, 2))
