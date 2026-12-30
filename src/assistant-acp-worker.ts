// Route 的 ACP 外部 runner Worker：把外部 CLI 智能体当一等执行体接进 worktree / 权限桥 / 看板 / handoff 证据链。
// 信任边界：runner 自己的 shell 仍由它自己执行（半信任）；fs 读写与权限请求全部经宿主桥校验与账本。
// 完成判定不信 runner 自述：宿主检查 worktree diff/patch、阻断记录与 stopReason，用量未上报时诚实标 usageKnown:false。

import { Agent } from './agent.ts'
import { loadAcpRunners, findRunner } from './acp-runners.ts'
import { AcpRunnerClient, normalizeAcpUsage } from './acp-stdio-client.ts'
import { createAcpHostBridge } from './acp-host-bridge.ts'
import { assertModeForHost } from './permissions.ts'
import { acquireWorkerRuntime } from './assistant-worker-runtime.ts'
import { createSubagentTrace } from './subagent-trace.ts'
import { buildTaskBrief } from '../core/assistant/context.ts'
import { openTodos } from '../core/assistant/loop.ts'
import { recordCarry } from '../core/assistant/task-record.ts'
import { loadTaskRecord, saveTaskRecord } from './task-record.ts'
import { buildWorkerBriefExtras, captureWorkerHandoff } from './assistant-handoff-store.ts'

export async function runAcpRouteWorker(state, task, params: any = {}) {
  const {
    router, project, profile, runtime, scope, abortSignal, outputSink, source, askGate,
    runId = '', emitEvents = true, onProgress = null, timeoutMs = 0, attempt = 1,
    recordId = '', continueFrom = '', results = {}, todos = [], space = '', memory = '',
    handoffs = {}, quietReadOnly = false, model = '',
  } = params
  const runnerName = String(runtime).slice(4)
  const loaded = await loadAcpRunners()
  const runner = findRunner(loaded.runners, runnerName)
  const execCwd = scope.execProject.path
  const mode = assertModeForHost(task.readOnly ? 'plan' : router.mode, {
    interactive: !router.unattended,
    host: 'Route 执行 Agent（子代理）',
    allow: router.unattendedGrant,
  })
  const effectiveTimeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : Number(runner.timeoutMs) || 600_000
  const fromRecord = continueFrom || task.continues || ''
  const record = fromRecord ? await loadTaskRecord(project.path, fromRecord).catch(() => null) : null
  const carry = recordCarry(record)
  const startedAt = Date.now()
  const outcomeBox: any = {}
  const finish = value => {
    outcomeBox.result = value
    return value
  }
  const traceBox = createSubagentTrace()
  const trace = traceBox.trace
  const traceSink = traceBox.sink
  const runtimeHandle = await acquireWorkerRuntime(router, scope.execProject, { createRuntimeFn: state.createWorkerRuntime })
  const { runtime: workerRuntime, mcpWarnings } = runtimeHandle
  let hostWorker = null
  let runnerClient = null
  let timedOut = false
  let timer = null
  let stopReason = ''
  let sessionId = ''
  let resumedSession = false
  let usage = null
  let ok = false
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
  try {
    // 宿主侧网关 Agent：给权限桥提供完整的策略/守卫/权限/账本/工作区边界链（fs 读写也走它）。
    // allowedTools 不设置：只读任务的 plan 模式与权限桥硬边界负责收窄，避免依赖 registry 里是否有内建工具。
    hostWorker = new Agent({
      config: router.config,
      cwd: execCwd,
      workspaceBoundary: scope.boundary,
      session: null,
      ledgerSink: traceSink,
      budgetLedger: router.budgetLedger ?? null,
      usageTracker: router.usageTracker,
      runtime: workerRuntime,
      mode,
      unattended: router.unattended,
      unattendedGrant: router.unattendedGrant,
      promptRole: 'worker',
      artifactsDir: router.artifactsDir,
      output: () => {},
      rawOutput: () => {},
      ask: askGate,
      signal: abortSignal,
    })
    await hostWorker.init()
    const bridgeCtx = {
      cwd: execCwd,
      config: hostWorker.config,
      mode,
      registry: workerRuntime.registry,
      workspaceBoundary: scope.boundary,
      unattended: router.unattended === true,
      unattendedGrant: router.unattendedGrant,
      signal: abortSignal,
      requestPermission: opts => hostWorker.ctx.requestPermission(opts),
      runTool: block => hostWorker.ctx.runTool(block),
      logLedger: (event, data) => router.logLedger(event, data),
    }
    const bridge = await createAcpHostBridge(bridgeCtx, {
      runnerName: runner.name,
      cwd: execCwd,
      requestedCwd: execCwd,
      readOnly: task.readOnly === true,
      writeRoot: scope.boundary.workspaceRoot,
      allowedRoots: [scope.boundary.workspaceRoot, ...(scope.boundary.readRoots ?? [])],
    })
    const briefExtras = await buildWorkerBriefExtras(task, scope, handoffs, router.cwd, state.registry, { audit: router.config?.handoffAudit === true })
    const brief = [
      buildTaskBrief(task, {
        project: scope.execProject,
        agent: profile,
        todos,
        results,
        space,
        carry,
        ...briefExtras,
      }),
      memory ? `\n\n${memory}` : '',
      mcpWarnings.length ? `\n\n注意：${mcpWarnings.join('；')}` : '',
    ].join('')
    runnerClient = new AcpRunnerClient({
      ...runner,
      cwd: bridge.sessionCwd,
      timeoutMs: effectiveTimeout,
      // 外部 runner 的 autoApprove 配置绝不能给 Route Worker 放权：权限一律经宿主桥判定。
      autoApprove: false,
      readOnly: task.readOnly === true,
      allowedRoots: bridge.allowedRoots,
      onUpdate: text => {
        trackText(text)
        if (!quietReadOnly) outputSink.delta(source, text)
      },
      onTool: update => {
        const isStart = update?.sessionUpdate === 'tool_call'
        const title = String(update?.title ?? update?.toolCallId ?? 'tool')
        reportProgress({
          type: isStart ? 'tool_start' : 'tool_end',
          tool: title,
          currentTool: isStart ? title : '',
          ...(isStart ? { toolCountDelta: 1, lastProgress: `调用外部工具 ${title}` } : {}),
        })
      },
      onPermission: bridge.onPermission,
      fsBridge: bridge.fsBridge,
    })
    const onAbort = () => {
      runnerClient?.close().catch(() => {})
    }
    if (abortSignal) {
      if (abortSignal.aborted) onAbort()
      else abortSignal.addEventListener('abort', onAbort, { once: true })
    }
    timer = setTimeout(() => {
      timedOut = true
      runnerClient?.close().catch(() => {})
    }, effectiveTimeout).unref?.()
    reportProgress({ phase: 'start', startedAt })
    await router.logLedger('subagent_start', {
      kind: 'route',
      id: task.id,
      ...(runId ? { runId } : {}),
      runtime: `acp:${runner.name}`,
      project: project.name,
      agent: profile?.name ?? null,
      ...(model ? { model } : {}),
      attempt,
      mode,
      unattended: router.unattended,
      unattendedGrant: router.unattended ? router.unattendedGrant : [],
      worktreePath: scope.worktreeInfo?.path ?? '',
    })
    await runnerClient.start()
    if (record?.acp?.runner === runner.name && record?.acp?.sessionId) {
      resumedSession = await runnerClient.loadSession(record.acp.sessionId, { cwd: bridge.sessionCwd })
    }
    const result = await runnerClient.run(brief, {
      timeoutMs: effectiveTimeout,
      cwd: bridge.sessionCwd,
      sessionId: resumedSession ? record.acp.sessionId : '',
      resumeSession: resumedSession,
    })
    stopReason = String(result.stopReason ?? '')
    sessionId = String(result.sessionId ?? '')
    usage = normalizeAcpUsage(result.usage)
    const blocked = Array.isArray(result.blocked) ? result.blocked : []
    if (!abortSignal?.aborted && !timedOut) {
      if (stopReason !== 'end_turn') {
        return finish({
          ok: false,
          text: result.text ?? '',
          error: `外部 ACP runner 未正常结束（stopReason=${stopReason || 'unknown'}）`,
          status: stopReason === 'cancelled' ? 'cancelled' : 'failed',
          endReason: stopReason || 'unknown',
          runtime: `acp:${runner.name}`,
          acp: { runner: runner.name, sessionId, pid: runnerClient.child?.pid ?? 0, worktreePath: scope.worktreeInfo?.path ?? '', stopReason, resumed: resumedSession },
          usageKnown: usage !== null,
          ...(usage ? { usage } : {}),
          ...(usage?.costUsd !== undefined ? { cost: usage.costUsd } : {}),
        })
      }
      if (blocked.length > 0) {
        const first = blocked[0]
        return finish({
          ok: false,
          text: result.text ?? '',
          error: `外部 ACP runner 有 ${blocked.length} 次被宿主拒绝的操作（${first?.kind ?? 'other'}：${String(first?.reason ?? '').slice(0, 120)}），不能按完成收尾`,
          status: 'failed',
          endReason: 'blocked',
          runtime: `acp:${runner.name}`,
          acp: { runner: runner.name, sessionId, pid: runnerClient.child?.pid ?? 0, worktreePath: scope.worktreeInfo?.path ?? '', stopReason, resumed: resumedSession },
          usageKnown: usage !== null,
          ...(usage ? { usage } : {}),
          ...(usage?.costUsd !== undefined ? { cost: usage.costUsd } : {}),
        })
      }
      ok = true
      return finish({
        ok: true,
        text: result.text ?? '',
        status: 'completed',
        endReason: 'completed',
        runtime: `acp:${runner.name}`,
        resumed: resumedSession,
        // 宿主不采信外部 runner 的自述：改了东西但没有宿主可核验的验证证据，一律先记 unverified。
        verification: task.readOnly ? null : 'unverified',
        usageKnown: usage !== null,
        ...(usage ? { usage } : {}),
        ...(usage?.costUsd !== undefined ? { cost: usage.costUsd } : {}),
        acp: { runner: runner.name, sessionId, pid: runnerClient.child?.pid ?? 0, worktreePath: scope.worktreeInfo?.path ?? '', stopReason, resumed: resumedSession },
      })
    }
    return finish({
      ok: false,
      text: result?.text ?? '',
      error: timedOut ? `执行超过 ${effectiveTimeout}ms 上限，已中止` : '任务已取消',
      status: timedOut ? 'timeout' : 'cancelled',
      endReason: timedOut ? 'timeout' : 'aborted',
      runtime: `acp:${runner.name}`,
      acp: { runner: runner.name, sessionId, pid: runnerClient?.child?.pid ?? 0, worktreePath: scope.worktreeInfo?.path ?? '', stopReason, resumed: resumedSession },
      usageKnown: usage !== null,
      ...(usage ? { usage } : {}),
      ...(usage?.costUsd !== undefined ? { cost: usage.costUsd } : {}),
    })
  } catch (error) {
    const aborted = abortSignal?.aborted === true
    return finish({
      ok: false,
      text: '',
      error: aborted
        ? (timedOut ? `执行超过 ${effectiveTimeout}ms 上限，已中止` : '任务已取消')
        : (timedOut ? `执行超过 ${effectiveTimeout}ms 上限，已中止` : String(error?.message ?? error)),
      status: aborted || timedOut ? (timedOut ? 'timeout' : 'cancelled') : 'failed',
      endReason: timedOut ? 'timeout' : aborted ? 'aborted' : 'error',
      runtime: `acp:${runner.name}`,
      acp: { runner: runner.name, sessionId, pid: runnerClient?.child?.pid ?? 0, worktreePath: scope.worktreeInfo?.path ?? '', stopReason, resumed: resumedSession },
      usageKnown: usage !== null,
      ...(usage ? { usage } : {}),
      ...(usage?.costUsd !== undefined ? { cost: usage.costUsd } : {}),
    })
  } finally {
    if (timer) clearTimeout(timer)
    if (runnerClient) await runnerClient.close().catch(() => {})
    outputSink.reset?.()
    const outcome = outcomeBox.result ?? { ok: false, text: '', error: '外部 ACP runner 异常终止', status: 'failed', endReason: 'error' }
    try {
      // 先收宿主证据（worktree 提交/脏树检查/git diff 补丁/文件清单），再写任务记录与交接。
      outcome.handoff = await captureWorkerHandoff({
        scope,
        task,
        worker: hostWorker,
        outcome: { ok: outcome.ok === true, text: String(outcome.text ?? ''), error: outcome.error, verification: outcome.verification ?? null },
        runId,
        recordId,
        trace,
      })
    } catch {
      // 交接落盘失败不改变任务成败结论；账本保留 subagent_end。
    }
    try {
      const conclusion = String(outcome.text ?? '').slice(0, 2000)
      const files = Array.isArray(outcome.handoff?.files) ? outcome.handoff.files : []
      const openTodoList = openTodos(hostWorker?.ctx?.todos).map(todo => todo.content)
      const baseRecord = {
        project: project.name,
        goal: task.goal,
        previous: fromRecord || null,
        updatedAt: Date.now(),
        verification: outcome.verification ?? null,
        conclusion,
        files,
        openTodos: openTodoList,
        rounds: 0,
        messages: [],
        runtime: outcome.runtime ?? `acp:${runner.name}`,
        acp: outcome.acp,
        usageKnown: outcome.usageKnown,
        usage: outcome.usage ?? null,
        cost: outcome.cost ?? null,
      }
      await saveTaskRecord(project.path, { ...baseRecord, id: recordId || task.id }).catch(() => null)
      if (recordId && recordId !== task.id) {
        await saveTaskRecord(project.path, { ...baseRecord, id: task.id }).catch(() => null)
      }
    } catch {
      // 记录失败不影响本次结论。
    }
    const result = {
      kind: 'route',
      id: task.id,
      ...(runId ? { runId } : {}),
      runtime: outcome.runtime ?? `acp:${runner.name}`,
      attempt,
      ok: outcome.ok === true,
      endReason: outcome.endReason ?? null,
      status: outcome.status ?? null,
      verification: outcome.verification ?? null,
      resumed: outcome.resumed === true,
      usageKnown: outcome.usageKnown === true,
      ...(outcome.usage ? { usage: outcome.usage } : {}),
      ...(outcome.cost !== undefined ? { cost: outcome.cost } : {}),
      ...(outcome.acp ? { acp: outcome.acp } : {}),
      durationMs: Date.now() - startedAt,
      trace,
    }
    router.subagentResults?.set(task.id, result)
    await router.logLedger('subagent_end', result)
    await runtimeHandle.release().catch(() => {})
  }
}
