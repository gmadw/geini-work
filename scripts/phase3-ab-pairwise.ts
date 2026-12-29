// Phase 3 A/B 多臂场景共享配对口径（父进程聚合 scripts/phase3-ab.ts 与报告脚本共用，保证 summary.json 与 report.md 数字一致）。
// 两臂 legacy/next 场景返回与历史完全一致的字段；多臂（self-correction 三臂、BoN N 曲线）返回按 seed 对齐的 pairwise 列表。
import { mcnemarPaired, relativeDiffPct, wilsonInterval } from '../core/ab-stats.ts'
import { SELF_CORRECTION_STRATEGIES } from '../core/levers.ts'

const logFact = n => { let r = 0; for (let i = 2; i <= n; i++) r += Math.log(i); return r }

// 精确双侧符号检验（用于配对 token 差：0 差值剔除，非零对为 0 时 p=null 表示无判别信息）。
export function signTestP(deltas: number[]) {
  const nz = (deltas ?? []).filter(d => Math.abs(d) > 1e-9)
  const m = nz.length
  if (!m) return { m: 0, plus: 0, minus: 0, p: null, informative: false }
  const plus = nz.filter(d => d > 0).length
  const k = Math.min(plus, m - plus)
  let tail = 0
  for (let i = 0; i <= k; i++) tail += Math.exp(logFact(m) - logFact(i) - logFact(m - i) - m * Math.log(2))
  return { m, plus, minus: m - plus, p: Math.min(1, 2 * tail), informative: true }
}

// 给定场景实际涉及/预期的策略名集合，返回规范展示顺序；两臂 legacy/next 固定 ['legacy', 'next']。
export function canonicalStrategies(scenario: string, leverId: string, observed: string[]) {
  const set = new Set(observed.filter(Boolean))
  if (leverId === 'self-correction') return SELF_CORRECTION_STRATEGIES.filter(s => set.has(s))
  if (scenario === 'lever:best-of-n-curve' || [...set].some(s => /^n[1-4]$/.test(s))) {
    return ['n1', 'n2', 'n3', 'n4'].filter(s => set.has(s))
  }
  if (set.size === 0 || (set.size === 2 && set.has('legacy') && set.has('next'))) return ['legacy', 'next']
  if (set.size === 1 && (set.has('legacy') || set.has('next'))) return set.has('legacy') ? ['legacy'] : ['next']
  const canonical = ['legacy', 'next', ...SELF_CORRECTION_STRATEGIES, 'n1', 'n2', 'n3', 'n4']
  const ordered = [...canonical.filter(s => set.has(s)), ...[...set].filter(s => !canonical.includes(s))]
  return ordered
}

export function isTwoArmLegacyNext(strategies: string[]) {
  return strategies.length === 2 && strategies.includes('legacy') && strategies.includes('next')
}

// 生成按优先级排序的 [baseline, compare] 配对规格：第 0 项为场景主配对（summary/comparison 顶层字段引用）。
export function pairSpecsFor(scenario: string, leverId: string, strategies: string[]) {
  const has = s => strategies.includes(s)
  if (leverId === 'self-correction' || (has('feedback-refine') || has('direct')) && has('off')) {
    const preferred = [['direct', 'feedback-refine'], ['off', 'direct'], ['off', 'feedback-refine']]
    const present = preferred.filter(([a, b]) => has(a) && has(b))
    if (present.length) return present
  }
  if (strategies.length < 2) return []
  if (scenario === 'lever:best-of-n-curve' || strategies.some(s => /^n[1-4]$/.test(s))) {
    const base = has('n1') ? 'n1' : strategies[0]
    return strategies.filter(s => s !== base).map(s => [base, s])
  }
  if (strategies.length === 2) return [[strategies[0], strategies[1]]]
  return strategies.slice(1).map(s => [strategies[0], s])
}

export function pairBySeed(poolA: any[], poolB: any[]) {
  const aMap = new Map<number, any>(poolA.map(r => [Number(r.seed), r]))
  const bMap = new Map<number, any>(poolB.map(r => [Number(r.seed), r]))
  const seeds = [...aMap.keys()].filter(seed => bMap.has(seed)).sort((a, b) => a - b)
  return seeds.map(seed => [aMap.get(seed), bMap.get(seed)])
}

export function computePairStats(pairSpecs: string[][], armPool: Record<string, any[]>) {
  return pairSpecs.map(([a, b]) => {
    const pairs = pairBySeed(armPool[a] ?? [], armPool[b] ?? [])
    const left = pairs.map(p => p[0])
    const right = pairs.map(p => p[1])
    const mTask = mcnemarPaired(left.map(r => r.taskSuccess === true), right.map(r => r.taskSuccess === true))
    const mRework = mcnemarPaired(left.map(r => r.reworkAfterVerify === true), right.map(r => r.reworkAfterVerify === true))
    const tokLeft = left.reduce((s, r) => s + (Number(r.tokensTotal) || 0), 0) / (left.length || 1)
    const tokRight = right.reduce((s, r) => s + (Number(r.tokensTotal) || 0), 0) / (right.length || 1)
    const tokSign = signTestP(pairs.map(([l, r]) => (Number(r.tokensTotal) || 0) - (Number(l.tokensTotal) || 0)))
    return {
      name: `${a} vs ${b}`,
      baselineArm: a,
      compareArm: b,
      paired: pairs.length,
      baselineSuccessCount: left.filter(r => r.taskSuccess === true).length,
      compareSuccessCount: right.filter(r => r.taskSuccess === true).length,
      taskSuccessMcNemar: mTask,
      reworkMcNemar: mRework,
      tokensMeanDiffPct: relativeDiffPct(tokLeft, tokRight),
      tokensSignTest: tokSign,
    }
  })
}

export function armExtraMetrics(pool: any[]) {
  const n = pool.length
  const avg = key => n ? Number((pool.reduce((s, r) => s + (Number(r.mechanism?.[key]) || 0), 0) / n).toFixed(2)) : 0
  const hasMech = key => pool.some(r => r.mechanism && r.mechanism[key] !== undefined)
  return {
    otherRoleCallsMean: n ? Number((pool.reduce((s, r) => s + (Number(r.otherRoleCalls) || 0), 0) / n).toFixed(2)) : 0,
    otherRoleTokensMean: n ? Math.round(pool.reduce((s, r) => s + (Number(r.otherRoleTokens ?? r.usageByRole?.other?.tokensTotal) || 0), 0) / n) : 0,
    initialExternalPassRate: hasMech('initialExternalPass') ? `${pool.filter(r => r.mechanism?.initialExternalPass === true).length}/${n}` : null,
    finalExternalPassRate: hasMech('finalExternalPass') ? `${pool.filter(r => r.mechanism?.finalExternalPass === true).length}/${n}` : null,
    initialExternalPassWilson: hasMech('initialExternalPass') ? wilsonInterval(pool.filter(r => r.mechanism?.initialExternalPass === true).length, n) : null,
    finalExternalPassWilson: hasMech('finalExternalPass') ? wilsonInterval(pool.filter(r => r.mechanism?.finalExternalPass === true).length, n) : null,
    feedbackStepsMean: hasMech('feedbackSteps') ? avg('feedbackSteps') : null,
    feedbackTokensMean: hasMech('feedbackTokens') ? Math.round(avg('feedbackTokens')) : null,
    selfCorrectionExtraTokensMean: hasMech('selfCorrectionExtraTokens') ? Math.round(avg('selfCorrectionExtraTokens')) : null,
    selfCorrectionRoundsMean: hasMech('selfCorrectionRounds') ? avg('selfCorrectionRounds') : null,
    structuredFeedbackRate: hasMech('structuredFeedbackCount') ? `${pool.filter(r => Number(r.mechanism?.structuredFeedbackCount) > 0).length}/${n}` : null,
    bonCandidatesMean: hasMech('bonCandidateCount') ? avg('bonCandidateCount') : null,
  }
}
