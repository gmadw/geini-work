// SOP 续做（resume）编排：按阶段 inputHash 复用已完成阶段；中断阶段须显式 continue；
// from_stage 作废该阶段及其全部下游 handoff；gate_pending 只重发闸门不重跑 worker。

import { expandSopTasks, sopAncestors } from '../core/assistant/sop.ts'
import { isRunActive } from '../core/assistant/runs.ts'
import { prepareDispatch } from './assistant-dispatch.ts'
import { loadRunRecords } from './assistant-run-store.ts'
import { loadSop } from './sop-store.ts'
import {
  artifactReadable,
  hashSopTemplate,
  outcomeFromEntry,
  resetStageEntry,
  runInputHash,
  stageInputHash,
  topoOrder,
} from './sop-board-plan.ts'

export async function resumeSopOnBoard(state, { runId, continue: continueInterrupted = false, fromStage = '', input = undefined, title = '' }: any, { ctx = null, board = null }: any = {}) {
  const runBoard = board ?? state.runs
  if (!runBoard) throw new Error('SOP 看板续做需要助理运行时（缺少 RunBoard）')
  await runBoard.ready
  const id = String(runId ?? '').trim()
  if (!id) throw new Error('Sop action="resume" 需要 run_id（来自运行报告或看板 /api/assistant/runs）')
  let run = runBoard.findRun(id)
  if (!run) {
    const loadedRuns = await loadRunRecords(state.agent.cwd, { sessionId: runBoard.sessionId ?? '', limit: 200 })
    run = loadedRuns.find(item => item.id === id) ?? null
    if (run) runBoard.runs.unshift(run)
  }
  if (!run) throw new Error(`找不到运行 "${id}"（看板记录里没有；用 /api/assistant/runs 或运行报告核对 run_id）`)
  if (run.action !== 'sop' || !run.sop?.name) throw new Error(`运行 "${id}" 不是 SOP 运行，不能用 Sop resume 续做`)
  // gate_pending 只有在当前看板没有在飞执行（进程重启后从磁盘恢复的持久票据）时才允许续做；
  // 运行中/排队中或本进程仍在跑审批的 gate_pending 必须先取消。
  const live = runBoard.controllers?.has?.(run.id) === true
  if (live || (isRunActive(run.status) && run.status !== 'gate_pending')) {
    throw new Error(`运行 ${run.id} 仍在进行中（${run.status}）：先取消再续做`)
  }

  const loaded = await loadSop(state.agent.cwd, run.sop.name)
  const { sop, path: sourcePath } = loaded
  const effectiveInput = input === undefined ? String(run.sop.input ?? '') : String(input ?? '').trim()
  const tasks = expandSopTasks(sop, { input: effectiveInput })
  const storedIds = run.tasks.map(entry => entry.id)
  const freshIds = tasks.map(task => task.id)
  if (storedIds.length !== freshIds.length || storedIds.some((value, index) => value !== freshIds[index])) {
    throw new Error(`SOP 模板「${sop.name}」的阶段列表在运行后发生变化（原：${storedIds.join(',')}；现：${freshIds.join(',')}）：不支持跨模板结构续做，请用 Sop action="run" 新起一次运行`)
  }
  const prepared = await prepareDispatch(state, { tasks }, { checkRepeats: false })
  const templateHash = hashSopTemplate(sop)
  const entryById: Map<string, any> = new Map(run.tasks.map(entry => [entry.id, entry]))
  const interruptedIds = run.tasks.filter(entry => entry.status === 'interrupted').map(entry => entry.id)
  if (interruptedIds.length && continueInterrupted !== true) {
    throw new Error(`运行 ${run.id} 有中断的阶段（${interruptedIds.join('、')}）：中断阶段不会自动重放；核对现场后显式传 continue: true 再续做（已完成阶段按输入哈希直接复用）`)
  }
  const taskById: Map<string, any> = new Map(tasks.map((task: any) => [task.id, task]))
  const invalidated = new Set<string>()
  const fromStageId = String(fromStage ?? '').trim()
  if (fromStageId) {
    if (!taskById.has(fromStageId)) throw new Error(`from_stage="${fromStageId}" 不在这次 SOP 的阶段里（可选：${freshIds.join('、')}）`)
    invalidated.add(fromStageId)
    for (const task of tasks) {
      if (sopAncestors(tasks, task.id).has(fromStageId)) invalidated.add(task.id)
    }
  }
  const outcomes: Map<string, any> = new Map()
  const reusedIds: string[] = []
  const gateOnlyIds: string[] = []
  for (const stageId of topoOrder(tasks)) {
    const task = taskById.get(stageId)
    const entry = entryById.get(stageId)
    const target = prepared.targets.get(stageId)
    entry.spec = { ...task }
    entry.gate = task.gate ?? null
    entry.when = task.when ?? null
    entry.project = target?.project?.name ?? task.project ?? entry.project ?? ''
    entry.projectPath = target?.project?.path ?? ''
    entry.agent = target?.agent?.name || task.agent || entry.agent || ''
    entry.model = task.model || target?.agent?.model || entry.model || ''
    const expected = stageInputHash(task, { templateHash, runInput: effectiveInput, outcomes })
    const doneBefore = entry.status === 'completed' && entry.ok === true
    const gateBefore = entry.status === 'gate_pending' && entry.ok === true
    if (!invalidated.has(stageId) && doneBefore && entry.inputHash === expected && await artifactReadable(entry)) {
      entry.reused = true
      outcomes.set(stageId, outcomeFromEntry(entry))
      reusedIds.push(stageId)
      continue
    }
    if (!invalidated.has(stageId) && gateBefore && entry.inputHash === expected) {
      entry.reused = false
      entry.status = 'gate_pending'
      gateOnlyIds.push(stageId)
      outcomes.set(stageId, outcomeFromEntry(entry))
      continue
    }
    resetStageEntry(entry)
    outcomes.set(stageId, { status: 'queued', gateResult: 'none', resultHash: '' })
  }

  const now = Date.now()
  const approvals = (run.sop.approvals ?? []).map(ticket => {
    if (ticket.status !== 'pending') return ticket
    if (gateOnlyIds.includes(ticket.stageId)) return ticket
    return { ...ticket, status: 'superseded', decidedAt: now, source: 'superseded' }
  })
  run.sop = {
    ...run.sop,
    version: sop.version,
    templateHash,
    input: effectiveInput,
    inputHash: runInputHash(sop, templateHash, effectiveInput),
    source: sourcePath,
    approvals,
  }
  if (String(title ?? '').trim()) run.title = String(title).trim().slice(0, 120)
  run.tasks = tasks.map(task => entryById.get(task.id))
  run.status = 'queued'
  run.error = ''
  run.summary = `续做排队中（复用 ${reusedIds.length}/${tasks.length} 个已完成阶段）`
  run.finishedAt = 0
  run.durationMs = 0
  run.updatedAt = now
  const { done } = await runBoard.resumeSop(run, prepared, {
    state,
    ctx,
    background: false,
    sop: {
      sop,
      meta: run.sop,
      sourcePath,
      resume: { reusedIds, gateOnly: gateOnlyIds, continueInterrupted: continueInterrupted === true, fromStage: fromStageId || null },
    },
  })
  const result = await done
  if (!result?.record) throw new Error(result?.report || 'SOP 续做异常终止')
  return result.record
}
