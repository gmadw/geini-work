// AI生成
// 单会话账本 → SessionDigest：可缓存、可跨会话聚合的中间产物。
// 只保留计数与结构化 token：prompt、助手原文、工具原始入参、错误原文一律不进 digest。

import { groupTurns, sumUsage, sumCost } from '../ledger.ts'
import { bucketKey, commandVerb, inferBlockedBy, relativeTarget, stableKey } from './util.ts'
import { classifyError, errorSignature } from './signatures.ts'
import { distillSessionRepairs } from './repairs.ts'

export const DIGEST_VERSION = 3

const WRITE_TOOLS = new Set(['Edit', 'Write'])
const READ_TOOL = 'Read'
const DENIAL_REASONS = new Set(['permission', 'hook', 'hook_ask', 'plan', 'not_allowed', 'sandbox'])

export function isDenial(blockedBy) {
  return DENIAL_REASONS.has(blockedBy)
}

function turnTimestamp(turn) {
  if (typeof turn.start?.ts === 'string') return turn.start.ts
  for (const event of turn.events ?? []) {
    if (typeof event?.ts === 'string') return event.ts
  }
  return ''
}

function summarizeCalls(turn, workspace) {
  const calls = []
  const skillLoads = []
  const readTargets = new Set()
  let editWithoutRead = 0
  let duplicates = 0
  let previousKey = null

  for (const round of turn.roundList) {
    for (const item of round.calls) {
      const call = item.call ?? {}
      const result = item.result ?? null
      const name = call.name ?? ''
      const input = call.input ?? {}
      const key = stableKey(name, input)
      const target = typeof input.file_path === 'string' ? relativeTarget(input.file_path, workspace) : ''
      const verb = name === 'Bash' ? commandVerb(input.command) : ''
      // 没有结果记录（老会话、被打断）时不算失败，否则会把缺失误判成错误率。
      const ok = result ? result.ok !== false : true
      const errorText = result ? (result.error ?? (ok ? '' : result.preview)) : ''
      const blockedBy = result
        ? (result.blockedBy ?? inferBlockedBy(errorText) ?? (ok ? null : 'error'))
        : null
      const errorSig = ok ? '' : errorSignature(errorText)
      const errorClass = ok ? '' : classifyError(errorText)

      if (ok && name === READ_TOOL && target) readTargets.add(target)
      // 技能是否被真正载入：只看成功的 Skill 调用入参名，不把"索引里列出过"算成使用。
      if (ok && name === 'Skill' && typeof input.name === 'string' && input.name) skillLoads.push(input.name)
      // 只有"真的执行失败"才算没先读：权限拒绝、hook 拦截、模型入参错误都不是这个原因。
      if (!ok && blockedBy === 'error' && WRITE_TOOLS.has(name) && target && !readTargets.has(target)) {
        editWithoutRead += 1
      }
      if (key === previousKey) duplicates += 1
      previousKey = key

      calls.push({
        round: round.round,
        name,
        key,
        target,
        verb,
        ok,
        blockedBy,
        errorSig,
        errorClass,
        durationMs: result?.durationMs ?? 0,
        bytes: result?.bytes ?? 0,
      })
    }
  }

  return { calls, editWithoutRead, duplicates, skillLoads: [...new Set(skillLoads)] }
}

function summarizeInjection(turn) {
  const injection = turn.injection ?? null
  const memory = injection?.memory ?? {}
  return {
    systemTokens: injection?.systemTokens ?? 0,
    memory: {
      count: memory.count ?? 0,
      tokens: memory.tokens ?? 0,
      truncated: memory.truncated === true,
      ranked: memory.ranked === true,
      selected: memory.selected ?? 0,
    },
    skills: injection?.skills ?? [],
    mcp: injection?.mcp ?? [],
    lessons: injection?.lessons?.ids ?? [],
  }
}

function digestTurn(turn, workspace) {
  const start = turn.start ?? {}
  const end = turn.end ?? null
  const ts = turnTimestamp(turn)
  const { calls, editWithoutRead, duplicates, skillLoads } = summarizeCalls(turn, workspace)
  const injection = summarizeInjection(turn)
  const messageTokens = turn.roundList.reduce(
    (max, round) => Math.max(max, round.request?.messageTokens ?? 0),
    0,
  )
  const offeredTools = turn.roundList.reduce(
    (max, round) => Math.max(max, round.request?.toolCount ?? 0),
    0,
  )
  const status = end?.status ?? 'unknown'

  return {
    turn: turn.turn,
    ts,
    day: bucketKey(ts, 'day'),
    week: bucketKey(ts, 'week'),
    mode: start.mode ?? '',
    model: start.model ?? '',
    provider: start.provider ?? '',
    promptChars: typeof start.prompt === 'string' ? start.prompt.length : 0,
    status,
    // 老会话只有 status：stopped 无法区分打转还是撞上限，记成 unknown_stopped 而不是猜。
    endReason: end?.endReason ?? (status === 'stopped' ? 'unknown_stopped' : status),
    // 完成闸门结论：verified 才能成为技能草稿的资格依据；老账本没有该字段时为 null。
    gate: end?.gate ?? null,
    rounds: turn.roundList.length,
    durationMs: end?.durationMs ?? 0,
    usage: turn.usage,
    cost: turn.cost,
    compactions: turn.compactions.length,
    evictedMessages: turn.compactions.reduce((total, item) => total + (item.evicted?.length ?? 0), 0),
    messageTokens,
    offeredTools,
    ...injection,
    skillLoads,
    calls,
    editWithoutRead,
    duplicates,
  }
}

export function digestSession(entries, { session = '', workspace = '', mtimeMs = 0, bytes = 0 }: any = {}) {
  const ledger = (entries ?? []).filter(event => event && event.type === 'ledger')
  const turns = groupTurns(ledger).map(turn => digestTurn(turn, workspace))
  const timestamps = turns.map(turn => turn.ts).filter(Boolean).sort()

  return {
    v: DIGEST_VERSION,
    session,
    workspace,
    mtimeMs,
    bytes,
    ledger: turns.length > 0,
    firstTs: timestamps[0] ?? '',
    lastTs: timestamps[timestamps.length - 1] ?? '',
    turns,
    repairs: distillSessionRepairs(entries, { session, workspace }),
    totals: {
      turns: turns.length,
      rounds: turns.reduce((total, turn) => total + turn.rounds, 0),
      calls: turns.reduce((total, turn) => total + turn.calls.length, 0),
      usage: sumUsage(turns.map(turn => turn.usage)),
      cost: sumCost(turns.map(turn => turn.cost)),
      compactions: turns.reduce((total, turn) => total + turn.compactions, 0),
    },
  }
}
