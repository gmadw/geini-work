// AI生成
// Route 派发计划校验与执行引擎：同步 Route、后台 RunBoard、重试与续做共用。
// 执行入口默认走 state.spawnWorker，因此测试与宿主仍可覆写它拦截 Worker。

import path from 'node:path'
import { stat } from 'node:fs/promises'
import { resolveAgent, resolveProject } from '../core/assistant/registry.ts'
import { mergeDiscoveredProjects } from '../core/assistant/supervision.ts'
import { normalizeTasks, taskLevels } from '../core/assistant/plan.ts'
import { runTaskGraph } from '../core/parallel.ts'
import { summarizeResult } from '../core/assistant/context.ts'
import { spaceExcerpt } from '../core/assistant/space.ts'
import { repeatedTasks } from '../core/assistant/loop.ts'
import { readSpace } from './spaces.ts'
import { loadMemory } from './memory.ts'
import { resolveWorkerTools } from './worker-tools.ts'
import { resolveModelEntry } from './model-registry.ts'
import { validateTaskScopes } from './assistant-handoff-store.ts'
import { spawnBestOfN } from './best-of-n.ts'
import { isUnassignedWorkspace, UNASSIGNED_LABEL } from './unassigned-workspace.ts'

const ARTIFACT_THRESHOLD = 2000
const DEFAULT_MAX_PARALLEL = 3

export function currentProjectName(state) {
  const current = resolveProject(state.registry, state.agent.cwd)
  return current?.name ?? ''
}

export async function prepareDispatch(state, input, { checkRepeats = true }: any = {}) {
  const { tasks, errors } = normalizeTasks(input, { defaultProject: currentProjectName(state) })
  if (errors.length) throw new Error(`派发计划有误：\n${errors.join('\n')}`)
  if (tasks.length === 0) throw new Error('Route 需要至少一个任务：每个任务写清 goal')

  const targets = new Map()
  const profileErrors = []
  const unassignedProject = isUnassignedWorkspace(state.agent?.cwd)
    ? {
        name: UNASSIGNED_LABEL,
        path: path.resolve(state.agent.cwd),
        description: '当前未指定项目会话目录（仅只读附件）',
      }
    : null
  for (const task of tasks) {
    let project = task.project ? resolveProject(state.registry, task.project) : resolveProject(state.registry, state.agent.cwd)
    if (!project && unassignedProject && task.readOnly && (!task.project || task.project === UNASSIGNED_LABEL)) {
      project = unassignedProject
    }
    if (!project && task.project && task.project !== UNASSIGNED_LABEL) {
      const candidatePath = path.resolve(state.agent.cwd, task.project)
      try {
        if ((await stat(candidatePath)).isDirectory()) {
          const merged = mergeDiscoveredProjects(state.registry.projects, [{ path: candidatePath }])
          if (merged.added.length) state.registry.projects = merged.projects
          project = resolveProject(state.registry, candidatePath)
        }
      } catch {
        // 不是存在的目录：沿用下方统一报错，提示先感知或注册。
      }
    }
    if (!project) {
      throw new Error(
        task.project
          ? `任务 "${task.id}" 指向的项目 "${task.project}" 不在路由表里，也不是存在的目录：先跑 Perceive 或 Supervise action="scan" 查看工作区名称与路径`
          : unassignedProject
            ? `任务 "${task.id}" 没有指定 project：未指定项目会话只能省略 project 运行 read_only 任务（读取本会话 .geini/uploads 附件）；要写入或操作真实工作区，请写明 project（工作区名称或目录路径），或先让用户选择目录`
            : `任务 "${task.id}" 没有指定 project，且当前助理未绑定默认项目：请在任务里写明 project（工作区名称或目录路径），先用 Supervise action="scan" 查看正在运行的项目`,
      )
    }
    const agent = task.agent ? resolveAgent(state.registry, task.agent) : null
    if (task.agent && !agent) {
      throw new Error(`任务 "${task.id}" 指向的画像 "${task.agent}" 不在路由表里：可用画像见 Perceive`)
    }
    if (agent) {
      try {
        resolveWorkerTools(agent, state.agent?.registry ?? null)
      } catch (error) {
        profileErrors.push(`任务 "${task.id}"：${error.message}`)
      }
    }
    const fallbackAgent = task.fallbackAgent ? resolveAgent(state.registry, task.fallbackAgent) : null
    if (task.fallbackAgent && !fallbackAgent) {
      throw new Error(`任务 "${task.id}" 的 fallback_agent "${task.fallbackAgent}" 不在路由表里：可用画像见 Perceive`)
    }
    if (fallbackAgent) {
      try {
        resolveWorkerTools(fallbackAgent, state.agent?.registry ?? null)
      } catch (error) {
        profileErrors.push(`任务 "${task.id}" 的 fallback_agent：${error.message}`)
      }
    }
    const modelNames = [
      task.model,
      task.model ? '' : agent?.model,
      task.fallbackModel,
      task.fallbackModel ? '' : fallbackAgent?.model,
    ].filter(Boolean)
    for (const wanted of modelNames) {
      try {
        await resolveModelEntry(wanted)
      } catch (error) {
        profileErrors.push(`任务 "${task.id}"：${error.message}`)
      }
    }
    targets.set(task.id, { project, agent, fallbackAgent })
  }
  profileErrors.push(...await validateTaskScopes(tasks, targets, state))
  if (profileErrors.length) throw new Error(`派发计划有误：\n${profileErrors.join('\n')}`)

  const { levels, errors: levelErrors } = taskLevels(tasks)
  if (levelErrors.length) throw new Error(`派发计划有误：\n${levelErrors.join('\n')}`)

  const repeats = checkRepeats ? repeatedTasks(tasks, state.cycle?.completed) : []
  if (repeats.length) {
    const done = state.cycle.completed
    throw new Error(
      `派发计划有误：${repeats
        .map(task => `任务 ${task.id} 已在第 ${done[task.id].round} 轮成功完成（goal 相同）`)
        .join('；')}。` +
        '重复派发会重复执行副作用（写文件、发消息、跑迁移）；要改就换 id，或把 goal 改写成真正不同的事。',
    )
  }

  const spaceTexts = new Map()
  for (const task of tasks) {
    if (!task.space || spaceTexts.has(task.space)) continue
    try {
      const { space, sections } = await readSpace(state.agent.cwd, task.space)
      spaceTexts.set(task.space, spaceExcerpt(space, sections))
    } catch (error) {
      throw new Error(`任务 "${task.id}" 指向的事项「${task.space}」读不出：${error.message}`)
    }
  }
  const supervise = input?.supervise !== undefined ? input.supervise === true : state.supervise === true
  return { tasks, targets, spaceTexts, levels, supervise }
}

export async function runDispatch(state, prepared, options: any = {}) {
  const { tasks, targets, spaceTexts, levels } = prepared
  const {
    ctx = null,
    runId = '',
    signal = null,
    sink = null,
    askForTask = null,
    emitEvents = true,
    countRound = true,
    initialInherited = {},
    initialHandoffs = {},
    tasksState = null,
    todos: explicitTodos,
    onTaskUpdate = null,
    onTaskProgress = null,
    saveArtifact = ctx?.saveArtifact,
  } = options
  const todos = explicitTodos ?? ctx?.todos ?? []
  const maxParallel = Math.max(1, Number(options.maxParallel ?? state.maxParallel) || DEFAULT_MAX_PARALLEL)
  const memoryByProject = new Map()
  const memoryFor = project => {
    if (!memoryByProject.has(project.path)) {
      memoryByProject.set(project.path, loadMemory(project.path).catch(() => []))
    }
    return memoryByProject.get(project.path)
  }
  const inherited = { ...initialInherited }
  const handoffs = { ...initialHandoffs }
  const records = new Map()
  const entryByTask = new Map<any, any>((tasksState ?? []).map(entry => [entry.id, entry]))
  const isAborted = task => Boolean(signal?.aborted || entryByTask.get(task.id)?.status === 'cancelled')

  const recordOutcome = async (task, outcome, durationMs, skipped = false, attempts = 1, entry = null) => {
    const cancelled = outcome.status === 'cancelled' || outcome.endReason === 'aborted'
    const artifact =
      !skipped && !cancelled && outcome.ok && typeof saveArtifact === 'function' && (outcome.text ?? '').length > ARTIFACT_THRESHOLD
        ? await saveArtifact(outcome.text, { prefix: `task-${task.id}` }).catch(() => null)
        : null
    const record = {
      id: task.id,
      goal: task.goal,
      ok: outcome.ok,
      text: outcome.text ?? '',
      error: outcome.error ?? '',
      durationMs,
      attempts,
      skipped,
      cancelled,
      artifact: artifact ?? '',
      status: cancelled ? 'cancelled' : outcome.status ?? (outcome.ok ? 'completed' : 'error'),
      endReason: outcome.endReason ?? (outcome.ok ? 'completed' : 'error'),
      openTodos: outcome.openTodos ?? [],
      verification: outcome.verification ?? null,
      resumed: outcome.resumed === true,
      ...(outcome.runtime ? { runtime: outcome.runtime } : {}),
      ...(outcome.usageKnown === true || outcome.usageKnown === false ? { usageKnown: outcome.usageKnown } : {}),
      ...(outcome.usage ? { usage: outcome.usage } : {}),
      ...(outcome.cost !== null && outcome.cost !== undefined ? { cost: outcome.cost } : {}),
      ...(outcome.acp ? { acp: outcome.acp } : {}),
      summary: outcome.ok ? (outcome.text ?? '').split('\n')[0].slice(0, 120) : '',
    }
    records.set(task.id, record)
    inherited[task.id] = outcome.ok
      ? artifact
        ? `${outcome.text}\n\n（全文已落盘：${artifact}）`
        : outcome.text
      : `（上游任务 ${task.id} ${cancelled ? '已取消' : '失败'}：${outcome.error}）`
    if (outcome.handoff) {
      if (!outcome.handoff.artifact && record.artifact) outcome.handoff.artifact = record.artifact
      handoffs[task.id] = outcome.handoff
    }
    if (entry) {
      if (outcome.handoff) entry.handoff = outcome.handoff
      entry.status = skipped
        ? (signal?.aborted || outcome.status === 'cancelled' ? 'cancelled' : 'skipped')
        : outcome.ok ? 'completed' : cancelled ? 'cancelled' : 'failed'
      entry.ok = outcome.ok
      entry.error = record.error
      entry.text = String(record.text ?? '').slice(0, 6000)
      entry.summary = record.summary
      entry.durationMs = durationMs
      entry.attempt = attempts
      entry.skipped = skipped
      entry.verification = record.verification
      entry.openTodos = record.openTodos
      entry.artifact = record.artifact
      entry.resumed = record.resumed
      entry.runtime = record.runtime ?? ''
      entry.usageKnown = record.usageKnown ?? null
      entry.usage = record.usage ?? null
      entry.cost = record.cost ?? null
      entry.acp = record.acp ?? null
      entry.currentTool = ''
      entry.finishedAt = Date.now()
      entry.updatedAt = entry.finishedAt
    }
    return record
  }

  const settled: any = await runTaskGraph(tasks, {
    limit: maxParallel,
    run: async task => {
      const entry: any = entryByTask.get(task.id) ?? null
      if (isAborted(task)) {
        const outcome = { ok: false, text: '', error: '任务已取消', status: 'cancelled', endReason: 'cancelled' }
        await recordOutcome(task, outcome, 0, false, 0, entry)
        await onTaskUpdate?.(task, entry, 'settled')
        return { task, outcome, durationMs: 0, skipped: false, attempts: 0 }
      }
      const started = Date.now()
      if (entry) {
        entry.status = 'running'
        entry.startedAt = entry.startedAt || started
        entry.updatedAt = started
        await onTaskUpdate?.(task, entry, 'start')
      }
      const target = targets.get(task.id)
      const memory = await memoryFor(target.project)
      const maxRetries = Math.max(0, Number(task.retries) || 0)
      let attempt = 0
      let outcome = null
      let current = {
        project: target.project,
        agent: target.agent,
        model: task.model || target.agent?.model || '',
        timeoutMs: task.timeoutMs || 0,
      }
      const spawn = Number(task.bestOf) >= 1 ? (candidate, opts) => spawnBestOfN(state, candidate, opts) : state.spawnWorker
      while (true) {
        attempt += 1
        if (entry) entry.attempt = attempt
        try {
          outcome = await spawn(task, {
            ...current,
            memory,
            results: inherited,
            handoffs,
            todos,
            space: spaceTexts.get(task.space) ?? '',
            attempt,
            signal,
            sink,
            ask: askForTask ? askForTask(task) : undefined,
            recordId: entry?.recordId ?? '',
            continueFrom: entry?.continueFrom || task.continues || '',
            runId,
            emitEvents,
            onProgress: progress => {
              if (!entry) return
              if (progress.currentTool !== undefined) entry.currentTool = progress.currentTool
              if (progress.lastProgress) entry.lastProgress = String(progress.lastProgress).slice(0, 240)
              if (progress.toolCountDelta) entry.toolCount += progress.toolCountDelta
              entry.updatedAt = Date.now()
              onTaskProgress?.(task, entry, progress)
            },
          })
        } catch (error) {
          outcome = signal?.aborted
            ? { ok: false, text: '', error: '任务已取消', status: 'cancelled', endReason: 'aborted' }
            : { ok: false, text: '', error: error.message ?? String(error) }
        }
        if (outcome.ok || attempt > maxRetries || signal?.aborted) break
        const nextAgent = target.fallbackAgent ?? current.agent
        const nextModel = task.fallbackModel || (target.fallbackAgent ? target.fallbackAgent.model : '') || current.model
        await state.agent.logLedger?.('route_task_retry', {
          id: task.id,
          ...(runId ? { runId } : {}),
          attempt,
          error: String(outcome.error ?? '').slice(0, 300),
          endReason: outcome.endReason ?? null,
          agent: nextAgent?.name ?? null,
          model: nextModel || null,
        })
        current = { ...current, agent: nextAgent, model: nextModel }
      }
      const durationMs = Date.now() - started
      await recordOutcome(task, outcome, durationMs, false, attempt, entry)
      await onTaskUpdate?.(task, entry, 'settled')
      return { task, outcome, durationMs, skipped: false, attempts: attempt }
    },
    isFailure: entry => entry?.skipped === true || entry?.outcome?.ok === false,
    skip: (task, blocked) => ({
      task,
      durationMs: 0,
      skipped: true,
      outcome: signal?.aborted
        ? { ok: false, text: '', error: '任务已取消', status: 'cancelled', endReason: 'cancelled' }
        : { ok: false, text: '', error: `上游任务 ${blocked.join('、')} 失败，已跳过` },
    }),
  })
  for (const { task, outcome, durationMs, skipped } of settled) {
    if (!skipped) continue
    await recordOutcome(task, outcome, durationMs, true, 1, entryByTask.get(task.id))
    await onTaskUpdate?.(task, entryByTask.get(task.id), 'settled')
  }

  const summaries = tasks.map(task => records.get(task.id)).filter(Boolean)
  if (countRound && state.round) {
    state.round.dispatched += summaries.filter(record => !record.skipped).length
    state.round.results.push(...summaries)
  }
  return { summaries, levels, records, inherited, handoffs, report: formatDispatchReport(tasks, targets, levels, summaries) }
}

export function formatDispatchReport(tasks, targets, levels, summaries) {
  const done = summaries.filter(item => item.ok).length
  const skippedCount = summaries.filter(item => item.skipped).length
  const head =
    `派发 ${tasks.length} 个任务（${levels.length} 批，${done} 个完成）` +
    (skippedCount ? `，${skippedCount} 个因上游失败跳过` : '')
  const body = summaries.map(record =>
    summarizeResult(
      { id: record.id, project: targets.get(record.id)?.project.name, agent: targets.get(record.id)?.agent?.name },
      record,
    ),
  )
  const artifacts = summaries.filter(record => record.artifact).map(record => `- [${record.id}] ${record.artifact}`)
  if (artifacts.length) body.push(`长结论全文（需要细节就 Read）：\n${artifacts.join('\n')}`)
  return [head, ...body].join('\n\n')
}
