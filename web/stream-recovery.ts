// 浏览器任务流断线恢复的纯逻辑：只有未收到 done、非用户主动中止的断流才自动重连，
// 重连通过 /api/task 快照重建画面再接续流，避免把仍在跑的任务误判成“已结束”并收起权限卡片。

export const MAX_STREAM_RECOVERY_ATTEMPTS = 4

export function shouldRecoverStream({ sawDone, userAborted, stillAttached }: any) {
  return Boolean(!sawDone && !userAborted && stillAttached)
}

export function streamRetryDelayMs(attempt, baseMs = 300, maxMs = 5000) {
  const step = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 1
  return Math.min(baseMs * 2 ** (step - 1), maxMs)
}

// 所有副作用通过参数注入，纯逻辑可在 Node 单测里直接跑。
// 返回 'detached' | 'finished' | 'reattached' | 'failed'。
export async function recoverTaskStream({
  taskId,
  isStillAttached,
  fetchSnapshot,
  rebuildView,
  openStream,
  finishView,
  onExhausted,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  maxAttempts = MAX_STREAM_RECOVERY_ATTEMPTS,
}: any) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (!isStillAttached()) return 'detached'
    if (attempt > 1) await sleep(streamRetryDelayMs(attempt - 1))
    if (!isStillAttached()) return 'detached'
    let snapshot
    try {
      snapshot = await fetchSnapshot(taskId)
    } catch {
      continue
    }
    if (!isStillAttached()) return 'detached'
    if (!snapshot?.running) {
      finishView()
      return 'finished'
    }
    try {
      rebuildView(snapshot)
      await openStream(snapshot.seq ?? 0)
      return 'reattached'
    } catch {
      // 打开流中途失败继续下一轮退避重试，直到次数耗尽。
    }
  }
  if (isStillAttached()) {
    finishView()
    onExhausted?.()
  }
  return 'failed'
}
