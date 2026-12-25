// 轮预算的三段式：80% / 95% 先预警，撞到“可用上限”才收尾。
// 之所以按可用上限算而不是硬上限：收尾请求本身也要花预算，10% 的 reserve
// 必须留在墙外；否则最后一把火会把预算烧光，连总结都发不出去。

export const BUDGET_WARN_LEVELS = [80, 95]
export const DEFAULT_WRAP_UP_RESERVE = 0.1

export function normalizeReserve(value, fallback = DEFAULT_WRAP_UP_RESERVE) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0 || number >= 1) return fallback
  return number
}

// 可用预算 = 硬上限扣掉收尾预留。至少留 1，避免极小预算被比例抹成 0。
export function usableBudget(limit, reserve = DEFAULT_WRAP_UP_RESERVE) {
  const total = Number(limit)
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.max(1, Math.floor(total * (1 - normalizeReserve(reserve))))
}

// 返回本次应该提醒的级别；同一面墙的同一级别只提醒一次。
// 已经越过 95% 时不再补发 80%：迟到的“开始收敛”只会增加噪音。
export function budgetPressure({ used = 0, limit = 0, reserve = DEFAULT_WRAP_UP_RESERVE, sent = [] }: any = {}) {
  const usable = usableBudget(limit, reserve)
  if (usable <= 0) return null
  const spent = Math.max(0, Number(used) || 0)
  const ratio = spent / usable
  const level = ratio >= 0.95 ? 95 : ratio >= 0.8 ? 80 : 0
  if (level === 0) return null
  if (sent.includes(level) || sent.includes(String(level))) return null
  return {
    level,
    ratio,
    used: spent,
    limit: usable,
    hardLimit: Number(limit),
    reserve: normalizeReserve(reserve),
  }
}

export function budgetWarningText({ wall = 'tokens', level = 80, used = 0, limit = 0, unit = '' }: any = {}) {
  const wallLabel = wall === 'time' ? '墙钟' : 'token'
  const suffix = unit ? ` ${unit}` : ''
  const action = Number(level) >= 95
    ? '只剩收尾空间：立即停止开新工作，先总结已完成、剩余事项和下一步。'
    : '开始收敛：优先完成当前步骤并记录证据，不要开新的长链路。'
  return `[harness] 预算预警（${level}%）：${wallLabel}已用 ${used}/${limit}${suffix}。${action}`
}

// 树级 token 预算：根会话持有一个 ledger，子代理与根共享 used。
// limit=0 表示不限；remaining 返回 Infinity，调用方不必到处判空。
export function createBudgetLedger(limit = 0) {
  const total = Number(limit)
  return {
    limit: Number.isFinite(total) && total > 0 ? Math.floor(total) : 0,
    used: 0,
    reserved: 0,
    spawned: 0,
  }
}

export function resetBudgetLedger(ledger, limit = 0) {
  if (!ledger) return createBudgetLedger(limit)
  const total = Number(limit)
  ledger.limit = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0
  ledger.used = 0
  ledger.reserved = 0
  ledger.spawned = 0
  return ledger
}

export function chargeBudgetLedger(ledger, tokens = 0) {
  if (!ledger) return 0
  const amount = Math.max(0, Number(tokens) || 0)
  if (amount > 0) ledger.used += amount
  return ledger.used
}

// 子代理启动时先占用一份额度，避免三个并行子代理在各自第一次响应前
// 都看到“根还有全额”，最后一起越过根上限。额度在子代理结束时释放；
// 实际消耗仍由 chargeBudgetLedger 记在 used 里。
export function reserveBudgetLedger(ledger, tokens = 0) {
  if (!ledger) return 0
  const amount = Math.max(0, Math.floor(Number(tokens) || 0))
  if (amount > 0) ledger.reserved = Math.max(0, Number(ledger.reserved) || 0) + amount
  return amount
}

export function releaseBudgetLedger(ledger, tokens = 0) {
  if (!ledger) return 0
  const amount = Math.max(0, Math.floor(Number(tokens) || 0))
  if (amount > 0) ledger.reserved = Math.max(0, (Number(ledger.reserved) || 0) - amount)
  return ledger.reserved
}

export function budgetLedgerRemaining(ledger) {
  if (!ledger || !(ledger.limit > 0)) return Infinity
  const used = Math.max(0, Number(ledger.used) || 0)
  const reserved = Math.max(0, Number(ledger.reserved) || 0)
  return Math.max(0, ledger.limit - used - reserved)
}
