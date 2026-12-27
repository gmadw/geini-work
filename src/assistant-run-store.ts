// 运行看板的持久化：<routerCwd>/.geini/assistant/runs/<runId>.json。
// 与任务记录一样原子写入；进程重启后读回的 queued/running 一律转 interrupted，绝不自动重放副作用。

import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { interruptStaleRuns, normalizeStoredRun, serializeRun } from '../core/assistant/runs.ts'

const queues = new Map()

export function runsRoot(cwd) {
  return path.join(path.resolve(cwd), '.geini', 'assistant', 'runs')
}

function safeRunId(value) {
  const safe = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '')
  if (!safe) throw new Error(`运行 id「${value}」不合法：用字母、数字或 . _ -`)
  return safe
}

export function runFile(cwd, runId) {
  return path.join(runsRoot(cwd), `${safeRunId(runId)}.json`)
}

async function writeAtomic(file, payload) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(temp, payload, 'utf8')
  await rename(temp, file)
}

export function saveRunRecord(cwd, run) {
  const serialized = serializeRun(run)
  if (!serialized) return Promise.resolve(null)
  const file = runFile(cwd, serialized.id)
  const payload = JSON.stringify(serialized)
  const previous = queues.get(file) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(() => writeAtomic(file, payload)).then(() => file)
  queues.set(file, next.catch(() => {}))
  return next
}

async function readRunFile(file) {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return normalizeStoredRun(raw)
  } catch {
    // 单个记录损坏不影响看板恢复其它工作区任务：跳过坏文件即可。
    return null
  }
}

export async function loadRunRecords(cwd, { sessionId = '', limit = 40, now = Date.now() }: any = {}) {
  const dir = runsRoot(cwd)
  let names
  try {
    names = (await readdir(dir)).filter(name => name.endsWith('.json'))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  // 先按 mtime 排序、读入后按 sessionId 过滤，再取满 limit：不能先按文件名截 300 或先截 limit*2，否则跨会话高负载时漏掉本会话记录。
  const stamped = []
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const info = await stat(file)
      stamped.push({ file, mtime: info.mtimeMs })
    } catch {
      // 文件在读入前被外部清理：忽略它。
    }
  }
  stamped.sort((left, right) => right.mtime - left.mtime)
  const runs = []
  const owner = String(sessionId ?? '')
  const max = Math.max(1, limit)
  for (const item of stamped) {
    if (runs.length >= max) break
    const run = await readRunFile(item.file)
    if (run && String(run.sessionId ?? '') === owner) runs.push(run)
  }
  runs.sort((left, right) => right.createdAt - left.createdAt)
  const interrupted = interruptStaleRuns(runs, now)
  await Promise.all(runs.filter(run => interrupted.includes(run.id)).map(run => saveRunRecord(cwd, run)))
  return runs
}
