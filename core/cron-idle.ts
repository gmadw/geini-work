
// 空闲触发：用户安静一段时间之后才做的背景工作（记忆整固就属于这一类）。
// 与固定时刻的区别：固定时刻会在用户正用着的时候抢模型和磁盘，空闲触发只在没人用的时候跑。
// 纯逻辑：lastActivityAt 由宿主按会话文件的最新修改时间算出来。

export function sameLocalDay(left, right) {
  const a = new Date(Number(left) || 0)
  const b = new Date(Number(right) || 0)
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return false
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export function idleDue(job, { now = 0, lastActivityAt = 0 }: any = {}) {
  const idleMs = Number(job?.idleMs) || 0
  if (idleMs <= 0) return { due: false, reason: 'not-idle' }
  if (job?.enabled === false) return { due: false, reason: 'disabled' }
  // 一天最多一次：整固的产物进候选队列，跑得太勤只会让同一条经验反复入队。
  if (sameLocalDay(job?.lastRun, now)) return { due: false, reason: 'already-today' }
  const idleFor = Math.max(0, Number(now) - Number(lastActivityAt || 0))
  if (idleFor < idleMs) return { due: false, reason: 'active', waitMs: idleMs - idleFor }
  return { due: true, reason: 'idle', idleFor }
}
