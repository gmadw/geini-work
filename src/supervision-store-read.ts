// 跨会话/跨工作区只读读取：运行记录与会话账本尾部摘要（无 interruptStaleRuns 等写副作用）。

import { open, readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { normalizeStoredRun } from '../core/assistant/runs.ts'
import { summarizeSessionEvents } from '../core/assistant/supervision.ts'
import { sessionsDir } from './config.ts'
import { runsRoot } from './assistant-run-store.ts'
import { loadTodos, todoFile } from './todos.ts'

export const DEFAULT_STALE_MS = 10 * 60 * 1000

async function readTailText(file, maxBytes = 512 * 1024) {
  let handle
  try {
    handle = await open(file, 'r')
    const info = await handle.stat()
    const length = Math.min(info.size, maxBytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, info.size - length)
    return { text: buffer.toString('utf8'), mtimeMs: info.mtimeMs }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  } finally {
    await handle?.close().catch(() => {})
  }
}

export async function readStoredRunsReadOnly(routerCwd, { limit = 20 } = {}) {
  const dir = runsRoot(routerCwd)
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.json'))
  } catch {
    return []
  }
  const stamped = []
  for (const name of names.slice(0, 400)) {
    try {
      const info = await stat(path.join(dir, name))
      stamped.push({ file: path.join(dir, name), mtimeMs: info.mtimeMs })
    } catch {
      // 文件在读入前被外部清理：跳过。
    }
  }
  stamped.sort((left, right) => right.mtimeMs - left.mtimeMs)
  const runs = []
  for (const item of stamped.slice(0, Math.max(limit * 3, 30))) {
    try {
      const run = normalizeStoredRun(JSON.parse(await readFile(item.file, 'utf8')))
      if (run) runs.push(run)
    } catch {
      // 单个损坏文件不影响其它运行。
    }
  }
  runs.sort((left, right) => (right.updatedAt || right.createdAt) - (left.updatedAt || left.createdAt))
  return runs.slice(0, limit)
}

export async function listRecentSessionFiles(cwd, { limit = 6, now = Date.now(), maxAgeMs = 24 * 60 * 60 * 1000, specificIds = [] } = {}) {
  let names
  try {
    names = await readdir(sessionsDir(cwd))
  } catch {
    return []
  }
  const wanted = new Set(specificIds.filter(Boolean))
  const files = []
  for (const name of names) {
    if (!name.endsWith('.jsonl') || name.endsWith('.supervision.jsonl')) continue
    const id = name.slice(0, -6)
    try {
      const info = await stat(path.join(sessionsDir(cwd), name))
      if (!wanted.has(id) && now - info.mtimeMs > maxAgeMs) continue
      files.push({ id, file: path.join(sessionsDir(cwd), name), mtimeMs: info.mtimeMs })
    } catch {
      // 会话在扫描期间被删除：忽略。
    }
  }
  files.sort((left, right) => right.mtimeMs - left.mtimeMs)
  return files.slice(0, Math.max(limit, wanted.size))
}

export async function readSessionSupervisionSummary(cwd, sessionId, { now = Date.now(), staleMs = DEFAULT_STALE_MS, cache = null } = {}) {
  const file = path.join(sessionsDir(cwd), `${sessionId}.jsonl`)
  if (cache?.has(file)) return cache.get(file)
  const tail = await readTailText(file).catch(() => null)
  let result = null
  if (tail) {
    const events = []
    for (const line of tail.text.split('\n')) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line)
        if (event && typeof event === 'object') events.push(event)
      } catch {
        // 尾部截断的半行跳过。
      }
    }
    const todos = await loadTodos(todoFile(file))
    result = {
      sessionId,
      file,
      mtimeMs: tail.mtimeMs,
      summary: summarizeSessionEvents(events, { todos, now, staleMs, fileMtimeMs: tail.mtimeMs }),
    }
  }
  cache?.set(file, result)
  return result
}
