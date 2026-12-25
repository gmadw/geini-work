// 指标定义与窗口比较：一条规则"哪个方向算变好"只在这里定义一次，
// 报告、趋势和效果判定共用同一套口径。

import { percentile, round } from './util.ts'
import { isDenial } from './digest.ts'

export const METRICS = {
  rounds_per_turn: { label: '轮/回合', better: 'lower' },
  tokens_per_turn: { label: 'tokens/回合', better: 'lower' },
  tool_error_rate: { label: '工具错误率', better: 'lower' },
  denial_rate: { label: '拒绝/拦截率', better: 'lower' },
  duplicate_call_rate: { label: '重复调用率', better: 'lower' },
  edit_without_read_rate: { label: 'Edit 未先 Read 率', better: 'lower' },
  stall_rate: { label: '原地打转率', better: 'lower' },
  round_cap_rate: { label: '超轮次率', better: 'lower' },
  compaction_rate: { label: '压缩率', better: 'lower' },
}

export function metricOf(turn, key) {
  const calls = turn.calls ?? []
  const failed = calls.filter(call => !call.ok).length
  switch (key) {
    case 'rounds_per_turn':
      return { num: turn.rounds ?? 0, den: 1 }
    case 'tokens_per_turn':
      return { num: turn.usage?.total ?? 0, den: turn.usage?.known ? 1 : 0 }
    case 'tool_error_rate':
      return { num: failed, den: calls.length }
    case 'denial_rate':
      return { num: calls.filter(call => isDenial(call.blockedBy)).length, den: calls.length }
    case 'duplicate_call_rate':
      return { num: turn.duplicates ?? 0, den: calls.length }
    case 'edit_without_read_rate':
      return {
        num: turn.editWithoutRead ?? 0,
        den: calls.filter(call => call.name === 'Edit' || call.name === 'Write').length,
      }
    case 'stall_rate':
      return { num: turn.endReason === 'stalled' ? 1 : 0, den: 1 }
    case 'round_cap_rate':
      return { num: turn.endReason === 'round_cap' ? 1 : 0, den: 1 }
    case 'compaction_rate':
      return { num: turn.compactions > 0 ? 1 : 0, den: 1 }
    default:
      return { num: 0, den: 0 }
  }
}

export function stats(values) {
  const list = values.filter(value => Number.isFinite(value))
  if (list.length === 0) return { mean: 0, p50: 0, p90: 0 }
  const total = list.reduce((sum, value) => sum + value, 0)
  return {
    mean: round(total / list.length, 3),
    p50: round(percentile(list, 50), 3),
    p90: round(percentile(list, 90), 3),
  }
}

export function countBy(items, keyOf) {
  const map = new Map()
  for (const item of items) {
    const key = keyOf(item)
    if (!key) continue
    map.set(key, (map.get(key) ?? 0) + 1)
  }
  return map
}

export function topOf(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }))
}

export function windowValue(turns, key) {
  let num = 0
  let den = 0
  for (const turn of turns) {
    const part = metricOf(turn, key)
    num += part.num
    den += part.den
  }
  return { num, den, value: den > 0 ? round(num / den, 6) : null }
}

export function compareWindows(recent, prior, { minTurns = 5 }: any = {}) {
  return Object.entries(METRICS).map(([key, meta]) => {
    const left = windowValue(recent, key)
    const right = windowValue(prior, key)
    const base = {
      key,
      label: meta.label,
      recent: left.value,
      prior: right.value,
      recentTurns: recent.length,
      priorTurns: prior.length,
    }
    if (left.value === null || right.value === null || recent.length < minTurns || prior.length < minTurns) {
      return { ...base, delta: null, direction: 'unknown' }
    }
    const delta = round(left.value - right.value, 6)
    const relative = right.value === 0 ? null : Math.abs(delta) / right.value
    // 10% 以内的波动当持平：否则噪声会被读成"变好/变差"。
    if (relative === null || relative < 0.1) return { ...base, delta, direction: 'flat' }
    const improved = meta.better === 'lower' ? delta < 0 : delta > 0
    return { ...base, delta, direction: improved ? 'better' : 'worse' }
  })
}
