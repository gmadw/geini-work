
// 定时任务的执行器：CLI 的 `geini cron daemon / run` 与 `geini web` 内置调度器共用同一套
// 闸门、授权留痕与会话续跑逻辑，避免两个入口各写一份权限判断。
import { stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { Agent } from './agent.ts'
import { Session } from './session.ts'
import {
  UNATTENDED_UNSAFE_MODES,
  assertModeForHost,
  parseUnattendedGrant,
  formatUnattendedNotice,
} from './permissions.ts'
import { CRON_DEFAULT_BUDGETS, resolveJobCwd } from './cron.ts'
import { runGoalLoop } from './goal-loop.ts'
import { DEFAULT_GOAL_CONTINUES } from '../core/goal.ts'
import { loadModelRegistry } from './model-registry.ts'
import { entryConfigPatch } from '../core/model-registry.ts'
import {
  WINDOW_MS,
  describeProduced,
  imagesInText,
  isTemporaryFile,
  normalizeKey,
  producedFileExists,
  recentProducedFiles,
} from './produced-files.ts'

// 定时任务跑完也要把这一轮的交付物记进会话，和 web 普通会话同一套口径：
// 工具明确写盘的路径 + 工具文本里新出现的图片 + 收尾扫盘兜底，最后落一条 produced 事件。
function createProducedCollector({ cwd, since }) {
  const files = new Map()
  const scans = []
  const add = (file, tool) => {
    try {
      const entry = describeProduced(file, cwd, tool)
      if (isTemporaryFile(entry.path, { cwd })) return false
      const key = normalizeKey(entry.path)
      if (files.has(key)) return false
      files.set(key, entry)
      return true
    } catch {
      return false
    }
  }
  const noteTool = (call, result) => {
    if (!call || result?.is_error === true) return
    if (
      (call.name === 'Write' || call.name === 'Edit') &&
      typeof call.input?.file_path === 'string' &&
      call.input.file_path.trim()
    ) {
      add(call.input.file_path.trim(), call.name)
    }
    const chunks = []
    if (call.input) {
      try {
        chunks.push(JSON.stringify(call.input))
      } catch {
        // 循环引用等异常输入无需扫描
      }
    }
    if (typeof result?.content === 'string') chunks.push(result.content)
    if (!chunks.length) return
    scans.push(
      imagesInText(chunks.join('\n'), { cwd, since })
        .then(entries => {
          for (const entry of entries) add(entry.path, '产出')
        })
        .catch(() => {}),
    )
  }
  const finalize = async session => {
    await Promise.all(scans)
    try {
      const recent = await recentProducedFiles(cwd, since)
      for (const file of recent) add(file, '产出')
    } catch {
      // 工作区不可读时保留已经收集到的产出
    }
    // 写出来又被删掉的文件留在清单里只会骗人：收尾时按盘上现状清一遍。
    for (const [key, entry] of [...files]) {
      if (await producedFileExists(entry.path, { cwd })) continue
      files.delete(key)
    }
    if (files.size === 0) return
    try {
      await session.append({ type: 'produced', files: [...files.values()] })
    } catch {
      // 会话文件写不进去时不影响任务结果
    }
  }
  return { noteTool, finalize }
}

// 内置任务不建 Agent、不发请求：只做确定性的副作用，所以没有权限闸门也没有授权面。
export async function runBuiltinJob(job, { cwd, output = text => process.stdout.write(`${text}\n`) }) {
  if (job.kind === 'memory-consolidate') {
    const { consolidateMemory } = await import('./insights.ts')
    const result = await consolidateMemory({ cwd })
    output(
      `[cron ${job.id}] 记忆整固：扫描 ${result.sessions} 个会话，蒸馏 ${result.lessons} 条经验，` +
        `新增候选 ${result.added} 条，待审 ${result.pending} 条（memory.md 未改动）`,
    )
    return 'ok'
  }
  if (job.kind === 'memory-mirror') {
    const { mirrorMemory } = await import('./memory-mirror.ts')
    const result = await mirrorMemory({
      out: job.out || undefined,
      baseDir: cwd,
      project: cwd,
      memory: job.memory ?? 'all',
      opencode: job.opencode ?? 'auto',
      // 定时任务默认保留已有图谱，绝不把 MCP memory 或其它宿主刚写入的实体整份抹掉。
      keepExisting: job.keepExisting !== false,
    })
    output(
      `[cron ${job.id}] 记忆镜像：${result.entities} entity / ${result.relations} relation → ${result.out}`,
    )
    return 'ok'
  }
  if (job.kind === 'skill-propose') {
    const { consolidateSkills } = await import('./skill-insights.ts')
    const result = await consolidateSkills({ cwd })
    output(
      `[cron ${job.id}] 技能整固：扫描 ${result.sessions} 个会话，评估 ${result.evaluated} 个已验证回合，` +
        `生成草稿 ${result.drafts} 条（新建 ${result.newDrafts} / 改进 ${result.improveDrafts}），` +
        `新增候选 ${result.added} 条，待审 ${result.pending} 条（skills/ 未改动，accept 后才安装）`,
    )
    return 'ok'
  }
  if (job.kind === 'profile-refresh') {
    const { refreshRecentActivity } = await import('./user-profile.ts')
    const result = await refreshRecentActivity({ cwd, force: true })
    output(
      result.refreshed
        ? `[cron ${job.id}] 画像近期活动已刷新 → ${result.file}（近 ${result.activity.days} 天 ${result.activity.workspaces.length} 个活跃工作区 / ${result.activity.spaces.length} 个事项）`
        : `[cron ${job.id}] 画像近期活动未刷新：${result.reason === 'missing' ? '还没有 USER.md（先跑一次 geini profile）' : result.reason}`,
    )
    if (!result.refreshed) {
      throw new Error(`画像近期活动未刷新（${result.reason}）：${result.reason === 'missing' ? '请先运行 geini profile 生成 USER.md 后再刷新' : '请检查 USER.md 文件状态'}`)
    }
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
}: any) {
  const announceGrant = ({ host, mode, source }) => {
    errOutput(`${formatUnattendedNotice({ host, mode, source })}\n`)
  }
  return async (prompt, { job }: any = {}) => {
    // 每个任务按自己记录的工作区执行：宿主从哪个目录启动都不影响会话归属与文件读写。
    const jobCwd = await resolveJobCwd(job, { fallbackCwd: cwd })
    let info
    try {
      info = await stat(jobCwd)
    } catch {
      throw new Error(`cron 任务 ${job?.id ?? '未知'} 的工作区目录不存在：${jobCwd}（请在任务设置里重新选择工作区目录）`)
    }
    if (!info.isDirectory()) {
      throw new Error(`cron 任务 ${job?.id ?? '未知'} 的工作区不是目录：${jobCwd}`)
    }
    if (job?.kind) return runBuiltinJob(job, { cwd: jobCwd, output })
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
    const session = sessionId
      ? new Session(jobCwd, { id: sessionId })
      : new Session(jobCwd, { id: `cron-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}` })
    if (job && typeof job === 'object') {
      // 旧任务没记工作区：跑过一次就把实际用的目录固定到任务上，宿主以后从哪启动都不会跑偏。
      if (!String(job.cwd ?? '').trim()) job.cwd = jobCwd
      // 列表点一条任务要能打开它最近一次运行的会话记录：会话 id 记在任务上，随 cron.json 一起落盘。
      job.lastSessionId = session.id
    }
    if (typeof onSession === 'function') onSession(session)
    const startedAt = Date.now()
    const produced = createProducedCollector({ cwd: jobCwd, since: startedAt - WINDOW_MS })
    const toolCalls = new Map()
    const agent = new Agent({
      config: jobConfig,
      cwd: jobCwd,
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
      events: {
        onToolStart: (name, input, toolId) => {
          toolCalls.set(toolId, { name, input })
        },
        onToolEnd: (toolId, result) => {
          const call = toolCalls.get(toolId)
          toolCalls.delete(toolId)
          produced.noteTool(call, result)
        },
      },
    })
    await agent.init()
    if (sessionId) {
      let messages
      try {
        messages = await Session.resumeMessages(jobCwd, sessionId)
      } catch (error) {
        throw new Error(
          `cron 任务 ${job?.id ?? '未知'} 绑定的会话 ${sessionId} 无法续跑：${error.message}` +
          `（当前工作区：${jobCwd}；请改选会话所在工作区，或在任务设置里打开「每次运行时都开启新会话」）`,
        )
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
    try {
      let goalReason = null
      if (job?.assistant) {
        const { enterAssistant, runAssistantTurn } = await import('./assistant.ts')
        await enterAssistant(agent)
        await runAssistantTurn(agent, prompt)
      } else if (job?.goalContinue) {
        const maxContinues = Number(job?.maxContinues) > 0 ? Math.floor(Number(job.maxContinues)) : DEFAULT_GOAL_CONTINUES
        goalReason = (await runGoalLoop(agent, prompt, { maxContinues })).reason ?? null
      } else {
        const outcome = await agent.send(prompt)
        // 被钩子、跨轮熔断或目标预算挡下的任务不能记成 'ok'：无人值守时这是唯一能看出来的痕迹。
        if (outcome?.blocked) throw new Error(`blocked: ${outcome.reason ?? 'blocked'}`)
      }
      const endReason = agent.lastTurn?.endReason
      // 预算撞墙（budget）、轮次/续跑上限（round_cap/continuation_cap）、停滞（stalled）、
      // 待办未清（unfinished_todos）等非正常收尾都不算跑成功；只有 completed / waiting 是正常收尾。
      if (endReason === 'aborted' || (signal?.aborted && endReason && endReason !== 'completed' && endReason !== 'waiting')) {
        const abortError = new Error('cron 任务已被宿主关闭中止')
        abortError.name = 'AbortError'
        throw abortError
      }
      const abnormalEnd = endReason && !['completed', 'waiting'].includes(endReason)
      const goalUnfinished = goalReason && goalReason !== 'goal_complete' && !(goalReason === 'no_goal' && !abnormalEnd)
      if (abnormalEnd || goalUnfinished) {
        throw new Error(`cron 任务未正常完成（${[
          abnormalEnd ? `endReason=${endReason}` : '',
          goalUnfinished ? `goalReason=${goalReason}` : '',
        ].filter(Boolean).join(', ')}）`)
      }
    } finally {
      // 不管这一轮成功、失败还是被挡下，都把已经写盘的交付物记进会话。
      await produced.finalize(session)
    }
    // 静默轮要报出来：任务成功但没有需要用户读的内容，与"跑完什么也没干"不是一回事。
    return agent.lastTurn?.silent ? 'ok (silent)' : 'ok'
  }
}
