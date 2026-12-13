// 度量 → 经验：只有跨会话、跨天反复出现的失败才配成为一条经验。
// 文案由模板生成，不含任何用户或助手原文；证据里只有会话 id、日期和计数。

import { dayIndex, round } from './util.js'
import { isDenial } from './digest.js'

export const LESSON_DEFAULTS = {
  minOccurrences: 3,
  minSessions: 2,
  minDays: 2,
  minTurns: 20,
  maxLessons: 8,
}

// events(turn) 返回这条规则在该轮里观察到的事件；subject 用来把一条规则拆成多条（如按错误类别）。
export const LESSON_RULES = [
  {
    id: 'edit-without-read',
    metric: 'edit_without_read_rate',
    events: turn => (turn.editWithoutRead > 0 ? [{ count: turn.editWithoutRead }] : []),
    rule: () => 'Edit/Write 之前先 Read 同一个文件：失败集中在没读过的文件上',
  },
  {
    id: 'stall',
    metric: 'stall_rate',
    events: turn => (turn.endReason === 'stalled' ? [{ count: 1 }] : []),
    rule: () => '同一轮里原样重复同一个工具调用不会有进展：先读现状、换方法，不要重试同一个动作',
  },
  {
    id: 'round-cap',
    metric: 'round_cap_rate',
    events: turn => (turn.endReason === 'round_cap' ? [{ count: 1 }] : []),
    rule: () => '任务容易撞 40 轮上限：把大任务拆成能验证的小步，别在一轮里反复试',
  },
  {
    id: 'sig',
    metric: 'tool_error_rate',
    events: turn =>
      turn.calls
        .filter(call => !call.ok && call.errorClass && call.errorClass !== 'unknown')
        .map(call => ({ subject: call.errorClass, count: 1 })),
    rule: subject => `反复出现 ${subject} 类失败：执行前先确认路径、权限和前置条件`,
  },
  {
    id: 'denied',
    metric: 'denial_rate',
    events: turn =>
      turn.calls.filter(call => isDenial(call.blockedBy)).map(call => ({ subject: call.name, count: 1 })),
    rule: subject => `${subject} 经常被拒绝或拦截：先说明要改什么并取得同意，或先用只读检查确认`,
  },
  {
    id: 'verb-fail',
    metric: 'tool_error_rate',
    minOccurrences: 4,
    minRate: 0.25,
    occurrenceOf: acc => acc.failures,
    events: turn => turn.calls.filter(call => call.verb).map(call => ({ subject: call.verb, count: 1, failed: !call.ok })),
    rule: subject => `命令 ${subject} 失败率偏高：先确认它在这个环境里可用，再把它写进流程`,
  },
]

function turnsOf(digests) {
  return digests
    .filter(digest => digest.ledger)
    .flatMap(digest => digest.turns.map(turn => ({ ...turn, session: digest.session })))
}

function accumulate(turns) {
  const groups = new Map()
  for (const turn of turns) {
    for (const rule of LESSON_RULES) {
      for (const event of rule.events(turn)) {
        const id = event.subject ? `${rule.id}:${event.subject}` : rule.id
        const acc = groups.get(id) ?? {
          rule,
          subject: event.subject ?? '',
          occurrences: 0,
          calls: 0,
          failures: 0,
          sessions: new Set(),
          days: new Set(),
          firstTs: '',
          lastTs: '',
          examples: [],
        }
        acc.occurrences += event.count ?? 1
        if (event.failed !== undefined) {
          acc.calls += 1
          if (event.failed) acc.failures += 1
        }
        acc.sessions.add(turn.session)
        if (turn.day) acc.days.add(turn.day)
        if (turn.ts) {
          if (!acc.firstTs || turn.ts < acc.firstTs) acc.firstTs = turn.ts
          if (!acc.lastTs || turn.ts > acc.lastTs) acc.lastTs = turn.ts
        }
        if (acc.examples.length < 3) acc.examples.push({ session: turn.session, turn: turn.turn })
        groups.set(id, acc)
      }
    }
  }
  return groups
}

export function renderLessonLine(lesson) {
  return `- ${lesson.rule}（证据：${lesson.evidence.occurrences} 次 / ${lesson.evidence.sessionCount} 个会话）`
}

export function distillLessons(digests, options = {}) {
  const { now = 0, ...thresholds } = { ...LESSON_DEFAULTS, ...options }
  const turns = turnsOf(digests)
  // 样本太少时任何"规律"都是巧合：宁可不产出，也不要往提示里塞噪声。
  if (turns.length < thresholds.minTurns) return []

  const lessons = []
  for (const [id, acc] of accumulate(turns)) {
    const rule = acc.rule
    const occurrences = rule.occurrenceOf ? rule.occurrenceOf(acc) : acc.occurrences
    if (occurrences < (rule.minOccurrences ?? thresholds.minOccurrences)) continue
    if (acc.sessions.size < thresholds.minSessions) continue
    if (acc.days.size < thresholds.minDays) continue
    if (rule.minRate !== undefined && (acc.calls === 0 || acc.failures / acc.calls < rule.minRate)) continue

    const reference = now > 0 ? dayIndex(now) : dayIndex(acc.lastTs)
    const age = reference === null ? 0 : Math.max(0, reference - (dayIndex(acc.lastTs) ?? reference))
    const recency = 0.5 ** (age / 30)
    const confidence = round(
      Math.min(
        1,
        0.5 * Math.min(1, occurrences / (2 * (rule.minOccurrences ?? thresholds.minOccurrences))) +
          0.5 * Math.min(1, acc.sessions.size / (2 * thresholds.minSessions)),
      ),
      3,
    )
    lessons.push({
      id,
      rule: rule.rule(acc.subject),
      metric: rule.metric,
      inject: rule.inject !== false,
      evidence: {
        occurrences,
        sessions: [...acc.sessions].sort().slice(0, 5),
        sessionCount: acc.sessions.size,
        days: [...acc.days].sort().slice(0, 5),
        dayCount: acc.days.size,
        firstTs: acc.firstTs,
        lastTs: acc.lastTs,
        examples: acc.examples,
      },
      confidence,
      strength: round(occurrences * acc.sessions.size * recency, 6),
      chars: 0,
    })
  }

  lessons.sort((left, right) => right.strength - left.strength || left.id.localeCompare(right.id))
  const picked = lessons.slice(0, thresholds.maxLessons)
  for (const lesson of picked) lesson.chars = renderLessonLine(lesson).length
  return picked
}

export function lessonsForInjection(
  lessons,
  { suppressed = [], inMemory = [], budgetChars = 600, maxLessons = 5, minConfidence = 0.6 } = {},
) {
  const blocked = new Set(suppressed)
  const known = new Set(inMemory)
  const selected = []
  const dropped = []
  let chars = 0

  for (const lesson of lessons) {
    if (lesson.inject === false) continue
    if (blocked.has(lesson.id)) {
      dropped.push({ id: lesson.id, reason: 'suppressed' })
      continue
    }
    if (known.has(lesson.id)) {
      dropped.push({ id: lesson.id, reason: 'in-memory' })
      continue
    }
    if (lesson.confidence < minConfidence) {
      dropped.push({ id: lesson.id, reason: 'weak' })
      continue
    }
    if (selected.length >= maxLessons) {
      dropped.push({ id: lesson.id, reason: 'low-score' })
      continue
    }
    const line = renderLessonLine(lesson)
    if (chars + line.length > budgetChars) {
      dropped.push({ id: lesson.id, reason: 'budget' })
      continue
    }
    selected.push(lesson)
    chars += line.length
  }

  return { selected, dropped, chars }
}
