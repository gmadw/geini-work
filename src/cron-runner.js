
// 定时任务的执行器：CLI 的 `geini cron daemon / run` 与 `geini web` 内置调度器共用同一套
// 闸门、授权留痕与会话续跑逻辑，避免两个入口各写一份权限判断。
import { Agent } from './agent.js'
import { Session } from './session.js'
import {
  UNATTENDED_UNSAFE_MODES,
  assertModeForHost,
  parseUnattendedGrant,
  formatUnattendedNotice,
} from './permissions.js'
import { CRON_DEFAULT_BUDGETS } from './cron.js'
import { runGoalLoop } from './goal-loop.js'
import { DEFAULT_GOAL_CONTINUES } from '../core/goal.js'
import { loadModelRegistry } from './model-registry.js'
import { entryConfigPatch } from '../core/model-registry.js'

// 内置任务不建 Agent、不发请求：只做确定性的副作用，所以没有权限闸门也没有授权面。
export async function runBuiltinJob(job, { cwd, output = text => process.stdout.write(`${text}\n`) }) {
  if (job.kind === 'memory-consolidate') {
    const { consolidateMemory } = await import('./insights.js')
    const result = await consolidateMemory({ cwd })
    output(
      `[cron ${job.id}] 记忆整固：扫描 ${result.sessions} 个会话，蒸馏 ${result.lessons} 条经验，` +
        `新增候选 ${result.added} 条，待审 ${result.pending} 条（memory.md 未改动）`,
    )
    return 'ok'
  }
  throw new Error(`未知的 cron 任务类型 "${job.kind}"`)
}

// cron 的授权粒度是「每个任务」而不是整个 daemon：一个 daemon 会跑很多任务，
// 用全局开关等于把所有任务一起变成全自动。授权写在 job 上（cron.json），可审计、可逐个撤销。
// 模型同理：任务里只存登记名，端点、密钥与长度在运行时从 models.json 现取，
// 换密钥不用回头改每一条任务。
export async function configForJob(base, job) {
  const name = String(job?.model ?? '').trim()
  if (!name) return base
  const loaded = await loadModelRegistry()
  const entry = loaded.models.find(item => item.name === name || item.model === name)
  if (!entry) {
    throw new Error(`cron 任务 ${job.id} 指定的模型「${name}」不在模型登记表里：先在模型设置里登记它，或删掉任务的 model 字段`)
  }
  return {
    ...base,
    ...entryConfigPatch(entry),
    maxContextTokens: entry.maxContextTokens ?? base.maxContextTokens,
    maxTokens: entry.maxTokens ?? base.maxTokens,
    // 账本按 config.pricing[model] 记账；任务钉了模型就把那条单价一起带过去。
    pricing: entry.pricing
      ? { ...(base.pricing ?? {}), [entry.model]: entry.pricing }
      : base.pricing,
  }
}

export function createCronRunner({
  getConfig,
  getRuntime = () => null,
  cwd,
  signal = null,
  onSession = null,
  output = text => process.stdout.write(`${text}\n`),
  rawOutput = text => process.stdout.write(text),
  errOutput = text => process.stderr.write(text),
}) {
  const announceGrant = ({ host, mode, source }) => {
    errOutput(`${formatUnattendedNotice({ host, mode, source })}\n`)
  }
  return async (prompt, { job } = {}) => {
    if (job?.kind) return runBuiltinJob(job, { cwd, output })
    const base = typeof getConfig === 'function' ? getConfig() : getConfig
    const allow = parseUnattendedGrant(job?.unattendedApproval ?? [])
    // 浅拷贝一份再叠加任务级预算：web 进程里 liveConfig 还要继续服务浏览器。
    const jobConfig = { ...(await configForJob(base, job)) }
    Object.assign(jobConfig, {
      turnTokenBudget: job?.turnTokenBudget ?? CRON_DEFAULT_BUDGETS.turnTokenBudget,
      turnCostBudget: job?.turnCostBudget ?? CRON_DEFAULT_BUDGETS.turnCostBudget,
      turnTimeBudgetMs: job?.turnTimeBudgetMs ?? CRON_DEFAULT_BUDGETS.turnTimeBudgetMs,
    })
    // 任务可以带自己的权限档位（网页创建的定时任务固定为 always allow）。
    // 档位与授权都跟着任务走，不写回全局 config.json。
    const host = `geini cron（任务 ${job?.id ?? '未知'}）`
    const desiredMode = job?.permissionMode ?? jobConfig.permissionMode ?? 'default'
    const mode = assertModeForHost(desiredMode, {
      interactive: false,
      host,
      allow,
    })
    if (UNATTENDED_UNSAFE_MODES.includes(mode)) {
      announceGrant({ host, mode, source: 'cron.json 里的 unattendedApproval' })
    }
    const runtime = typeof getRuntime === 'function' ? await getRuntime() : getRuntime
    // 绑定会话的任务才能续跑：历史、待办与 Assistant 的闭环状态都落在会话文件里。
    const sessionId = job?.sessionId ?? null
    const session = sessionId ? new Session(cwd, { id: sessionId }) : new Session(cwd, { id: `cron-${Date.now().toString(36)}` })
    if (typeof onSession === 'function') onSession(session)
    const agent = new Agent({
      config: jobConfig,
      cwd,
      session,
      runtime,
      mode,
      signal,
      unattended: true,
      // job 级授权要跟着 Agent 走：账本按它留痕，Task 子代理也只能从这里继承。
      unattendedGrant: allow,
      // cron 是系统事件唤醒：没有可见文本时可以静默收尾，不必为了"有输出"编一句话。
      wakeReason: 'cron',
      output,
      rawOutput,
      ask: async () => 'n',
    })
    await agent.init()
    if (sessionId) {
      let messages
      try {
        messages = await Session.resumeMessages(cwd, sessionId)
      } catch (error) {
        throw new Error(`cron 任务 ${job?.id ?? '未知'} 绑定的会话 ${sessionId} 无法续跑：${error.message}`)
      }
      if (messages.length) agent.restoreMessages(messages)
      // 目标、熔断与工件轨迹都在 resume 的异步恢复里：先等它落地，再判断"会话里有没有目标"。
      if (agent.traceRestore) {
        await agent.traceRestore
        agent.traceRestore = null
      }
    }
    // 任务自带目标时：会话里已有未完成目标就以会话为准（它在跨轮里更权威），
    // 否则按任务声明建一个。目标状态与预算计数都落在同一份会话文件里。
    if (job?.goal) {
      const existing = agent.goalObject
      if (!existing || existing.status === 'complete') {
        await agent.setGoal({ objective: job.goal, source: `cron ${job.id}` })
        output(`[goal] ${job.goal}`)
      } else {
        output(`[goal] continuing ${existing.status} goal from session ${sessionId}`)
      }
    }
    if (job?.assistant) {
      const { enterAssistant, runAssistantTurn } = await import('./assistant.js')
      await enterAssistant(agent)
      await runAssistantTurn(agent, prompt)
    } else {
      const maxContinues = Number(job?.maxContinues) > 0 ? Math.floor(Number(job.maxContinues)) : DEFAULT_GOAL_CONTINUES
      const outcome = job?.goalContinue
        ? (await runGoalLoop(agent, prompt, { maxContinues })).outcome
        : await agent.send(prompt)
      // 被钩子、跨轮熔断或目标预算挡下的任务不能记成 'ok'：无人值守时这是唯一能看出来的痕迹。
      if (outcome?.blocked) return `blocked: ${outcome.reason ?? 'blocked'}`
    }
    // 静默轮要报出来：任务成功但没有需要用户读的内容，与"跑完什么也没干"不是一回事。
    return agent.lastTurn?.silent ? 'ok (silent)' : 'ok'
  }
}
