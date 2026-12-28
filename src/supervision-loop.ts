// AI生成
// 单次 Run 内的有界自动质量监督：初轮结束后，对客观质量不达标（未完成/开放待办/改了文件未验证）的任务
// 复用对话记录自动续做整改；取消、跳过、中断与预算耗尽绝不自动重放。

import { runDispatch, prepareDispatch } from './assistant-dispatch.ts'
import { assessRunEntry, buildSupervisionFeedback } from '../core/assistant/supervision.ts'
import { buildCleanRefinementSpec, cleanRefinementEnabled, markStrictFailures } from './clean-refinement.ts'

export async function runSupervisionLoop({
  run,
  prepared,
  state,
  ctx = null,
  background = true,
  controller,
  initialHandoffs = {},
  isClosing,
  isCancelled,
  enqueueAsk,
  persistNow,
  persistLater,
  scheduleEmit,
  sink,
  saveArtifact,
  maxRounds = 2,
  initialResult,
}) {
  const limit = Math.max(0, Math.floor(Number(maxRounds) || 0))
  const clean = cleanRefinementEnabled(state)
  const attemptsByTask = new Map()
  let lastResult = initialResult
  const notes = []

  for (let round = 1; round <= limit; round += 1) {
    if (isClosing() || isCancelled() || controller?.signal?.aborted) break
    const candidates = []
    for (const entry of run.tasks ?? []) {
      if (entry.status !== 'failed' && entry.status !== 'completed') continue
      if (entry.skipped) continue
      const used = attemptsByTask.get(entry.id) ?? 0
      const quality = assessRunEntry(entry, { maxSupervisionRounds: limit, supervisionRounds: used })
      if (quality.verdict !== 'fail' || !quality.autoActionable) continue
      candidates.push({ entry, quality })
    }
    if (!candidates.length) break

    for (const item of candidates) attemptsByTask.set(item.entry.id, (attemptsByTask.get(item.entry.id) ?? 0) + 1)
    const ids = new Set(candidates.map(item => item.entry.id))
    const specs = []
    for (const { entry, quality } of candidates) {
      if (clean) {
        specs.push(await buildCleanRefinementSpec(entry, quality, round, limit))
        continue
      }
      const goal = String(entry.spec?.goal ?? '').split('\n\n续做补充要求：')[0]
      const note = buildSupervisionFeedback(quality, { goal, acceptance: entry.spec?.acceptance || '' })
      specs.push({
        ...entry.spec,
        goal: `${goal}\n\n【助理自动监督整改（第 ${round}/${limit} 轮）】\n${note}`,
        continues: entry.recordId || entry.continueFrom || entry.spec?.continues || '',
        dependsOn: (entry.spec?.dependsOn ?? []).filter(dep => ids.has(dep)),
      })
    }

    let roundPrepared
    try {
      roundPrepared = await prepareDispatch(state, { tasks: specs, supervise: true }, { checkRepeats: false })
    } catch (error) {
      notes.push(`第 ${round} 轮监督整改准备失败：${error.message}`)
      break
    }

    const summaryLine =
      `助理质量监督第 ${round}/${limit} 轮：${candidates.length} 个任务结果未达标（` +
      candidates.map(item => `${item.entry.id}: ${item.quality.flags.map(flag => flag.label).slice(0, 1).join('') || item.quality.reason}`).join('；') +
      (clean ? '），已自动在干净上下文中整改。' : '），已自动在原对话上续做整改。')
    notes.push(summaryLine)
    sink?.line?.('supervisor', summaryLine)
    await state.agent?.logLedger?.('assistant_supervision_round', {
      runId: run.id,
      round,
      maxRounds: limit,
      tasks: candidates.map(item => ({ id: item.entry.id, codes: item.quality.codes })),
    })
    run.updatedAt = Date.now()
    scheduleEmit?.()

    lastResult = await runDispatch(state, roundPrepared, {
      ctx,
      todos: background ? [] : undefined,
      runId: run.id,
      signal: controller?.signal ?? null,
      sink,
      askForTask: background ? task => question => enqueueAsk(task, question) : null,
      emitEvents: !background,
      countRound: false,
      initialInherited: clean ? {} : lastResult?.inherited ?? {},
      initialHandoffs: clean ? {} : lastResult?.handoffs ?? initialHandoffs,
      tasksState: run.tasks,
      maxParallel: state.maxParallel,
      saveArtifact,
      onTaskUpdate: async (task, entry, phase) => {
        run.updatedAt = Date.now()
        if (phase === 'settled') await persistNow(run)
        else persistLater(run)
        scheduleEmit?.()
      },
      onTaskProgress: () => {
        run.updatedAt = Date.now()
        persistLater(run)
        scheduleEmit?.()
      },
    })
  }

  if (clean) {
    const failed = markStrictFailures(run, entry => assessRunEntry(entry, { maxSupervisionRounds: limit, supervisionRounds: attemptsByTask.get(entry.id) ?? 0 }))
    if (failed.length) notes.push(`严格验证未通过，任务保持 failed：${failed.join('、')}`)
  }
  if (lastResult && notes.length) {
    const finalCounts = (run.tasks ?? []).filter(entry => entry.ok && entry.status === 'completed').length
    notes.push(`监督整改结束：当前 ${finalCounts}/${(run.tasks ?? []).length} 个任务成功完成。`)
  }
  const report = [initialResult?.report || '', ...notes].filter(Boolean).join('\n\n')
  return { report }
}
