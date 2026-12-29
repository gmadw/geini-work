// AI生成
// Phase 3 配对 A/B 报告生成器：从结果目录 results.json / summary.json 计算按 seed 配对统计、置信区间与多重比较校正。
// 诚实性契约：
// - 基础设施失败、sendError、setupValid=false 的记录一律不进入成功率/token/验证/返工指标池，并在报告顶部显著列出；
// - 存在基础设施失败或任一场景有效配对为 0 时，输出“不可解读为无显著差异”横幅，默认以退出码 1 退出（--no-fail-exit 供父进程统一收尾）；
// - 二值结果使用按 seed 配对的精确 McNemar（替代误把两臂当独立样本的 Fisher），0 不一致对显式标注“无判别信息”，绝不伪造 p=1 证明无差异；
// - 多重比较使用 Holm 校正；基线均值为 0 时变化率写 n/a，绝不输出 NaN% / Infinity%。
// 默认写到 <结果目录>/report.md，不覆盖受版本控制的 docs/phase3-ab.md（需更新时显式 --out docs/phase3-ab.md）。
// 用法：node scripts/phase3-ab-report.ts [--dir <结果目录>] [--out <报告.md>]
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
process.chdir(rootDir)

const args: Record<string, any> = Object.fromEntries(process.argv.slice(2).reduce((acc: any[], cur, i, arr) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true'])
  return acc
}, []))

const dir = path.resolve(rootDir, args.dir || '.tmp/phase3-ab/main3-deepseek-flash-hr')
const outPath = args.out ? path.resolve(rootDir, args.out) : path.join(dir, 'report.md')
const readJsonIfExists = file => {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null } catch { return null }
}

const resultsFile = path.join(dir, 'results.json')
if (!existsSync(resultsFile)) {
  console.error(`找不到结果文件：${resultsFile}。请先运行 node scripts/phase3-ab.ts 生成结果目录，或用 --dir 指定包含 results.json 的目录。`)
  process.exit(2)
}
const baseRaw = JSON.parse(readFileSync(resultsFile, 'utf8'))
const recallDir = args.recallDir ? path.resolve(rootDir, args.recallDir) : dir
const recallRaw = recallDir === dir ? baseRaw : (readJsonIfExists(path.join(recallDir, 'results.json')) ?? [])
const raw = [...(Array.isArray(baseRaw) ? baseRaw : []).filter(r => r.scenario !== 'recall'), ...(Array.isArray(recallRaw) ? recallRaw : []).filter(r => r.scenario === 'recall')]

const summaryDoc = readJsonIfExists(path.join(dir, 'summary.json'))
const infraDoc = readJsonIfExists(path.join(dir, 'infra-failures.json'))

const isClean = r => Boolean(r) && !r.infraFailed && !r.sendError && r.setupValid !== false
const clean = raw.filter(isClean)

// 基础设施失败列表合并 results、infra-failures.json 与 summary.json，并按 scenario|strategy|seed 去重。
const infraMap = new Map()
for (const record of [
  ...(Array.isArray(infraDoc?.infraFailures) ? infraDoc.infraFailures : []),
  ...(Array.isArray(summaryDoc?.infraFailures) ? summaryDoc.infraFailures : []),
  ...raw.filter(r => r.infraFailed || r.sendError),
]) {
  if (!record || isClean(record)) continue
  const key = `${record.scenario}|${record.strategy}|${record.seed ?? ''}`
  infraMap.set(key, record)
}
const infraRecords = [...infraMap.values()]
const setupInvalidCount = raw.filter(r => !isClean(r) && !r.infraFailed && !r.sendError && r.setupValid === false).length

const { LEVER_DEFINITIONS, SELF_CORRECTION_LEVER, SELF_CORRECTION_STRATEGIES, leverById, resolveLeverConfig } = await import('../core/levers.ts')
const { mcnemarPaired, wilsonInterval, relativeDiffPct, holmAdjust, formatPercentRate, formatPValue } = await import('../core/ab-stats.ts')
const { canonicalStrategies, isTwoArmLegacyNext, pairSpecsFor, computePairStats, armExtraMetrics } = await import('./phase3-ab-pairwise.ts')

const mean = a => (a.length ? a.reduce((s, x) => s + (Number(x) || 0), 0) / a.length : 0)
const median = a => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const logFact = n => { let r = 0; for (let i = 2; i <= n; i++) r += Math.log(i); return r }

// 精确双侧符号检验：仅作用于非零配对差；非零对为 0 时返回 p=null（无判别信息），不伪造 p=1。
function signTestP(deltas) {
  const nz = deltas.filter(d => Math.abs(d) > 1e-9)
  const m = nz.length
  if (!m) return { m: 0, plus: 0, minus: 0, p: null, informative: false }
  const plus = nz.filter(d => d > 0).length
  const k = Math.min(plus, m - plus)
  let tail = 0
  for (let i = 0; i <= k; i++) tail += Math.exp(logFact(m) - logFact(i) - logFact(m - i) - m * Math.log(2))
  return { m, plus, minus: m - plus, p: Math.min(1, 2 * tail), informative: true }
}

const scenarios = raw.length
  ? [...new Set(raw.map(result => result.scenario))]
  : Object.keys(summaryDoc?.summary ?? {})

const leverMechanismKeys = Object.fromEntries(LEVER_DEFINITIONS.map(lever => [lever.id, lever.mechanismKeys ?? []]))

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
    mech: p => `单轮最大工具批 ${mean(p.map(r => r.maxBatchTools ?? 0)).toFixed(2)}`,
  },
  memory: {
    dim: '记忆排序维度',
    title: 'CJK 分词 + 全池 IDF 加权 vs legacy 未加权词重叠',
    knob: '`memoryRankingMode`：`legacy` vs 默认 `bm25`',
    mech: p => `目标记忆入上下文 ${p.filter(r => r.memoryInContext).length}/${p.length}；Memory 检索调用 ${mean(p.map(r => r.memoryCalls ?? 0)).toFixed(2)} 次/任务`,
  },
  'mcp-sched': {
    dim: '工具调度维度',
    title: 'MCP readOnlyHint 并行调度 vs legacy 静态只读名单',
    knob: '`toolSchedulingStrategy`：`legacy`（旧名单 + 无并行提示）vs 默认 `metadata`（readOnlyHint 并行 + 并行提示）',
    mech: p => `MCP 服务端实测最大并发 ${mean(p.map(r => r.mcpMaxConcurrency ?? 0)).toFixed(2)}`,
  },
}

function pctStr(a, b) {
  return b ? `${((a / b) * 100).toFixed(1)}%（${a}/${b}）` : 'n/a（0 样本）'
}

function wilsonStr(successes, n) {
  if (!n) return 'n/a（0 样本）'
  const w = wilsonInterval(successes, n)
  return `${formatPercentRate(w.rate)}，Wilson 95% CI [${formatPercentRate(w.low)}, ${formatPercentRate(w.high)}]`
}

function mcnemarStr(m) {
  if (!m || m.p === null || !m.informative) {
    return `无判别信息（0 个不一致对；${m?.pairs ?? 0} 对中两臂结果一致不等于证明等价）`
  }
  return `McNemar 精确 p=${formatPValue(m.p)}，Holm 校正 p_holm=${m.holmP !== null && m.holmP !== undefined ? formatPValue(m.holmP) : formatPValue(m.p)}`
}

function diffPctStr(pctValue) {
  return Number.isFinite(pctValue) ? `${pctValue >= 0 ? '+' : ''}${pctValue.toFixed(1)}%` : 'n/a（基线为 0 或无有效样本）'
}

const scenarioStats = []
for (const sc of scenarios) {
  const leverId = sc.startsWith('lever:') ? sc.slice(6) : ''
  let lever = leverId ? leverById(leverId) : null
  let m = meta[sc]
  if (!m && sc === 'lever:best-of-n-curve') {
    const bonLever = leverById('best-of-n')
    m = {
      dim: '设计杠杆（route 驱动 · Best-of-N 曲线）',
      title: 'Best-of-N N 成本-收益曲线',
      knob: 'bestOf 取 1/2/3/4（worktree=true、worktreeAutoMerge=false、公开验收命令 handoff 门控、最小 patchBytes 选择器）',
      mech: pool => ['bonConfigBestOf', 'bonCandidateCount', 'bestOfWinner'].map(key => `${key}=${JSON.stringify(pool.map(item => item.mechanism?.[key]))}`).join('；'),
    }
    if (!lever) lever = bonLever
  }
  if (!m && lever && lever.id === 'self-correction') {
    m = {
      dim: '设计杠杆（agent 驱动 · 三臂自纠错）',
      title: lever.label,
      knob: `selfCorrectionMode：${SELF_CORRECTION_STRATEGIES.map(st => `${st}→${JSON.stringify(resolveLeverConfig('self-correction', st).agent)}`).join('；')}`,
      mech: pool => (lever.mechanismKeys ?? []).map(key => `${key}=${JSON.stringify(pool.map(item => item.mechanism?.[key]))}`).join('；'),
    }
  }
  if (!m && lever && lever.id !== 'self-correction' && sc !== 'lever:best-of-n-curve') {
    const legacyCfg = resolveLeverConfig(lever.id, 'legacy')
    const nextCfg = resolveLeverConfig(lever.id, 'next')
    m = {
      dim: `设计杠杆（${lever.driver} 驱动）`,
      title: lever.label,
      knob: `legacy 配置 ${JSON.stringify(legacyCfg.agent)}${Object.keys(legacyCfg.task).length ? ` task ${JSON.stringify(legacyCfg.task)}` : ''} vs next 配置 ${JSON.stringify(nextCfg.agent)}${Object.keys(nextCfg.task).length ? ` task ${JSON.stringify(nextCfg.task)}` : ''}（$ROLE 在运行时替换为独立角色模型条目）`,
      mech: pool => (lever.mechanismKeys ?? leverMechanismKeys[lever.id] ?? []).map(key => `${key}=${JSON.stringify(pool.map(item => item.mechanism?.[key]))}`).join('；') || '无附加机制字段',
    }
  }
  if (!m) continue

  const observedStrategies = [...new Set([
    ...raw.filter(r => r.scenario === sc).map(r => r.strategy),
    ...((summaryDoc?.summary?.[sc]?.strategies) ?? []),
  ].filter(Boolean))]
  const scenarioStrategies = canonicalStrategies(sc, leverId, observedStrategies)
  if (!isTwoArmLegacyNext(scenarioStrategies)) {
    if (lever && !SELF_CORRECTION_STRATEGIES.every(st => scenarioStrategies.includes(st)) && lever.id === 'self-correction') {
      m = {
        dim: '设计杠杆（agent 驱动 · 三臂自纠错）',
        title: lever.label,
        knob: `selfCorrectionMode：${scenarioStrategies.map(st => `${st}=${JSON.stringify(resolveLeverConfig('self-correction', st).agent)}`).join('；')}`,
        mech: pool => (lever.mechanismKeys ?? []).map(key => `${key}=${JSON.stringify(pool.map(item => item.mechanism?.[key]))}`).join('；') || '无附加机制字段',
      }
    }
    const armPool = Object.fromEntries(scenarioStrategies.map(st => [st, clean.filter(r => r.scenario === sc && r.strategy === st)]))
    const pairSpecs = pairSpecsFor(sc, leverId, scenarioStrategies)
    const pairwise = computePairStats(pairSpecs, armPool)
    const pairedN = pairwise.length ? Math.min(...pairwise.map(p => p.paired)) : 0
    const zeroPair = pairSpecs.length === 0 || pairwise.some(p => p.paired === 0)
    scenarioStats.push({
      sc, m, lever, twoArm: false, strategies: scenarioStrategies, armPool, pairwise, pairedN, zeroPair,
      cleanAll: clean.filter(r => r.scenario === sc), pairCountLabel: `${pairwise.length} 组臂间配对`,
    })
    continue
  }

  const cleanL = clean.filter(r => r.scenario === sc && r.strategy === 'legacy')
  const cleanN = clean.filter(r => r.scenario === sc && r.strategy === 'next')
  const lgBySeed = new Map(cleanL.map(r => [Number(r.seed), r]))
  const nxBySeed = new Map(cleanN.map(r => [Number(r.seed), r]))
  const pairedSeeds = [...lgBySeed.keys()].filter(seed => nxBySeed.has(seed)).sort((a, b) => a - b)
  const paired = pairedSeeds.map(seed => [lgBySeed.get(seed), nxBySeed.get(seed)])
  const lgValid = paired.map(p => p[0])
  const nxValid = paired.map(p => p[1])

  const tokDiffs = paired.map(([l, n]) => (Number(n.tokensTotal) || 0) - (Number(l.tokensTotal) || 0))
  const tokP = signTestP(tokDiffs)
  const diffPct = relativeDiffPct(mean(lgValid.map(r => Number(r.tokensTotal) || 0)), mean(nxValid.map(r => Number(r.tokensTotal) || 0)))

  const verL = lgValid.filter(r => r.verifiedAtLeastOnce).length
  const verN = nxValid.filter(r => r.verifiedAtLeastOnce).length
  const rwL = lgValid.filter(r => r.reworkAfterVerify).length
  const rwN = nxValid.filter(r => r.reworkAfterVerify).length
  const okL = lgValid.filter(r => r.taskSuccess === true).length
  const okN = nxValid.filter(r => r.taskSuccess === true).length

  const mTask = mcnemarPaired(lgValid.map(r => r.taskSuccess === true), nxValid.map(r => r.taskSuccess === true))
  const mRework = mcnemarPaired(lgValid.map(r => r.reworkAfterVerify === true), nxValid.map(r => r.reworkAfterVerify === true))

  scenarioStats.push({
    sc, m, lever, twoArm: true, zeroPair: paired.length === 0, cleanL, cleanN, lgValid, nxValid,
    nL: lgValid.length, nN: nxValid.length, pairedN: paired.length,
    tokL: Math.round(mean(lgValid.map(r => Number(r.tokensTotal) || 0))), tokN: Math.round(mean(nxValid.map(r => Number(r.tokensTotal) || 0))),
    medL: Math.round(median(lgValid.map(r => Number(r.tokensTotal) || 0))), medN: Math.round(median(nxValid.map(r => Number(r.tokensTotal) || 0))),
    outL: Math.round(mean(lgValid.map(r => Number(r.outputTokens) || 0))), outN: Math.round(mean(nxValid.map(r => Number(r.outputTokens) || 0))),
    callsL: mean(lgValid.map(r => Number(r.modelCalls) || 0)).toFixed(2), callsN: mean(nxValid.map(r => Number(r.modelCalls) || 0)).toFixed(2),
    roleCallsL: mean(lgValid.map(r => Number(r.roleModelCalls) || 0)).toFixed(2), roleCallsN: mean(nxValid.map(r => Number(r.roleModelCalls) || 0)).toFixed(2),
    msMedL: Math.round(median(lgValid.map(r => Number(r.wallMs) || 0))), msMedN: Math.round(median(nxValid.map(r => Number(r.wallMs) || 0))),
    okL, okN, verL, verN, rwL, rwN, tokP, diffPct, mTask, mRework,
  })
}

const allTaskMcNemar = scenarioStats.flatMap(row => row.twoArm ? [row.mTask] : row.pairwise.map(p => p.taskSuccessMcNemar))
const holmTargets = allTaskMcNemar.filter(m => m.p !== null && Number.isFinite(m.p))
const holmValues = holmAdjust(holmTargets.map(row => row.p))
holmTargets.forEach((m, i) => { m.holmP = holmValues[i] })
for (const m of allTaskMcNemar) {
  if (!('holmP' in m)) m.holmP = null
}

const lines = []
for (const row of scenarioStats) {
  if (!row.twoArm) {
    const { m, lever, strategies, armPool, pairwise, pairedN } = row
    const sc = row.sc
    lines.push('## ' + m.dim + '：' + m.title + '（`' + sc + '`）', '')
    lines.push(`- 对比开关（真实配置差异）：${m.knob}`)
    if (lever?.successBasis) lines.push(`- taskSuccess 口径（各臂对称、不引用臂名）：${lever.successBasis}`)
    if (lever?.id === 'self-correction') {
      lines.push('- **自纠错实验纪律**：三臂同模型、同初稿策略、同外部隐藏 grader（工作区外独立子进程，工作区只暴露整数公开测试 verify.mjs），差异只在验证失败后的反馈步骤——`off` 仅验证 1 次不重试；`direct`（P11）在原上下文追加不含验证器错误输出的通用重答指令；`feedback-refine`（P15）先用无会话历史的独立上下文（tools 为空）基于验证器失败输出+源文件摘录生成 JSON 结构化反馈（计 usageTracker other 桶与 role_model_response 账本），再把反馈送回主上下文精炼。')
    }
    if (sc === 'lever:best-of-n-curve') {
      lines.push('- **Best-of-N 曲线离线分歧披露**：真实运行 git worktree 候选隔离、公开验收命令 handoff 门控与最小 patchBytes 候选选择器；离线可控模型按候选序号模拟采样分歧（`__bon1` 写 `Math.round` 舍入局部解：公开整数测试通过但外部隐藏小数断言失败、行更长 patchBytes 更大；`__bon≥2` 写精确公式：验收通过且 diff 更短）。该设定确定性地检验“N 增大增加候选多样性与 token 成本、最小 diff 选择器在 N≥2 避开局部舍入解”的机制链路，不冒充随机模型采样分布。')
    }
    lines.push(`- 有效配对概览：**${pairedN} 对**（最小臂间配对数；配对组 ${pairwise.map(p => `${p.name}=${p.paired}`).join('，')}；infra 失败/错误剔除 ${raw.filter(r => r.scenario === sc && !isClean(r)).length} 次）`)
    if (row.zeroPair) {
      lines.push('- ⚠️ **本场景存在有效配对为 0 的必需臂间对比（或缺失臂），无法进行完整配对统计推断；下表 n/a 不代表“无差异”，而是没有任何可比样本。**')
    }
    lines.push('')
    lines.push(`| 指标 | ${strategies.join(' | ')} |`)
    lines.push(`|---|${strategies.map(() => '---').join('|')}|`)
    const armRow = (label, fn) => `| ${label} | ${strategies.map(st => fn(armPool[st], st)).join(' | ')} |`
    lines.push(armRow('clean 有效样本 n（剔除 infra/setupValid 失败）', pool => String(pool.length)))
    lines.push(armRow('任务成功率（外部隐藏 grader，Wilson 95% CI）', pool => wilsonStr(pool.filter(r => r.taskSuccess === true).length, pool.length)))
    lines.push(armRow('tokens/task 均值（全角色 input+output）', pool => Math.round(mean(pool.map(r => Number(r.tokensTotal) || 0))).toLocaleString()))
    lines.push(armRow('tokens/task 中位数', pool => Math.round(median(pool.map(r => Number(r.tokensTotal) || 0))).toLocaleString()))
    lines.push(armRow('模型调用均值 / 其他角色（反馈）调用均值', pool => `${mean(pool.map(r => Number(r.modelCalls) || 0)).toFixed(2)} / ${mean(pool.map(r => Number(r.otherRoleCalls) || 0)).toFixed(2)}`))
    if (lever?.id === 'self-correction') {
      lines.push(armRow('初稿外部验证通过率（attempt 0）', pool => pctStr(pool.filter(r => r.mechanism?.initialExternalPass === true).length, pool.length)))
      lines.push(armRow('最终外部验证通过率（内部 selfCorrection 后）', pool => pctStr(pool.filter(r => r.mechanism?.finalExternalPass === true).length, pool.length)))
      lines.push(armRow('反馈步骤次数均值 / 反馈步骤 tokens 均值', pool => `${mean(pool.map(r => Number(r.mechanism?.feedbackSteps) || 0)).toFixed(2)} / ${Math.round(mean(pool.map(r => Number(r.mechanism?.feedbackTokens) || 0)))}`))
      lines.push(armRow('自纠错重试轮数均值 / 验证调用均值', pool => `${mean(pool.map(r => Number(r.mechanism?.selfCorrectionRounds) || 0)).toFixed(2)} / ${mean(pool.map(r => Number(r.mechanism?.selfCorrectionVerifyCalls) || 0)).toFixed(2)}`))
      lines.push(armRow('自纠错阶段额外 tokens 均值（初稿完成后全部重试+反馈+验证消耗）', pool => Math.round(mean(pool.map(r => Number(r.mechanism?.selfCorrectionExtraTokens) || 0))).toLocaleString()))
      lines.push(armRow('结构化反馈命中率 / other 桶 tokens 均值', pool => `${pctStr(pool.filter(r => Number(r.mechanism?.structuredFeedbackCount) > 0).length, pool.length)} / ${Math.round(mean(pool.map(r => Number(r.mechanism?.otherRoleTokens) || 0)))}`))
    }
    if (sc === 'lever:best-of-n-curve' || strategies.some(st => st === 'n1' || st === 'n2')) {
      lines.push(armRow('实际派发 BoN 候选数均值（bonCandidateCount）', pool => mean(pool.map(r => Number(r.mechanism?.bonCandidateCount) || 0)).toFixed(2)))
      lines.push(armRow('候选被最小 diff 选择器选中率（bestOfWinner）', pool => pctStr(pool.filter(r => r.mechanism?.bestOfWinner === true).length, pool.length)))
    }
    lines.push('')
    for (const st of strategies) {
      lines.push(`- 机制观测（${st} clean 池真实值，不预写期望）：${m.mech(armPool[st])}`)
    }
    lines.push('')
    lines.push('### 臂间按 seed 配对统计检验（精确 McNemar + Holm 校正 + 配对 token 符号检验）', '')
    lines.push('| 配对（基线 vs 对照） | 有效配对 | 成功率（基线→对照） | 不一致对（对照对基线错 / 基线对对照错） | McNemar 精确 p 与 Holm 校正 | 配对 tokens 均值变化 |')
    lines.push('|---|---|---|---|---|---|')
    if (!pairwise.length) {
      const emptyM = mcnemarPaired([], [])
      lines.push(`| （无可用配对组合） | 0 | n/a → n/a | 0 / 0 | ${mcnemarStr(emptyM)} | n/a |`)
    }
    for (const p of pairwise) {
      const t = p.taskSuccessMcNemar
      const rateText = `${t.legacySuccesses}/${p.paired} → ${t.nextSuccesses}/${p.paired}`
      lines.push(`| ${p.name} | ${p.paired} | ${rateText} | ${t.onlyNext} / ${t.onlyLegacy} | ${mcnemarStr(t)} | ${diffPctStr(p.tokensMeanDiffPct)} |`)
    }
    lines.push('')
    if (sc === 'lever:best-of-n-curve') {
      lines.push('### Best-of-N N 成本—收益曲线', '', '| N 配置 | 实际候选数均值 | 外部任务成功率 | tokens/task 均值 | 相对 N 最小档 token 增幅 |', '|---|---|---|---|---|')
      const baseTokens = mean((armPool[strategies[0]] ?? []).map(r => Number(r.tokensTotal) || 0))
      for (const st of strategies) {
        const pool = armPool[st] ?? []
        const tok = mean(pool.map(r => Number(r.tokensTotal) || 0))
        const rel = relativeDiffPct(baseTokens, tok)
        lines.push(`| ${st}（bestOf=${st.slice(1)}） | ${mean(pool.map(r => Number(r.mechanism?.bonCandidateCount) || 0)).toFixed(2)} | ${wilsonStr(pool.filter(r => r.taskSuccess === true).length, pool.length)} | ${Math.round(tok).toLocaleString()} | ${diffPctStr(rel)} |`)
      }
      lines.push('')
    }
    continue
  }

  const { m, lever, cleanL, cleanN, lgValid, nxValid } = row
  const sc = row.sc
  const mTask = row.mTask
  const mRework = row.mRework
  const tokP = row.tokP
  lines.push('## ' + m.dim + '：' + m.title + '（`' + sc + '`）', '')
  lines.push(`- 对比开关（真实配置差异，legacy 显式关而非默认名头）：${m.knob}`)
  if (lever?.successBasis) lines.push(`- taskSuccess 口径（两臂对称、不引用臂名）：${lever.successBasis}`)
  lines.push(`- 有效配对样本：**${row.pairedN} 对**（clean 运行 legacy ${cleanL.length} / next ${cleanN.length}；infra 失败/错误剔除 ${raw.filter(r => r.scenario === sc && !isClean(r)).length} 次）`)
  lines.push(`- 机制观测（clean 臂池真实值，不预写期望）：legacy 侧「${m.mech(cleanL)}」；next 侧「${m.mech(cleanN)}」`)
  if (row.pairedN === 0) {
    lines.push('- ⚠️ **本场景有效配对为 0，无法进行配对统计推断；下表 n/a 不代表“无差异”，而是没有任何可比样本。**')
  }
  lines.push('')
  lines.push('| 指标 | legacy 基线臂 | next 对照臂 | 配对差异与统计检验 |')
  lines.push('|---|---|---|---|')
  const tokSignText = tokP.informative
    ? `非零配对差 ${tokP.m} 对中 next 更少 ${tokP.minus} 对，符号检验 p=${formatPValue(tokP.p)}`
    : '0 个非零配对差，符号检验无判别信息'
  lines.push(`| tokens/task（配对样本均值，input+output） | ${row.tokL.toLocaleString()} | ${row.tokN.toLocaleString()} | 均值变化 ${diffPctStr(row.diffPct)}（${tokSignText}） |`)
  lines.push(`| tokens/task（配对样本中位数） | ${row.medL.toLocaleString()} | ${row.medN.toLocaleString()} | — |`)
  lines.push(`| 输出 tokens 均值 / 全树模型调用均值 / 专用角色模型调用均值 | ${row.outL} / ${row.callsL} / ${row.roleCallsL} | ${row.outN} / ${row.callsN} / ${row.roleCallsN} | — |`)
  lines.push(`| 任务成功率（对称外部 grader 口径） | ${wilsonStr(row.okL, row.pairedN)} | ${wilsonStr(row.okN, row.pairedN)} | 不一致对：next 对/legacy 错 ${mTask.onlyNext} 对，legacy 对/next 错 ${mTask.onlyLegacy} 对；${mcnemarStr(mTask)} |`)
  lines.push(`| 验证后返工率（首次验证通过后 Write/Edit 次数，按对统计） | ${pctStr(row.rwL, row.verL)}（占至少一次验证通过数） | ${pctStr(row.rwN, row.verN)}（占至少一次验证通过数） | 按全部有效配对 reworkAfterVerify 二值做 McNemar：${mcnemarStr(mRework)} |`)
  lines.push(`| 首次验证通过率 / 验证执行率（过程观测） | ${pctStr(lgValid.filter(r => r.passedFirstVerify).length, row.pairedN)} / ${pctStr(lgValid.filter(r => r.verifyAttempted).length, row.pairedN)} | ${pctStr(nxValid.filter(r => r.passedFirstVerify).length, row.pairedN)} / ${pctStr(nxValid.filter(r => r.verifyAttempted).length, row.pairedN)} | 验证执行与返工字段由真实账本计算 |`)
  lines.push(`| 运行耗时中位数（墙钟 ms） | ${row.msMedL.toLocaleString()} | ${row.msMedN.toLocaleString()} | 受模型端点与调度波动影响，仅作参考 |`, '')
}

const zeroPairedScenarios = scenarioStats.filter(row => row.zeroPair).map(row => row.sc)
const hasFailure = infraRecords.length > 0 || zeroPairedScenarios.length > 0

const header = [
  '# Phase 3 配对 A/B 验收报告', '',
  `- 生成时间：${new Date().toISOString()}`,
  `- 数据来源目录：\`${dir}\``,
  `- 模型：\`${summaryDoc?.model ?? clean[0]?.model ?? 'unknown'}\`${summaryDoc?.baseUrl ? `，端点 \`${String(summaryDoc.baseUrl).replace(/:\/\/[^/@\s]+:[^/@\s]+@/, '://<redacted>@')}\`` : ''}（apiKey 不写入报告）。`,
  summaryDoc?.roleModels ? `- 角色模型配置：摘要角色「${summaryDoc.roleModels.summarizer}」；验证/critic 角色「${summaryDoc.roleModels.verifier}」。` : null,
  summaryDoc ? `- 运行参数：offline=${summaryDoc.offline}，reps=${summaryDoc.reps}，concurrency=${summaryDoc.concurrency}，tag=${summaryDoc.tag}。` : null,
  `- 样本总览：结果记录 ${raw.length} 次，clean 有效运行 ${clean.length} 次，基础设施/运行失败 ${infraRecords.length} 次，setupValid=false 剔除 ${setupInvalidCount} 次。`,
  '',
  '## 有效性结论与统计方法', '',
]
if (hasFailure) {
  header.push('> ⚠️ **运行存在基础设施失败或零有效配对：本报告不得解读为“无显著差异”或作为臂间等价结论。**')
  header.push('> 失败/无效样本已从成功率、token、验证与返工统计中全部剔除；请修复失败原因后重跑对应场景。', '')
  if (infraRecords.length) {
    header.push('### 基础设施失败明细（未进入任何均值或成功率分母）', '')
    header.push('| scenario | strategy | seed | 错误摘要 |')
    header.push('|---|---|---|---|')
    for (const failure of infraRecords.slice(0, 100)) {
      const msg = String(failure.sendError ?? failure.error ?? failure.gradeNote ?? '').replace(/\s+/g, ' ').slice(0, 180).replace(/\|/g, '\\|')
      header.push(`| ${failure.scenario} | ${failure.strategy} | ${failure.seed ?? '-'} | ${msg} |`)
    }
    if (infraRecords.length > 100) header.push(`| …（其余 ${infraRecords.length - 100} 条见 infra-failures.json） | | | |`)
    header.push('')
  }
  if (zeroPairedScenarios.length) {
    header.push(`- **有效配对为 0 的场景**（不能做任何统计推断）：${zeroPairedScenarios.map(sc => `\`${sc}\``).join('、')}`, '')
  }
} else {
  header.push(`- 运行有效性门禁通过：基础设施失败 0 次，${scenarioStats.length} 个评估场景的有效配对均 > 0（任务本身失败 taskSuccess=false 属于正常实验观测，不算运行无效）。`, '')
}

header.push(
  '### 方法说明',
  '- **配对设计**：`seed` 作为配对索引（同 seed 两臂使用相同初始夹具文件、相同任务提示与相同策略脚本，仅切换该杠杆的配置开关，交替派发顺序抵消时间漂移）；两臂各自独立 `GEINI_HOME`、独立临时工作区与独立 git 基线。注意 `seed` 是配对编号而非外部 API 温度采样种子，如需更多独立样本请增大 `--reps`。',
  '- **防泄题**：杠杆工作区自带的 `verify.mjs` 只含公开样例断言，隐藏测试用例放在工作区之外的 `external-grader.mjs`（独立 Node 子进程执行并读取退出码）；模型无法通过 Read 工作区脚本拿到隐藏用例，评分也不做明文标准答案子串匹配。',
  '- **全树 token/调用计量**：根 Agent、预算 wrap-up、Task 子代理、Route worker、Best-of-N 候选、专用摘要模型与 critic 模型的真实模型响应统一计入沿 Agent 树共享的 `usageTracker`，不再 monkey-patch 单个 client；报告中的 `modelCalls` 为全树总模型调用数，`roleModelCalls`（专用角色模型调用）为其子集。',
  '- **验证与返工口径**：`verifyAttempted` / `verifyAttempts` 由真实账本中 `isVerificationCommand` 通过的 Bash 验证命令与 `Verify` 工具的 `verification` 事件统计（`--help`/`--version` 等不计入）；`reworkAfterVerify` 定义为首次有效验证通过之后再次发生成功的 `Write`/`Edit`（与报告行名一致）。',
  '- **统计检验与校正**：二值成功率用按 seed 配对的精确 McNemar 检验（不一致对 Binomial(n, 0.5) 双侧），不使用假设两臂独立的 Fisher 检验；同时给出两臂成功率 Wilson 95% 置信区间。`taskSuccess` McNemar p 值在全部非空配对检验（两臂场景主检验及多臂场景各 pairwise 检验）族上做 Holm–Bonferroni 多重比较校正（`p_holm`）。当不一致对为 0 时显式写“无判别信息”而非伪造 `p=1`；当仅 1 个不一致对时双侧精确 p 最小值恰为 1，表示样本量不足以判别，需结合更多 reps。',
  '- **基线为零保护**：token 变化率基线为 0 或无有效配对时显示 `n/a（基线为 0 或无有效样本）`，绝不把非有限数值拼成百分比字符串。',
  '',
)

const notesPath = path.join(dir, 'conclusions.md')
const tail = existsSync(notesPath) ? ['---', '', readFileSync(notesPath, 'utf8').trim(), ''] : []
const markdown = [...header, ...lines, ...tail].join('\n')
const safeMarkdown = markdown.replace(/(^|[\s|:(，])NaN(?=$|[\s|)，。])|(^|[\s|:(，])-?Infinity(?=$|[\s|)，。])/gm, '$1n/a')
writeFileSync(outPath, safeMarkdown, 'utf8')

console.log(`Wrote ${outPath}; clean runs=${clean.length}/${raw.length}; infraFailures=${infraRecords.length}; zeroPairedScenarios=${zeroPairedScenarios.length}`)
if (!args['no-fail-exit'] && hasFailure) {
  console.error(`[phase3-ab-report] 报告存在基础设施失败（${infraRecords.length}）或零有效配对场景（${zeroPairedScenarios.length}），退出码置为 1；文件已正常写入 ${outPath}`)
  process.exitCode = 1
}
