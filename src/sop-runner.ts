// SOP 执行器入口：默认走统一 RunBoard 持久运行（src/sop-board.ts）；
// config.sop.engine='legacy' 时回退旧的独立线性执行器（过渡回滚开关，只影响新启动的 SOP）。
// 旧执行器：逐阶段串行派发，阶段完成后按 gate 把闸；运行记录写 <cwd>/.geini/sops/runs/<runId>.json。

import { expandSopTasks, isGateApproved, renderSopRunReport, sopRunStatus } from '../core/assistant/sop.ts'
import { prepareDispatch, runDispatch } from './assistant-dispatch.ts'
import { loadSop, writeSopRun } from './sop-store.ts'
import { verifyStage } from './sop-gates.ts'
import { resumeSopOnBoard, runSopOnBoard } from './sop-board.ts'
import { boardForAgent } from './assistant-run-hub.ts'

function safeSlug(value) {
  const slug = String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
  return slug || 'sop'
}

async function approveStage(state, sop, stage) {
  if (state.agent?.unattended) return { approved: false, note: 'approve 闸门拒绝无人值守宿主' }
  const ask = state.agent?.ask
  if (typeof ask !== 'function') return { approved: false, note: '宿主没有提问通道' }
  const question =
    `SOP「${sop.name}」阶段「${stage.id}」已完成（验收：${stage.acceptance}）。` +
    '是否批准继续下一阶段？输入 y 批准，n 停止'
  const answer = await ask(question)
  return { approved: isGateApproved(answer), note: isGateApproved(answer) ? '' : 'approve 闸门未批准（拒绝或无人可问）' }
}

export async function runSop(state, { name, input = '', title = '' }: any = {}, { ctx = null }: any = {}) {
  const engine = String(state.agent?.config?.sop?.engine ?? 'board').trim().toLowerCase()
  if (engine === 'legacy') return runSopLegacy(state, { name, input, title }, { ctx })
  return runSopOnBoard(state, { name, input, title }, { ctx, board: state.runs ?? boardForAgent(state.agent) })
}

export async function resumeSop(state, { runId, continue: continueInterrupted = false, fromStage = '', input = undefined, title = '' }: any = {}, { ctx = null }: any = {}) {
  return resumeSopOnBoard(
    state,
    { runId, continue: continueInterrupted, fromStage, input, title },
    { ctx, board: state.runs ?? boardForAgent(state.agent) },
  )
}

export async function runSopLegacy(state, { name, input = '', title = '' }: any = {}, { ctx = null }: any = {}) {
  const loaded = await loadSop(state.agent.cwd, name)
  const { sop, path: sourcePath } = loaded
  const tasks = expandSopTasks(sop, { input })
  const prepared = await prepareDispatch(state, { tasks }, { checkRepeats: true })
  const startedAt = Date.now()
  const runId = `sop-${safeSlug(sop.name)}-${new Date(startedAt).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`
  await state.agent.logLedger?.('sop_start', {
    runId,
    sop: sop.name,
    path: sourcePath,
    stages: sop.stages.map(stage => stage.id),
    input: String(input ?? '').slice(0, 300),
  })

  const stages = []
  let inherited = {}
  let handoffs = {}
  let stop: any = null
  for (const stage of sop.stages) {
    if (stop) {
      stages.push({ id: stage.id, status: 'skipped', gate: stage.gate ?? null, gateResult: null, note: `已停在阶段 ${stop.stageId}：${stop.reason}` })
      await state.agent.logLedger?.('sop_stage', {
        runId,
        sop: sop.name,
        stage: stage.id,
        status: 'skipped',
        gate: stage.gate ?? null,
        gateResult: null,
        ok: false,
        durationMs: 0,
      })
      continue
    }
    const task = tasks.find(item => item.id === stage.id)
    const target = prepared.targets.get(stage.id)
    const result = await runDispatch(state, { ...prepared, tasks: [task], levels: [[task]] }, {
      ctx,
      runId,
      initialInherited: inherited,
      initialHandoffs: handoffs,
    })
    inherited = result.inherited
    handoffs = result.handoffs
    const record = result.records.get(stage.id)
    const entry: any = {
      id: stage.id,
      agent: target?.agent?.name || task.agent || '',
      project: target?.project?.name ?? task.project ?? '',
      gate: stage.gate ?? null,
      gateResult: null,
      ok: record?.ok === true,
      status: record?.ok ? 'completed' : 'failed',
      summary: record?.summary ?? '',
      error: record?.ok ? '' : record?.error || '阶段失败',
      durationMs: record?.durationMs ?? 0,
      handoff: result.handoffs?.[stage.id] ?? null,
    }
    stages.push(entry)
    if (!record?.ok) {
      stop = { stageId: stage.id, reason: `阶段失败：${entry.error}` }
    } else if (stage.gate === 'verify') {
      const verdict = await verifyStage(ctx, stage, target?.project?.path)
      entry.verification = verdict
      entry.gateResult = verdict.overall
      if (verdict.overall !== 'pass') stop = { stageId: stage.id, reason: `verify 闸门未通过（${verdict.overall}${verdict.note ? `：${verdict.note}` : ''}）` }
    } else if (stage.gate === 'approve') {
      const approval = await approveStage(state, sop, stage)
      entry.gateResult = approval.approved ? 'approved' : 'rejected'
      if (!approval.approved) stop = { stageId: stage.id, reason: approval.note }
    }
    await state.agent.logLedger?.('sop_stage', {
      runId,
      sop: sop.name,
      stage: stage.id,
      status: entry.status,
      gate: entry.gate,
      gateResult: entry.gateResult,
      ok: entry.ok,
      durationMs: entry.durationMs,
    })
  }

  const finishedAt = Date.now()
  const record: any = {
    id: runId,
    sop: sop.name,
    description: sop.description,
    source: sourcePath,
    title: String(title ?? '').trim() || `SOP ${sop.name}`,
    input: String(input ?? '').trim(),
    cwd: state.agent.cwd,
    startedAt,
    finishedAt,
    durationMs: finishedAt - startedAt,
    status: sopRunStatus(stages),
    stoppedAt: stop ? { stageId: stop.stageId, reason: stop.reason } : null,
    stages,
  }
  record.recordPath = await writeSopRun(state.agent.cwd, record)
  await state.agent.logLedger?.('sop_end', {
    runId,
    sop: sop.name,
    status: record.status,
    stages: stages.map(stage => [stage.id, stage.status, stage.gateResult ?? null]),
    recordPath: record.recordPath,
  })
  record.report = renderSopRunReport(record)
  return record
}