// SOP 阶段闸门：verify 走独立 Verify 工具；approve 落持久审批票据（pending → approved/rejected/expired），
// 宿主关闭时保留 gate_pending + pending 票据（返回 paused），用户取消时票据标 expired（返回 cancelled）。

import { isGateApproved } from '../core/assistant/sop.ts'
import { verifyStage } from './sop-gates.ts'
import { raceAsk } from './sop-board-plan.ts'

export async function completeSopGate({
  run, id, task, entry, prepared, ctx, sopName, state, signal, isClosing, persistNow, scheduleEmit, ledger, stopReasons,
}: any) {
  const target = prepared.targets.get(id)
  if (task.gate === 'verify') {
    if (run.status === 'gate_pending') run.status = 'running'
    const verdict = await verifyStage(ctx, task, target?.project?.path)
    entry.verification = verdict
    entry.gateResult = verdict.overall
    if (verdict.overall !== 'pass') stopReasons.set(id, `verify 闸门未通过（${verdict.overall}${verdict.note ? `：${verdict.note}` : ''}）`)
    entry.status = 'completed'
    return 'done'
  }
  run.sop = run.sop ?? {}
  const approvals = run.sop.approvals ?? []
  let ticket = approvals.find(item => item.stageId === id && item.status === 'pending')
  const question = ticket?.question || `SOP「${sopName}」阶段「${id}」已完成（验收：${task.acceptance}）。是否批准继续下一阶段？输入 y 批准，n 停止`
  if (!ticket) {
    ticket = { id: `${run.id}-${id}-approve`, stageId: id, kind: 'approve', status: 'pending', createdAt: Date.now(), decidedAt: 0, question, source: '' }
    approvals.push(ticket)
  }
  run.sop.approvals = approvals
  entry.approvalTicket = ticket
  entry.status = 'gate_pending'
  run.status = 'gate_pending'
  run.summary = `等待审批：阶段 ${id}`
  run.updatedAt = Date.now()
  await persistNow(run)
  scheduleEmit()
  await ledger('sop_approval', { runId: run.id, sop: sopName, stage: id, action: 'pending', ticketId: ticket.id })
  let approved = false
  let source = 'user'
  if (state.agent?.unattended === true) source = 'unattended-rejected'
  else if (typeof state.agent?.ask !== 'function') source = 'no-ask-channel'
  else {
    const answer: any = await raceAsk(state.agent.ask, question, signal)
    if (answer?.aborted) {
      if (isClosing()) {
        // 宿主关闭：保留 gate_pending 票据，重启后 resume 重发审批；不把阶段标失败/取消。
        return 'paused'
      }
      entry.status = 'cancelled'
      entry.ok = false
      entry.error = '已取消'
      entry.gateResult = null
      ticket.status = 'expired'
      ticket.decidedAt = Date.now()
      ticket.source = 'cancelled'
      run.status = 'cancelled'
      run.error = '已取消'
      run.summary = '运行已取消'
      await ledger('sop_approval', { runId: run.id, sop: sopName, stage: id, action: 'expired', ticketId: ticket.id, source: 'cancelled' })
      return 'cancelled'
    }
    approved = isGateApproved(answer?.value)
    source = approved ? 'user-approved' : 'user-rejected'
  }
  ticket.status = approved ? 'approved' : 'rejected'
  ticket.decidedAt = Date.now()
  ticket.source = source
  entry.gateResult = approved ? 'approved' : 'rejected'
  entry.status = 'completed'
  run.status = 'running'
  run.summary = '执行中'
  if (!approved) stopReasons.set(id, 'approve 闸门未批准（拒绝或无人可问）')
  await ledger('sop_approval', { runId: run.id, sop: sopName, stage: id, action: approved ? 'approved' : 'rejected', ticketId: ticket.id, source })
  return 'done'
}
