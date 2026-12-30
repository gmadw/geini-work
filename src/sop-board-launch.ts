// RunBoard 挂载 SOP 运行：创建 status=queued 的 Run 记录并接到 executeSopRun 的统一持久化/取消链路上。

import { executeSopRun, makeSopTaskStates } from './sop-board.ts'
import { normalizeStoredRun } from '../core/assistant/runs.ts'
import { enqueueBoardAsk } from './assistant-run-permission.ts'

function makeSopRunId(board) {
  board.seq += 1
  return `sop-${Date.now().toString(36)}-${board.seq.toString(36).padStart(2, '0')}-${Math.random().toString(36).slice(2, 6)}`
}

export async function startSopRunOnBoard(board, prepared, { state, ctx = null, background = false, sop = null, title = '', settle }: any) {
  await board.ready
  if (board.disposed) throw new Error('运行看板已关闭，无法继续派发')
  if (!state) throw new Error('当前会话还没有可用的助理上下文：先进入助理模式或先发起一轮对话')
  board.attach({ agent: state.agent, state, registry: state.registry })
  const now = Date.now()
  const id = makeSopRunId(board)
  const run: any = normalizeStoredRun({
    id,
    sessionId: board.sessionId,
    title: title || `SOP ${sop?.meta?.name ?? ''}`,
    background,
    action: 'sop',
    sourceRunId: '',
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    summary: `排队中（${prepared.tasks.length} 个阶段）`,
    sop: sop?.meta ?? null,
    tasks: makeSopTaskStates(prepared, id),
  })
  if (!run) throw new Error('SOP 运行记录初始化失败：没有可执行的阶段')
  board.runs.unshift(run)
  board.pruneRuns?.()
  await board.persistNow(run)
  board.emitNow()
  return launchSopOnBoard(board, run, prepared, { state, ctx, background, sop, settle })
}

export function launchSopOnBoard(board, run, prepared, { state, ctx = null, background = false, sop = null, settle }: any) {
  const controller = new AbortController()
  const routerSignal = state.agent?.signal
  if (!background && routerSignal?.addEventListener) {
    const onAbort = () => controller.abort()
    if (routerSignal.aborted) controller.abort()
    else routerSignal.addEventListener('abort', onAbort, { once: true })
    board.cleanups.set(run.id, () => routerSignal.removeEventListener('abort', onAbort))
  }
  board.controllers.set(run.id, controller)
  const done = executeSopRun({
    run,
    prepared,
    state,
    ctx,
    controller,
    background,
    isClosing: () => board.closing,
    isCancelled: () => board.cancelRequested.has(run.id),
    enqueueAsk: (task, question) => {
      const entry = run.tasks.find(item => item.id === task.id) ?? task
      return enqueueBoardAsk(board, run, entry, controller.signal, state, question)
    },
    persistNow: target => board.persistNow(target),
    persistLater: target => board.persistLater(target),
    scheduleEmit: () => board.scheduleEmit(),
    sop,
  }).then(result => {
    settle(run, background)
    return result
  }, async error => {
    run.status = 'failed'
    run.error = error.message ?? String(error)
    run.summary = 'SOP 运行异常终止'
    run.finishedAt = Date.now()
    run.updatedAt = run.finishedAt
    await board.persistNow(run)
    settle(run, false)
    return { run, record: null, report: `SOP 运行异常终止：${run.error}` }
  })
  board.promises.set(run.id, done)
  return { run, done }
}
