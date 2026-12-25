import { DEFAULT_GOAL_CONTINUES, continuationPrompt, shouldContinueGoal } from '../core/goal.ts'

// 同一 Agent 的续跑必须串行：CLI 的 finally、Web 的排队消息、REPL 的下一条输入
// 都可能在同一时刻想再发一轮。用 Promise 链而不是递归，避免 send 的 finally 里重入。
const goalChains = new WeakMap()

function serialize(key, task) {
  const previous = goalChains.get(key) ?? Promise.resolve()
  const next = previous.then(task, task)
  goalChains.set(key, next.then(() => {}, () => {}))
  return next
}

function isAgentLike(value) {
  return Boolean(
    value &&
    typeof value.send === 'function' &&
    typeof value.getAgent !== 'function' &&
    typeof value.createAgent !== 'function' &&
    !value.agent,
  )
}

// 宿主无关的 GoalRunner：只依赖 send(prompt, options) 与 getAgent()，
// 不依赖 Agent 的内部字段，也不要求宿主在创建时就把 Agent 交出来。
// - CLI：runGoalLoop(agent, ...) 自动包成单 Agent 宿主；
// - Web：传同一个 task 内的 Agent，canContinue 检查排队消息；
// - REPL / TUI：sendTurn 传入 canContinue，用户一敲下一条就停续跑；
// - ACP：协议不支持长任务，显式单轮降级并在账本里留 reason。
export class GoalRunner {
  declare host: any
  declare maxContinues: any
  declare deadline: any
  declare media: any
  declare onContinue: any
  declare onStop: any

  declare agent: any
  declare chainKey: any

  constructor(host, {
    maxContinues = DEFAULT_GOAL_CONTINUES,
    deadline = null,
    media = [],
    onContinue = null,
    onStop = null,
  }: any = {}) {
    if (!host || typeof host.send !== 'function') {
      throw new Error('GoalRunner 需要 { send(prompt, options), getAgent() } 或一个 Agent')
    }
    this.host = isAgentLike(host)
      ? { send: (prompt, options) => host.send(prompt, options), getAgent: () => host, name: 'agent' }
      : host
    // 有现成 Agent 就把它当串行键；没有则退回宿主对象，保证同一 task 内不会开出两条续跑链。
    this.agent = isAgentLike(host) ? host : (host.agent ?? null)
    // 键必须稳定：不能在 ensureAgent 之后从 host 换成 agent，否则同一轮的两条链会错位。
    this.chainKey = this.agent ?? this.host
    const parsed = Number(maxContinues)
    this.maxContinues = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_GOAL_CONTINUES
    this.deadline = deadline
    this.media = Array.isArray(media) ? media : []
    this.onContinue = onContinue
    this.onStop = onStop
  }

  async ensureAgent() {
    if (this.agent) return this.agent
    if (typeof this.host.getAgent === 'function') this.agent = await this.host.getAgent()
    if (!this.agent && typeof this.host.createAgent === 'function') this.agent = await this.host.createAgent()
    if (!this.agent) throw new Error('GoalRunner 无法取得 Agent：宿主必须提供 getAgent() 或 createAgent()')
    return this.agent
  }

  run(prompt) {
    // 宿主通常同步持有 Agent：先把它变成稳定的串行键，避免两个 sendTurn 同时开两条续跑链。
    if (!this.agent && typeof this.host.getAgent === 'function') {
      const current = this.host.getAgent()
      if (current && typeof current.then !== 'function') {
        this.agent = current
        this.chainKey = current
      }
    }
    return serialize(this.chainKey, () => this.#run(prompt))
  }

  async #run(prompt) {
    const agent = await this.ensureAgent()
    let outcome = await this.host.send(prompt, { media: this.media })
    if (outcome?.blocked) {
      return this.#stop(agent, outcome, 0, 'blocked')
    }
    let used = 0
    for (;;) {
      // 用户已经排了一条新输入：先把控制权交还宿主，不要用自动续跑把插话饿死。
      if (typeof this.host.canContinue === 'function' && !(await this.host.canContinue())) {
        return this.#stop(agent, outcome, used, 'host_stopped')
      }
      const decision = shouldContinueGoal({
        goal: agent.goalObject,
        lastTurn: agent.lastTurn,
        breakerPaused: agent.breaker?.paused === true,
        used,
        maxContinues: this.maxContinues,
        deadline: this.deadline,
      })
      if (!decision.continue) {
        return this.#stop(agent, outcome, used, decision.reason)
      }
      used += 1
      await agent.logLedger('goal_continue', {
        index: used,
        maxContinues: this.maxContinues,
        objective: agent.goalObject?.objective ?? null,
        host: this.host.name ?? null,
        // 续跑就是无人值守：授权必须能在账本里查出来。
        unattended: agent.unattended === true,
        unattendedGrant: agent.unattended ? agent.unattendedGrant : [],
      })
      if (this.onContinue) await this.onContinue({ index: used, max: this.maxContinues, goal: agent.goalObject })
      outcome = await this.host.send(continuationPrompt({
        index: used,
        max: this.maxContinues,
        goal: agent.goalObject,
      }), { origin: 'goal_continuation' })
      if (outcome?.blocked) {
        return this.#stop(agent, outcome, used, 'blocked')
      }
    }
  }

  async #stop(agent, outcome, used, reason) {
    // 没有目标是最常见的普通轮次：不要给每条普通消息都写一条 stop 账本。
    if (reason !== 'no_goal') {
      await agent.logLedger('goal_continue_stop', {
        reason,
        used,
        maxContinues: this.maxContinues,
        host: this.host.name ?? null,
      })
    }
    if (this.onStop) await this.onStop({ reason, used, outcome, goal: agent.goalObject })
    return { outcome, used, reason }
  }
}

// 兼容旧调用：CLI / cron 仍然可以传一个已经创建好的 Agent。
export async function runGoalLoop(host, prompt, options = {}) {
  return new GoalRunner(host, options).run(prompt)
}
