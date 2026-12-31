import { readFile, unlink } from 'node:fs/promises'
import { stampSessionEvent } from '../core/session/format.ts'
import { repairPartialLineTail, writeFileAtomic } from './fs-atomic.ts'
import { appendPrivateFile } from './private-fs.ts'

export function sessionWalFile(sessionFile) {
  return `${sessionFile.replace(/\.jsonl$/, '')}.wal`
}

export async function readSessionWal(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  return raw
    .split('\n')
    .filter(Boolean)
    .map(line => {
      try {
        return JSON.parse(line)
      } catch {
        // 崩溃可能留下最后半行；完整前缀仍可恢复，与主会话读取策略一致。
        return null
      }
    })
    .filter(Boolean)
}

export async function appendSessionWal(file, event) {
  // WAL 与主会话一样是 JSONL 追加：崩溃留下的残缺尾行必须先修掉，否则新检查点会拼在半行后面。
  await repairPartialLineTail(file)
  await appendPrivateFile(
    file,
    JSON.stringify(stampSessionEvent({ ts: new Date().toISOString(), ...event })) + '\n',
  )
}

// 分叉时把属于保留轮次的 WAL 检查点带走：cut=null 全带，否则只带 turn ≤ cut 的。
// 不带的话，新会话会把“已完成且有 WAL 真实结果”的工具误判成“未开始执行、可安全重试”，诱发重复副作用。
export function walEventsForFork(walEvents, cut) {
  if (cut === null) return [...walEvents]
  return walEvents.filter(event => {
    const turn = Number(event?.turn)
    return Number.isFinite(turn) && turn <= cut
  })
}

export async function writeForkedWal(file, walEvents, cut) {
  const kept = walEventsForFork(walEvents, cut)
  if (kept.length) await writeFileAtomic(file, `${kept.map(event => JSON.stringify(event)).join('\n')}\n`)
  return kept.length
}

function withoutCommitted(event, committed) {
  if (event?.type !== 'checkpoint') return event
  if (event.result && typeof event.result === 'object') {
    return committed.has(event.result.tool_use_id) ? null : event
  }
  if (!Array.isArray(event.results)) return event
  const results = event.results.filter(result => !committed.has(result?.tool_use_id))
  if (results.length === 0) return null
  return {
    ...event,
    results,
    completedToolUseIds: (event.completedToolUseIds ?? []).filter(id => !committed.has(id)),
  }
}

export async function commitSessionWal(file, message) {
  if (!Array.isArray(message?.content)) return
  const committed = new Set(
    message.content
      .filter(block => block?.type === 'tool_result' && typeof block.tool_use_id === 'string')
      .map(block => block.tool_use_id),
  )
  if (committed.size === 0) return
  const events = await readSessionWal(file)
  const remaining = events.map(event => withoutCommitted(event, committed)).filter(Boolean)
  if (remaining.length === 0) {
    try {
      await unlink(file)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    return
  }
  await writeFileAtomic(file, `${remaining.map(event => JSON.stringify(event)).join('\n')}\n`)
}
