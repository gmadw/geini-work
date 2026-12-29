// Phase 3 A/B 配对统计（纯函数）：
// - 二值结果用按 seed 配对的精确 McNemar 检验（不一致对的 Binomial(n, 0.5) 双侧检验），替代误把两臂当独立样本的 Fisher；
// - 零不一致对明确返回 informative=false、p=null（没有判别信息不等于证明“无差异”）；
// - 多重比较用 Holm 校正控制族错误率；基线均值为 0 时变化率返回 null，绝不产生 NaN/Infinity。

const Z_95 = 1.959963984540054

function logFactorial(n) {
  let sum = 0
  for (let i = 2; i <= n; i++) sum += Math.log(i)
  return sum
}

function logBinomial(n, k) {
  if (k < 0 || k > n) return -Infinity
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k)
}

export function mcnemarExactP(onlyNext, onlyLegacy) {
  const b = Math.max(0, Math.floor(Number(onlyNext) || 0))
  const c = Math.max(0, Math.floor(Number(onlyLegacy) || 0))
  const n = b + c
  if (n === 0) return { n: 0, p: null }
  const k = Math.min(b, c)
  let tail = 0
  for (let i = 0; i <= k; i++) {
    tail += Math.exp(logBinomial(n, i) - n * Math.LN2)
  }
  return { n, p: Math.min(1, 2 * tail) }
}

// 配对二值数据汇总与精确 McNemar 检验；legacyFlags/nextFlags 必须已按 seed 一一对齐。
export function mcnemarPaired(legacyFlags, nextFlags) {
  const length = Math.min(legacyFlags?.length ?? 0, nextFlags?.length ?? 0)
  let bothTrue = 0
  let bothFalse = 0
  let onlyLegacy = 0
  let onlyNext = 0
  for (let i = 0; i < length; i++) {
    const left = legacyFlags[i] === true
    const right = nextFlags[i] === true
    if (left && right) bothTrue += 1
    else if (!left && !right) bothFalse += 1
    else if (left) onlyLegacy += 1
    else onlyNext += 1
  }
  const discordant = onlyLegacy + onlyNext
  const { p } = mcnemarExactP(onlyNext, onlyLegacy)
  const legacySuccesses = bothTrue + onlyLegacy
  const nextSuccesses = bothTrue + onlyNext
  const diff = length > 0 ? (nextSuccesses - legacySuccesses) / length : null
  // 配对差 Wald 正态近似标准误 sqrt((b+c)/n^2)，仅作区间参考，显著性结论以精确 McNemar 为准。
  const se = length > 0 ? Math.sqrt(discordant / (length * length)) : null
  const ci = diff !== null && se !== null
    ? { low: Math.max(-1, diff - Z_95 * se), high: Math.min(1, diff + Z_95 * se), method: 'paired-wald-normal-approx' }
    : { low: null, high: null, method: 'paired-wald-normal-approx' }
  return {
    pairs: length,
    legacySuccesses,
    nextSuccesses,
    bothTrue,
    bothFalse,
    onlyLegacy,
    onlyNext,
    discordant,
    informative: discordant > 0,
    p: discordant > 0 ? p : null,
    diff,
    ciLow: ci.low,
    ciHigh: ci.high,
    ci,
    note: length === 0
      ? '无有效配对样本，不能下统计结论'
      : discordant === 0
        ? `两臂在全部 ${length} 个配对 seed 上结果完全一致（0 个不一致对），McNemar 无判别信息，不等于证明两臂等价`
        : null,
  }
}

export function wilsonInterval(successes, n, z = Z_95) {
  const count = Math.max(0, Math.floor(Number(successes) || 0))
  const total = Math.max(0, Math.floor(Number(n) || 0))
  if (total === 0) return { successes: count, n: 0, rate: null, low: null, high: null }
  const p = Math.min(1, count / total)
  const z2 = z * z
  const denominator = 1 + z2 / total
  const center = (p + z2 / (2 * total)) / denominator
  const half = (z / denominator) * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)
  return {
    successes: count,
    n: total,
    rate: p,
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
  }
}

// null / undefined / 空串 / 布尔值在 JS 里经 Number() 会强转成 0 或 1，必须先排除，否则会污染 Holm 排序与区间渲染。
function isNumericValue(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return false
  return Number.isFinite(Number(value))
}

// Holm–Bonferroni 逐步校正：保持输入顺序返回校正后 p 值；非数值/null 输入保持 null 且不占用校正族名额。
export function holmAdjust(pValues) {
  const source = Array.isArray(pValues) ? pValues : []
  const items = source
    .map((value, index) => ({ index, p: isNumericValue(value) ? Number(value) : null }))
    .filter(item => item.p !== null && item.p >= 0)
    .sort((left, right) => left.p - right.p || left.index - right.index)
  const out = new Array(source.length).fill(null)
  const m = items.length
  let running = 0
  for (let i = 0; i < m; i++) {
    const adjusted = Math.min(1, (m - i) * items[i].p)
    running = Math.max(running, adjusted)
    out[items[i].index] = Math.min(1, running)
  }
  return out
}

// 均值变化百分比：基线为 0、负值或无有效样本时返回 null（渲染层负责写成 n/a，绝不输出非有限百分比）。
export function relativeDiffPct(legacyMean, nextMean) {
  if (!isNumericValue(legacyMean) || !isNumericValue(nextMean)) return null
  const base = Number(legacyMean)
  const next = Number(nextMean)
  if (base <= 0) return null
  const value = ((next - base) / base) * 100
  return Number.isFinite(value) ? value : null
}

export function formatPercentRate(rate, digits = 1) {
  return isNumericValue(rate) ? `${(Number(rate) * 100).toFixed(digits)}%` : 'n/a'
}

export function formatPValue(p) {
  if (!isNumericValue(p)) return 'n/a（无判别信息）'
  const num = Number(p)
  if (num < 0.001) return num.toExponential(2)
  return num.toFixed(4)
}
