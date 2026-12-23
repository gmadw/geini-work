// AI生成
import { appendFile, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { stampSessionEvent } from '../core/session/format.js'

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
  await appendFile(
    file,
    JSON.stringify(stampSessionEvent({ ts: new Date().toISOString(), ...event })) + '\n',
    'utf8',
  )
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
  const temp = `${file}.${process.pid}-${randomUUID()}.tmp`
  await writeFile(temp, `${remaining.map(event => JSON.stringify(event)).join('\n')}\n`, 'utf8')
  await rename(temp, file)
}
