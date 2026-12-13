import { DEFAULT_GOAL_CONTINUES, continuationPrompt, shouldContinueGoal } from '../core/goal.js'

// 宿主驱动的跨轮续跑：模型不能自己决定"再来一轮"。
// 调用方必须先过入口闸门与显式授权（-p 的 --allow-unattended / cron 的 job 授权）；
// 这里只负责判定续不续、发续跑提示、把每一次续跑留进账本。
export async function runGoalLoop(agent, prompt, { maxContinues = DEFAULT_GOAL_CONTINUES, deadline = null, media = [], onContinue = null } = {}) {
  const parsed = Number(maxContinues)
  const limit = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_GOAL_CONTINUES
  let outcome = await agent.send(prompt, { media })
  let used = 0
  for (;;) {
    const decision = shouldContinueGoal({
      goal: agent.goalObject,
      lastTurn: agent.lastTurn,
      breakerPaused: agent.breaker?.paused === true,
      used,
      maxContinues: limit,
      deadline,
    })
    if (!decision.continue) {
      await agent.logLedger('goal_continue_stop', { reason: decision.reason, used, maxContinues: limit })
      return { outcome, used, reason: decision.reason }
    }
    used += 1
    await agent.logLedger('goal_continue', {
      index: used,
      maxContinues: limit,
      objective: agent.goalObject?.objective ?? null,
      // 续跑就是无人值守：授权必须能在账本里查出来。
      unattended: agent.unattended === true,
      unattendedGrant: agent.unattended ? agent.unattendedGrant : [],
    })
    if (onContinue) onContinue({ index: used, max: limit, goal: agent.goalObject })
    outcome = await agent.send(continuationPrompt({ index: used, max: limit, goal: agent.goalObject }))
    if (outcome?.blocked) {
      await agent.logLedger('goal_continue_stop', { reason: 'blocked', used, maxContinues: limit })
      return { outcome, used, reason: 'blocked' }
    }
  }
}
