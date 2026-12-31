// 会话文件写入的串行队列与“追加前修复半行”逻辑，独立成模块便于单测与复用。
import { appendPrivateFile } from './private-fs.ts'
import { stampSessionEvent } from '../core/session/format.ts'
import { repairPartialLineTail } from './fs-atomic.ts'

// 同一 Session 实例的写入严格按调用顺序串行落盘：主会话事件、WAL 检查点与 WAL 清理
// 共用同一条队列，避免较早发起的 appendFile 晚于后续写入落盘，或清理与追加互相踩踏。
// 队列本身吞掉拒绝以继续后续写入，单次调用的错误仍返回给各自调用方。
export function createWriteQueue(getReady) {
  let tail = Promise.resolve()
  return task => {
    const run = tail.then(getReady).then(task)
    tail = run.catch(() => {})
    return run
  }
}

// 会话文件追加：上次崩溃若留下无换行半行，先修复再追加（调用方已持有写队列）。
export async function appendSessionEvent(file, event) {
  const boundary = await repairPartialLineTail(file)
  const now = new Date().toISOString()
  const lines = []
  if (boundary.action === 'truncated') {
    lines.push(JSON.stringify(stampSessionEvent({
      ts: now,
      type: 'session_repair',
      action: 'truncated_partial_line',
      droppedBytes: boundary.droppedBytes,
    })))
  }
  lines.push(JSON.stringify(stampSessionEvent({ ts: now, ...event })))
  await appendPrivateFile(file, `${lines.join('\n')}\n`)
}