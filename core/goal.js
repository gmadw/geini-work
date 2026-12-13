// 轻量目标对象：一个会话最多一个目标。模型只能"提议"终态，状态迁移由宿主结算；
// revision 是决策 epoch，写入用 CAS，用户/宿主的并发修改永远优先。

export const GOAL_STATUSES = ['active', 'paused', 'blocked', 'complete', 'budget_limited', 'usage_limited']
// 模型可以提议的状态：complete / blocked / paused。active 与两个 limited 态归宿主管。
export const MODEL_PROPOSABLE = new Set(['complete', 'blocked', 'paused'])

export function normalizeGoalBudget(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) {
    throw new Error(`目标预算必须是非负数（0 表示不限制），收到 "${value}"`)
  }
  return Math.floor(number)
}

export function createGoalState({ objective, maxTurns = 0, maxTokens = 0, now = Date.now() } = {}) {
  const text = String(objective ?? '').trim()
  if (!text) throw new Error('目标不能为空：请给出一个可验收的 objective')
  return {
    version: 1,
    objective: text.slice(0, 2000),
    status: 'active',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    turns: 0,
    tokens: 0,
    maxTurns: normalizeGoalBudget(maxTurns),
    maxTokens: normalizeGoalBudget(maxTokens),
    // 模型提议的终态：宿主在轮末结算，未结算前 status 保持不变。
    proposal: null,
    note: '',
  }
}

// 模型写入：只能改提议与备注。revision 给了就必须匹配，否则返回 stale 且一个字都不改。
export function proposeGoal(goal, { status, note, revision = null, now = Date.now() } = {}) {
  if (!goal) return { applied: false, reason: 'missing', goal }
  if (goal.status === 'complete') return { applied: false, reason: 'terminal', goal }
  if (revision !== null && revision !== undefined && Number(revision) !== goal.revision) {
    return { applied: false, reason: 'stale', goal }
  }
  const wanted = status === undefined || status === null ? null : String(status)
  if (wanted !== null && !MODEL_PROPOSABLE.has(wanted)) {
    return { applied: false, reason: 'host_only', goal }
  }
  const next = {
    ...goal,
    revision: goal.revision + 1,
    updatedAt: now,
  }
  if (wanted !== null) next.proposal = { status: wanted, at: now }
  if (note !== undefined && note !== null) next.note = String(note).slice(0, 2000)
  return { applied: true, reason: 'ok', goal: next }
}

// 宿主结算：只有这里能把 status 迁移到终态。verified === false 表示完成声明没过完成闸门。
export function settleGoal(goal, { verified = null, endReason = 'completed', now = Date.now() } = {}) {
  if (!goal) return { goal, changed: false, reason: 'missing' }
  const proposal = goal.proposal ?? null
  if (!proposal) {
    if (endReason === 'budget' && goal.status === 'active') {
      return { goal: { ...goal, status: 'budget_limited', revision: goal.revision + 1, updatedAt: now }, changed: true, reason: 'budget' }
    }
    return { goal, changed: false, reason: 'no_proposal' }
  }
  if (proposal.status === 'complete') {
    if (verified === false) {
      return {
        goal: {
          ...goal,
          proposal: null,
          note: '完成声明没有通过完成闸门：先跑验证，再重新提议。',
          revision: goal.revision + 1,
          updatedAt: now,
        },
        changed: true,
        reason: 'unverified',
      }
    }
    return {
      goal: { ...goal, status: 'complete', proposal: null, revision: goal.revision + 1, updatedAt: now },
      changed: true,
      reason: 'complete',
    }
  }
  if (proposal.status === 'blocked') {
    return {
      goal: { ...goal, status: 'blocked', proposal: null, revision: goal.revision + 1, updatedAt: now },
      changed: true,
      reason: 'blocked',
    }
  }
  return {
    goal: { ...goal, status: 'paused', proposal: null, revision: goal.revision + 1, updatedAt: now },
    changed: true,
    reason: 'paused',
  }
}

// 每轮记账：轮数与 token 都算预算，任一撞墙就转 budget_limited。
// 记账不推进 revision：它是宿主流水，不是"决策"，推进了会让模型每轮都拿到过期 epoch。
export function chargeGoalTurn(goal, { tokens = 0 } = {}) {
  if (!goal) return { goal, changed: false, reason: 'missing' }
  if (goal.status === 'complete') return { goal, changed: false, reason: 'terminal' }
  const turns = goal.turns + 1
  const used = goal.tokens + Math.max(0, Number(tokens) || 0)
  const over = (goal.maxTurns > 0 && turns >= goal.maxTurns) || (goal.maxTokens > 0 && used >= goal.maxTokens)
  const status = over ? 'budget_limited' : goal.status
  return {
    goal: {
      ...goal,
      turns,
      tokens: used,
      status,
    },
    changed: true,
    reason: over ? 'budget' : 'charge',
  }
}

// 账户配额耗尽时由宿主把目标转成 usage_limited：恢复时间到了再交还给 active。
export function markGoalUsageLimited(goal, { note = '', now = Date.now() } = {}) {
  if (!goal || goal.status === 'complete') return { goal, changed: false }
  return {
    goal: {
      ...goal,
      status: 'usage_limited',
      proposal: null,
      note: note || goal.note,
      revision: goal.revision + 1,
      updatedAt: now,
    },
    changed: true,
  }
}

// 配额恢复后把 usage_limited / blocked 交还给宿主继续跑：状态迁移只发生在宿主侧。
export function resumeGoal(goal, { now = Date.now() } = {}) {
  if (!goal) return { goal, changed: false }
  if (!['paused', 'blocked', 'usage_limited', 'budget_limited'].includes(goal.status)) {
    return { goal, changed: false }
  }
  return {
    goal: { ...goal, status: 'active', proposal: null, revision: goal.revision + 1, updatedAt: now },
    changed: true,
  }
}

// 账本与提示共用的单行视图：状态、轮次预算、最近一次备注。
export function goalSummary(goal) {
  if (!goal) return ''
  const turns = goal.maxTurns > 0 ? `${goal.turns}/${goal.maxTurns} 轮` : `${goal.turns} 轮`
  const budget = goal.maxTokens > 0 ? `，${goal.tokens}/${goal.maxTokens} tokens` : ''
  const note = goal.note ? `；备注：${goal.note}` : ''
  return `目标 [${goal.status}，${turns}${budget}]：${goal.objective}${note}`
}

export function goalView(goal) {
  if (!goal) return null
  return {
    objective: goal.objective,
    status: goal.status,
    revision: goal.revision,
    turns: goal.turns,
    tokens: goal.tokens,
    maxTurns: goal.maxTurns,
    maxTokens: goal.maxTokens,
    proposal: goal.proposal,
    note: goal.note,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  }
}

// 跨轮自动续跑：默认最多 20 轮，同时受 token / 墙钟预算约束，任一撞墙即收尾。
export const DEFAULT_GOAL_CONTINUES = 20

// 续不续只由宿主判定：目标是 active、上一轮正常收尾、没触发熔断、预算没花光。
// 返回 { continue, reason }，reason 直接进账本，事后能查"为什么停在这里"。
export function shouldContinueGoal({
  goal,
  lastTurn = null,
  breakerPaused = false,
  used = 0,
  maxContinues = DEFAULT_GOAL_CONTINUES,
  deadline = null,
  now = Date.now(),
} = {}) {
  if (!goal) return { continue: false, reason: 'no_goal' }
  if (goal.status !== 'active') return { continue: false, reason: `goal_${goal.status}` }
  if (breakerPaused) return { continue: false, reason: 'breaker_paused' }
  const endReason = lastTurn?.endReason ?? 'unknown'
  if (endReason !== 'completed') return { continue: false, reason: `turn_${endReason}` }
  if (used >= maxContinues) return { continue: false, reason: 'continuation_cap' }
  if (deadline !== null && Number(deadline) > 0 && now >= Number(deadline)) {
    return { continue: false, reason: 'deadline' }
  }
  return { continue: true, reason: 'continue' }
}

// 续跑提示刻意很短：目标与状态在 Goal get 里，上下文前缀保持稳定。
export function continuationPrompt({ index = 1, max = DEFAULT_GOAL_CONTINUES, goal = null } = {}) {
  return [
    `[harness] 自动续跑第 ${index}/${max} 轮：上一轮已正常收尾，但目标仍是 active。`,
    goal ? `目标：${goal.objective}` : '',
    '继续之前先调 Goal get 看持久真相，不要重复上一轮已经做过的事。',
    '认为目标已完成就用 Goal update 提议 complete（宿主按验证证据结算）；卡住了就提议 blocked 并写明缺什么。',
  ].filter(Boolean).join('\n')
}
