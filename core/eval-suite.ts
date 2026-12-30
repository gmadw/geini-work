// 统一 eval runner 的纯逻辑：suite 校验、文件判分、轨迹指标与配对统计（复用 core/ab-stats.ts）。
import { computeExecutionMetrics } from './ab-metrics.ts'
import { holmAdjust, mcnemarPaired, relativeDiffPct, wilsonInterval } from './ab-stats.ts'

export const EVAL_SUITE_VERSION = 1
const DEFAULT_GRADER_TIMEOUT_MS = 120_000

function normalizeSkill(raw) {
  if (!raw || typeof raw !== 'object') return null
  const name = String(raw.name ?? '').trim()
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) return null
  return { name, content: String(raw.content ?? ''), description: raw.description ? String(raw.description) : '' }
}

export function normalizeVariant(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    promptAppend: typeof source.promptAppend === 'string' ? source.promptAppend : (typeof source.extraPrompt === 'string' ? source.extraPrompt : ''),
    config: source.config && typeof source.config === 'object' && !Array.isArray(source.config) ? source.config : {},
    scenario: Array.isArray(source.scenario) ? source.scenario : null,
    skill: normalizeSkill(source.skill),
  }
}

function normalizeGrader(raw) {
  if (typeof raw === 'string') return { type: 'command', command: raw }
  if (!raw || typeof raw !== 'object') return null
  if (raw.type === 'file' || (!raw.type && raw.path && (raw.includes !== undefined || raw.equals !== undefined || raw.regex !== undefined || raw.excludes !== undefined || raw.exists !== undefined))) {
    return {
      type: 'file',
      path: String(raw.path ?? ''),
      ...(raw.includes !== undefined ? { includes: Array.isArray(raw.includes) ? raw.includes.map(String) : [String(raw.includes)] } : {}),
      ...(raw.excludes !== undefined ? { excludes: Array.isArray(raw.excludes) ? raw.excludes.map(String) : [String(raw.excludes)] } : {}),
      ...(raw.equals !== undefined ? { equals: String(raw.equals) } : {}),
      ...(raw.regex !== undefined ? { regex: String(raw.regex) } : {}),
    }
  }
  if (raw.type === 'exists' || raw.type === 'not-exists') return { type: raw.type, path: String(raw.path ?? '') }
  if (raw.type === 'command' || raw.command !== undefined) {
    const command = raw.command
    if (!Array.isArray(command) && typeof command !== 'string') return null
    return {
      type: 'command',
      command,
      expectExit: Number.isFinite(Number(raw.expectExit)) ? Number(raw.expectExit) : 0,
      timeoutMs: Number.isFinite(Number(raw.timeoutMs)) ? Number(raw.timeoutMs) : DEFAULT_GRADER_TIMEOUT_MS,
    }
  }
  return null
}

export function normalizeCase(raw, index = 0) {
  if (!raw || typeof raw !== 'object') throw new Error(`suite case #${index + 1} 不是对象`)
  const id = String(raw.id ?? raw.name ?? `case-${index + 1}`).trim()
  const prompt = String(raw.prompt ?? '').trim()
  if (!id) throw new Error(`suite case #${index + 1} 缺少 id`)
  if (!prompt) throw new Error(`suite case ${id} 缺少 prompt`)
  const rawGraders = raw.graders ?? raw.grader ?? raw.verify ?? null
  const list = rawGraders === null ? [] : (Array.isArray(rawGraders) ? rawGraders : [rawGraders])
  const graders = list.map(item => normalizeGrader(item)).filter(Boolean)
  if (rawGraders !== null && graders.length !== list.length) throw new Error(`suite case ${id} 的 grader 配置不合法`)
  const setup = {}
  if (raw.setup && typeof raw.setup === 'object' && !Array.isArray(raw.setup)) {
    for (const [file, content] of Object.entries(raw.setup)) {
      if (!file || file.includes('\0') || file.split(/[\\/]/).includes('..')) throw new Error(`suite case ${id} 的 setup 路径不合法：${file}`)
      setup[file] = String(content ?? '')
    }
  }
  return {
    id,
    prompt,
    setup,
    scenario: Array.isArray(raw.scenario) ? raw.scenario : null,
    config: raw.config && typeof raw.config === 'object' ? raw.config : {},
    maxRounds: Number.isFinite(Number(raw.maxRounds)) ? Math.floor(Number(raw.maxRounds)) : null,
    graders,
    ...(raw.baseline !== undefined ? { baseline: normalizeVariant(raw.baseline) } : {}),
    ...(raw.candidate !== undefined ? { candidate: normalizeVariant(raw.candidate) } : {}),
  }
}

export function normalizeSuite(raw, defaults: any = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('suite.json 必须是对象')
  const rawCases = Array.isArray(raw) ? raw : (Array.isArray(raw.cases) ? raw.cases : null)
  if (!rawCases || rawCases.length === 0) throw new Error('suite 至少需要一个 case（cases[]）')
  const suiteVariants = raw.variants && typeof raw.variants === 'object' ? raw.variants : {}
  const baseline = normalizeVariant(suiteVariants.baseline ?? raw.baseline)
  const candidate = normalizeVariant(suiteVariants.candidate ?? raw.candidate)
  return {
    version: EVAL_SUITE_VERSION,
    name: String(raw.name ?? defaults.name ?? 'eval-suite'),
    description: raw.description ? String(raw.description) : '',
    baseline,
    candidate,
    cases: rawCases.map((item, index) => normalizeCase(item, index)),
  }
}

export function mergeVariants(base, override) {
  const left = normalizeVariant(base)
  const right = normalizeVariant(override)
  return {
    promptAppend: [left.promptAppend, right.promptAppend].filter(Boolean).join('\n'),
    config: { ...left.config, ...right.config },
    scenario: right.scenario ?? left.scenario,
    skill: right.skill ?? left.skill,
  }
}

export function gradeFileText(text, grader) {
  if (grader.type === 'exists') return { pass: text !== null && text !== undefined, message: text === null ? '文件不存在' : '' }
  if (grader.type === 'not-exists') return { pass: text === null || text === undefined, message: text === null ? '' : '文件不应存在' }
  if (text === null || text === undefined) return { pass: false, message: `文件不存在：${grader.path}` }
  if (grader.equals !== undefined && text !== grader.equals) return { pass: false, message: `文件内容不等于期望值：${grader.path}` }
  for (const needle of grader.includes ?? []) {
    if (!text.includes(needle)) return { pass: false, message: `文件 ${grader.path} 缺少片段「${needle}」` }
  }
  for (const needle of grader.excludes ?? []) {
    if (text.includes(needle)) return { pass: false, message: `文件 ${grader.path} 不应包含「${needle}」` }
  }
  if (grader.regex !== undefined) {
    let pattern
    try {
      pattern = new RegExp(grader.regex)
    } catch (error) {
      return { pass: false, message: `正则无法编译：${error.message}` }
    }
    if (!pattern.test(text)) return { pass: false, message: `文件 ${grader.path} 不匹配正则 /${grader.regex}/` }
  }
  return { pass: true, message: '' }
}

// 从一次运行的账本事件计算轨迹指标（不读模型自报；与 ab-metrics 保持同一口径）。
export function computeEvalTrajectoryMetrics(ledgerEvents, extra: any = {}) {
  const events = Array.isArray(ledgerEvents) ? ledgerEvents : []
  const exec = computeExecutionMetrics(events)
  const seenCalls = new Map()
  let duplicateCalls = 0
  let rounds = 0
  let tokens = 0
  let cost = 0
  let durationMs = 0
  const modelCalls = new Map()
  for (const event of events) {
    if (!event || event.type !== 'ledger') continue
    if (event.event === 'tool_call') {
      const key = `${event.name}\u0000${JSON.stringify(event.input ?? {})}`
      const count = (seenCalls.get(key) ?? 0) + 1
      seenCalls.set(key, count)
      if (count > 1) duplicateCalls += 1
    } else if (event.event === 'model_response') {
      const round = Number(event.round)
      if (Number.isFinite(round)) modelCalls.set(round, true)
    } else if (event.event === 'turn_end') {
      rounds = Number.isFinite(Number(event.rounds)) ? Math.max(rounds, Number(event.rounds)) : rounds
      durationMs = Number.isFinite(Number(event.durationMs)) ? Math.max(durationMs, Number(event.durationMs)) : durationMs
      const usage = event.usage ?? {}
      const total = Number(usage.total ?? usage.total_tokens ?? (Number(usage.input ?? 0) + Number(usage.output ?? 0))) || 0
      if (total) tokens += total
      if (typeof event.cost === 'number') cost += event.cost
    }
  }
  if (!rounds) rounds = modelCalls.size
  const toolCalls = exec.toolCalls
  return {
    rounds: Number(extra.rounds) > 0 ? Number(extra.rounds) : rounds,
    toolCalls,
    toolErrors: exec.toolErrors,
    toolErrorRate: toolCalls > 0 ? Number((exec.toolErrors / toolCalls).toFixed(4)) : 0,
    duplicateCalls,
    verifyAttempted: exec.verifyAttempted,
    verified: exec.verifiedAtLeastOnce === true || extra.verified === true,
    reworkAfterVerify: exec.reworkAfterVerify === true,
    tokens: Number(extra.tokens) > 0 ? Number(extra.tokens) : tokens,
    cost: typeof extra.cost === 'number' ? extra.cost : Number(cost.toFixed(8)),
    durationMs: Number(extra.durationMs) > 0 ? Number(extra.durationMs) : durationMs,
  }
}

function logFact(n) {
  let result = 0
  for (let i = 2; i <= n; i += 1) result += Math.log(i)
  return result
}

// 精确双侧符号检验（配对连续指标差值，0 差值剔除；无判别信息返回 p=null）。
export function signTestP(deltas) {
  const nonzero = (deltas ?? []).filter(value => Math.abs(Number(value)) > 1e-9)
  const n = nonzero.length
  if (!n) return { n: 0, plus: 0, minus: 0, p: null, informative: false }
  const plus = nonzero.filter(value => value > 0).length
  const k = Math.min(plus, n - plus)
  let tail = 0
  for (let i = 0; i <= k; i += 1) tail += Math.exp(logFact(n) - logFact(i) - logFact(n - i) - n * Math.LN2)
  return { n, plus, minus: n - plus, p: Math.min(1, 2 * tail), informative: true }
}

function mean(values) {
  if (!values.length) return null
  return values.reduce((sum, value) => sum + Number(value || 0), 0) / values.length
}

function minPairsHint(pairs, diff) {
  const absolute = diff === null || diff === undefined ? 0 : Math.abs(Number(diff))
  if (!pairs) return { currentPairs: 0, suggestedPairs: 12, note: '尚无有效配对样本：至少 12 对配对样本才有基本判别力' }
  if (absolute < 1e-9) return { currentPairs: pairs, suggestedPairs: Math.max(12, pairs * 2), note: '当前未观察到差异：增加配对样本或提高任务难度后再判断' }
  const z = 1.959963984540054 + 0.8416212335729143
  const estimate = Math.ceil((z * z * 0.25) / (absolute * absolute))
  const suggested = Math.max(12, Math.min(400, estimate))
  return {
    currentPairs: pairs,
    suggestedPairs: suggested,
    note: pairs < 12
      ? `配对样本仅 ${pairs} 对（建议至少 ${suggested} 对），p 值与置信区间仅作参考`
      : pairs < suggested
        ? `按观察到的差值粗略估算建议 ${suggested} 对（当前 ${pairs} 对）`
        : `当前 ${pairs} 对已覆盖粗略估算的 ${suggested} 对`,
  }
}

// 配对 baseline vs candidate：二值结果用精确 McNemar + 配对差置信区间，连续指标用符号检验并做 Holm 校正。
export function computePairedEvalStats(baselineRows, candidateRows) {
  const keyOf = row => `${row.caseId}::${row.rep}`
  const baseMap = new Map((baselineRows ?? []).filter(row => !row.excluded).map(row => [keyOf(row), row]))
  const candMap = new Map((candidateRows ?? []).filter(row => !row.excluded).map(row => [keyOf(row), row]))
  const keys = [...baseMap.keys()].filter(key => candMap.has(key)).sort()
  const base: any[] = keys.map(key => baseMap.get(key))
  const cand: any[] = keys.map(key => candMap.get(key))
  const basePass = base.map(row => row.grader?.pass === true)
  const candPass = cand.map(row => row.grader?.pass === true)
  const mcnemar = mcnemarPaired(basePass, candPass)
  const baseWilson = wilsonInterval(basePass.filter(Boolean).length, basePass.length)
  const candWilson = wilsonInterval(candPass.filter(Boolean).length, candPass.length)
  const successDiff = basePass.length ? (candPass.filter(Boolean).length - basePass.filter(Boolean).length) / basePass.length : null
  const metricSpecs: any[] = [
    ['rounds', (row: any) => row.metrics?.rounds, false],
    ['toolCalls', (row: any) => row.metrics?.toolCalls, false],
    ['toolErrors', (row: any) => row.metrics?.toolErrors, false],
    ['toolErrorRate', (row: any) => row.metrics?.toolErrorRate, false],
    ['duplicateCalls', (row: any) => row.metrics?.duplicateCalls, false],
    ['tokens', (row: any) => row.metrics?.tokens, false],
    ['cost', (row: any) => row.metrics?.cost, false],
    ['durationMs', (row: any) => row.metrics?.durationMs, false],
    ['reworkAfterVerify', (row: any) => (row.metrics?.reworkAfterVerify === true ? 1 : 0), true],
  ]
  const metrics: any[] = metricSpecs.map(([name, pick, binary]) => {
    const left = base.map(pick).map((value: any) => Number(value) || 0)
    const right = cand.map(pick).map((value: any) => Number(value) || 0)
    const leftMean = mean(left)
    const rightMean = mean(right)
    const sign = signTestP(right.map((value, index) => value - left[index]))
    return {
      name,
      binary: Boolean(binary),
      baselineMean: leftMean === null ? null : Number(leftMean.toFixed(4)),
      candidateMean: rightMean === null ? null : Number(rightMean.toFixed(4)),
      diffPct: relativeDiffPct(leftMean, rightMean),
      signTest: sign,
      p: sign.p,
    }
  })
  const adjusted = holmAdjust(metrics.map(item => (item.binary ? null : item.p)))
  metrics.forEach((item, index) => { item.pHolm = adjusted[index] })
  const excluded = {
    baseline: (baselineRows ?? []).filter(row => row.excluded).length,
    candidate: (candidateRows ?? []).filter(row => row.excluded).length,
    pairsDropped: [...baseMap.keys()].filter(key => !candMap.has(key)).length + [...candMap.keys()].filter(key => !baseMap.has(key)).length,
  }
  return {
    pairs: keys.length,
    baselineSuccess: { count: basePass.filter(Boolean).length, n: basePass.length, rate: baseWilson.rate, wilson: baseWilson },
    candidateSuccess: { count: candPass.filter(Boolean).length, n: candPass.length, rate: candWilson.rate, wilson: candWilson },
    successDiff,
    successDiffPct: relativeDiffPct(baseWilson.rate === null ? null : baseWilson.rate, candWilson.rate === null ? null : candWilson.rate),
    mcnemar: { ...mcnemar, p: mcnemar.p, informative: mcnemar.informative },
    metrics,
    excluded,
    sampleSizeHint: minPairsHint(keys.length, successDiff),
  }
}

export function renderEvalSummary(summary) {
  const lines = [`# Eval 报告：${summary.suite ?? 'suite'}`, '']
  lines.push(`- 生成时间：${summary.generatedAt}`)
  lines.push(`- 模型：${(summary.models ?? []).join('、') || '（无）'}`)
  lines.push(`- 套件：${summary.suitePath ?? ''}（${summary.caseCount ?? 0} 个 case × ${summary.reps ?? 1} reps）`)
  lines.push('- 判定：最终结果判分器（命令退出码 / 文件断言）+ 轨迹指标（轮数 / 工具错误率 / 无效重复调用 / token / 费用 / 耗时 / 返工率）')
  lines.push('')
  for (const model of summary.results ?? []) {
    const stats = model.stats
    lines.push(`## 模型 ${model.model}`)
    lines.push('')
    lines.push(`成功通过：baseline ${stats.baselineSuccess.count}/${stats.baselineSuccess.n} vs candidate ${stats.candidateSuccess.count}/${stats.candidateSuccess.n}（配对 ${stats.pairs} 对）`)
    if (stats.mcnemar?.note) lines.push(`- McNemar：${stats.mcnemar.note}`)
    else lines.push(`- 精确 McNemar p=${stats.mcnemar?.p}（不一致对 ${stats.mcnemar?.discordant}）`)
    lines.push(`- 成功差：${stats.successDiff === null ? 'n/a' : `${(stats.successDiff * 100).toFixed(1)}%`}；配对差 95% CI [${stats.mcnemar?.ciLow ?? 'n/a'}, ${stats.mcnemar?.ciHigh ?? 'n/a'}]`)
    lines.push(`- 样本量提示：${stats.sampleSizeHint?.note ?? ''}`)
    if (stats.excluded && (stats.excluded.baseline || stats.excluded.candidate || stats.excluded.pairsDropped)) {
      lines.push(`- 已剔除基础设施失败/不成对样本：baseline ${stats.excluded.baseline}，candidate ${stats.excluded.candidate}，落单 ${stats.excluded.pairsDropped}`)
    }
    lines.push('', '| 指标 | baseline | candidate | 变化 | 符号检验 p | Holm p |', '| --- | --- | --- | --- | --- | --- |')
    for (const metric of stats.metrics ?? []) {
      const diff = metric.diffPct === null ? 'n/a' : `${metric.diffPct >= 0 ? '+' : ''}${metric.diffPct.toFixed(1)}%`
      lines.push(`| ${metric.name} | ${metric.baselineMean ?? 'n/a'} | ${metric.candidateMean ?? 'n/a'} | ${diff} | ${metric.p === null ? 'n/a' : Number(metric.p).toFixed(4)} | ${metric.pHolm === null ? 'n/a' : Number(metric.pHolm).toFixed(4)} |`)
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}
