// AI生成
// Route 执行 Agent（Worker）的构造与生命周期：模型覆盖、权限继承、隔离 runtime、续用记录、验证闸门与台账。
// 从 assistant.ts 拆出，让同步 Route 与后台 RunBoard 共用同一条执行路径。

import { Agent } from './agent.ts'
import { setSupervisionSource, drainWorkerDirectives } from './supervision-inbox.ts'
import { assertModeForHost } from './permissions.ts'
import { loadMemory } from './memory.ts'
import { applyModelEntry, resolveModelEntry } from './model-registry.ts'
import { buildTaskBrief, taskMemoryBlock, workerSystemBlock } from '../core/assistant/context.ts'
import { openTodos } from '../core/assistant/loop.ts'
import { recordCarry } from '../core/assistant/task-record.ts'
import { loadTaskRecord, saveTaskRecord } from './task-record.ts'
import { resolveWorkerTools } from './worker-tools.ts'
import { createSubagentTrace } from './subagent-trace.ts'
import { acquireWorkerRuntime } from './assistant-worker-runtime.ts'
import { stripHandoffBlock, workerScopeBlock } from '../core/assistant/handoff.ts'
import { buildWorkerBriefExtras, captureWorkerHandoff, filterWorkerToolsForScope, prepareWorkerExecution } from './assistant-handoff-store.ts'
import { resolveWorkerRuntime, isAcpRuntime } from '../core/assistant/runtime.ts'
import { runAcpRouteWorker } from './assistant-acp-worker.ts'

function rawAssistantText(agent) {
  return agent.messages
    .filter(message => message.role === 'assistant' && Array.isArray(message.content))
    .flatMap(message => message.content)
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
}

export function assistantText(agent) {
  return stripHandoffBlock(rawAssistantText(agent))
}

function workerEvents(agent, source, onProgress, emitEvents) {
  const host = emitEvents ? agent?.events ?? {} : {}
  return {
    onToolStart: (name, input, id) => {
      onProgress?.({ type: 'tool_start', tool: name, currentTool: name, toolCountDelta: 1, lastProgress: `调用工具 ${name}` })
      host.onToolStart?.(name, input, `${source}:${id ?? name}`)
    },
    onToolEnd: (id, result, meta) => {
      onProgress?.({ type: 'tool_end', currentTool: '' })
      host.onToolEnd?.(`${source}:${id}`, result, meta)
    },
  }
}

// 并行的执行 Agent 会同时撞上权限确认：排队，让宿主一次只处理一个提问。
export function createAskGate(askFn) {
  let gate = Promise.resolve()
  const ask = typeof askFn === 'function' ? askFn : question => askFn.ask(question)
  return question => {
    const run = gate.then(() => ask(question))
    gate = run.catch(() => {})
    return run
  }
}

export async function spawnWorker(state, task, {
  project,
  agent: profile,
  model = '',
  timeoutMs: requestedTimeout = 0,
  attempt = 1,
  results = {},
  todos = [],
  memory: providedMemory = null,
  space = '',
  signal = null,
  ask = null,
  sink = null,
  recordId = '',
  continueFrom = '',
  runId = '',
  emitEvents = true,
  onProgress = null,
  handoffs = {},
}: any = {}) {
  const router = state.agent
  const suffix = runId && runId !== 'foreground' && !emitEvents ? `:${runId.slice(-4)}` : ''
  const source = `agent:${task.id}${suffix}`
  const abortSignal = signal ?? router.signal
  const outputSink = sink ?? state.sink
  const askGate = ask ?? state.askGate
  // 任务级 model > 画像 model > Router 自身模型；换模型只影响这个 worker 自己的 client，
  // 绝不修改 router.config（并发的其他 worker 还在共用它）。
  const wantedModel = String(model || profile?.model || '').trim()
  let workerConfig = { ...router.config }
  let resolvedModel = null
  if (wantedModel) {
    const entry = await resolveModelEntry(wantedModel)
    workerConfig = applyModelEntry(workerConfig, entry)
    resolvedModel = entry.name
  }
  const memory = providedMemory ?? (await loadMemory(project.path).catch(() => []))
  const taskMemory = taskMemoryBlock(memory, task, { now: Date.now(), mode: router.config?.memoryRankingMode === 'legacy' ? 'legacy' : 'bm25' })
  const scope = await prepareWorkerExecution({ project, task, runId })
  // Worker 运行时：默认内置 Agent；`acp:<runner>` 把任务交给外部 ACP runner，同样先准备好 worktree 与交接范围。
  const runtimeChoice = resolveWorkerRuntime(task, profile)
  if (!runtimeChoice.ok) throw new Error(runtimeChoice.error)
  if (isAcpRuntime(runtimeChoice.runtime)) {
    const quietReadOnly = state.unassigned === true && task.readOnly === true
    return runAcpRouteWorker(state, task, {
      router,
      project,
      profile,
      runtime: runtimeChoice.runtime,
      scope,
      abortSignal,
      outputSink,
      source,
      askGate,
      runId,
      emitEvents,
      onProgress,
      timeoutMs: Number(requestedTimeout) || Number(state.workerTimeoutMs) || 0,
      attempt,
      recordId,
      continueFrom,
      results,
      todos,
      space,
      memory: taskMemory,
      handoffs,
      quietReadOnly,
      model: wantedModel,
    })
  }
  // 执行 Agent 的运行时按执行目录隔离（worktree 任务用 worktree 路径）：本项目的 MCP / 扩展只进该本地注册表，结束后统一关闭。
  const handle = await acquireWorkerRuntime(router, scope.execProject, { createRuntimeFn: state.createWorkerRuntime })
  const { runtime, mcpWarnings } = handle
  // 未指定项目会话的只读子任务通常是附件/资料分析；原始 Read 预览与中间过程不再刷进用户时间线，
  // 进度仍通过看板的 tool_start/tool_end 上报，最终结论由 Router 汇总交付。
  const quietReadOnly = state.unassigned === true && task.readOnly === true
  let worker = null
  let allowed = null
  let record = null
  const fromRecord = continueFrom || task.continues
  let carry = ''
  let mode = null
  let trace = null
  const outcomeBox: any = {}
  const finish = value => {
    outcomeBox.result = value
    return value
  }
  try {
    allowed = filterWorkerToolsForScope(resolveWorkerTools(profile, runtime.registry), runtime.registry, task, scope.worktreeInfo)
    record = fromRecord ? await loadTaskRecord(project.path, fromRecord) : null
    carry = recordCarry(record)
    // 只读侦察固定 plan 模式（即使 Router 是 acceptEdits/bypassPermissions 且已授权也不提权），再叠加工具层只读硬边界。
    mode = assertModeForHost(task.readOnly ? 'plan' : router.mode, {
      interactive: !router.unattended,
      host: 'Route 执行 Agent（子代理）',
      allow: router.unattendedGrant,
    })
    const traced = createSubagentTrace()
    trace = traced.trace
    const traceSink = traced.sink
    let lastTextNotice = 0
    let tail = ''
    const reportProgress = patch => onProgress?.(patch)
    const trackText = text => {
      tail = (tail + text).slice(-600)
      const now = Date.now()
      if (now - lastTextNotice < 400) return
      lastTextNotice = now
      onProgress?.({ lastProgress: tail.replace(/\s+/g, ' ').trim().slice(-160) })
    }
    worker = new Agent({
      config: workerConfig,
      cwd: scope.execProject.path,
      workspaceBoundary: scope.boundary,
      session: null,
      ledgerSink: traceSink,
      budgetLedger: router.budgetLedger ?? null,
      usageTracker: router.usageTracker,
      advisorClientFactory: cfg => router.advisorClientFactory(cfg),
      runtime,
      mode,
      unattended: router.unattended,
      unattendedGrant: router.unattendedGrant,
      allowedTools: allowed,
      promptRole: 'worker',
      artifactsDir: router.artifactsDir,
      output: text => {
        trackText(text)
        if (!quietReadOnly) outputSink.line(source, text)
      },
      rawOutput: text => {
        trackText(text)
        if (!quietReadOnly) outputSink.delta(source, text)
      },
      ask: askGate,
      events: workerEvents(router, source, reportProgress, emitEvents),
      signal: abortSignal,
      promptOverrides: {
        extraBlocks: [
          {
            name: 'Dispatched task',
            content: workerSystemBlock({
              project: scope.execProject,
              agent: profile,
              tools: profile?.tools?.length || task.readOnly || task.worktree ? [...allowed] : [],
            }) +
              workerScopeBlock({
                readOnly: task.readOnly,
                readRoots: task.readRoots ?? [],
                worktree: scope.worktreeInfo,
                projectPath: project.path,
                autoMerge: task.worktreeAutoMerge,
              }) +
              (mcpWarnings.length ? `\n\n注意：${mcpWarnings.join('；')}` : ''),
          },
          ...(taskMemory ? [{ name: 'Task memory', content: taskMemory }] : []),
        ],
      },
    })
  } catch (error) {
    await handle.release().catch(() => {})
    throw error
  }
  setSupervisionSource(worker, () => drainWorkerDirectives(state, task, runId))
  const timeoutMs = Number(requestedTimeout) || Number(state.workerTimeoutMs) || 0
  let timedOut = false
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true
        worker.abort()
      }, timeoutMs)
    : null
  const startedAt = Date.now()
  onProgress?.({ phase: 'start', startedAt })
  await router.logLedger('subagent_start', {
    kind: 'route',
    id: task.id,
    ...(runId ? { runId } : {}),
    project: project.name,
    agent: profile?.name ?? null,
    ...(resolvedModel ? { model: resolvedModel } : {}),
    attempt,
    mode,
    unattended: router.unattended,
    unattendedGrant: router.unattended ? router.unattendedGrant : [],
  })
  let ok = false
  try {
    await worker.init()
    if (record?.messages?.length) {
      worker.messages = record.messages.map(message => ({ ...message }))
      await worker.logLedger('task_resume', { from: record.id, messages: worker.messages.length })
    }
    const briefExtras = await buildWorkerBriefExtras(task, scope, handoffs, router.cwd, state.registry, { audit: router.config?.handoffAudit === true })
    await worker.send(buildTaskBrief(task, { project: scope.execProject, agent: profile, todos, results, space, carry, ...briefExtras }))
    const text = assistantText(worker)
    const turn = worker.lastTurn
    const open = openTodos(worker.ctx.todos)
    const stopped = turn?.status !== 'completed' || turn?.endReason !== 'completed'
    if (abortSignal?.aborted && !turn?.endReason?.includes('completed')) {
      return finish({
        ok: false,
        text,
        error: timedOut ? `执行超过 ${timeoutMs}ms 上限，已中止` : '任务已取消',
        status: timedOut ? 'timeout' : 'cancelled',
        endReason: timedOut ? 'timeout' : 'aborted',
        openTodos: open.map(todo => todo.content),
        verification: worker.lastTurn?.gate ?? null,
      })
    }
    if (stopped || open.length) {
      const reason = open.length
        ? `执行 Agent 仍有 ${open.length} 项未完成待办：${open.map(todo => todo.content).join('；')}`
        : `执行 Agent 未正常完成（${turn?.endReason ?? 'unknown'}）`
      return finish({
        ok: false,
        text,
        error: reason,
        status: turn?.status ?? 'unknown',
        endReason: turn?.endReason ?? 'unknown',
        openTodos: open.map(todo => todo.content),
        verification: worker.lastTurn?.gate ?? null,
      })
    }
    ok = true
    return finish({
      ok: true,
      text,
      status: turn.status,
      endReason: turn.endReason,
      openTodos: [],
      verification: worker.lastTurn?.gate ?? null,
      resumed: Boolean(record),
    })
  } catch (error) {
    if (abortSignal?.aborted) {
      return finish({
        ok: false,
        text: assistantText(worker),
        error: timedOut ? `执行超过 ${timeoutMs}ms 上限，已中止` : '任务已取消',
        status: timedOut ? 'timeout' : 'cancelled',
        endReason: timedOut ? 'timeout' : 'aborted',
        openTodos: openTodos(worker.ctx.todos).map(todo => todo.content),
        verification: worker.lastTurn?.gate ?? null,
      })
    }
    if (timedOut) {
      return finish({ ok: false, text: '', error: `执行超过 ${timeoutMs}ms 上限，已中止`, status: 'timeout', endReason: 'timeout' })
    }
    return finish({ ok: false, text: '', error: error.message })
  } finally {
    if (timer) clearTimeout(timer)
    outputSink.reset?.()
    try {
      const recordBody = {
        project: project.name,
        goal: task.goal,
        previous: fromRecord || null,
        updatedAt: Date.now(),
        verification: worker.lastTurn?.gate ?? null,
        conclusion: assistantText(worker),
        files: [...worker.artifactTrace.keys()],
        openTodos: openTodos(worker.ctx.todos).map(todo => todo.content),
        rounds: worker.lastTurn?.rounds ?? 0,
        messages: worker.messages,
      }
      // recordId 供某次运行的 continue 定位该次对话快照；task.id 供 continues: '<任务id>' 续用最新记录。
      await saveTaskRecord(project.path, { ...recordBody, id: recordId || task.id })
      if (recordId && recordId !== task.id) await saveTaskRecord(project.path, { ...recordBody, id: task.id })
    } catch {
      // 记录失败不影响这次结论：下一次返工会按"没有历史"处理。
    }
    const result = {
      kind: 'route',
      id: task.id,
      ...(runId ? { runId } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      attempt,
      ok,
      endReason: worker.lastTurn?.endReason ?? (timedOut ? 'timeout' : null),
      verification: worker.lastTurn?.gate ?? null,
      resumed: Boolean(record),
      rounds: worker.lastTurn?.rounds ?? null,
      usage: worker.turnUsage,
      cost: worker.turnCost,
      durationMs: Date.now() - startedAt,
      trace,
    }
    router.subagentResults?.set(task.id, result)
    await router.logLedger('subagent_end', result)
    try {
      // finally 在 return 值交回调用方之前执行，写回 outcomeBox.result 即可随 outcome 一起带回 dispatch。
      // 交接解析必须用未剥离的原始文本；面向用户的结论已经由 assistantText 去掉交接 JSON 块。
      const rawText = worker ? rawAssistantText(worker) : String(outcomeBox.result?.text ?? '')
      outcomeBox.result && (outcomeBox.result.handoff = await captureWorkerHandoff({
        scope,
        task,
        worker,
        outcome: { ok: outcomeBox.result.ok === true, text: rawText, error: outcomeBox.result.error },
        runId,
        recordId,
        trace,
      }))
    } catch {
      // 交接落盘失败不改变任务本身的成败结论；失败任务已记 task record，worker 账本也保留 trace。
    }
    await handle.release().catch(() => {})
  }
}
