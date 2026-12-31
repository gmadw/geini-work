// 轻量目标对象：一个会话最多一个目标。模型只能"提议"终态，状态迁移由宿主结算；
// revision 是决策 epoch，写入用 CAS，用户/宿主的并发修改永远优先。

import { t } from './i18n.ts'

export const GOAL_STATUSES = ['active', 'paused', 'blocked', 'complete', 'budget_limited', 'usage_limited']
// 模型可以提议的状态：complete / blocked / paused。active 与两个 limited 态归宿主管。
export const MODEL_PROPOSABLE = new Set(['complete', 'blocked', 'paused'])

// 健康阈值：空回复 / 执行失败连续三次，或同一个 blocker 连续提三次，才允许把目标标成 blocked。
// 一次“被构建阻塞”不该结束目标；反过来，模型也不能用空回复把 20 轮续跑额度耗光。
export const GOAL_EMPTY_BLOCK_AT = 3
export const GOAL_FAILED_BLOCK_AT = 3
export const GOAL_BLOCKED_AUDIT_AT = 3

export function normalizeGoalBudget(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) {
    throw new Error(`目标预算必须是非负数（0 表示不限制），收到 "${value}"`)
  }
  return Math.floor(number)
}

export function createGoalState({ objective, maxTurns = 0, maxTokens = 0, now = Date.now() }: any = {}) {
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
    // 目标健康度：区分"空转/失败"和"合法等待"，并给 blocked 提议一个连续审计门槛。
    emptyTurns: 0,
    failedTurns: 0,
    blockedStreak: 0,
    lastBlocker: '',
    maxTurns: normalizeGoalBudget(maxTurns),
    maxTokens: normalizeGoalBudget(maxTokens),
    // 模型提议的终态：宿主在轮末结算，未结算前 status 保持不变。
    proposal: null,
    note: '',
  }
}

// 模型写入：只能改提议与备注。revision 给了就必须匹配，否则返回 stale 且一个字都不改。
export function proposeGoal(goal, { status, note, revision = null, now = Date.now() }: any = {}) {
  if (!goal) return { applied: false, reason: 'missing', goal }
  if (goal.status === 'complete') return { applied: false, reason: 'terminal', goal }
  // 非 active 目标上的提议永远不会被 settleGoal 结算：先让宿主恢复或清理，别制造孤立 proposal。
  if (goal.status !== 'active') return { applied: false, reason: `goal_${goal.status}`, goal }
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
  if (wanted !== null) {
    // note 既写进 goal.note（给下一轮提示），也留在 proposal 上：结算时要靠它区分“同一个 blocker”还是换了一个。
    next.proposal = { status: wanted, at: now }
    if (note !== undefined && note !== null) next.proposal.note = String(note).slice(0, 2000)
  }
  if (note !== undefined && note !== null) next.note = String(note).slice(0, 2000)
  return { applied: true, reason: 'ok', goal: next }
}

// 宿主结算：只有这里能把 status 迁移到终态。verified === false 表示完成声明没过完成闸门。
// empty / failed 由宿主按轮次事实传入；waiting 是"在等一个真实 handle"，不计入空转与失败。
// budgetExceeded 由宿主用同一轮 chargeGoalTurn 的结果传入：先结算模型提议，再按撞墙兜底，
// 否则"最后一轮恰好完成并验证"的提议会被 budget_limited 直接吞掉。
export function settleGoal(goal, {
  verified = null,
  endReason = 'completed',
  empty = false,
  failed = false,
  budgetExceeded = false,
  now = Date.now(),
}: any = {}) {
  if (!goal) return { goal, changed: false, reason: 'missing' }
  if (goal.status !== 'active') return { goal, changed: false, reason: `goal_${goal.status}` }

  const limitNow = budgetExceeded === true || endReason === 'budget'
  const proposal = goal.proposal ?? null
  const waiting = endReason === 'waiting'
  let emptyTurns = goal.emptyTurns ?? 0
  let failedTurns = goal.failedTurns ?? 0
  let blockedStreak = goal.blockedStreak ?? 0
  let lastBlocker = goal.lastBlocker ?? ''

  if (waiting) {
    // 合法等待会重置失败计数：构建 / 后台命令正在跑，不能因为连续等两次就被熔断。
    emptyTurns = 0
    failedTurns = 0
    blockedStreak = 0
    lastBlocker = ''
  } else if (empty) {
    emptyTurns += 1
    failedTurns = 0
  } else if (failed) {
    failedTurns += 1
    emptyTurns = 0
  } else if (endReason === 'completed') {
    emptyTurns = 0
    failedTurns = 0
  }

  // blocked 提议要同一个 blocker 连续三次才生效：第一次遇到阻塞往往只是还没查到证据。
  let blockerAudit = null
  if (proposal?.status === 'blocked') {
    // 模型第二次可以省略 note；沿用上一轮的 lastBlocker，避免审计提示覆盖原始 blocker 后无法续算。
    const blocker = normalizeBlocker(proposal.note || goal.lastBlocker || goal.note)
    if (blocker === lastBlocker) blockedStreak += 1
    else {
      blockedStreak = 1
      lastBlocker = blocker
    }
    blockerAudit = { blocker, streak: blockedStreak, threshold: GOAL_BLOCKED_AUDIT_AT }
  } else if (!waiting) {
    blockedStreak = 0
    lastBlocker = ''
  }

  const health = { emptyTurns, failedTurns, blockedStreak, lastBlocker }

  if (emptyTurns >= GOAL_EMPTY_BLOCK_AT) {
    return {
      goal: {
        ...goal,
        ...health,
        status: 'blocked',
        proposal: null,
        note: `连续 ${GOAL_EMPTY_BLOCK_AT} 轮空回复（既没有文字也没有工具调用），宿主已阻塞目标：先说明还缺什么证据，或是否在等某个 handle。`,
        revision: goal.revision + 1,
        updatedAt: now,
      },
      changed: true,
      reason: 'empty_blocked',
    }
  }
  if (failedTurns >= GOAL_FAILED_BLOCK_AT) {
    return {
      goal: {
        ...goal,
        ...health,
        status: 'blocked',
        proposal: null,
        note: `连续 ${GOAL_FAILED_BLOCK_AT} 轮执行失败，宿主已阻塞目标：先说明还缺什么证据，或是否在等某个 handle。`,
        revision: goal.revision + 1,
        updatedAt: now,
      },
      changed: true,
      reason: 'failed_blocked',
    }
  }

  if (!proposal) {
    if (limitNow) {
      return {
        goal: { ...goal, ...health, status: 'budget_limited', revision: goal.revision + 1, updatedAt: now },
        changed: true,
        reason: 'budget',
      }
    }
    const changed = healthChanged(goal, health)
    return { goal: changed ? { ...goal, ...health, updatedAt: now } : goal, changed, reason: changed ? 'health' : 'no_proposal' }
  }

  if (proposal.status === 'complete') {
    if (verified === false) {
      return {
        goal: {
          ...goal,
          ...health,
          status: limitNow ? 'budget_limited' : goal.status,
          emptyTurns: 0,
          failedTurns: 0,
          blockedStreak: 0,
          lastBlocker: '',
          proposal: null,
          note: limitNow
            ? '完成声明没有通过完成闸门，且目标预算已用尽：先跑验证，再重新提议。'
            : '完成声明没有通过完成闸门：先跑验证，再重新提议。',
          revision: goal.revision + 1,
          updatedAt: now,
        },
        changed: true,
        reason: 'unverified',
      }
    }
    return {
      goal: {
        ...goal,
        ...health,
        status: 'complete',
        proposal: null,
        revision: goal.revision + 1,
        updatedAt: now,
      },
      changed: true,
      reason: 'complete',
    }
  }
  if (proposal.status === 'blocked') {
    if (blockedStreak < GOAL_BLOCKED_AUDIT_AT) {
      return {
        goal: {
          ...goal,
          ...health,
          status: limitNow ? 'budget_limited' : goal.status,
          proposal: null,
          note:
            `阻塞提议未通过审计（${blockedStreak}/${GOAL_BLOCKED_AUDIT_AT}）：同一个 blocker 需要连续 ${GOAL_BLOCKED_AUDIT_AT} 轮。` +
            '还缺什么证据？是否在等某个 handle？如果确实在等，明确说明等待对象；宿主会把这一轮记为 waiting，而不是空转。' +
            (limitNow ? '目标预算已用尽。' : ''),
          revision: goal.revision + 1,
          updatedAt: now,
        },
        changed: true,
        reason: 'blocked_audit',
        blockerAudit,
      }
    }
    return {
      goal: {
        ...goal,
        ...health,
        status: 'blocked',
        proposal: null,
        note: `阻塞已确认（连续 ${GOAL_BLOCKED_AUDIT_AT} 轮同一 blocker）：${lastBlocker}`,
        revision: goal.revision + 1,
        updatedAt: now,
      },
      changed: true,
      reason: 'blocked',
      blockerAudit,
    }
  }
  return {
    goal: {
      ...goal,
      ...health,
      status: 'paused',
      proposal: null,
      revision: goal.revision + 1,
      updatedAt: now,
    },
    changed: true,
    reason: 'paused',
  }
}

function normalizeBlocker(note) {
  return String(note ?? '').replace(/\s+/g, ' ').trim() || '(未说明)'
}

function healthChanged(goal, health) {
  return (
    (goal.emptyTurns ?? 0) !== health.emptyTurns ||
    (goal.failedTurns ?? 0) !== health.failedTurns ||
    (goal.blockedStreak ?? 0) !== health.blockedStreak ||
    (goal.lastBlocker ?? '') !== health.lastBlocker
  )
}

// 每轮记账：轮数与 token 都算预算。
// 记账不推进 revision：它是宿主流水，不是"决策"，推进了会让模型每轮都拿到过期 epoch。
// deferLimit 让调用方先拿到 over 事实去结算模型提议，再由 settleGoal 决定是否转 budget_limited；
// 非 active 的状态也不会被记账顺手覆盖（paused/blocked/usage_limited 是明确状态）。
export function chargeGoalTurn(goal, { tokens = 0, deferLimit = false }: any = {}) {
  if (!goal) return { goal, changed: false, reason: 'missing', over: false }
  if (goal.status === 'complete') return { goal, changed: false, reason: 'terminal', over: false }
  const turns = goal.turns + 1
  const used = goal.tokens + Math.max(0, Number(tokens) || 0)
  const over = (goal.maxTurns > 0 && turns >= goal.maxTurns) || (goal.maxTokens > 0 && used >= goal.maxTokens)
  const status = over && !deferLimit && goal.status === 'active' ? 'budget_limited' : goal.status
  return {
    goal: {
      ...goal,
      turns,
      tokens: used,
      status,
    },
    changed: true,
    reason: over ? 'budget' : 'charge',
    over,
  }
}

// 账户配额耗尽时由宿主把目标转成 usage_limited：恢复时间到了再交还给 active。
export function markGoalUsageLimited(goal, { note = '', now = Date.now() }: any = {}) {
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
export function resumeGoal(goal, { now = Date.now() }: any = {}) {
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
  const count = goal.maxTurns > 0 ? `${goal.turns}/${goal.maxTurns}` : String(goal.turns)
  const turns = t('{turns} 轮', { turns: count })
  const budget = goal.maxTokens > 0 ? t('，{tokens}/{max} tokens', { tokens: goal.tokens, max: goal.maxTokens }) : ''
  const note = goal.note ? t('；备注：{note}', { note: goal.note }) : ''
  // 健康度只在非零时出现：正常目标不该被一串 0/3 噪音淹没。
  const health = [
    goal.emptyTurns > 0 ? t('空转 {n}/{max}', { n: goal.emptyTurns, max: GOAL_EMPTY_BLOCK_AT }) : '',
    goal.failedTurns > 0 ? t('失败 {n}/{max}', { n: goal.failedTurns, max: GOAL_FAILED_BLOCK_AT }) : '',
    goal.blockedStreak > 0 ? t('阻塞审计 {n}/{max}', { n: goal.blockedStreak, max: GOAL_BLOCKED_AUDIT_AT }) : '',
  ].filter(Boolean).join(t('，'))
  const healthText = health ? t('；{text}', { text: health }) : ''
  return t('目标 [{status}，{turns}{budget}{health}]：{objective}{note}', {
    status: goal.status,
    turns,
    budget,
    health: healthText,
    objective: goal.objective,
    note,
  })
}

export function goalView(goal) {
  if (!goal) return null
  return {
    objective: goal.objective,
    status: goal.status,
    revision: goal.revision,
    turns: goal.turns,
    tokens: goal.tokens,
    emptyTurns: goal.emptyTurns ?? 0,
    failedTurns: goal.failedTurns ?? 0,
    blockedStreak: goal.blockedStreak ?? 0,
    lastBlocker: goal.lastBlocker ?? '',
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
}: any = {}) {
  if (!goal) return { continue: false, reason: 'no_goal' }
  if (goal.status !== 'active') return { continue: false, reason: `goal_${goal.status}` }
  if (breakerPaused) return { continue: false, reason: 'breaker_paused' }
  const endReason = lastTurn?.endReason ?? 'unknown'
  // waiting 是宿主认证过的“在等真实 handle”：它不消耗空转/失败额度，也不该被当作普通未完成轮次拒绝。
  if (endReason !== 'completed' && endReason !== 'waiting') {
    return { continue: false, reason: `turn_${endReason}` }
  }
  if (used >= maxContinues) return { continue: false, reason: 'continuation_cap' }
  if (deadline !== null && Number(deadline) > 0 && now >= Number(deadline)) {
    return { continue: false, reason: 'deadline' }
  }
  return { continue: true, reason: endReason === 'waiting' ? 'continue_waiting' : 'continue' }
}

// 续跑提示刻意很短：目标与状态在 Goal get 里，上下文前缀保持稳定。
// 明确把“等待”与“阻塞”分开：前者是合法状态，后者要过连续三轮审计。
export function continuationPrompt({ index = 1, max = DEFAULT_GOAL_CONTINUES, goal = null }: any = {}) {
  return [
    `[harness] 自动续跑第 ${index}/${max} 轮：上一轮已正常收尾，但目标仍是 active。`,
    goal ? `目标：${goal.objective}` : '',
    '继续之前先调 Goal get 看持久真相，不要重复上一轮已经做过的事。',
    '认为目标已完成就用 Goal update 提议 complete（宿主按验证证据结算）；确实在等构建 / 后台命令 / 外部 handle，就明确说明在等什么，宿主会把这一轮记为 waiting。',
    '只有连续三轮同一个 blocker 才会真正 blocked；前两次请补充证据或说明还在等什么，不要重复提交同一个阻塞提议。',
  ].filter(Boolean).join('\n')
}
