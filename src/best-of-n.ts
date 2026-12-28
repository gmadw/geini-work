// AI生成
import { mapWithLimit } from '../core/parallel.ts'
import { acceptanceCommands, bestOfTaskError, candidateSummaries, selectBestCandidate } from '../core/best-of-n.ts'

export async function spawnBestOfN(state, task, options: any = {}) {
  const required = acceptanceCommands(task.acceptance)
  const invalid = bestOfTaskError(task)
  if (invalid) return { ok: false, status: 'failed', endReason: 'invalid_best_of', error: invalid }
  const count = Number(task.bestOf)
  const candidates = await mapWithLimit(
    Array.from({ length: count }, (_, index) => index + 1),
    Math.min(count, Math.max(1, Number(state.maxParallel) || 1)),
    async index => {
      const id = `${task.id}__bon${index}`
      const candidateTask = {
        ...task,
        id,
        bestOf: 0,
        worktree: true,
        worktreeAutoMerge: false,
        continues: '',
      }
      try {
        const outcome = await state.spawnWorker(candidateTask, {
          ...options,
          runId: options.runId ?? '',
          recordId: `${options.runId || 'fg'}-${id}`,
          todos: [],
          onProgress: progress => options.onProgress?.({ ...progress, candidate: id }),
        })
        return { id, outcome }
      } catch (error) {
        return { id, outcome: { ok: false, error: error.message, status: 'failed', endReason: 'error' } }
      }
    },
  )
  const summaries = candidateSummaries(candidates, required)
  const winner = selectBestCandidate(candidates, required)
  if (!winner) {
    return {
      ok: false,
      status: 'failed',
      endReason: 'acceptance_failed',
      error: `Best-of-N ${count} 个候选均未通过真实验收；不选择、不合并任何分支`,
      bestOf: { count, winner: '', candidates: summaries },
    }
  }
  const outcome = winner.outcome
  return {
    ...outcome,
    text: `${outcome.text ?? ''}\n\nBest-of-N 选择 ${winner.id}：验收通过，patchBytes=${outcome.handoff?.patchBytes ?? 0}。其它候选不合并。`,
    handoff: outcome.handoff ? { ...outcome.handoff, taskId: task.id } : null,
    bestOf: { count, winner: winner.id, candidates: summaries },
  }
}
