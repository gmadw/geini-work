// AI生成
// RunBoard 单次运行的执行体：把派发结果收敛到运行/任务终态，并负责后台运行的流式文本落盘。
// 状态不变量集中在 core/assistant/runs.ts；这里只做宿主侧的调度与持久化回调。

import { addEntry } from '../core/assistant/timeline.ts'
import { runCounts } from '../core/assistant/runs.ts'
import { runDispatch } from './assistant-dispatch.ts'
import { runSupervisionLoop } from './supervision-loop.ts'
import { cleanRefinementEnabled } from './clean-refinement.ts'

function createBackgroundSink(session, timeline) {
  const buffers = new Map()
  const flushSource = source => {
    const text = buffers.get(source)?.trim() ?? ''
    buffers.delete(source)
    if (!text) return
    const entry = { source, kind: 'output', text }
    addEntry(timeline, { ...entry, at: Date.now() })
    const written = session?.append?.({ type: 'assistant_timeline', ...entry })
    written?.catch?.(() => {})
  }
  const append = (source, value, isDelta) => {
    const previous = buffers.get(source) ?? ''
    buffers.set(source, isDelta ? (previous + value).slice(-6000) : `${previous}${previous ? '\n' : ''}${value}`.slice(-12000))
  }
  return {
    line: (source, value) => append(source, value, false),
    delta: (source, value) => append(source, value, true),
    reset: () => {
      for (const source of [...buffers.keys()]) flushSource(source)
    },
  }
}

function finalizeRun(run, { closing, cancelled }) {
  const now = Date.now()
  if (closing) {
    run.status = 'interrupted'
    run.error = '宿主关闭导致运行中断，未自动重放'
    for (const entry of run.tasks) {
      if (entry.status === 'queued' || entry.status === 'running') {
        entry.status = 'interrupted'
        entry.ok = false
        entry.error = entry.error || run.error
        entry.finishedAt = entry.finishedAt || now
      }
    }
  } else if (cancelled) {
    run.status = 'cancelled'
    run.error = '已取消'
    for (const entry of run.tasks) {
      if (entry.status === 'queued' || entry.status === 'running') {
        entry.status = 'cancelled'
        entry.ok = false
        entry.error = entry.error || '已取消'
        entry.finishedAt = entry.finishedAt || now
      }
    }
  } else {
    const counts = runCounts(run.tasks)
    run.status = counts.interrupted > 0
      ? 'interrupted'
      : counts.failed === 0 && counts.skipped === 0 ? 'completed' : 'failed'
    run.error = run.status === 'completed' ? '' : (counts.failed || counts.skipped ? '部分任务未完成，详见任务状态' : '')
  }
  const finalCounts = runCounts(run.tasks)
  run.summary = closing
    ? '运行中断，未自动重放'
    : cancelled
      ? `${finalCounts.completed}/${finalCounts.total} 个任务完成，运行已取消`
      : `${finalCounts.completed}/${finalCounts.total} 个任务完成` +
        (finalCounts.failed ? `，${finalCounts.failed} 个失败` : '') + (finalCounts.skipped ? `，${finalCounts.skipped} 个跳过` : '')
  run.finishedAt = now
  run.updatedAt = now
  run.durationMs = Math.max(0, now - (run.startedAt || run.createdAt))
}

export async function executeRunDispatch({
  run,
  prepared,
  state,
  ctx,
  controller,
  background,
  initialInherited,
  initialHandoffs = {},
  isClosing,
  isCancelled,
  enqueueAsk,
  persistNow,
  persistLater,
  scheduleEmit,
}) {
  if (!isCancelled()) {
    run.status = 'running'
    run.startedAt = Date.now()
    run.updatedAt = run.startedAt
    run.summary = '执行中'
  }
  scheduleEmit()
  await persistNow(run)

  const sink = background
    ? createBackgroundSink(state.agent?.session, state.timeline)
    : state.sink
  let report = ''
  try {
    const result = await runDispatch(state, prepared, {
      ctx,
      todos: background && run.action !== 'route' ? [] : undefined,
      runId: run.id,
      signal: controller.signal,
      sink,
      askForTask: background ? task => question => enqueueAsk(task, question) : null,
      emitEvents: !background,
      countRound: !background,
      initialInherited,
      initialHandoffs,
      tasksState: run.tasks,
      maxParallel: state.maxParallel,
      saveArtifact: ctx?.saveArtifact ?? state.agent?.ctx?.saveArtifact,
      onTaskUpdate: async (task, entry, phase) => {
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
    report = result.report
    if ((prepared.supervise === true || state.supervise === true || cleanRefinementEnabled(state)) && !isClosing() && !isCancelled() && !controller.signal.aborted) {
      const supervised = await runSupervisionLoop({
        run,
        prepared,
        state,
        ctx,
        background,
        controller,
        initialHandoffs,
        isClosing,
        isCancelled,
        enqueueAsk,
        persistNow,
        persistLater,
        scheduleEmit,
        sink,
        saveArtifact: ctx?.saveArtifact ?? state.agent?.ctx?.saveArtifact,
        maxRounds: state.supervisionMaxRounds ?? state.agent?.config?.assistantSupervisionMaxRounds ?? 2,
        initialResult: result,
      })
      report = supervised.report
    }
  } finally {
    sink.reset?.()
  }

  finalizeRun(run, {
    closing: isClosing(),
    cancelled: !isClosing() && (isCancelled() || controller.signal.aborted || run.status === 'cancelled'),
  })
  await persistNow(run)
  return { run, report }
}
