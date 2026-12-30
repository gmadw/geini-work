// SOP 看板执行器：SOP 阶段作为统一 RunBoard Run 的任务图执行。
// 每个阶段状态迁移（queued → running → gate_pending → completed/failed/skipped/cancelled/interrupted）
// 原子落到 <cwd>/.geini/assistant/runs/<runId>.json（看板 /api/assistant/runs 可见），
// 同时写兼容的 .geini/sops/runs/<runId>.json 运行记录。
// 计划工具（哈希/任务态/拓扑序）在 sop-board-plan.ts；闸门在 sop-board-gate.ts；续做在 sop-board-resume.ts。

import { evaluateSopWhen, expandSopTasks, renderSopRunReport } from '../core/assistant/sop.ts'
import { prepareDispatch, runDispatch } from './assistant-dispatch.ts'
import { loadSop, writeSopRun } from './sop-store.ts'
import { completeSopGate } from './sop-board-gate.ts'
import {
  hashSopTemplate,
  makeSopTaskStates,
  outcomeFromEntry,
  runInputHash,
  sopSkipNote,
  stageInputHash,
  stageResultHash,
} from './sop-board-plan.ts'
import { buildSopRecord } from './sop-board-record.ts'

export { hashSopTemplate, makeSopTaskStates } from './sop-board-plan.ts'
export { resumeSopOnBoard } from './sop-board-resume.ts'

export async function executeSopRun({
  run, prepared, state, ctx, controller, background, isClosing, isCancelled, enqueueAsk, persistNow, persistLater, scheduleEmit, sop,
}: any) {
  const sopName = sop.meta.name
  const cwd = state.agent.cwd
  const signal = controller.signal
  const templateHash = sop.meta.templateHash
  const runInput = sop.meta.input ?? ''
  const tasks = prepared.tasks
  const taskById: Map<string, any> = new Map(tasks.map((task: any) => [task.id, task]))
  const entryById: Map<string, any> = new Map(run.tasks.map((entry: any) => [entry.id, entry]))
  const outcomes: Map<string, any> = new Map()
  const settled = new Set<string>()
  const gateOnly = new Set<string>(sop.resume?.gateOnly ?? [])
  const reusedIds = new Set<string>(sop.resume?.reusedIds ?? [])
  const stopReasons: Map<string, string> = new Map()
  const ledger = (event, data) => state.agent?.logLedger?.(event, data)
  let pausedAtGate = false

  const emitStage = async entry => {
    await ledger('sop_stage', {
      runId: run.id,
      sop: sopName,
      stage: entry.id,
      status: entry.status,
      gate: entry.gate ?? null,
      gateResult: entry.gateResult ?? null,
      ok: entry.ok === true && entry.status === 'completed',
      durationMs: entry.durationMs ?? 0,
      inputHash: entry.inputHash ?? '',
      resultHash: entry.resultHash ?? '',
      ...(entry.reused ? { reused: true } : {}),
      ...(entry.note ? { note: entry.note } : {}),
    })
  }

  // 续做：把已复用阶段直接标为已结算；它们的 handoff/结论可用于下游哈希与下发。
  for (const id of reusedIds) {
    const entry = entryById.get(id)
    if (!entry) continue
    entry.reused = true
    entry.status = 'completed'
    settled.add(id)
    outcomes.set(id, outcomeFromEntry(entry))
  }

  if (isCancelled()) {
    run.status = 'cancelled'
  } else if (sop.resume) {
    run.status = 'running'
    run.error = ''
    run.summary = '续做中'
    run.finishedAt = 0
    run.updatedAt = Date.now()
    await persistNow(run)
    scheduleEmit()
    await ledger('sop_resume', {
      runId: run.id,
      sop: sopName,
      input: String(runInput).slice(0, 300),
      continue: sop.resume.continueInterrupted === true,
      fromStage: sop.resume.fromStage ?? null,
      reused: [...reusedIds],
      gateOnly: [...gateOnly],
    })
  } else {
    run.status = 'running'
    run.startedAt = run.startedAt || Date.now()
    run.updatedAt = run.startedAt
    run.summary = '执行中'
    await persistNow(run)
    scheduleEmit()
    await ledger('sop_start', { runId: run.id, sop: sopName, path: sop.meta.source, stages: tasks.map(task => task.id), input: String(runInput).slice(0, 300) })
  }

  const runStage = async id => {
    const task = taskById.get(id)
    const entry = entryById.get(id)
    if (entry.status !== 'gate_pending') {
      const initialInherited = {}
      const initialHandoffs = {}
      for (const dep of task.dependsOn ?? []) {
        const depEntry = entryById.get(dep)
        if (!depEntry) continue
        initialInherited[dep] = depEntry.ok && depEntry.status === 'completed'
          ? (depEntry.artifact ? `${depEntry.text}\n\n（全文已落盘：${depEntry.artifact}）` : (depEntry.text ?? ''))
          : `（上游任务 ${dep} ${depEntry.status === 'cancelled' ? '已取消' : '未成功'}：${depEntry.error || depEntry.status}）`
        if (depEntry.handoff) initialHandoffs[dep] = depEntry.handoff
      }
      const singlePrepared = { ...prepared, tasks: [task], levels: [[task]] }
      await runDispatch(state, singlePrepared, {
        ctx,
        runId: run.id,
        signal,
        sink: state.sink,
        askForTask: background ? t => question => enqueueAsk(t, question) : null,
        emitEvents: !background,
        countRound: !background,
        initialInherited,
        initialHandoffs,
        tasksState: [entry],
        maxParallel: 1,
        saveArtifact: ctx?.saveArtifact ?? state.agent?.ctx?.saveArtifact,
        onTaskUpdate: async (t, e, phase) => {
          // 宿主关闭/取消的竞态：runDispatch 的中止收尾可能把阶段先写成 cancelled，
          // 但关闭语义必须是 interrupted（重启后需显式 continue），在此以关闭状态为准纠偏后再落盘。
          if (phase === 'settled' && isClosing() && e?.status === 'cancelled' && run.status !== 'cancelled') {
            e.status = 'interrupted'
            e.ok = false
            e.error = '宿主关闭导致运行中断，未自动重放'
            e.finishedAt = e.finishedAt || Date.now()
            e.updatedAt = Date.now()
          }
          // 闸门阶段先落 gate_pending（queued→running→gate_pending→completed），不提前落 completed。
          if (phase === 'settled' && e?.ok === true && e.status === 'completed' && task.gate) {
            e.status = 'gate_pending'
            if (run.status === 'running') run.status = 'gate_pending'
          }
          run.updatedAt = Date.now()
          if (phase === 'settled') await persistNow(run)
          else persistLater(run)
          scheduleEmit()
        },
        onTaskProgress: () => {
          run.updatedAt = Date.now()
          persistLater(run)
          scheduleEmit()
        },
      })
    }

    if (signal.aborted || isCancelled()) {
      if (isClosing() && entry.status === 'gate_pending') return { paused: true }
      if (isClosing()) {
        // 宿主关闭：正在执行的阶段标 interrupted（重启后 resume 需显式 continue，绝不自动重放副作用）。
        entry.status = 'interrupted'
        entry.ok = false
        entry.error = '宿主关闭导致运行中断，未自动重放'
        entry.finishedAt = Date.now()
        entry.updatedAt = entry.finishedAt
      } else if (entry.status === 'running' || entry.status === 'queued') {
        entry.status = 'cancelled'
        entry.ok = false
        entry.error = '已取消'
        entry.finishedAt = Date.now()
        entry.updatedAt = entry.finishedAt
      }
      entry.resultHash = stageResultHash(entry)
      await emitStage(entry)
      return {}
    }

    if (entry.ok === true && entry.status === 'completed' && task.gate) entry.status = 'gate_pending'
    if (entry.status === 'gate_pending' && entry.ok === true) {
      const gateOutcome = await completeSopGate({
        run, id, task, entry, prepared, ctx, sopName, state, signal, isClosing, persistNow, scheduleEmit, ledger, stopReasons,
      })
      if (gateOutcome === 'paused') return { paused: true }
      if (gateOutcome === 'cancelled') {
        entry.resultHash = stageResultHash(entry)
        entry.finishedAt = Date.now()
        entry.updatedAt = entry.finishedAt
        await emitStage(entry)
        return { cancelled: true }
      }
    } else if (entry.status === 'failed') {
      stopReasons.set(id, `阶段失败：${entry.error || '阶段失败'}`)
    } else if (entry.status === 'cancelled') {
      entry.ok = false
      entry.error = entry.error || '已取消'
    }
    entry.resultHash = stageResultHash(entry)
    entry.finishedAt = entry.finishedAt || Date.now()
    entry.updatedAt = Date.now()
    await emitStage(entry)
    return {}
  }

  const pending = new Set<string>(tasks.map((task: any) => task.id).filter((id: string) => !reusedIds.has(id)))
  const running = new Map<string, Promise<any>>()
  const maxParallel = Math.max(1, Math.floor(Number(state.maxParallel) || 3))
  const finishOutcome = id => {
    const entry = entryById.get(id)
    outcomes.set(id, outcomeFromEntry(entry))
    settled.add(id)
  }

  while ((pending.size > 0 || running.size > 0) && !pausedAtGate) {
    if (isClosing() || isCancelled() || signal.aborted) {
      const closing = isClosing()
      if (closing && run.status === 'gate_pending') {
        pausedAtGate = true
        break
      }
      const now = Date.now()
      for (const id of [...pending]) {
        pending.delete(id)
        const entry = entryById.get(id)
        if (!entry) continue
        if (closing) {
          entry.status = 'interrupted'
          entry.ok = false
          entry.error = '宿主关闭导致运行中断，未自动重放'
        } else if (entry.status !== 'cancelled') {
          entry.status = 'cancelled'
          entry.ok = false
          entry.error = '已取消'
        }
        entry.finishedAt = now
        entry.updatedAt = now
        await emitStage(entry)
      }
      // 取消/关闭后剩余待调度阶段一律不再进入 spawnWorker。
      run.updatedAt = now
      await persistNow(run)
      scheduleEmit()
      if (running.size === 0) break
    }
    for (const id of [...pending]) {
      if (pausedAtGate || running.size >= maxParallel) break
      const task = taskById.get(id)
      const entry = entryById.get(id)
      const deps = task.dependsOn ?? []
      if (!deps.every(dep => settled.has(dep))) continue
      const verdict = evaluateSopWhen(task.when, { dependsOn: deps, outcomes })
      if (!verdict.run) {
        pending.delete(id)
        entry.status = 'skipped'
        entry.skipped = true
        entry.whenSkipped = true
        entry.ok = false
        entry.error = verdict.reason
        entry.note = sopSkipNote(stopReasons, verdict)
        entry.finishedAt = Date.now()
        entry.updatedAt = entry.finishedAt
        outcomes.set(id, outcomeFromEntry(entry))
        settled.add(id)
        await emitStage(entry)
        await persistNow(run)
        scheduleEmit()
        continue
      }
      pending.delete(id)
      entry.inputHash = stageInputHash(task, { templateHash, runInput, outcomes })
      if (!gateOnly.has(id)) {
        entry.status = 'running'
        entry.startedAt = entry.startedAt || Date.now()
        entry.ok = false
        entry.whenSkipped = false
        entry.error = ''
        entry.text = ''
        entry.summary = ''
        entry.handoff = null
        entry.verification = null
        entry.gateResult = null
        entry.note = ''
        entry.artifact = ''
        entry.approvalTicket = null
        entry.durationMs = 0
        entry.currentTool = ''
        entry.lastProgress = ''
        entry.toolCount = 0
        entry.finishedAt = 0
      } else {
        entry.status = 'gate_pending'
      }
      entry.updatedAt = Date.now()
      run.updatedAt = Date.now()
      await persistNow(run)
      scheduleEmit()
      const job = (async () => {
        let result: any = {}
        try {
          result = await runStage(id)
        } catch (error) {
          entry.status = 'failed'
          entry.ok = false
          entry.error = error?.message ?? String(error)
          entry.finishedAt = Date.now()
          stopReasons.set(id, `阶段失败：${entry.error}`)
          try {
            await emitStage(entry)
          } catch {
            // 账本写失败不能阻断其余阶段状态收敛。
          }
        }
        running.delete(id)
        if (result?.paused) {
          pausedAtGate = true
          return
        }
        finishOutcome(id)
        try {
          await persistNow(run)
        } catch {
          // 持久化失败保留内存状态，后续阶段仍会尝试落盘。
        }
        scheduleEmit()
      })()
      running.set(id, job)
    }
    if (running.size > 0) {
      await Promise.race([...running.values()])
      continue
    }
    if (pausedAtGate) break
    if (pending.size > 0) {
      const now = Date.now()
      for (const id of [...pending]) {
        pending.delete(id)
        const entry = entryById.get(id)
        if (!entry) continue
        entry.status = 'failed'
        entry.ok = false
        entry.error = '依赖无法满足：上游未完成或模板依赖成环'
        entry.note = entry.error
        entry.finishedAt = now
        entry.updatedAt = now
        stopReasons.set(id, `阶段失败：${entry.error}`)
        outcomes.set(id, outcomeFromEntry(entry))
        settled.add(id)
        await emitStage(entry)
      }
      await persistNow(run)
      scheduleEmit()
    }
    break
  }
  await Promise.allSettled([...running.values()])

  const paused = pausedAtGate || (isClosing() && run.status === 'gate_pending')
  if (paused) {
    const pendingApproval = (run.sop?.approvals ?? []).find(item => item.status === 'pending')
    run.status = 'gate_pending'
    run.summary = `等待审批${pendingApproval ? `：阶段 ${pendingApproval.stageId}` : ''}`
    run.updatedAt = Date.now()
    const record: any = buildSopRecord({ run, tasks, prepared, entryById, stopReasons, sop, runInput, cwd, finished: false })
    try {
      record.recordPath = await writeSopRun(cwd, record)
      run.sop = { ...(run.sop ?? {}), recordPath: record.recordPath }
    } catch {
      // 兼容记录写失败不影响看板持久化；resume 以 assistant runs 记录为准。
    }
    await persistNow(run)
    scheduleEmit()
    record.report = renderSopRunReport(record)
    return { run, record, report: record.report, paused: true }
  }

  const record: any = buildSopRecord({ run, tasks, prepared, entryById, stopReasons, sop, runInput, cwd, finished: true })
  record.recordPath = await writeSopRun(cwd, record)
  run.sop = { ...(run.sop ?? {}), recordPath: record.recordPath }
  const now = Date.now()
  run.finishedAt = run.finishedAt || now
  run.updatedAt = now
  run.durationMs = Math.max(0, now - (run.startedAt || run.createdAt))
  if (record.status === 'completed') {
    run.status = 'completed'
    run.error = ''
  } else if (record.status === 'cancelled') {
    run.status = 'cancelled'
    run.error = run.error || '已取消'
  } else if (record.status === 'interrupted') {
    run.status = 'interrupted'
    run.error = run.error || '宿主关闭导致运行中断，未自动重放'
  } else {
    run.status = 'failed'
    run.error = record.stoppedAt?.reason || (record.status === 'blocked' ? '闸门未通过' : '部分阶段未完成')
  }
  const done = record.stages.filter(stage => stage.status === 'completed').length
  run.summary = `SOP ${sopName}：${record.status}（完成 ${done}/${record.stages.length}）`
  await persistNow(run)
  scheduleEmit()
  await ledger('sop_end', {
    runId: run.id,
    sop: sopName,
    status: record.status,
    stages: record.stages.map(stage => [stage.id, stage.status, stage.gateResult ?? null]),
    recordPath: record.recordPath,
  })
  record.report = renderSopRunReport(record)
  return { run, record, report: record.report }
}

export async function runSopOnBoard(state, { name, input = '', title = '' }: any, { ctx = null, board = null }: any = {}) {
  const loaded = await loadSop(state.agent.cwd, name)
  const { sop, path: sourcePath } = loaded
  const tasks = expandSopTasks(sop, { input })
  const prepared = await prepareDispatch(state, { tasks }, { checkRepeats: true })
  const runBoard = board ?? state.runs
  if (!runBoard) throw new Error('SOP 看板执行需要助理运行时（缺少 RunBoard）')
  const templateHash = hashSopTemplate(sop)
  const meta = {
    name: sop.name,
    version: sop.version,
    templateHash,
    input: String(input ?? '').trim(),
    inputHash: runInputHash(sop, templateHash, input),
    source: sourcePath,
    recordPath: '',
    approvals: [],
  }
  const { done } = await runBoard.startSop(prepared, {
    state,
    ctx,
    background: false,
    sop: { sop, meta, sourcePath },
    title: String(title ?? '').trim() || `SOP ${sop.name}`,
  })
  const result = await done
  if (!result?.record) throw new Error(result?.report || 'SOP 运行异常终止')
  return result.record
}
