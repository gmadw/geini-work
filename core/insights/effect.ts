// 闭环的最后一环：一条经验注入之后，它针对的失败有没有真的变少。
// 纯本地计算，不发任何请求；样本不足就老实说 unknown，不给假结论。

import { METRICS, metricOf } from './metrics.ts'
import { round } from './util.ts'

function side(turns, metric) {
  let num = 0
  let den = 0
  for (const turn of turns) {
    const part = metricOf(turn, metric)
    num += part.num
    den += part.den
  }
  return { turns: turns.length, num, den, value: den > 0 ? round(num / den, 6) : null }
}

function timeline(digests) {
  return digests
    .filter(digest => digest.ledger)
    .flatMap(digest => digest.turns.map(turn => ({ ...turn, session: digest.session })))
    .filter(turn => turn.ts)
    .sort((left, right) => left.ts.localeCompare(right.ts))
}

export function lessonEffect(digests, lesson, { minTurns = 20 }: any = {}) {
  const turns = timeline(digests)
  const first = turns.find(turn => (turn.lessons ?? []).includes(lesson.id))
  const metric = lesson.metric
  if (!first) {
    return {
      id: lesson.id,
      metric,
      firstInjectedTs: '',
      before: side([], metric),
      after: side([], metric),
      delta: null,
      verdict: 'unknown',
    }
  }

  const before = side(turns.filter(turn => turn.ts < first.ts), metric)
  const after = side(turns.filter(turn => turn.ts >= first.ts), metric)
  const better = METRICS[metric]?.better ?? 'lower'
  let delta = null
  let verdict = 'unknown'

  if (before.turns >= minTurns && after.turns >= minTurns && before.value !== null && after.value !== null) {
    delta = round(after.value - before.value, 6)
    const relative = before.value === 0 ? null : Math.abs(delta) / before.value
    if (relative === null || relative < 0.1) verdict = 'flat'
    else verdict = (better === 'lower' ? delta < 0 : delta > 0) ? 'helped' : 'hurt'
  }

  return { id: lesson.id, metric, firstInjectedTs: first.ts, before, after, delta, verdict }
}

export function measureEffects(digests, lessons, options = {}) {
  return lessons.map(lesson => lessonEffect(digests, lesson, options))
}
