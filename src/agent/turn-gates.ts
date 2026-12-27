// 轮次准入协作者：请求发出前的校验、钩子与系统提示同步，以及熔断 / 配额 / 目标预算三道闸。
// 全部状态都挂在 agent 上，这里只做判定与记账，便于 send() 保持“先过闸、再开轮”的顺序。

import {
  BREAKER_PAUSE_AT,
  breakerAction,
  breakerPauseNotice,
  breakerRefusal,
  fingerprintText,
  nextBreakerState,
} from '../../core/breaker.ts'
import { goalSummary, markGoalUsageLimited, resumeGoal as resumeGoalState } from '../../core/goal.ts'
import { preview } from '../../core/ledger.ts'
import { runBuiltinHooks } from '../builtin-hooks.ts'
import { clearUsageLimit, quotaRecoveryAt, readUsageLimit, recordUsageLimit } from '../usage-recovery.ts'

export { consumeSupervisionDirectives } from '../supervision-inbox.ts'

export function createTurnGates(agent) {
  // 暂停只在无人值守宿主上真的挡人：有人值守时用户看得见循环，也随时能换指令，
  // 硬拦只会让"继续"这类正常请求变成打不开的死结。
  async function checkBreakerPause(promptText) {
    if (!agent.breaker?.paused || !agent.unattended) return null
    if (fingerprintText(promptText) !== agent.breaker.prompt) return null
    const reason = breakerRefusal()
    agent.print(`\n\x1b[33m[breaker] ${reason}\x1b[0m`)
    agent.lastTurn = { status: 'paused', endReason: 'breaker_paused', rounds: 0, roundWindow: 0, maxRoundWindows: 0, budget: null }
    await agent.logLedger('breaker_refused', { prompt: preview(promptText, 200) })
    return { blocked: true, reason }
  }

  // 跨轮无进展：同一段回复连着出现、且整轮没调工具。第 2 次由下一轮开头提醒，第 3 次暂停。
  async function persistBreaker({ prompt, endReason, usedTools }) {
    const completed = endReason === 'completed'
    agent.breaker = nextBreakerState(agent.breaker, {
      reply: completed ? agent.currentReason : '',
      prompt,
      usedTools: usedTools || !completed,
    })
    try {
      await agent.session?.append({ type: 'breaker', state: agent.breaker })
    } catch {
      // 熔断状态是旁路：写不进会话文件也不能让已经跑完的这一轮失败。
    }
    if (breakerAction(agent.breaker) === 'pause' && agent.breaker.streak === BREAKER_PAUSE_AT) {
      agent.print(`\n\x1b[33m${breakerPauseNotice()}\x1b[0m`)
      await agent.logLedger('breaker_paused', { streak: agent.breaker.streak, turn: agent.turn })
    }
  }

  // 目标预算用尽后不再放行新的轮次：无人值守直接拒绝，有人值守提醒一次后由人决定。
  function checkGoalBudget() {
    if (!agent.goalObject) return null
    const limited = ['budget_limited', 'usage_limited'].includes(agent.goalObject.status)
    if (!limited) return null
    const reason = `目标状态为 ${agent.goalObject.status}：${goalSummary(agent.goalObject)}`
    if (!agent.goalBudgetNotified) {
      agent.goalBudgetNotified = true
      agent.print(`\n\x1b[33m[goal paused] ${reason}\x1b[0m`)
      void agent.logLedger('goal_blocked_turn', { status: agent.goalObject.status, revision: agent.goalObject.revision })
    }
    if (!agent.unattended) return null
    agent.lastTurn = { status: 'stopped', endReason: 'goal_limited', rounds: 0, roundWindow: 0, maxRoundWindows: 0, budget: null }
    return { blocked: true, reason }
  }

  // ---------- 配额恢复 ----------
  // 账户配额耗尽时记下恢复时间；重启后先看它：没到点就别再烧一次请求，到点了立刻补偿。
  async function noteUsageLimit(error) {
    const quota = quotaRecoveryAt(error)
    if (!quota) return null
    const record = await recordUsageLimit(agent.cwd, {
      recoverAt: quota.recoverAt,
      provider: agent.config.provider ?? null,
      model: agent.config.model ?? null,
      reason: preview(error?.message ?? String(error), 300),
    }).catch(() => null)
    if (!record) return null
    agent.usageLimitWarned = false
    await agent.logLedger('usage_limit', {
      recoverAt: record.recoverAt,
      waitMs: quota.waitMs,
      provider: record.provider,
      model: record.model,
    })
    agent.print(`\n\x1b[33m[quota] 账户配额耗尽，恢复时间 ${new Date(record.recoverAt).toISOString()}；重启后按它补偿\x1b[0m`)
    if (agent.goalObject && agent.goalObject.status === 'active') {
      const marked = markGoalUsageLimited(agent.goalObject, { note: '账户配额耗尽，等恢复时间' })
      if (marked.changed) {
        agent.goalObject = marked.goal
        await agent.persistGoal('goal_usage_limited', { reason: 'quota' })
      }
    }
    return record
  }

  async function checkUsageRecovery() {
    const limit = await readUsageLimit(agent.cwd).catch(() => null)
    if (!limit?.recoverAt) return null
    const now = Date.now()
    if (limit.recoverAt > now) {
      const minutes = Math.max(1, Math.ceil((limit.recoverAt - now) / 60_000))
      const reason = `账户配额尚未恢复（约 ${minutes} 分钟后${limit.reason ? `，${preview(limit.reason, 120)}` : ''}）；现在再请求只会再失败一次。`
      if (agent.unattended) {
        agent.print(`\n\x1b[33m[quota] ${reason}\x1b[0m`)
        await agent.logLedger('usage_limit_refused', { recoverAt: limit.recoverAt })
        agent.lastTurn = { status: 'stopped', endReason: 'usage_limited', rounds: 0, roundWindow: 0, maxRoundWindows: 0, budget: null }
        return { blocked: true, reason }
      }
      if (!agent.usageLimitWarned) {
        agent.usageLimitWarned = true
        agent.print(`\n\x1b[33m[quota] ${reason}\x1b[0m`)
      }
      return null
    }
    // 离线期间已经过了恢复时间：清掉记录立刻续跑，不再等一个已经过去的时刻。
    await clearUsageLimit(agent.cwd).catch(() => {})
    await agent.logLedger('usage_limit_recovered', { recoverAt: limit.recoverAt })
    // 只恢复被配额打停的目标；paused/blocked/budget_limited 是别的状态，不能被配额恢复顺手改回 active。
    if (agent.goalObject?.status === 'usage_limited') {
      const resumed = resumeGoalState(agent.goalObject)
      if (resumed.changed) {
        agent.goalObject = resumed.goal
        agent.goalBudgetNotified = false
        await agent.persistGoal('goal_resume', { reason: 'usage_recovered' })
      }
    }
    return null
  }

  // 开轮前的全部准备工作：校验输入、三道拒绝闸、UserPromptSubmit 钩子与提示同步。
  // 任何一道拒绝都在 turn_start 之前返回，账本里不会出现半截轮次。
  async function prepare(userText, { media = [], contextBlock = '', origin = null }: any = {}) {
    const prompt = String(userText ?? '').trim()
    if (!Array.isArray(media)) throw new Error('多媒体附件列表格式无效')
    if (!prompt && media.length === 0) throw new Error('消息内容不能为空')
    if (media.length && agent.client.mock) throw new Error('多媒体输入不能在 --mock 离线模式下运行')
    const promptText = prompt || '请分析这些附件。'
    agent.throwIfAborted()
    if (agent.traceRestore) {
      await agent.traceRestore
      agent.traceRestore = null
    }
    // 跨轮熔断的暂停态：无人值守的相同指令反复续跑必须被挡在请求之前，有人值守时人就是断路器。
    const pauseRefusal = await checkBreakerPause(promptText)
    if (pauseRefusal) return { refusal: pauseRefusal }
    // 配额恢复时间没到就别再烧请求：恢复时间过了则立即补偿（先清记录再继续）。
    // 这一条排在目标预算之前：配额是外部事实，比"目标预算用尽"更该先说清。
    const usageRefusal = await checkUsageRecovery()
    if (usageRefusal) return { refusal: usageRefusal }
    // 目标的轮次 / token 预算用尽后同样在请求之前拦下：无人值守直接拒绝，有人值守只提醒一次。
    const goalRefusal = checkGoalBudget()
    if (goalRefusal) return { refusal: goalRefusal }
    // 内置钩子先于外部钩子：外部 block 时已写入的记忆不回滚，用户不必重说一遍。
    const builtin: any = await runBuiltinHooks(
      'UserPromptSubmit',
      { event: 'UserPromptSubmit', prompt: promptText, cwd: agent.cwd },
      { cwd: agent.cwd, config: agent.config },
    )
    // 写入结果先暂存：账本事件必须等 turn_start 落到同一轮，否则 groupTurns 会生成空 turn。
    const pendingMemoryWrite = builtin.write
    if (builtin.error) agent.print(`\x1b[33m[memory hook: ${builtin.error}]\x1b[0m`)
    const submit = await agent.fireHooks('UserPromptSubmit', {
      event: 'UserPromptSubmit',
      prompt: promptText,
      cwd: agent.cwd,
    })
    agent.throwIfAborted()
    if (submit.blocked) {
      const reason = submit.reason || 'Blocked by hook'
      agent.print(`\x1b[33m[prompt blocked: ${reason}]\x1b[0m`)
      return { refusal: { blocked: true, reason } }
    }
    await agent.applyHookExtensions(submit)
    const context = [builtin.context, submit.context].filter(Boolean).join('\n')
    const content = context ? `${context}\n\n${promptText}` : promptText
    agent.throwIfAborted()
    await agent.enableMentionedExtensions(content)
    // 本轮点名/开关会改变提示里的“已开启/已点名”段落，即使版本号没变也重建一次。
    // 记忆在会话内固定，不随这一轮提问重排（KV cache 前缀稳定的前提）。
    await agent.syncSystem(true, { prompt: content })
    agent.throwIfAborted()
    return { promptText, content, pendingMemoryWrite, contextBlock, origin, media }
  }

  return { prepare, checkBreakerPause, checkUsageRecovery, checkGoalBudget, noteUsageLimit, persistBreaker }
}
