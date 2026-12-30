// SOP 看板执行 → 兼容的 .geini/sops/runs/<runId>.json 运行记录（与旧 sop-runner 记录同构，附加哈希/票据字段）。

import { sopRunStatus } from '../core/assistant/sop.ts'

export function buildSopRecord({ run, tasks, prepared, entryById, stopReasons, sop, runInput, cwd, finished }: any) {
  const stages = tasks.map(task => {
    const entry = entryById.get(task.id)
    const target = prepared.targets.get(task.id)
    return {
      id: task.id,
      agent: target?.agent?.name || task.agent || '',
      project: target?.project?.name ?? task.project ?? '',
      gate: entry?.gate ?? task.gate ?? null,
      gateResult: entry?.gateResult ?? null,
      ok: entry?.ok === true && entry?.status === 'completed',
      // 看板的 gate_pending 在兼容记录里视为阶段未完成（running），不污染 completed/failed/skipped 枚举。
      status: entry?.status === 'gate_pending' ? 'running' : (entry?.status ?? 'queued'),
      summary: entry?.summary ?? '',
      error: entry?.error ?? '',
      durationMs: entry?.durationMs ?? 0,
      handoff: entry?.handoff ?? null,
      verification: entry?.verification ?? null,
      inputHash: entry?.inputHash ?? '',
      resultHash: entry?.resultHash ?? '',
      note: entry?.note ?? '',
      ...(entry?.whenSkipped ? { whenSkipped: true } : {}),
      ...(entry?.reused ? { reused: true } : {}),
    }
  })
  const failedStage = stages.find(stage => stage.status === 'failed')
  const gateStage = stages.find(stage => ['fail', 'rejected'].includes(stage.gateResult ?? ''))
  let stoppedAt = null
  if (failedStage) {
    stoppedAt = { stageId: failedStage.id, reason: stopReasons.get(failedStage.id) || `阶段失败：${failedStage.error || '阶段失败'}` }
  } else if (gateStage) {
    stoppedAt = {
      stageId: gateStage.id,
      reason: stopReasons.get(gateStage.id) || (gateStage.gateResult === 'fail' ? 'verify 闸门未通过（fail）' : 'approve 闸门未批准（拒绝或无人可问）'),
    }
  }
  const now = Date.now()
  return {
    id: run.id,
    sop: sop.meta.name,
    description: sop.sop?.description ?? '',
    source: sop.meta.source ?? '',
    title: run.title,
    input: runInput,
    cwd,
    startedAt: run.startedAt || run.createdAt,
    finishedAt: finished ? now : 0,
    durationMs: Math.max(0, now - (run.startedAt || run.createdAt)),
    status: finished ? sopRunStatus(stages) : (run.status === 'gate_pending' ? 'blocked' : sopRunStatus(stages)),
    stoppedAt,
    stages,
  }
}
